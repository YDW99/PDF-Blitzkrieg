"""Offline unit tests for cve_scan.py (#53/#54/#55) and security_audit.py (#56/#57/#58).

Stdlib only; never accesses external networks (OSV pre-check failures are asserted to
return well under the OSV retry budget). Only touches temporary directories.
"""
from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

TOOL_DIR = Path(__file__).resolve().parent
REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(TOOL_DIR))

import cve_scan  # noqa: E402
import security_audit  # noqa: E402

CVE_SCAN_PATH = TOOL_DIR / "cve_scan.py"

SAFE_NSC_XML = (
    '<network-security-config><base-config cleartextTrafficPermitted="false" />'
    '<domain-config cleartextTrafficPermitted="true"><domain includeSubdomains="false">127.0.0.1</domain></domain-config>'
    "</network-security-config>"
)
OTHER_DOMAIN_NSC_XML = (
    '<network-security-config><base-config cleartextTrafficPermitted="false" />'
    '<domain-config cleartextTrafficPermitted="true"><domain includeSubdomains="false">evil.example.com</domain></domain-config>'
    "</network-security-config>"
)
BASE_CLEARTEXT_NSC_XML = '<network-security-config><base-config cleartextTrafficPermitted="true" /></network-security-config>'


class CveScanPreconditionTests(unittest.TestCase):
    def _run_and_read_report(self, argv: list[str], out_path: Path, extra_args: list[str] | None = None):
        env = dict(os.environ)
        for k in ("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY", "all_proxy"):
            env.pop(k, None)
        env["NO_PROXY"] = "*"
        env["no_proxy"] = "*"
        t0 = time.monotonic()
        proc = subprocess.run(
            [sys.executable, str(CVE_SCAN_PATH), "--out", str(out_path), *(extra_args or []), *argv],
            cwd=str(TOOL_DIR),
            env=env,
            capture_output=True,
            text=True,
            timeout=20,
        )
        elapsed = time.monotonic() - t0
        self.assertTrue(out_path.is_file(), f"error report must be written to {out_path}: stderr={proc.stderr[-500:]}")
        report = json.loads(out_path.read_text(encoding="utf-8"))
        self.assertLess(elapsed, 10.0, "precondition failure must exit before any OSV network retry")
        return proc, report

    def _assert_nonclean_failed(self, proc, report, expected_code: str | None = None):
        self.assertNotEqual(proc.returncode, 0, f"expected non-zero exit: {proc.stdout}")
        self.assertEqual(report.get("status"), "FAILED")
        self.assertIs(report.get("cleanAllScopes"), False)
        self.assertIs(report.get("cleanRuntime"), False)
        self.assertIs(report.get("cleanExecutableScopes"), False)
        if expected_code is not None:
            self.assertEqual(report.get("errorCode"), expected_code)
        self.assertTrue(report.get("error") or report.get("message"))

    def test_53_nonexistent_repo_with_and_without_fail_flag(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            missing_repo = root / "does-not-exist"
            for fail_flag in (False, True):
                with self.subTest(fail_on_executable_vuln=fail_flag):
                    out = root / "out" / f"rep-{fail_flag}.json"
                    inv = root / "out" / f"inv-{fail_flag}.json"
                    args = ["--repo", str(missing_repo)]
                    if fail_flag:
                        args.append("--fail-on-executable-vuln")
                    args += ["--inventory-out", str(inv)]
                    proc, report = self._run_and_read_report(args, out)
                    self._assert_nonclean_failed(proc, report, "NO_INPUT")
                    self.assertFalse(inv.exists(), "failed precondition must not write a clean inventory")

    def test_53_nonexistent_repo_path_is_file(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            file_repo = root / "not-a-dir"
            file_repo.write_text("x")
            out = root / "out.json"
            proc, report = self._run_and_read_report(["--repo", str(file_repo), "--fail-on-executable-vuln"], out)
            self._assert_nonclean_failed(proc, report, "NO_INPUT")

    def test_53_empty_dir_and_empty_lockfiles_no_dependencies(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            empty_dir = root / "empty"
            empty_dir.mkdir()

            lock_dir = root / "empty-locks"
            (lock_dir / "core").mkdir(parents=True)
            (lock_dir / "core/gradle.lockfile").write_text("# comment only\n\n   \n", encoding="utf-8")
            (lock_dir / "package-lock.json").write_text(json.dumps({
                "name": "root", "lockfileVersion": 3,
                "packages": {"": {"name": "root", "version": "1.0.0"}, "node_modules/": {"version": "1.0.0", "link": True}},
            }), encoding="utf-8")

            for label, repo_dir in (("empty-dir", empty_dir), ("empty-locks", lock_dir)):
                for fail_flag in (False, True):
                    with self.subTest(case=label, fail_on_executable_vuln=fail_flag):
                        out = root / f"out-{label}-{fail_flag}.json"
                        args = ["--repo", str(repo_dir)]
                        if fail_flag:
                            args.append("--fail-on-executable-vuln")
                        proc, report = self._run_and_read_report(args, out)
                        self._assert_nonclean_failed(proc, report, "NO_INPUT")

    def test_55_runtime_gavs_missing_unreadable_or_invalid_json(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            repo = root / "repo"
            (repo / "core").mkdir(parents=True)
            (repo / "core/gradle.lockfile").write_text("androidx.core:core:1.13.1=debugRuntimeClasspath,releaseRuntimeClasspath\n", encoding="utf-8")

            bad_json = root / "bad.json"
            bad_json.write_text("{not valid json", encoding="utf-8")
            not_list = root / "not-list.json"
            not_list.write_text('{"group": "g"}', encoding="utf-8")
            bad_items = root / "bad-items.json"
            bad_items.write_text(json.dumps([123]), encoding="utf-8")
            bad_obj = root / "bad-obj.json"
            bad_obj.write_text(json.dumps([{"group": "g", "name": "a"}]), encoding="utf-8")
            bad_str = root / "bad-str.json"
            bad_str.write_text(json.dumps(["not-a-gav"]), encoding="utf-8")
            non_str_ver = root / "non-str-ver.json"
            non_str_ver.write_text(json.dumps([{"group": "g", "name": "a", "version": 1}]), encoding="utf-8")

            paths = [root / "missing-gavs.json", bad_json, not_list, bad_items, bad_obj, bad_str, non_str_ver]
            for idx, rg in enumerate(paths):
                for fail_flag in (False, True):
                    with self.subTest(path=rg.name, fail_on_executable_vuln=fail_flag):
                        out = root / f"out-rg-{idx}-{fail_flag}.json"
                        args = ["--repo", str(repo), "--runtime-gavs", str(rg)]
                        if fail_flag:
                            args.append("--fail-on-executable-vuln")
                        proc, report = self._run_and_read_report(args, out)
                        self._assert_nonclean_failed(proc, report, "RUNTIME_GAVS_INVALID")

    def test_55_missing_runtime_gavs_with_gradle_deps_fails_closed(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            repo = root / "repo"
            (repo / "core").mkdir(parents=True)
            (repo / "core/gradle.lockfile").write_text("androidx.core:core:1.13.1=debugRuntimeClasspath\n", encoding="utf-8")
            for fail_flag in (False, True):
                with self.subTest(fail_on_executable_vuln=fail_flag):
                    out = root / f"out-nogavs-{fail_flag}.json"
                    args = ["--repo", str(repo)]
                    if fail_flag:
                        args.append("--fail-on-executable-vuln")
                    proc, report = self._run_and_read_report(args, out)
                    self._assert_nonclean_failed(proc, report, "RUNTIME_SCOPE_UNKNOWN")
                    self.assertIn("runtimeScopeUnknown", json.dumps(report))


class CveScanPureScopeTests(unittest.TestCase):
    def test_54_npm_dev_dependencies_classified_executable_build_or_test(self):
        self.assertEqual(cve_scan.classify_dependency_scope({"ecosystem": "npm", "name": "esbuild", "version": "0.25.0", "dev": True}), "build-or-test")
        self.assertEqual(cve_scan.classify_dependency_scope({"ecosystem": "npm", "name": "typescript", "version": "5.8.0", "dev": True}), "build-or-test")
        self.assertEqual(cve_scan.classify_dependency_scope({"ecosystem": "npm", "name": "puppeteer-core", "version": "26.3.0", "dev": True}), "build-or-test")
        self.assertEqual(cve_scan.classify_dependency_scope({"ecosystem": "npm", "name": "parse5", "version": "8.1.1", "dev": False}), "runtime")
        self.assertIn("build-or-test", cve_scan.EXECUTABLE_SCOPES)
        self.assertIn("runtime", cve_scan.EXECUTABLE_SCOPES)

        raw = [
            {"ecosystem": "npm", "name": "esbuild", "version": "0.25.0", "dev": True, "sourceLock": "userscript/package-lock.json"},
            {"ecosystem": "npm", "name": "typescript", "version": "5.8.0", "dev": True, "sourceLock": "userscript/package-lock.json"},
            {"ecosystem": "npm", "name": "typescript", "version": "5.8.0", "dev": False, "sourceLock": "benchmark/package-lock.json"},
        ]
        merged = {p["name"]: p for p in cve_scan.merge_and_classify_dependencies(raw, set())}
        self.assertEqual(merged["esbuild"]["scope"], "build-or-test")
        self.assertIs(merged["esbuild"]["npmDev"], True)
        # Mixed dev=true in one lock and dev=false (runtime) in another stays runtime (fail-closed).
        self.assertEqual(merged["typescript"]["scope"], "runtime")
        self.assertIs(merged["typescript"]["npmDev"], False)

    def test_55_pure_classification_runtime_and_build_scopes(self):
        rg = cve_scan.parse_runtime_gavs_text(json.dumps([
            {"group": "androidx.core", "name": "core", "version": "1.13.1"},
            "org.json:json@20260719",
            "com.google.guava:guava:33.7.2-jre",
        ]))
        self.assertEqual(rg, {
            "androidx.core:core@1.13.1", "org.json:json@20260719", "com.google.guava:guava@33.7.2-jre",
        })
        self.assertEqual(
            cve_scan.classify_dependency_scope(
                {"ecosystem": "Maven", "name": "androidx.core:core", "version": "1.13.1", "cfgs": ["debugRuntimeClasspath"]}, rg
            ),
            "runtime",
        )
        self.assertEqual(
            cve_scan.classify_dependency_scope(
                {"ecosystem": "Maven", "name": "junit:junit", "version": "4.13.2", "cfgs": ["testDebugUnitTestCompileClasspath"]}, rg
            ),
            "build-or-test",
        )
        self.assertEqual(
            cve_scan.classify_dependency_scope(
                {"ecosystem": "Maven", "name": "org.jetbrains.kotlin:kotlin-stdlib", "version": "2.0.0",
                 "cfgs": ["_internal-unified-test-platform", "testImplementationDependenciesMetadata"]},
                rg,
            ),
            "metadata-or-internal-tooling",
        )
        # If a GAV is both in runtime and _internal configs, runtime classification wins.
        self.assertEqual(
            cve_scan.classify_dependency_scope(
                {"ecosystem": "Maven", "name": "org.json:json", "version": "20260719", "cfgs": ["_internal-a"]}, rg
            ),
            "runtime",
        )

    def test_55_parse_runtime_gavs_rejects_invalid_shapes(self):
        for bad in ("{}", '"str"', "null", "123", '[null]', '[{"group":"g","name":"a","version":1}]', '["g::v"]', '[""]'):
            with self.subTest(bad=bad):
                with self.assertRaises((ValueError, json.JSONDecodeError)):
                    cve_scan.parse_runtime_gavs_text(bad)


class SecurityAuditNetworkConfigTests(unittest.TestCase):
    def _make_app(self, root: Path, nsc_attr: str | None, xml_files: dict[str, str]) -> Path:
        app = root / "app"
        (app / "src/main/res/xml").mkdir(parents=True, exist_ok=True)
        attr = f'android:networkSecurityConfig="{nsc_attr}"' if nsc_attr is not None else ""
        (app / "src/main/AndroidManifest.xml").write_text(
            f'<manifest xmlns:android="http://schemas.android.com/apk/res/android"><application {attr} /></manifest>',
            encoding="utf-8",
        )
        for name, content in xml_files.items():
            (app / "src/main/res/xml" / f"{name}.xml").write_text(content, encoding="utf-8")
        return app

    def test_56_referenced_other_xml_allows_cleartext_fails_even_when_default_xml_safe(self):
        with tempfile.TemporaryDirectory() as d:
            app = self._make_app(
                Path(d), "@xml/other_policy",
                {"network_security": SAFE_NSC_XML, "other_policy": OTHER_DOMAIN_NSC_XML},
            )
            res = security_audit.evaluate_network_security(app)
            self.assertEqual(res["configRef"], "@xml/other_policy")
            self.assertTrue(res["configPath"].name == "other_policy.xml")
            self.assertFalse(res["checks"]["cleartext_only_loopback"])
            self.assertTrue(res["checks"]["base_cleartext_blocked"])
            self.assertFalse(res["ok"])
            a02_pred = res["checks"]["base_cleartext_blocked"] and res["checks"]["cleartext_only_loopback"]
            self.assertFalse(a02_pred)

        with tempfile.TemporaryDirectory() as d:
            app = self._make_app(
                Path(d), "@xml/other_policy",
                {"network_security": SAFE_NSC_XML, "other_policy": BASE_CLEARTEXT_NSC_XML},
            )
            res = security_audit.evaluate_network_security(app)
            self.assertFalse(res["checks"]["base_cleartext_blocked"])
            self.assertFalse(res["ok"])

    def test_56_referenced_safe_xml_passes_even_when_default_network_security_xml_insecure(self):
        with tempfile.TemporaryDirectory() as d:
            app = self._make_app(
                Path(d), "@xml/other_policy",
                {"network_security": OTHER_DOMAIN_NSC_XML, "other_policy": SAFE_NSC_XML},
            )
            res = security_audit.evaluate_network_security(app)
            self.assertTrue(res["ok"])
            self.assertEqual(res["checks"], {"base_cleartext_blocked": True, "cleartext_only_loopback": True})

    def test_56_missing_malformed_traversal_or_missing_target_fail_without_exception(self):
        cases = [
            (None, {}),
            ("network_security", {"network_security": SAFE_NSC_XML}),
            ("@xml/nonexistent", {"network_security": SAFE_NSC_XML}),
            ("@xml/../outside", {}),
            ("@xml/..", {}),
            ("@xml/a..b", {}),
            ("@xml/sub/policy", {}),
            ("@xml/broken", {"broken": "<network-security-config><unclosed>"}),
        ]
        for nsc_attr, xml_files in cases:
            with self.subTest(nsc_attr=nsc_attr):
                with tempfile.TemporaryDirectory() as d:
                    app = self._make_app(Path(d), nsc_attr, xml_files)
                    res = security_audit.evaluate_network_security(app)
                    self.assertFalse(res["ok"])
                    self.assertFalse(any(res["checks"].values()))

        with tempfile.TemporaryDirectory() as d:
            missing_manifest_dir = Path(d) / "no-manifest-app"
            self.assertFalse(security_audit.evaluate_network_security(missing_manifest_dir)["ok"])

    def test_56_nested_domain_config_inherits_effective_cleartext_policy(self):
        nested_true = (
            '<network-security-config><base-config cleartextTrafficPermitted="false" />'
            '<domain-config cleartextTrafficPermitted="true"><domain includeSubdomains="false">127.0.0.1</domain>'
            '<domain-config><domain includeSubdomains="false">insecure.example.com</domain></domain-config>'
            '</domain-config></network-security-config>'
        )
        with tempfile.TemporaryDirectory() as d:
            app = self._make_app(Path(d), "@xml/network_security", {"network_security": nested_true})
            res = security_audit.evaluate_network_security(app)
            self.assertFalse(res["checks"]["cleartext_only_loopback"], "nested domain-config inherits parent cleartextTrafficPermitted=true")
            self.assertFalse(res["ok"])

        nested_false = (
            '<network-security-config><base-config cleartextTrafficPermitted="false" />'
            '<domain-config cleartextTrafficPermitted="true"><domain includeSubdomains="false">127.0.0.1</domain>'
            '<domain-config cleartextTrafficPermitted="false"><domain includeSubdomains="false">secure.example.com</domain></domain-config>'
            '</domain-config></network-security-config>'
        )
        with tempfile.TemporaryDirectory() as d:
            app = self._make_app(Path(d), "@xml/network_security", {"network_security": nested_false})
            res = security_audit.evaluate_network_security(app)
            self.assertTrue(res["checks"]["cleartext_only_loopback"], "nested explicit false is not cleartext-allowed")
            self.assertTrue(res["ok"])

    def test_56_real_repo_default_app_passes(self):
        self.assertTrue(security_audit.evaluate_network_security()["ok"])


class SecurityAuditThreatModelAndSbomTests(unittest.TestCase):
    def test_57_threat_model_and_safe_modes_truth_table(self):
        check = security_audit.check_threat_model_and_safe_modes
        self.assertFalse(check("威胁 风险 攻击面（无安全模式标记）"))
        self.assertFalse(check("W17 威胁"))
        self.assertFalse(check("W17 威胁 TRUSTED_SURFACE_UNAVAILABLE"))
        self.assertFalse(check("威胁 MODE_PROMPT_REQUIRED"))
        self.assertFalse(check("TRUSTED_SURFACE_UNAVAILABLE MODE_PROMPT_REQUIRED"))
        self.assertTrue(check("W17 TRUSTED_SURFACE_UNAVAILABLE MODE_PROMPT_REQUIRED"))
        self.assertTrue(check("威胁 W17 TRUSTED_SURFACE_UNAVAILABLE MODE_PROMPT_REQUIRED"))

    def test_57_real_spec_satisfies_strict_predicate(self):
        spec = security_audit.read(REPO_ROOT / "SPEC.md")
        self.assertTrue(security_audit.check_threat_model_and_safe_modes(spec))

    def test_58_sbom_rejects_empty_non_json_missing_and_empty_deps(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "dependency-inventory.json"
            for content in ("{}", "not-json{{", "", "[]", '{"dependencies": [], "inventorySha256": "' + "0" * 64 + '"}'):
                with self.subTest(content=content[:30]):
                    p.write_text(content, encoding="utf-8")
                    self.assertFalse(security_audit.check_sbom_inventory(p))
            self.assertFalse(security_audit.check_sbom_inventory(Path(d) / "absent.json"))

    def test_58_sbom_valid_file_and_hash_tampering(self):
        raw = [
            {"ecosystem": "Maven", "name": "androidx.core:core", "version": "1.13.1", "cfgs": ["debugRuntimeClasspath"],
             "sourceLock": "core/gradle.lockfile"},
            {"ecosystem": "npm", "name": "esbuild", "version": "0.25.0", "dev": True,
             "sourceLock": "userscript/package-lock.json"},
        ]
        unique = cve_scan.merge_and_classify_dependencies(raw, {"androidx.core:core@1.13.1"})
        deps = [{k: p[k] for k in ("ecosystem", "name", "version", "scope", "sourceLocks")} for p in unique]
        good_hash = cve_scan.inventory_sha256_hex(deps)
        self.assertEqual(good_hash, security_audit.compute_inventory_sha256(deps))

        lock_hashes = {"core/gradle.lockfile": hashlib.sha256(b"locked").hexdigest()}
        npm_hashes = {"userscript/package-lock.json": hashlib.sha256(b'{"lockfileVersion":3}').hexdigest()}
        inv = {
            "generatedAt": "2026-12-29T00:00:00+00:00",
            "npmLockIntegrityChecked": True,
            "gradleLockFiles": ["core/gradle.lockfile"],
            "npmLockFiles": ["userscript/package-lock.json"],
            "lockFileSha256": lock_hashes,
            "npmLockFileSha256": npm_hashes,
            "runtimeGavsSha256": hashlib.sha256(b'["g:a@1"]').hexdigest(),
            "dependencies": deps,
            "inventorySha256": good_hash,
        }
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "dependency-inventory.json"
            p.write_text(json.dumps(inv, ensure_ascii=False, indent=2), encoding="utf-8")
            self.assertTrue(security_audit.check_sbom_inventory(p))
            self.assertTrue(security_audit.check_sbom_inventory(p, lock_file_hashes=lock_hashes, npm_lock_file_hashes=npm_hashes))
            rg_sha = inv["runtimeGavsSha256"]
            self.assertTrue(security_audit.check_sbom_inventory(p, lock_file_hashes=lock_hashes, npm_lock_file_hashes=npm_hashes, runtime_gavs_sha256=rg_sha))
            self.assertFalse(security_audit.check_sbom_inventory(p, runtime_gavs_sha256="h" * 64))
            self.assertFalse(security_audit.check_sbom_inventory(p, runtime_gavs_sha256="not-hex"))
            legacy_rg = json.loads(json.dumps(inv))
            legacy_rg.pop("runtimeGavsSha256")
            p.write_text(json.dumps(legacy_rg, indent=2), encoding="utf-8")
            self.assertFalse(security_audit.check_sbom_inventory(p, runtime_gavs_sha256=rg_sha))
            p.write_text(json.dumps(inv, ensure_ascii=False, indent=2), encoding="utf-8")

            # #88: names match but recorded generation-time lock hashes differ from scan/current hashes -> must fail.
            other_inv = json.loads(json.dumps(inv))
            other_inv["lockFileSha256"] = {"core/gradle.lockfile": hashlib.sha256(b"different-lock-bytes").hexdigest()}
            p.write_text(json.dumps(other_inv, indent=2), encoding="utf-8")
            self.assertFalse(security_audit.check_sbom_inventory(p, lock_file_hashes=lock_hashes))
            other_npm_inv = json.loads(json.dumps(inv))
            other_npm_inv["npmLockFileSha256"] = {"userscript/package-lock.json": hashlib.sha256(b"other-npm").hexdigest()}
            p.write_text(json.dumps(other_npm_inv, indent=2), encoding="utf-8")
            self.assertFalse(security_audit.check_sbom_inventory(p, npm_lock_file_hashes=npm_hashes))

            # #88: legacy inventory missing recorded lock hashes fails closed when hash map is supplied.
            legacy_inv = {k: v for k, v in inv.items() if k not in ("lockFileSha256", "npmLockFileSha256", "npmLockFiles", "runtimeGavsSha256")}
            p.write_text(json.dumps(legacy_inv, indent=2), encoding="utf-8")
            self.assertFalse(security_audit.check_sbom_inventory(p, lock_file_hashes=lock_hashes))
            self.assertFalse(security_audit.check_sbom_inventory(p, npm_lock_file_hashes=npm_hashes))
            self.assertTrue(security_audit.check_sbom_inventory(p))

            # Tamper dependencies content while keeping the old inventorySha256.
            bad = json.loads(json.dumps(inv))
            bad["dependencies"][0]["version"] = "0.0.0-tampered"
            p.write_text(json.dumps(bad, indent=2), encoding="utf-8")
            self.assertFalse(security_audit.check_sbom_inventory(p))

            # Hash over raw file bytes (wrong algorithm) must also fail.
            file_sha_inv = json.loads(json.dumps(inv))
            file_sha_inv["inventorySha256"] = hashlib.sha256(p.read_bytes()).hexdigest()
            p.write_text(json.dumps(file_sha_inv, indent=2), encoding="utf-8")
            self.assertFalse(security_audit.check_sbom_inventory(p))

            # Invalid lockfile hash map values fail.
            p.write_text(json.dumps(inv, indent=2), encoding="utf-8")
            self.assertFalse(security_audit.check_sbom_inventory(p, lock_file_hashes={}))
            self.assertFalse(security_audit.check_sbom_inventory(p, lock_file_hashes={"core/gradle.lockfile": "xyz"}))
            self.assertFalse(security_audit.check_sbom_inventory(p, lock_file_hashes={"core/gradle.lockfile": "g" * 64}))

    def test_58_real_repo_inventory_passes(self):
        results_dir = REPO_ROOT / "benchmark/v040/results"
        cve = json.loads((results_dir / "cve-scan.json").read_text(encoding="utf-8"))
        self.assertTrue(security_audit.check_sbom_inventory(
            results_dir / "dependency-inventory.json",
            cve.get("lockFileSha256"),
            cve.get("npmLockFileSha256"),
            cve.get("runtimeGavsSha256"),
        ))
        self.assertTrue(security_audit.lock_hashes_match_now(REPO_ROOT, cve))


class CveScanHashBindingTests(unittest.TestCase):
    """Round-3 #75/#76: lockfile hash must match scanned bytes; runtime-gavs hash verified on disk."""

    def _write_min_repo(self, root: Path) -> tuple[bytes, Path, bytes, Path]:
        repo = root / "repo"
        (repo / "core").mkdir(parents=True)
        lock_bytes = b"# lockfile\ncom.example:lib:1.0.0=compile,debugRuntimeClasspath\n"
        lock_path = repo / "core/gradle.lockfile"
        lock_path.write_bytes(lock_bytes)
        rg_rel = "benchmark/v040/results/runtime-gavs.json"
        rg_path = repo / rg_rel
        rg_path.parent.mkdir(parents=True, exist_ok=True)
        rg_bytes = b'["com.example:lib:1.0.0"]\n'
        rg_path.write_bytes(rg_bytes)
        return lock_bytes, lock_path, rg_bytes, rg_path

    def test_75_report_lock_hash_matches_scanned_bytes_even_if_disk_changes_during_osv(self):
        import contextlib
        import io
        from unittest import mock

        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            lock_bytes, lock_path, rg_bytes, rg_path = self._write_min_repo(root)
            out = root / "out" / "cve.json"
            inv_out = root / "out" / "inv.json"
            rg_rel = "benchmark/v040/results/runtime-gavs.json"

            def fake_post(opener, url, payload, timeout, retries=4):
                # Simulate lockfile changed AFTER parsing during OSV query network phase.
                lock_path.write_bytes(b"# changed mid-scan\ncom.example:lib:9.9.9=compile\n")
                n = len(payload.get("queries", []))
                return json.dumps({"results": [{"vulns": []} for _ in range(n)]}).encode("utf-8")

            argv = [
                "cve_scan.py", "--repo", str(root / "repo"), "--out", str(out),
                "--inventory-out", str(inv_out), "--runtime-gavs", rg_rel,
            ]
            with mock.patch.object(sys, "argv", argv), mock.patch.object(cve_scan, "post_json_with_retry", side_effect=fake_post):
                with contextlib.redirect_stdout(io.StringIO()):
                    rc = cve_scan.main()
            self.assertIsNone(rc)
            report = json.loads(out.read_text(encoding="utf-8"))
            self.assertEqual(report["status"], "COMPLETED")
            self.assertIs(report["cleanRuntime"], True)
            expected_lock_sha = hashlib.sha256(lock_bytes).hexdigest()
            self.assertEqual(report["lockFileSha256"].get("core/gradle.lockfile"), expected_lock_sha)
            self.assertNotEqual(report["lockFileSha256"]["core/gradle.lockfile"], hashlib.sha256(lock_path.read_bytes()).hexdigest())
            self.assertTrue(security_audit.check_sbom_inventory(inv_out, report["lockFileSha256"], report.get("npmLockFileSha256"), report.get("runtimeGavsSha256")))
            # npm lock files in this minimal repo: none -> npmLockFileSha256 is {}; adding one on disk must fail audit.
            npm_dir = root / "repo/userscript"
            npm_dir.mkdir(exist_ok=True)
            (npm_dir / "package-lock.json").write_text('{"lockfileVersion":3,"packages":{}}', encoding="utf-8")
            self.assertFalse(security_audit.lock_hashes_match_now(root / "repo", report))

            # #76: runtimeGavsSha256 recorded from exact input bytes and verified against current file.
            self.assertEqual(report["runtimeGavsSource"], rg_rel)
            self.assertEqual(report["runtimeGavsSha256"], hashlib.sha256(rg_bytes).hexdigest())
            self.assertTrue(security_audit.check_runtime_gavs_source_hash(root / "repo", report))
            # Tamper runtime-gavs file content after scan -> audit must refuse to prove runtime set unchanged.
            rg_abs = root / "repo" / rg_rel
            rg_abs.write_bytes(b'["com.example:lib:9.9.9"]\n')
            self.assertFalse(security_audit.check_runtime_gavs_source_hash(root / "repo", report))

    def test_77_osv_querybatch_follows_next_page_token_and_merges_vulns(self):
        import contextlib
        import io
        from unittest import mock

        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            lock_bytes, lock_path, rg_bytes, rg_path = self._write_min_repo(root)
            out = root / "out" / "cve.json"
            inv_out = root / "out" / "inv.json"
            rg_rel = "benchmark/v040/results/runtime-gavs.json"
            posted_payloads = []

            def fake_post(opener, url, payload, timeout, retries=4):
                posted_payloads.append(payload)
                qs = payload.get("queries", [])
                if len(qs) == 1 and qs[0].get("page_token") == "page-2":
                    return json.dumps({"results": [{"vulns": [{"id": "OSV-2026-2"}]}]}).encode("utf-8")
                return json.dumps({"results": [{"vulns": [{"id": "OSV-2026-1"}], "next_page_token": "page-2"} for _ in qs]}).encode("utf-8")

            def fake_get(url, proxy, timeout, retries=4):
                vid = url.rsplit("/", 1)[-1]
                return json.dumps({"id": vid, "aliases": [], "summary": "test", "affected": []}).encode("utf-8")

            argv = [
                "cve_scan.py", "--repo", str(root / "repo"), "--out", str(out),
                "--inventory-out", str(inv_out), "--runtime-gavs", rg_rel,
            ]
            with mock.patch.object(sys, "argv", argv), mock.patch.object(cve_scan, "post_json_with_retry", side_effect=fake_post), mock.patch.object(cve_scan, "get_json_with_retry", side_effect=fake_get):
                with contextlib.redirect_stdout(io.StringIO()):
                    rc = cve_scan.main()
            self.assertIsNone(rc)
            report = json.loads(out.read_text(encoding="utf-8"))
            self.assertEqual(report["status"], "COMPLETED")
            self.assertEqual(len(posted_payloads), 2, "first batch page + one next_page_token request")
            self.assertEqual(posted_payloads[0]["queries"][0].get("page_token"), None)
            self.assertEqual(posted_payloads[1]["queries"][0].get("page_token"), "page-2")
            self.assertEqual(report["uniqueVulnerabilityCount"], 2)
            self.assertEqual({f["vulnId"] for f in report["findings"]}, {"OSV-2026-1", "OSV-2026-2"})
            self.assertEqual(len(report["batchResponseSha256"]), 2, "both batch response pages are hash-bound")

    def test_76_runtime_gavs_hash_rejects_missing_field_bad_path_and_missing_file(self):
        with tempfile.TemporaryDirectory() as d:
            repo = Path(d)
            rel = "runtime-gavs.json"
            data = b'["a:b:1"]'
            (repo / rel).write_bytes(data)
            good = {
                "runtimeGavsSource": rel,
                "runtimeGavsSha256": hashlib.sha256(data).hexdigest(),
            }
            self.assertTrue(security_audit.check_runtime_gavs_source_hash(repo, good))
            self.assertFalse(security_audit.check_runtime_gavs_source_hash(repo, {"runtimeGavsSource": rel}))
            self.assertFalse(security_audit.check_runtime_gavs_source_hash(repo, {**good, "runtimeGavsSha256": "nothex"}))
            self.assertFalse(security_audit.check_runtime_gavs_source_hash(repo, {**good, "runtimeGavsSource": "missing.json"}))
            self.assertFalse(security_audit.check_runtime_gavs_source_hash(repo, {**good, "runtimeGavsSource": "runtime-gavs.txt"}))

    def test_76_real_repo_cve_report_binds_current_runtime_gavs_file(self):
        results = REPO_ROOT / "benchmark/v040/results"
        cve = json.loads((results / "cve-scan.json").read_text(encoding="utf-8"))
        self.assertEqual(cve.get("status"), "COMPLETED")
        self.assertTrue(security_audit.check_runtime_gavs_source_hash(REPO_ROOT, cve))


class CveScanRound4BindingTests(unittest.TestCase):
    """Round-4 #86/#87/#88: npm lock hash binding, repo-first runtime-gavs path, inventory lock hash binding."""

    def _make_repo(self, root: Path, with_npm: bool = True) -> Path:
        repo = root / "repo"
        (repo / "core").mkdir(parents=True)
        (repo / "core/gradle.lockfile").write_bytes(b"# lockfile\ncom.example:lib:1.0.0=compile,debugRuntimeClasspath\n")
        rg = repo / "benchmark/v040/results/runtime-gavs.json"
        rg.parent.mkdir(parents=True, exist_ok=True)
        rg.write_bytes(b'["com.example:lib:1.0.0"]\n')
        if with_npm:
            (repo / "userscript").mkdir(exist_ok=True)
            (repo / "userscript/package-lock.json").write_bytes(json.dumps({
                "lockfileVersion": 3,
                "packages": {
                    "node_modules/left-pad": {"version": "1.3.0", "integrity": "sha512-" + "A" * 32, "dev": True},
                },
            }, indent=2).encode("utf-8"))
        return repo

    def _scan(self, repo: Path, out: Path, inv_out: Path | None = None, rg_arg: str = "benchmark/v040/results/runtime-gavs.json", cwd: Path | None = None):
        import contextlib
        import io
        from unittest import mock

        def fake_post(opener, url, payload, timeout, retries=4):
            return json.dumps({"results": [{"vulns": []} for _ in payload.get("queries", [])]}).encode("utf-8")

        argv = ["cve_scan.py", "--repo", str(repo), "--out", str(out), "--runtime-gavs", rg_arg]
        if inv_out is not None:
            argv += ["--inventory-out", str(inv_out)]
        prev_cwd = os.getcwd()
        try:
            if cwd is not None:
                os.chdir(str(cwd))
            with mock.patch.object(sys, "argv", argv), mock.patch.object(cve_scan, "post_json_with_retry", side_effect=fake_post):
                with contextlib.redirect_stdout(io.StringIO()):
                    cve_scan.main()
        finally:
            os.chdir(prev_cwd)
        return json.loads(out.read_text(encoding="utf-8"))

    def test_86_npm_lock_hashed_from_scanned_bytes_and_audit_fails_on_tamper(self):
        import contextlib
        import io
        from unittest import mock

        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            repo = self._make_repo(root)
            out, inv_out = root / "cve.json", root / "inv.json"
            npm_lock = repo / "userscript/package-lock.json"
            original_bytes = npm_lock.read_bytes()

            def fake_post_changing_npm(opener, url, payload, timeout, retries=4):
                # Mutate npm lock on disk DURING OSV phase: report hash must still bind scanned bytes.
                npm_lock.write_bytes(original_bytes + b"\n")
                return json.dumps({"results": [{"vulns": []} for _ in payload.get("queries", [])]}).encode("utf-8")

            argv = [
                "cve_scan.py", "--repo", str(repo), "--out", str(out), "--inventory-out", str(inv_out),
                "--runtime-gavs", "benchmark/v040/results/runtime-gavs.json",
            ]
            with mock.patch.object(sys, "argv", argv), mock.patch.object(cve_scan, "post_json_with_retry", side_effect=fake_post_changing_npm):
                with contextlib.redirect_stdout(io.StringIO()):
                    cve_scan.main()

            report = json.loads(out.read_text(encoding="utf-8"))
            expected_sha = hashlib.sha256(original_bytes).hexdigest()
            self.assertEqual(report["npmLockFileSha256"]["userscript/package-lock.json"], expected_sha)
            self.assertEqual(report["npmLockFiles"], ["userscript/package-lock.json"])
            # npm keys live in npmLockFileSha256, Gradle-only map stays Gradle-only (set equality preserved).
            self.assertNotIn("userscript/package-lock.json", report["lockFileSha256"])
            self.assertTrue(security_audit.check_sbom_inventory(inv_out, report["lockFileSha256"], report["npmLockFileSha256"]))
            # Disk already differs (fake_post appended newline) -> audit predicate must reject.
            self.assertFalse(security_audit.lock_hashes_match_now(repo, report))

            # Restore clean scan, then tamper npm lock content (valid JSON, deps unchanged) -> must fail.
            npm_lock.write_bytes(original_bytes)
            out2 = root / "cve2.json"
            self._scan(repo, out2, root / "inv2.json")
            rep2 = json.loads(out2.read_text(encoding="utf-8"))
            self.assertTrue(security_audit.lock_hashes_match_now(repo, rep2))
            tampered = json.loads(original_bytes.decode("utf-8"))
            tampered["comment"] = "same dependencies but different bytes"
            npm_lock.write_bytes(json.dumps(tampered).encode("utf-8"))
            self.assertFalse(security_audit.lock_hashes_match_now(repo, rep2))

    def test_88_inventory_binds_generation_time_lock_hashes_against_disk_and_scan(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            repo = self._make_repo(root)
            out, inv_out = root / "cve.json", root / "inv.json"
            report = self._scan(repo, out, inv_out)
            self.assertEqual(report["status"], "COMPLETED")
            self.assertTrue(security_audit.check_sbom_inventory(inv_out, report["lockFileSha256"], report["npmLockFileSha256"]))
            self.assertTrue(security_audit.lock_hashes_match_now(repo, report))

            # Tamper lock content on disk while keeping filename and old inventory untouched -> both checks fail.
            lock_path = repo / "core/gradle.lockfile"
            lock_path.write_bytes(b"# lockfile\ncom.example:lib:2.0.0=compile,debugRuntimeClasspath\n")
            self.assertFalse(security_audit.lock_hashes_match_now(repo, report))
            current_disk_gradle_hashes = {"core/gradle.lockfile": hashlib.sha256(lock_path.read_bytes()).hexdigest()}
            self.assertFalse(security_audit.check_sbom_inventory(inv_out, current_disk_gradle_hashes, report["npmLockFileSha256"]))
            # Old inventory vs a fresh scan of the tampered lock must also fail.
            out_after, inv_after = root / "cve-after.json", root / "inv-after.json"
            report_after = self._scan(repo, out_after, inv_after)
            self.assertFalse(security_audit.check_sbom_inventory(inv_out, report_after["lockFileSha256"], report_after["npmLockFileSha256"]))

    def test_87_runtime_gavs_relative_resolves_repo_over_cwd_and_records_normalized_path(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            repo = self._make_repo(root)
            cwd_dir = root / "cwd"
            decoy = cwd_dir / "benchmark/v040/results/runtime-gavs.json"
            decoy.parent.mkdir(parents=True)
            decoy.write_bytes(b'["com.evil:other:9.9.9"]\n')

            out = root / "cve.json"
            report = self._scan(repo, out, cwd=cwd_dir)
            self.assertEqual(report["status"], "COMPLETED")
            self.assertEqual(report["runtimeGavsSource"], "benchmark/v040/results/runtime-gavs.json")
            rg_bytes = (repo / "benchmark/v040/results/runtime-gavs.json").read_bytes()
            self.assertEqual(report["runtimeGavsSha256"], hashlib.sha256(rg_bytes).hexdigest())
            self.assertTrue(security_audit.check_runtime_gavs_source_hash(repo, report))
            self.assertNotIn("com.evil:other", json.dumps(report))

            # Relative path escaping repo via '..' resolves against repo and records absolute normalized path.
            shared = root / "shared.json"
            shared.write_bytes(b'["com.example:lib:1.0.0"]\n')
            out_outside = root / "cve-outside.json"
            report_out = self._scan(repo, out_outside, rg_arg="../shared.json")
            self.assertEqual(report_out["status"], "COMPLETED")
            self.assertEqual(report_out["runtimeGavsSource"], str(shared.resolve()))
            self.assertTrue(security_audit.check_runtime_gavs_source_hash(repo, report_out))


class CveScanRound5BindingTests(unittest.TestCase):
    """Round-5 #104/#105/#106: UTP residual risk disclosure, runtimeGavsSha256 binding, lockfile set checks."""

    def _make_repo(self, root: Path) -> Path:
        repo = root / "repo"
        (repo / "core").mkdir(parents=True)
        (repo / "core/gradle.lockfile").write_bytes(b"# lockfile\ncom.example:lib:1.0.0=compile,debugRuntimeClasspath\n")
        rg = repo / "benchmark/v040/results/runtime-gavs.json"
        rg.parent.mkdir(parents=True, exist_ok=True)
        rg.write_bytes(b'["com.example:lib:1.0.0"]\n')
        (repo / "userscript").mkdir(exist_ok=True)
        (repo / "userscript/package-lock.json").write_bytes(json.dumps({
            "lockfileVersion": 3,
            "packages": {
                "node_modules/left-pad": {"version": "1.3.0", "integrity": "sha512-" + "B" * 32, "dev": True},
            },
        }).encode("utf-8"))
        return repo

    def _scan(self, repo: Path, out: Path, inv_out: Path | None = None):
        import contextlib
        import io
        from unittest import mock

        def fake_post(opener, url, payload, timeout, retries=4):
            return json.dumps({"results": [{"vulns": []} for _ in payload.get("queries", [])]}).encode("utf-8")

        argv = ["cve_scan.py", "--repo", str(repo), "--out", str(out), "--runtime-gavs", "benchmark/v040/results/runtime-gavs.json"]
        if inv_out is not None:
            argv += ["--inventory-out", str(inv_out)]
        with mock.patch.object(sys, "argv", argv), mock.patch.object(cve_scan, "post_json_with_retry", side_effect=fake_post):
            with contextlib.redirect_stdout(io.StringIO()):
                cve_scan.main()
        return json.loads(out.read_text(encoding="utf-8"))

    def test_104_utp_residual_policy_b_disclosure_and_corrected_wording(self):
        # Docstring no longer claims _internal items are never loaded/executed; UTP disclosure is explicit.
        self.assertNotIn("never loaded as classes", cve_scan.__doc__)
        self.assertIn("UTP host plugins", cve_scan.__doc__)
        self.assertIn("includedInExecutableGate=false", cve_scan.__doc__)
        utp_dep = {"ecosystem": "Maven", "name": "com.example:utp-host", "version": "1.0", "cfgs": ["_internal-unified-test-platform-foo"]}
        scope = cve_scan.classify_dependency_scope(utp_dep, set())
        self.assertEqual(scope, "metadata-or-internal-tooling")
        self.assertNotIn(scope, cve_scan.EXECUTABLE_SCOPES)
        ex = cve_scan.build_excluded_residual_risk([
            {"scope": scope, "configurations": ["_internal-unified-test-platform-foo"]},
            {"scope": "metadata-or-internal-tooling", "configurations": ["testImplementationDependenciesMetadata"]},
        ])
        self.assertIs(ex["includedInExecutableGate"], False)
        self.assertIs(ex["mayExecuteOnHostInUtpTasks"], True)
        self.assertIs(ex["packagedIntoApk"], False)
        self.assertEqual(ex["internalConfigFindingCount"], 1)
        self.assertEqual(ex["pureMetadataConfigFindingCount"], 1)
        self.assertNotIn("不加载执行", ex["note"])
        self.assertNotIn("不加载执行", Path(security_audit.__file__).read_text(encoding="utf-8"))

        # Real committed rescan output carries the explicit residual disclosure and audit notes reflect it.
        results = REPO_ROOT / "benchmark/v040/results"
        cve = json.loads((results / "cve-scan.json").read_text(encoding="utf-8"))
        real_ex = cve.get("excludedResidualRisk") or {}
        self.assertIs(real_ex.get("includedInExecutableGate"), False)
        self.assertIs(real_ex.get("mayExecuteOnHostInUtpTasks"), True)
        self.assertEqual(real_ex.get("residualFindingCount"), cve.get("findingsByScope", {}).get("metadata-or-internal-tooling"))
        sa = json.loads((results / "security-audit.json").read_text(encoding="utf-8"))
        for rule in sa.get("rules", []):
            self.assertNotIn("不加载执行", rule.get("notes", ""))

    def test_105_inventory_binds_runtime_gavs_hash_and_rejects_runtime_only_change(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            repo = self._make_repo(root)
            out, inv_out = root / "cve.json", root / "inv.json"
            rep = self._scan(repo, out, inv_out)
            self.assertEqual(rep["status"], "COMPLETED")
            rg_sha = rep["runtimeGavsSha256"]
            self.assertTrue(security_audit.check_sbom_inventory(inv_out, rep["lockFileSha256"], rep["npmLockFileSha256"], rg_sha))

            # Only change runtime-gavs.json on disk (lockfiles untouched) -> stale inventory fails new scan hash.
            (repo / "benchmark/v040/results/runtime-gavs.json").write_bytes(b'[]\n')
            out2, inv_out2 = root / "cve2.json", root / "inv2.json"
            rep2 = self._scan(repo, out2, inv_out2)
            self.assertNotEqual(rep2["runtimeGavsSha256"], rg_sha)
            self.assertTrue(security_audit.check_sbom_inventory(inv_out2, rep2["lockFileSha256"], rep2["npmLockFileSha256"], rep2["runtimeGavsSha256"]))
            # Old inventory vs new report's runtimeGavsSha256 must fail.
            self.assertFalse(security_audit.check_sbom_inventory(inv_out, rep2["lockFileSha256"], rep2["npmLockFileSha256"], rep2["runtimeGavsSha256"]))

    def test_106_new_lockfiles_after_scan_break_lock_hashes_match_now(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            repo = self._make_repo(root)
            out, inv_out = root / "cve.json", root / "inv.json"
            rep = self._scan(repo, out, inv_out)
            self.assertTrue(security_audit.lock_hashes_match_now(repo, rep))
            self.assertTrue(security_audit.check_sbom_inventory(inv_out, rep["lockFileSha256"], rep["npmLockFileSha256"], rep["runtimeGavsSha256"]))

            # Add root package-lock.json WITHOUT modifying any existing lockfile -> set mismatch must fail.
            (repo / "package-lock.json").write_text('{"lockfileVersion":3,"packages":{}}', encoding="utf-8")
            self.assertFalse(security_audit.lock_hashes_match_now(repo, rep))

            # Remove it, then add a new module gradle.lockfile -> must also fail set equality.
            (repo / "package-lock.json").unlink()
            self.assertTrue(security_audit.lock_hashes_match_now(repo, rep))
            (repo / "app").mkdir(exist_ok=True)
            (repo / "app/gradle.lockfile").write_text("com.other:x:1.0=compile\n", encoding="utf-8")
            self.assertFalse(security_audit.lock_hashes_match_now(repo, rep))

            # discover_lockfiles used by scan matches discover_lockfiles in audit.
            gf, nf = cve_scan.discover_lockfiles(repo)
            self.assertEqual(sorted(str(p.relative_to(repo)) for p in gf), sorted(rep["lockFileSha256"].keys() | {"app/gradle.lockfile"}))


class CveScanGateExitCodeTests(unittest.TestCase):
    """Round-7 #152: offline gate tests for --fail-on-executable-vuln exit code 4 vs 0 by scope."""

    def test_152_executable_gate_exit_codes_and_clean_flags_by_scope(self):
        import contextlib
        import io
        from unittest import mock

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            repo = root / "repo"
            (repo / "core").mkdir(parents=True)
            (repo / "userscript").mkdir()
            (repo / "core/gradle.lockfile").write_text(
                "# lockfile\n"
                "com.example:rtlib:1.0.0=debugRuntimeClasspath,releaseRuntimeClasspath\n"
                "com.example:buildlib:1.0.0=debugCompileClasspath,releaseCompileClasspath\n"
                "com.example:internalonly:1.0.0=_internal-unified-test-platform-android-test-plugin\n",
                encoding="utf-8",
            )
            (repo / "userscript/package-lock.json").write_text(json.dumps({
                "lockfileVersion": 3,
                "packages": {
                    "node_modules/devtool": {"version": "2.0.0", "integrity": "sha512-" + "B" * 40, "dev": True},
                },
            }), encoding="utf-8")
            rg_path = repo / "runtime-gavs.json"
            rg_path.write_text(json.dumps(["com.example:rtlib:1.0.0"]), encoding="utf-8")

            def fake_post(opener, url, payload, timeout, retries=4):
                results = []
                for q in payload.get("queries", []):
                    name = q.get("package", {}).get("name", "")
                    vulns = []
                    if name == "com.example:rtlib" and "rt" in fake_post.vuln_mode:
                        vulns.append({"id": "GHSA-RT01"})
                    if name == "com.example:buildlib" and "build" in fake_post.vuln_mode:
                        vulns.append({"id": "GHSA-BLD01"})
                    if name == "com.example:internalonly" and "res" in fake_post.vuln_mode:
                        vulns.append({"id": "GHSA-INT01"})
                    if name == "devtool" and "npm" in fake_post.vuln_mode:
                        vulns.append({"id": "GHSA-NPM01"})
                    results.append({"vulns": vulns})
                return json.dumps({"results": results}).encode("utf-8")

            def fake_get(*args, **kwargs):
                vid = str(args[0]).rsplit("/", 1)[-1]
                return json.dumps({"id": vid, "summary": "offline simulated vuln", "affected": []}).encode("utf-8")

            fake_post.vuln_mode = ""

            def run_scan(mode: str, enforce: bool):
                fake_post.vuln_mode = mode
                out = root / f"cve-{mode}-{'on' if enforce else 'off'}.json"
                argv = [
                    "cve_scan.py", "--repo", str(repo), "--out", str(out),
                    "--runtime-gavs", "runtime-gavs.json",
                ]
                if enforce:
                    argv.append("--fail-on-executable-vuln")
                exit_code = 0
                with mock.patch.object(sys, "argv", argv), \
                        mock.patch.object(cve_scan, "post_json_with_retry", side_effect=fake_post), \
                        mock.patch.object(cve_scan, "get_json_with_retry", side_effect=fake_get):
                    with contextlib.redirect_stdout(io.StringIO()):
                        try:
                            cve_scan.main()
                        except SystemExit as e:
                            exit_code = int(e.code or 0)
                rep = json.loads(out.read_text(encoding="utf-8"))
                return exit_code, rep

            # 1) runtime vulnerability: gate ON -> exit 4, gate OFF -> exit 0 (report flags identical).
            ec_on, rep_on = run_scan("rt", True)
            ec_off, rep_off = run_scan("rt", False)
            self.assertEqual(ec_on, 4)
            self.assertEqual(ec_off, 0)
            self.assertEqual(rep_on["status"], "COMPLETED")
            self.assertFalse(rep_on["cleanRuntime"])
            self.assertFalse(rep_on["cleanExecutableScopes"])
            self.assertEqual(rep_on["runtimeFindingCount"], 1)
            self.assertEqual(rep_on["executableFindingCount"], 1)
            self.assertEqual(rep_off["cleanRuntime"], False)

            # 2) npm dev=true build-or-test vulnerability: gate ON -> exit 4, cleanRuntime stays true.
            ec_npm, rep_npm = run_scan("npm", True)
            self.assertEqual(ec_npm, 4)
            self.assertTrue(rep_npm["cleanRuntime"])
            self.assertFalse(rep_npm["cleanExecutableScopes"])
            self.assertEqual(rep_npm["findingsByScope"].get("build-or-test"), 1)

            # Also Maven non-runtime build-or-test vulnerability triggers gate.
            ec_bld, _ = run_scan("build", True)
            self.assertEqual(ec_bld, 4)

            # 3) Excluded metadata-or-internal-tooling residual vulnerability: gate ON -> exit 0, cleanExecutableScopes true.
            ec_res, rep_res = run_scan("res", True)
            self.assertEqual(ec_res, 0)
            self.assertTrue(rep_res["cleanExecutableScopes"])
            self.assertTrue(rep_res["cleanRuntime"])
            self.assertFalse(rep_res["cleanAllScopes"])
            self.assertEqual(rep_res["excludedResidualRisk"]["residualFindingCount"], 1)
            self.assertIs(rep_res["excludedResidualRisk"]["includedInExecutableGate"], False)

            # 4) Zero vulnerabilities: gate ON -> exit 0 and all clean flags true.
            ec_clean, rep_clean = run_scan("clean", True)
            self.assertEqual(ec_clean, 0)
            self.assertTrue(rep_clean["cleanRuntime"] and rep_clean["cleanExecutableScopes"] and rep_clean["cleanAllScopes"])


if __name__ == "__main__":
    unittest.main()
