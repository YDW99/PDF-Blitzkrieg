"""Unit self-tests for the active verifier/tool modules. Only touches temporary directories."""
from __future__ import annotations

import os
import sys
import tempfile
import time
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from clean_build import collect_xml_manifest
from fingerprint import check_node_modules_lock_consistency, collect_build_inputs, diff_manifests
from fs_utils import (
    assert_not_symlink_root, atomic_replace_directory, atomic_write_text,
    compare_trees, io_with_deadline,
)
from logged_run import run_logged
from process_utils import run_command
from verify_release import check_junit_results, check_script_meta, parse_tap_summary
from verify_remote_sync import check_remote_sync


class LoggedRunTests(unittest.TestCase):
    def test_success_protocol_and_exit_receipt(self):
        with tempfile.TemporaryDirectory() as d:
            r = run_logged("100-test-ok", [sys.executable, "-c", "print('hello')"], Path(d), timeout_s=20)
            self.assertEqual(r["exitCode"], 0)
            self.assertEqual((Path(d) / "100-test-ok.exit").read_text().strip(), "0")
            log = (Path(d) / "100-test-ok.log").read_text()
            self.assertIn("UTC start:", log)
            self.assertIn("COMMAND:", log)
            self.assertIn("hello", log)
            self.assertIn("EXIT_CODE=0", log)

    def test_refuses_overwrite_historical_files(self):
        with tempfile.TemporaryDirectory() as d:
            log = Path(d) / "100-history.log"
            ex = Path(d) / "100-history.exit"
            log.write_text("ORIGINAL HISTORY")
            ex.write_text("0\n")
            with self.assertRaises(FileExistsError):
                run_logged("100-history", [sys.executable, "-c", "print('new')"], Path(d))
            self.assertEqual(log.read_text(), "ORIGINAL HISTORY")

    def test_launch_failure_invalidates_old_zero_exit(self):
        with tempfile.TemporaryDirectory() as d:
            ex = Path(d) / "101-fail.exit"
            ex.write_text("0\n")  # stale zero from a previous run
            r = run_logged("101-fail", ["/nonexistent/binary-xyz"], Path(d), timeout_s=10, allow_overwrite=True)
            self.assertNotEqual(r["exitCode"], 0)
            self.assertEqual(r["exitCode"], 127)
            self.assertEqual(ex.read_text().strip(), "127")
            self.assertIn("LAUNCH FAILURE", (Path(d) / "101-fail.log").read_text())

    def test_run_id_traversal_rejected(self):
        with tempfile.TemporaryDirectory() as d:
            for bad in ("../evil", "a/b", "..", "-startdash"):
                with self.assertRaises(ValueError):
                    run_logged(bad, ["true"], Path(d))

    def test_timeout_kills_process_group_and_returns_124(self):
        with tempfile.TemporaryDirectory() as d:
            pidfile = Path(d) / "child.pid"
            code = (
                "import subprocess,time,sys;"
                f"p=subprocess.Popen(['sleep','30']);open('{pidfile}','w').write(str(p.pid));time.sleep(30)"
            )
            r = run_logged("102-timeout", [sys.executable, "-c", code], Path(d), timeout_s=1.0)
            self.assertEqual(r["exitCode"], 124)
            self.assertTrue(r["timedOut"])
            self.assertEqual((Path(d) / "102-timeout.exit").read_text().strip(), "124")
            grandchild = int(pidfile.read_text())
            time.sleep(0.2)
            with self.assertRaises(ProcessLookupError):
                os.kill(grandchild, 0)


class FsUtilsTests(unittest.TestCase):
    def test_compare_trees_distinguishes_file_from_directory(self):
        with tempfile.TemporaryDirectory() as d:
            a, b = Path(d) / "a", Path(d) / "b"
            a.mkdir(); b.mkdir()
            (a / "foo").write_text("x")
            (b / "foo").mkdir()
            res = compare_trees(a, b)
            self.assertFalse(res["equal"])
            self.assertIn("foo", res["typeMismatch"])

    def test_symlink_root_rejected_before_resolve(self):
        with tempfile.TemporaryDirectory() as d:
            real = Path(d) / "real"
            real.mkdir()
            link = Path(d) / "link"
            link.symlink_to(real, target_is_directory=True)
            with self.assertRaises(ValueError):
                assert_not_symlink_root(link)

    def test_io_with_deadline_kills_stuck_worker(self):
        t0 = time.monotonic()
        with self.assertRaises(TimeoutError):
            io_with_deadline(time.sleep, args=(20,), timeout_s=0.5, attempts=1)
        self.assertLess(time.monotonic() - t0, 8.0)

    def test_atomic_replace_directory_swaps_cleanly(self):
        with tempfile.TemporaryDirectory() as d:
            parent = Path(d)
            target = parent / "target"
            staging = parent / "staging"
            target.mkdir(); staging.mkdir()
            (target / "old.txt").write_text("old")
            (staging / "new.txt").write_text("new")
            info = atomic_replace_directory(staging, target)
            self.assertTrue((target / "new.txt").is_file())
            self.assertFalse((target / "old.txt").exists())
            self.assertIn(info["method"], ("renameat2-exchange", "rename-with-verified-backup"))


class FingerprintTests(unittest.TestCase):
    def test_extra_kotlin_file_detected_bidirectionally(self):
        with tempfile.TemporaryDirectory() as d:
            repo = Path(d) / "repo"
            ws = Path(d) / "ws"
            (repo / "app/src").mkdir(parents=True)
            (repo / "userscript/src").mkdir(parents=True)
            (repo / "app/src/A.kt").write_text("class A")
            (repo / "userscript/src/meta.js").write_text("// meta")
            (repo / "local.properties").write_text("sdk.dir=/tmp/sdk\n")
            manifest = collect_build_inputs(repo)
            self.assertIn("userscript/src/meta.js", manifest)
            self.assertNotIn("local.properties", manifest)
            import shutil
            shutil.copytree(repo, ws)
            (ws / "app/src/Injected.kt").write_text("class Injected")
            diff = diff_manifests(manifest, collect_build_inputs(ws))
            self.assertFalse(diff["equal"])
            self.assertIn("app/src/Injected.kt", diff["onlyInActual"])

    def test_lockfiles_included_and_lockfile_only_change_detected(self):
        with tempfile.TemporaryDirectory() as d:
            repo = Path(d) / "repo"
            ws = Path(d) / "ws"
            lock_rels = [
                "app/gradle.lockfile", "core/gradle.lockfile", "bridge/gradle.lockfile",
                "benchmark/runner/gradle.lockfile", "benchmark/inspector/gradle.lockfile",
                "userscript/package-lock.json", "userscript/node_modules/.package-lock.json",
            ]
            for rel in lock_rels:
                p = repo / rel
                p.parent.mkdir(parents=True, exist_ok=True)
                if rel.endswith(".lockfile"):
                    p.write_text("g:a:1.0=debugCompileClasspath\n", encoding="utf-8")
                else:
                    p.write_text('{"lockfileVersion":3,"packages":{}}\n', encoding="utf-8")
            import shutil
            shutil.copytree(repo, ws)
            m_repo = collect_build_inputs(repo)
            m_ws = collect_build_inputs(ws)
            for rel in lock_rels:
                self.assertIn(rel, m_repo)
            self.assertTrue(diff_manifests(m_repo, m_ws)["equal"])
            # Only lockfile content changes (no source/build.gradle edit) -> must fail equivalence.
            for changed_rel, payload in (
                ("core/gradle.lockfile", "g:a:2.0=debugCompileClasspath\n"),
                ("userscript/package-lock.json", '{"lockfileVersion":3,"packages":{"node_modules/a":{"version":"2.0.0"}}}\n'),
                ("userscript/node_modules/.package-lock.json", '{"lockfileVersion":3,"packages":{"node_modules/a":{"version":"2.0.0"}}}\n'),
            ):
                target = ws / changed_rel
                orig = target.read_bytes()
                target.write_text(payload, encoding="utf-8")
                diff = diff_manifests(m_repo, collect_build_inputs(ws))
                self.assertFalse(diff["equal"])
                self.assertIn(changed_rel, diff["hashMismatches"])
                target.write_bytes(orig)

    def test_npm_node_modules_lock_consistency_and_gavs_export_script(self):
        # #163: unit self-tests ONLY touch temporary directory fixtures (never the real repo's
        # gitignored userscript/node_modules), so a clean checkout without `npm ci` passes.
        import json
        with tempfile.TemporaryDirectory() as d:
            repo = Path(d)
            lock = {
                "lockfileVersion": 3,
                "packages": {
                    "": {"name": "x"},
                    "node_modules/a": {"version": "1.0.0", "integrity": "sha512-aaa"},
                    "node_modules/opt": {"version": "1.0.0", "optional": True},
                    "node_modules/linked": {"version": "1.0.0", "link": True},
                },
            }
            hidden = {
                "lockfileVersion": 3,
                "packages": {"node_modules/a": {"version": "1.0.0", "integrity": "sha512-aaa"}},
            }
            (repo / "userscript/node_modules/a").mkdir(parents=True)
            (repo / "userscript/package-lock.json").write_text(json.dumps(lock), encoding="utf-8")
            (repo / "userscript/node_modules/.package-lock.json").write_text(json.dumps(hidden), encoding="utf-8")
            (repo / "userscript/node_modules/a/package.json").write_text(json.dumps({"name": "a", "version": "1.0.0"}), encoding="utf-8")
            ok = check_node_modules_lock_consistency(repo)
            self.assertTrue(ok["checked"], ok)
            self.assertEqual(ok["packagesChecked"], 1)

            hidden["packages"]["node_modules/a"]["version"] = "1.0.1"
            (repo / "userscript/node_modules/.package-lock.json").write_text(json.dumps(hidden), encoding="utf-8")
            bad = check_node_modules_lock_consistency(repo)
            self.assertFalse(bad["checked"])
            self.assertEqual(bad["mismatches"][0]["reason"], "version-mismatch")

            # #151: locks stay consistent with each other but package dir missing or version differs -> must FAIL.
            hidden["packages"]["node_modules/a"]["version"] = "1.0.0"
            (repo / "userscript/node_modules/.package-lock.json").write_text(json.dumps(hidden), encoding="utf-8")
            pkg_json = repo / "userscript/node_modules/a/package.json"
            saved_pkg = pkg_json.read_bytes()
            pkg_json.unlink()
            missing_pkg = check_node_modules_lock_consistency(repo)
            self.assertFalse(missing_pkg["checked"])
            self.assertIn("package-json-missing", [m["reason"] for m in missing_pkg["mismatches"]])

            pkg_json.write_text(json.dumps({"name": "a", "version": "9.9.9"}), encoding="utf-8")
            wrong_ver = check_node_modules_lock_consistency(repo)
            self.assertFalse(wrong_ver["checked"])
            self.assertIn("installed-package-version-mismatch", [m["reason"] for m in wrong_ver["mismatches"]])
            pkg_json.write_bytes(saved_pkg)
            self.assertTrue(check_node_modules_lock_consistency(repo)["checked"])

            # Missing hidden lock or node_modules raises FileNotFoundError (never silently passes).
            (repo / "userscript/node_modules/.package-lock.json").unlink()
            with self.assertRaises(FileNotFoundError):
                check_node_modules_lock_consistency(repo)

        # #150: offline test of Python fail-closed wrapper using a stub gradle binary (no real Gradle run).
        from export_runtime_gavs import export_runtime_gavs
        with tempfile.TemporaryDirectory() as td:
            tdp = Path(td)
            out_file = tdp / "runtime-gavs.json"
            sentinel = b'["KEEP:ME:1.0"]\n'
            out_file.write_bytes(sentinel)

            stub = tdp / "fake_gradle.py"
            stub.write_text(
                "#!/usr/bin/env python3\n"
                "import json, sys\n"
                "raw = next(a.split('=', 1)[1] for a in sys.argv if a.startswith('-PexportGavsOut='))\n"
                "open(raw, 'w').write(json.dumps(['g:a:1.0']))\n"
                "sys.exit(1)\n",
                encoding="utf-8",
            )
            stub.chmod(0o755)
            with self.assertRaises(RuntimeError):
                export_runtime_gavs(Path(td), out_file, gradle_bin=str(stub))
            self.assertEqual(out_file.read_bytes(), sentinel, "#150 failed Gradle export must never write/overwrite out file")

            stub.write_text(
                "#!/usr/bin/env python3\n"
                "import json, sys\n"
                "raw = next(a.split('=', 1)[1] for a in sys.argv if a.startswith('-PexportGavsOut='))\n"
                "open(raw, 'w').write(json.dumps(['g:a:1.0', 'g:b:2.0']))\n"
                "sys.exit(0)\n",
                encoding="utf-8",
            )
            info = export_runtime_gavs(Path(td), out_file, gradle_bin=str(stub))
            self.assertEqual(json.loads(out_file.read_text(encoding="utf-8")), ["g:a:1.0", "g:b:2.0"])
            self.assertEqual(info["count"], 2)

        script_text = (Path(__file__).resolve().parent / "export_runtime_gavs.py").read_text(encoding="utf-8")
        self.assertIn("UnresolvedDependencyResult", script_text)
        self.assertIn("GradleException", script_text)

        repo_root = Path(__file__).resolve().parents[2]
        script = repo_root / "verifier/tool/export_runtime_gavs.py"
        self.assertTrue(script.is_file())
        readme = (repo_root / "verifier/README.md").read_text(encoding="utf-8")
        self.assertIn("python3 verifier/tool/export_runtime_gavs.py", readme)

    @unittest.skipIf(os.environ.get("PDFB_NESTED_TOOL_SELFTEST") == "1", "nested clean-checkout self-test subprocess")
    def test_163_clean_checkout_without_node_modules_and_explicit_install_gate(self):
        import json
        import shutil
        import subprocess
        from verify_node_modules_install import run_explicit_install_check

        tool_dir = Path(__file__).resolve().parent
        with tempfile.TemporaryDirectory() as d:
            clean_repo = Path(d) / "clean-repo"
            clean_tools = clean_repo / "verifier/tool"
            clean_tools.mkdir(parents=True)
            for py in tool_dir.glob("*.py"):
                shutil.copy2(py, clean_tools / py.name)
            # verifier/README.md is git-tracked (present in every clean checkout); node_modules is not.
            shutil.copy2(tool_dir.parent / "README.md", clean_repo / "verifier/README.md")
            (clean_repo / "userscript").mkdir()
            pkg_lock = {"lockfileVersion": 3, "packages": {"": {"name": "x"}, "node_modules/a": {"version": "1.0.0", "integrity": "sha512-aaa"}}}
            (clean_repo / "userscript/package-lock.json").write_text(json.dumps(pkg_lock), encoding="utf-8")
            self.assertFalse((clean_repo / "userscript/node_modules").exists())

            # 1. Full test_tool.py run in a clean checkout without node_modules must pass.
            env = dict(os.environ, PDFB_NESTED_TOOL_SELFTEST="1")
            r = subprocess.run(
                [sys.executable, "-m", "unittest", "test_tool.py", "-v"],
                cwd=clean_tools, env=env, capture_output=True, text=True, timeout=120,
            )
            self.assertEqual(r.returncode, 0, f"test_tool.py failed in clean checkout:\n{r.stderr[-2000:]}")
            self.assertIn("Ran ", r.stderr)
            self.assertIn("OK", r.stderr)

            # 2. Explicit real-install-tree runner must hard-fail (non-zero, RuntimeError) without npm ci.
            with self.assertRaises(RuntimeError) as cm:
                run_explicit_install_check(clean_repo)
            self.assertIn("npm ci", str(cm.exception))
            r_gate = subprocess.run(
                [sys.executable, str(clean_tools / "verify_node_modules_install.py"), "--repo", str(clean_repo)],
                capture_output=True, text=True, timeout=30,
            )
            self.assertNotEqual(r_gate.returncode, 0, "explicit install gate must not exit 0 without node_modules")
            self.assertIn("npm ci", r_gate.stderr)

            # 3. With a simulated npm ci install tree it passes; version drift fails hard again.
            nm_a = clean_repo / "userscript/node_modules/a"
            nm_a.mkdir(parents=True)
            (clean_repo / "userscript/node_modules/.package-lock.json").write_text(
                json.dumps({"lockfileVersion": 3, "packages": {"node_modules/a": {"version": "1.0.0", "integrity": "sha512-aaa"}}}),
                encoding="utf-8",
            )
            (nm_a / "package.json").write_text(json.dumps({"name": "a", "version": "1.0.0"}), encoding="utf-8")
            ok = run_explicit_install_check(clean_repo)
            self.assertTrue(ok["checked"])
            self.assertEqual(ok["packagesChecked"], 1)
            r_ok = subprocess.run(
                [sys.executable, str(clean_tools / "verify_node_modules_install.py"), "--repo", str(clean_repo)],
                capture_output=True, text=True, timeout=30,
            )
            self.assertEqual(r_ok.returncode, 0, r_ok.stderr)
            self.assertIn('"status": "PASSED"', r_ok.stdout)

            (nm_a / "package.json").write_text(json.dumps({"name": "a", "version": "9.9.9"}), encoding="utf-8")
            with self.assertRaises(RuntimeError):
                run_explicit_install_check(clean_repo)
            r_bad = subprocess.run(
                [sys.executable, str(clean_tools / "verify_node_modules_install.py"), "--repo", str(clean_repo)],
                capture_output=True, text=True, timeout=30,
            )
            self.assertNotEqual(r_bad.returncode, 0)

    def test_symlink_inside_source_root_rejected(self):
        with tempfile.TemporaryDirectory() as d:
            repo = Path(d)
            (repo / "app/src").mkdir(parents=True)
            (repo / "outside.kt").write_text("class Outside")
            (repo / "app/src/Link.kt").symlink_to(repo / "outside.kt")
            with self.assertRaises(ValueError):
                collect_build_inputs(repo)


class MetaAndXmlTests(unittest.TestCase):
    def test_script_grant_check_is_strict_membership(self):
        base = (
            "// ==UserScript==\n// @version      0.3.4\n"
            "// @grant        GM.xmlHttpRequest\n// @connect      *\n// @noframes\n// ==/UserScript==\n"
        )
        profile = {
            "version": "0.3.4", "requiredGrants": ["GM_xmlhttpRequest"],
            "forbiddenGrants": ["GM_notification"], "requiredConnects": ["*"], "requireNoFrames": True,
        }
        errs = check_script_meta(base, profile)
        self.assertTrue(any("GM_xmlhttpRequest" in e for e in errs))

        good = base.replace("// @grant        GM.xmlHttpRequest", "// @grant        GM.xmlHttpRequest\n// @grant        GM_xmlhttpRequest")
        self.assertEqual(check_script_meta(good, profile), [])

        with_notif = good.replace("// ==/UserScript==", "// @grant GM_notification\n// ==/UserScript==")
        self.assertTrue(check_script_meta(with_notif, profile))

        bad_header = good.replace("// ==UserScript==\n", "")
        self.assertTrue(check_script_meta(bad_header, profile))

        no_noframes = good.replace("// @noframes\n", "")
        self.assertTrue(check_script_meta(no_noframes, profile))

    def _write_suite(self, path: Path, cases_xml: str, tests: int, skipped: int = 0, failures: int = 0):
        path.write_text(
            f'<testsuite name="s" tests="{tests}" failures="{failures}" errors="0" skipped="{skipped}">{cases_xml}</testsuite>'
        )

    def test_junit_skip_allowlist_and_required_cases_and_manifest_hashes(self):
        import hashlib
        with tempfile.TemporaryDirectory() as d:
            ws = Path(d)
            p1 = ws / "TEST-a.xml"
            self._write_suite(
                p1,
                '<testcase classname="Spike" name="testIgnored"/>'.replace("/>", '><skipped/></testcase>') +
                '<testcase classname="Normal" name="ok"/>',
                tests=2, skipped=1,
            )
            sha = hashlib.sha256(p1.read_bytes()).hexdigest()
            manifest = {p1.relative_to(ws).as_posix(): sha}
            common = dict(
                module_xmls={"core": [p1], "bridge": [], "app": []},
                expected_modules={"core": {"tests": 2, "failures": 0, "errors": 0, "skipped": 1}},
                required_cases=["Normal#ok"],
                expected_xml_hashes=manifest, ws_root=ws,
            )
            # Filter module list to only modules with entries present in expected_modules
            self.assertEqual(check_junit_results({"core": [p1]}, common["expected_modules"],
                                                 {"Spike#testIgnored"}, ["Normal#ok"], manifest, ws), [])
            # Non-allowlisted skip fails
            self.assertTrue(check_junit_results({"core": [p1]}, common["expected_modules"],
                                                set(), ["Normal#ok"], manifest, ws))
            # Required test skipped fails
            self.assertTrue(check_junit_results({"core": [p1]}, common["expected_modules"],
                                                {"Spike#testIgnored"}, ["Spike#testIgnored"], manifest, ws))
            # Missing required test fails
            self.assertTrue(check_junit_results({"core": [p1]}, common["expected_modules"],
                                                {"Spike#testIgnored"}, ["Absent#case"], manifest, ws))
            # Extra XML file not in build manifest fails (stale test-results dir)
            extra = ws / "TEST-stale.xml"
            self._write_suite(extra, '<testcase classname="Old" name="pass"/>', tests=1)
            self.assertTrue(check_junit_results({"core": [p1, extra]}, common["expected_modules"],
                                                {"Spike#testIgnored"}, ["Normal#ok"], manifest, ws))
            # Modified XML hash fails
            atomic_write_text(p1, p1.read_text() + "\n")
            self.assertTrue(check_junit_results({"core": [p1]}, common["expected_modules"],
                                                {"Spike#testIgnored"}, ["Normal#ok"], manifest, ws))

    def test_parse_tap_summary(self):
        text = "1..3\nok 1 - a\nok 2 - b\nok 3 - c\n# tests 3\n# suites 0\n# pass 3\n# fail 0\n# skipped 0\n"
        self.assertEqual(parse_tap_summary(text), {"tests": 3, "pass": 3, "fail": 0, "skipped": 0})

    def test_collect_xml_manifest_counts(self):
        with tempfile.TemporaryDirectory() as d:
            ws = Path(d)
            f = ws / "core/build/test-results/testDebugUnitTest/TEST-c.xml"
            f.parent.mkdir(parents=True)
            self._write_suite(f, '<testcase classname="A" name="x"/>', tests=1)
            manifest, summary = collect_xml_manifest(ws)
            self.assertEqual(len(manifest), 1)
            self.assertEqual(summary["core"]["tests"], 1)
            self.assertEqual(summary["core"]["failures"], 0)


class RemoteSyncTests(unittest.TestCase):
    def _fixtures(self):
        expected = {
            "mainRepo": {
                "targetCommit": "c1",
                "files": {"README.md": {"gitBlob": "b1", "size": 10}},
                "invariants": {"verifier/runs/117-v016-portal-contract.json": {"gitBlob": "b117", "size": 158687}},
                "forbiddenPaths": ["local.properties", "scratch/"],
            },
            "protectedRefs": {"dependabot": "dep123"},
            "publicRepo": {
                "scriptCommit": "pc1", "readmeCommit": "pr1", "scriptPath": "Blitzkrieg-Extractor.user.js",
                "gitBlob": "gb1",
            },
        }
        actual = {
            "mainRepo": {
                "branchHead": "c1",
                "files": {
                    "README.md": {"sha": "b1", "size": 10, "commit": "c1"},
                    "verifier/runs/117-v016-portal-contract.json": {"sha": "b117", "size": 158687, "commit": "c1"},
                },
                "rootTreePaths": ["README.md", "verifier"],
            },
            "refs": {"dependabot": "dep123"},
            "publicRepo": {
                "branchHead": "pr1",
                "files": {"Blitzkrieg-Extractor.user.js": {"commit": "pc1", "sha": "gb1"}},
                "readmeText": "install @pc1 script",
            },
        }
        return expected, actual

    def test_full_sync_match_passes(self):
        e, a = self._fixtures()
        self.assertTrue(check_remote_sync(e, a)["ok"])

    def test_mixed_commit_and_public_and_ref_and_forbidden_failures_detected(self):
        e, a = self._fixtures()
        a["mainRepo"]["files"]["README.md"]["commit"] = "c0"
        self.assertFalse(check_remote_sync(e, a)["ok"])

        e, a = self._fixtures()
        a["publicRepo"]["readmeText"] = "old link @oldcommit"
        self.assertFalse(check_remote_sync(e, a)["ok"])

        e, a = self._fixtures()
        a["refs"]["dependabot"] = "changed"
        self.assertFalse(check_remote_sync(e, a)["ok"])

        e, a = self._fixtures()
        a["mainRepo"]["rootTreePaths"].append("evil.apk")
        self.assertFalse(check_remote_sync(e, a)["ok"])

    def test_117_invariant_change_rejected(self):
        e, a = self._fixtures()
        a["mainRepo"]["files"]["verifier/runs/117-v016-portal-contract.json"]["sha"] = "bad"
        self.assertFalse(check_remote_sync(e, a)["ok"])


if __name__ == "__main__":
    unittest.main()
