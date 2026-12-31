# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 YDW99
"""Offline unit tests for benchmark/v040 helpers (#22, #23, #24, #25, #26 and v4 rules #3/#4/#5/#6/#20)."""
from __future__ import annotations

import copy
import io
import json
import math
from pathlib import Path
import socket
import struct
import subprocess
import sys
import threading
import time
import unittest
from unittest import mock

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import bench_common  # noqa: E402
from bench_common import CdpChrome, mad_and_delta, validate_contract_v4_rules  # noqa: E402
from cdp_ws import CdpWebSocket  # noqa: E402
import run_benchmark_v2 as rb  # noqa: E402


class StackOrderTests(unittest.TestCase):
    def test_26_valid_and_invalid_stack_order(self):
        self.assertTrue(rb._stack_order_ok(10, 11, 12, 13))
        self.assertTrue(rb._stack_order_ok(r_lo=10, t_lo=11, r_hi=12, t_hi=13))

        # t_lo (12.5) painted after r_hi (11), while r_lo < r_hi and t_lo < t_hi still hold.
        self.assertFalse(rb._stack_order_ok(r_lo=10, t_lo=12.5, r_hi=11, t_hi=13))
        self.assertFalse(rb._stack_order_ok(10, 13, 12, 11))  # t_hi < t_lo
        self.assertFalse(rb._stack_order_ok(13, 11, 12, 14))  # r_lo > r_hi

    def test_26_negative_indices_rejected(self):
        for args in [(-1, 11, 12, 13), (10, -1, 12, 13), (10, 11, -1, 13), (10, 11, 12, -1)]:
            with self.subTest(args=args):
                self.assertFalse(rb._stack_order_ok(*args))


class MadAndDeltaTests(unittest.TestCase):
    def test_22_ref_luma_std_comes_from_reference_b(self):
        a = np.zeros((24, 24, 3), dtype=np.int16)
        a[::2] = 12  # very low luma variance in first input
        b = np.zeros((24, 24, 3), dtype=np.int16)
        b[::2, ::2] = 255
        b[1::2, 1::2] = 200  # high luma variance in reference b

        res = mad_and_delta(a, b)
        bb = b[:24, :24, :3].astype(np.int32)
        luma_b = 0.2126 * bb[:, :, 0] + 0.7152 * bb[:, :, 1] + 0.0722 * bb[:, :, 2]
        aa = a[:24, :24, :3].astype(np.int32)
        luma_a = 0.2126 * aa[:, :, 0] + 0.7152 * aa[:, :, 1] + 0.0722 * aa[:, :, 2]

        self.assertTrue(math.isclose(res["refLumaStd"], float(luma_b.std()), rel_tol=1e-9, abs_tol=1e-9))
        self.assertFalse(math.isclose(res["refLumaStd"], float(luma_a.std()), rel_tol=1e-2))


class _FakeProc:
    def __init__(self, devtools_line: str = "DevTools listening on ws://127.0.0.1:54321/devtools/browser/abc\n", ignore_sigterm: bool = False):
        self.pid = 424242
        self.terminated = False
        self.killed = False
        self.wait_calls = []
        self._exited = False
        self.ignore_sigterm = ignore_sigterm
        self.stderr = io.StringIO(devtools_line)

    def poll(self):
        return 0 if self._exited else None

    def terminate(self):
        self.terminated = True
        if not self.ignore_sigterm:
            self._exited = True

    def kill(self):
        self.killed = True
        self._exited = True

    def wait(self, timeout=None):
        self.wait_calls.append(timeout)
        if not self._exited:
            raise subprocess.TimeoutExpired(cmd="chrome", timeout=timeout)
        return 0


class CdpChromeInitCleanupTests(unittest.TestCase):
    def test_23_init_failure_after_popen_cleans_proc_and_profile(self):
        import contextlib
        import tempfile

        for mode in ("http_json_fail", "missing_bundle_after_ws", "sigterm_ignored"):
            with self.subTest(mode=mode):
                fake_proc = _FakeProc(ignore_sigterm=(mode == "sigterm_ignored"))
                profile_dirs_seen = []

                def fake_popen(args, **kwargs):
                    for a in args:
                        if isinstance(a, str) and a.startswith("--user-data-dir="):
                            profile_dirs_seen.append(Path(a.split("=", 1)[1]))
                    return fake_proc

                fake_cdp = mock.Mock()
                fake_cdp_shot = mock.Mock()
                ws_side_effect = [fake_cdp, fake_cdp_shot]

                def fake_http(url):
                    if url.endswith("/json/version"):
                        return {"Browser": "FakeChrome/160"}
                    return [{"type": "page", "id": "t1", "webSocketDebuggerUrl": "ws://127.0.0.1:54321/devtools/page/1"}]

                with contextlib.ExitStack() as stack:
                    tmp = stack.enter_context(tempfile.TemporaryDirectory())
                    stack.enter_context(mock.patch.object(bench_common, "find_chrome", return_value="/fake/chrome"))
                    stack.enter_context(mock.patch.object(bench_common.subprocess, "Popen", side_effect=fake_popen))
                    stack.enter_context(mock.patch.object(bench_common.select, "select", side_effect=lambda r, w, x, t: (list(r), [], [])))
                    stack.enter_context(mock.patch.object(bench_common, "CdpWebSocket", side_effect=lambda *a, **k: ws_side_effect.pop(0)))
                    if mode == "http_json_fail":
                        stack.enter_context(mock.patch.object(CdpChrome, "_http_json", side_effect=RuntimeError("http failed after chrome start")))
                        with self.assertRaisesRegex(RuntimeError, "http failed after chrome start"):
                            CdpChrome(Path(tmp) / "bundle.js")
                    else:
                        stack.enter_context(mock.patch.object(CdpChrome, "_http_json", side_effect=fake_http))
                        if mode == "sigterm_ignored":
                            bundle = Path(tmp) / "bundle.js"
                            bundle.write_text("console.log('ok');", encoding="utf-8")
                            fake_cdp.call.side_effect = RuntimeError("cdp enable failed")
                            with self.assertRaisesRegex(RuntimeError, "cdp enable failed"):
                                CdpChrome(bundle)
                        else:
                            bundle = Path(tmp) / "definitely-missing-bundle.js"
                            with self.assertRaises(FileNotFoundError):
                                CdpChrome(bundle)

                self.assertTrue(fake_proc.terminated, "Chrome process must be terminated on init failure")
                if mode == "sigterm_ignored":
                    self.assertTrue(fake_proc.killed, "unresponsive Chrome process must be killed")
                self.assertTrue(fake_proc.wait_calls, "close() must wait for Chrome exit")
                self.assertTrue(profile_dirs_seen, "Popen must have been called")
                for pdir in profile_dirs_seen:
                    self.assertFalse(pdir.exists(), f"profile dir {pdir} must be removed")
                if mode != "http_json_fail":
                    fake_cdp.close.assert_called()


def _ws_frame_unmasked(payload: bytes, opcode: int = 1) -> bytes:
    header = bytearray([0x80 | opcode])
    n = len(payload)
    if n < 126:
        header.append(n)
    elif n < 65536:
        header.append(126)
        header.extend(struct.pack("!H", n))
    else:
        header.append(127)
        header.extend(struct.pack("!Q", n))
    return bytes(header) + payload


def _recv_client_frame(sock: socket.socket) -> dict:
    def rec(n):
        out = b""
        while len(out) < n:
            chunk = sock.recv(n - len(out))
            if not chunk:
                raise ConnectionError("client closed")
            out += chunk
        return out

    b0, b1 = rec(2)
    length = b1 & 0x7F
    if length == 126:
        length = struct.unpack("!H", rec(2))[0]
    elif length == 127:
        length = struct.unpack("!Q", rec(8))[0]
    mask = rec(4)
    data = rec(length)
    unmasked = bytes(b ^ mask[i % 4] for i, b in enumerate(data))
    return json.loads(unmasked.decode("utf-8"))


class CdpWebSocketCallTests(unittest.TestCase):
    def _make_client(self, sock, timeout=20.0):
        ws = CdpWebSocket.__new__(CdpWebSocket)
        ws.sock = sock
        ws._closed = False
        ws._default_timeout = timeout
        ws._leftover = b""
        ws._next_id = 1
        sock.settimeout(timeout)
        return ws

    def test_25_half_frame_stall_hits_wall_clock_deadline_and_closes_socket(self):
        for label, partial_bytes in (
            ("one_header_byte", b"\x81"),
            ("extended_header_and_partial_payload", b"\x81\x7e\x00\xc8" + b'{"id":1,"resu'),
        ):
            with self.subTest(kind=label):
                c_sock, s_sock = socket.socketpair()
                ws = self._make_client(c_sock, timeout=20.0)
                stop_stall = threading.Event()
                partial_sent = threading.Event()
                server_errors = []

                def server():
                    try:
                        s_sock.settimeout(5.0)
                        _recv_client_frame(s_sock)
                        s_sock.sendall(partial_bytes)
                        partial_sent.set()
                        stop_stall.wait(4.0)
                    except Exception as exc:
                        server_errors.append(exc)

                t = threading.Thread(target=server, daemon=True)
                t.start()
                t0 = time.monotonic()
                try:
                    with self.assertRaises(TimeoutError):
                        ws.call("Runtime.evaluate", {"expression": "1"}, timeout_s=1.0)
                    elapsed = time.monotonic() - t0
                    # #97: prove fault was actually injected on server side before accepting client outcome.
                    self.assertTrue(partial_sent.is_set(), "server must have sent partial frame bytes")
                    self.assertEqual(server_errors, [], f"server thread raised: {server_errors}")
                    self.assertLess(elapsed, 3.0, f"call must honor ~1s overall deadline, took {elapsed:.3f}s")
                    self.assertGreaterEqual(elapsed, 0.8, f"call returned suspiciously early ({elapsed:.3f}s)")
                    self.assertTrue(ws.is_closed, "is_closed must be True after overall timeout")
                    self.assertEqual(c_sock.fileno(), -1, "underlying socket must be closed")
                    with self.assertRaises(RuntimeError):
                        ws.call("Runtime.evaluate", {})
                finally:
                    stop_stall.set()
                    s_sock.close()
                    t.join(timeout=2.0)
                    ws.close()
                self.assertEqual(server_errors, [], f"server thread errors after join: {server_errors}")

    def test_69_send_phase_honors_call_timeout_and_closes_socket(self):
        c_sock, s_sock = socket.socketpair()
        # Shrink socketpair buffers so a multi-MiB payload blocks while peer never reads.
        try:
            c_sock.setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, 16_384)
            s_sock.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 16_384)
        except OSError:
            pass
        ws = self._make_client(c_sock, timeout=20.0)
        stop_stall = threading.Event()

        def server():
            # Deliberately never read from s_sock: peer receive window stays full.
            stop_stall.wait(5.0)

        t = threading.Thread(target=server, daemon=True)
        t.start()
        t0 = time.monotonic()
        try:
            with self.assertRaises(TimeoutError) as cm:
                ws.call("Runtime.evaluate", {"expression": "x" * (2 * 1024 * 1024)}, timeout_s=1.0)
            elapsed = time.monotonic() - t0
            self.assertIn("Runtime.evaluate", str(cm.exception), "send timeout error must include method name")
            self.assertLess(elapsed, 3.5, f"send must honor ~1s deadline, not default 20s; took {elapsed:.3f}s")
            self.assertGreaterEqual(elapsed, 0.6, f"send returned suspiciously early ({elapsed:.3f}s)")
            self.assertTrue(ws.is_closed, "is_closed must be True after send timeout")
            self.assertEqual(c_sock.fileno(), -1, "underlying socket must be closed after send timeout")
        finally:
            stop_stall.set()
            s_sock.close()
            t.join(timeout=2.0)
            ws.close()

    def test_25_eof_mid_frame_closes_socket(self):
        c_sock, s_sock = socket.socketpair()
        ws = self._make_client(c_sock, timeout=20.0)
        partial_sent = threading.Event()
        server_errors = []

        def server():
            try:
                s_sock.settimeout(5.0)
                _recv_client_frame(s_sock)
                s_sock.sendall(b"\x81\x05ab")
                partial_sent.set()
            except Exception as exc:
                server_errors.append(exc)
            finally:
                s_sock.close()

        t = threading.Thread(target=server, daemon=True)
        t.start()
        try:
            with self.assertRaises(ConnectionError):
                ws.call("Runtime.evaluate", {"expression": "1"}, timeout_s=2.0)
            self.assertTrue(partial_sent.is_set(), "server must have sent partial EOF frame bytes")
            self.assertEqual(server_errors, [], f"server thread raised: {server_errors}")
            self.assertTrue(ws.is_closed)
            self.assertEqual(c_sock.fileno(), -1)
        finally:
            ws.close()
            t.join(timeout=2.0)
        self.assertFalse(t.is_alive(), "server thread terminated")
        self.assertEqual(server_errors, [])

    def test_25_normal_echo_returns_and_restores_timeout_and_stays_open(self):
        c_sock, s_sock = socket.socketpair()
        ws = self._make_client(c_sock, timeout=12.0)

        def server():
            try:
                s_sock.settimeout(5.0)
                for idx in (1, 2):
                    req = _recv_client_frame(s_sock)
                    # Send an unrelated event first to exercise frame-loop continuation.
                    s_sock.sendall(_ws_frame_unmasked(json.dumps({"method": "Page.event", "params": {}}).encode("utf-8")))
                    reply = json.dumps({"id": req["id"], "result": {"echo": req["params"]["expression"], "idx": idx}}).encode("utf-8")
                    s_sock.sendall(_ws_frame_unmasked(reply))
            finally:
                s_sock.close()

        t = threading.Thread(target=server, daemon=True)
        t.start()
        try:
            r1 = ws.call("Runtime.evaluate", {"expression": "1+1"})
            self.assertEqual(r1["echo"], "1+1")
            self.assertFalse(ws.is_closed)
            self.assertEqual(c_sock.gettimeout(), 12.0)

            r2 = ws.call("Runtime.evaluate", {"expression": "2+2"}, timeout_s=3.0)
            self.assertEqual(r2["echo"], "2+2")
            self.assertFalse(ws.is_closed)
            self.assertEqual(c_sock.gettimeout(), 12.0)
        finally:
            ws.close()
            t.join(timeout=2.0)
        self.assertTrue(ws.is_closed)


class NavigateTests(unittest.TestCase):
    def _bare_chrome(self):
        c = CdpChrome.__new__(CdpChrome)
        c.cdp = mock.Mock()
        c.cdp.is_closed = False
        return c

    def test_24_error_text_raises_runtime_error(self):
        c = self._bare_chrome()
        c.cdp.call.return_value = {"errorText": "net::ERR_NAME_NOT_RESOLVED"}
        with self.assertRaisesRegex(RuntimeError, "ERR_NAME_NOT_RESOLVED"):
            c.navigate("http://127.0.0.1:12345/probe-color.html")

    def test_24_ready_state_timeout_raises_timeout_error(self):
        c = self._bare_chrome()
        c.cdp.call.return_value = {"loaderId": "L1", "frameId": "F1"}
        c.evaluate = mock.Mock(return_value=False)
        t0 = time.monotonic()
        with self.assertRaises(TimeoutError):
            c.navigate("http://127.0.0.1:12345/probe-color.html", timeout_s=0.3)
        self.assertLess(time.monotonic() - t0, 2.0)

    def test_24_final_url_origin_and_path_checked_query_hash_ignored(self):
        target = "http://127.0.0.1:12345/probe-color.html"
        for final_url, ok in (
            ("http://127.0.0.1:12345/probe-color.html", True),
            ("http://127.0.0.1:12345/probe-color.html?x=1#anchor", True),
            ("http://127.0.0.1:12345/other.html", False),
            ("http://127.0.0.1:12399/probe-color.html", False),
            ("chrome-error://chromewebdata/", False),
        ):
            with self.subTest(final_url=final_url):
                c = self._bare_chrome()
                c.cdp.call.return_value = {"loaderId": "L1", "frameId": "F1"}
                c.evaluate = mock.Mock(side_effect=lambda expr, **kw: True if "readyState" in expr else final_url)
                with mock.patch.object(bench_common.time, "sleep", return_value=None):
                    if ok:
                        self.assertEqual(c.navigate(target, timeout_s=1.0), final_url)
                    else:
                        with self.assertRaises(RuntimeError):
                            c.navigate(target, timeout_s=1.0)

    def test_155_poll_and_final_url_evaluate_receive_bounded_remaining_timeouts(self):
        target = "http://127.0.0.1:12345/probe-color.html"
        c = self._bare_chrome()
        c.cdp.call.return_value = {"loaderId": "L1", "frameId": "F1"}
        calls = []

        def fake_eval(expr, **kw):
            calls.append((expr, dict(kw)))
            if "timeout_s" not in kw:
                raise AssertionError(f"evaluate must receive explicit timeout_s budget: {expr}")
            return True if "readyState" in expr else target

        c.evaluate = fake_eval
        t0 = time.monotonic()
        self.assertEqual(c.navigate(target, timeout_s=5.0), target)
        self.assertLess(time.monotonic() - t0, 2.0)
        self.assertGreaterEqual(len(calls), 2)
        poll_calls = [kw for expr, kw in calls if "readyState" in expr]
        url_calls = [kw for expr, kw in calls if "location.href" in expr]
        self.assertTrue(poll_calls and url_calls)
        for kw in poll_calls:
            self.assertGreater(kw["timeout_s"], 0)
            self.assertLessEqual(kw["timeout_s"], 5.0)
        for kw in url_calls:
            self.assertGreater(kw["timeout_s"], 0)
            self.assertLessEqual(kw["timeout_s"], 1.0, "location.href must use bounded grace budget, never default 60s")

    def test_155_blocked_runtime_evaluate_times_out_within_navigation_budget_real_ws(self):
        # Real CdpWebSocket over socketpair: Page.navigate answered, Runtime.evaluate never answered.
        c_sock, s_sock = socket.socketpair()
        ws = CdpWebSocket.__new__(CdpWebSocket)
        ws.sock = c_sock
        ws._closed = False
        ws._default_timeout = 60.0  # old bug: evaluate() defaulted to 60s and hung here
        ws._leftover = b""
        ws._next_id = 1
        c_sock.settimeout(60.0)
        c = CdpChrome.__new__(CdpChrome)
        c.cdp = ws

        def server():
            try:
                s_sock.settimeout(5.0)
                req1 = _recv_client_frame(s_sock)
                s_sock.sendall(_ws_frame_unmasked(json.dumps({"id": req1["id"], "result": {"loaderId": "L1"}}).encode("utf-8")))
                _recv_client_frame(s_sock)  # Runtime.evaluate arrives; deliberately never reply
                time.sleep(2.0)
            except Exception:
                pass
            finally:
                try:
                    s_sock.close()
                except OSError:
                    pass

        t = threading.Thread(target=server, daemon=True)
        t.start()
        outcome = []

        def run_nav():
            try:
                c.navigate("http://127.0.0.1:12345/probe-color.html", timeout_s=0.4)
                outcome.append("no-error")
            except BaseException as exc:
                outcome.append(exc)

        th = threading.Thread(target=run_nav, daemon=True)
        t0 = time.monotonic()
        th.start()
        th.join(timeout=3.0)
        elapsed = time.monotonic() - t0
        try:
            self.assertFalse(th.is_alive(), f"navigate must fail within navigation budget, still blocked after {elapsed:.2f}s (default 60s evaluate bug)")
            self.assertTrue(outcome and isinstance(outcome[0], TimeoutError), f"expected TimeoutError, got {outcome}")
            self.assertLess(elapsed, 2.0, f"blocked Runtime.evaluate must respect ~0.4s budget, took {elapsed:.3f}s")
        finally:
            ws.close()
            s_sock.close()
            t.join(timeout=2.5)

    def test_155_final_url_timeout_wrapped_as_timeout_error(self):
        target = "http://127.0.0.1:12345/probe-color.html"
        c = self._bare_chrome()
        c.cdp.call.return_value = {"loaderId": "L1"}
        seen = []

        def fake_eval(expr, **kw):
            seen.append((expr, kw))
            if "readyState" in expr:
                return True
            raise TimeoutError("CDP call Runtime.evaluate timed out")

        c.evaluate = fake_eval
        with mock.patch.object(bench_common.time, "sleep", return_value=None):
            with self.assertRaises(TimeoutError):
                c.navigate(target, timeout_s=2.0)
        self.assertTrue(any("location.href" in e and "timeout_s" in kw for e, kw in seen))


def minimal_valid_contract() -> dict:
    return {
        "contract": "pdf-blitzkrieg/page-content",
        "version": 4,
        "meta": {
            "sourceUrl": "https://example.test/article",
            "captureMode": "semantic",
            "coverageClass": "U_sem",
            "trustedSurface": "",
            "envelope": {
                "colorSpace": "srgb",
                "strategy": "document",
                "interactionState": "visible",
                "stickyMode": "in-flow",
                "fixedMode": "once-ledger",
                "scrollLazyLoad": True,
                "lazyReturnToTop": True,
                "hCap": 20000,
                "pCap": 200,
                "coverageRatio": 1.0,
                "stopReason": "complete",
                "snapshotId": "snap-unit-1",
            },
            "risk": {"riskFeatures": [], "promptShown": False, "choiceSource": "benchmark-explicit"},
        },
        "losses": [],
        "attestation": {
            "scope": "contract-geometry",
            "status": "PASS",
            "textBboxCrossings": 0,
            "notes": [],
        },
        "resources": {},
        "pages": [
            {
                "blocks": [
                    {
                        "type": "layout",
                        "sourceWidth": 390,
                        "sourceHeight": 800,
                        "elements": [
                            {"type": "text", "x": 4, "y": 4, "width": 200, "height": 20, "text": "Hello", "color": "#111111", "fontSize": 16},
                        ],
                        "headings": [{"level": 1, "text": "Title", "y": 10}],
                        "formFields": [],
                        "links": [],
                        "destinations": [],
                    }
                ]
            }
        ],
    }


def _layout_block_with(headings_count: int = 0, fields_count: int = 0) -> dict:
    return {
        "type": "layout",
        "sourceWidth": 390,
        "sourceHeight": 800,
        "elements": [],
        "headings": [{"level": 2, "text": f"H{i}", "y": float(i % 700)} for i in range(headings_count)],
        "formFields": [
            {
                "name": f"field_{i}", "fieldType": "text", "value": "ok", "options": [],
                "rect": {"x": 1, "y": float(i % 700), "width": 100, "height": 20},
            }
            for i in range(fields_count)
        ],
        "links": [],
        "destinations": [],
    }


def _b64_for_exact_decoded_size(n: int) -> str:
    pad = (3 - (n % 3)) % 3
    b64_len = 4 * ((n + 2) // 3)
    return "A" * (b64_len - pad) + "=" * pad


class ValidateContractV4RulesTests(unittest.TestCase):
    def _assert_sample_fails(self, c: dict):
        s = rb.make_sample("unit-test", "unit", "U_sem", c, {}, {"baseCheck": True})
        self.assertFalse(s["checks"]["contractValidUnderV4Rules"])
        self.assertFalse(s["passed"])
        self.assertTrue(s["contractRuleErrors"])
        return s["contractRuleErrors"]

    def test_baseline_minimal_contract_valid(self):
        c = minimal_valid_contract()
        self.assertEqual(validate_contract_v4_rules(c), [])
        s = rb.make_sample("unit-test", "unit", "U_sem", c, {}, {"baseCheck": True})
        self.assertTrue(s["passed"])
        self.assertTrue(s["checks"]["contractValidUnderV4Rules"])

    def test_3_per_page_cumulative_headings_and_form_fields_limit(self):
        c = minimal_valid_contract()
        pg_blocks = c["pages"][0]["blocks"]
        pg_blocks[0] = _layout_block_with(headings_count=100)
        pg_blocks.append(_layout_block_with(headings_count=100))
        self.assertEqual(validate_contract_v4_rules(c), [])

        pg_blocks[0]["headings"] += [{"level": 2, "text": f"extra{i}", "y": 5.0} for i in range(10)]
        pg_blocks[1]["headings"] += [{"level": 2, "text": f"extraB{i}", "y": 5.0} for i in range(10)]
        errs = self._assert_sample_fails(c)
        self.assertTrue(any("headings" in e for e in errs), errs)

        c2 = minimal_valid_contract()
        c2["pages"][0]["blocks"] = [_layout_block_with(fields_count=100), _layout_block_with(fields_count=100)]
        self.assertEqual(validate_contract_v4_rules(c2), [])
        c2["pages"][0]["blocks"][0]["formFields"].append(dict(c2["pages"][0]["blocks"][0]["formFields"][0], name="extra_field"))
        errs2 = self._assert_sample_fails(c2)
        self.assertTrue(any("formFields" in e for e in errs2), errs2)

        # Separate pages each with 200 remain valid (limit is per PageContent page, not cross-page).
        c3 = minimal_valid_contract()
        c3["pages"] = [
            {"blocks": [_layout_block_with(headings_count=200, fields_count=200)]},
            {"blocks": [_layout_block_with(headings_count=200, fields_count=200)]},
        ]
        self.assertEqual(validate_contract_v4_rules(c3), [])

    def test_resources_explicit_falsy_values_rejected_but_missing_or_none_default(self):
        for bad_val in ([], "", False, 0, "x"):
            with self.subTest(resources=repr(bad_val)):
                c = minimal_valid_contract()
                c["resources"] = bad_val
                errs = validate_contract_v4_rules(c)
                self.assertIn("resources must be an object", errs)
                self._assert_sample_fails(c)
        for mode in ("missing", "none"):
            c = minimal_valid_contract()
            if mode == "missing":
                c.pop("resources", None)
            else:
                c["resources"] = None
            self.assertEqual(validate_contract_v4_rules(c), [])

    def test_global_headings_and_form_fields_2000_contract_limit(self):
        # 10 pages x 200 = 2000 stays legal (per-page 200 and total 2000 both respected).
        c_ok = minimal_valid_contract()
        c_ok["pages"] = [{"blocks": [_layout_block_with(headings_count=200, fields_count=200)]} for _ in range(10)]
        self.assertEqual(validate_contract_v4_rules(c_ok), [])

        # 11 pages x 200 = 2200 <= per-page 200 per page, but exceeds contract-wide 2000.
        c_h = minimal_valid_contract()
        c_h["pages"] = [{"blocks": [_layout_block_with(headings_count=200, fields_count=0)]} for _ in range(11)]
        errs_h = self._assert_sample_fails(c_h)
        self.assertTrue(any("total layout headings" in e and "2000" in e for e in errs_h), errs_h)

        c_f = minimal_valid_contract()
        c_f["pages"] = [{"blocks": [_layout_block_with(headings_count=0, fields_count=200)]} for _ in range(11)]
        errs_f = self._assert_sample_fails(c_f)
        self.assertTrue(any("total layout formFields" in e and "2000" in e for e in errs_f), errs_f)

    def test_4_contract_geometry_pass_text_bbox_crossings(self):
        for tbc, ok in ((0, True), (None, True), (1, False), (5, False)):
            with self.subTest(textBboxCrossings=tbc):
                c = minimal_valid_contract()
                c["attestation"]["textBboxCrossings"] = tbc
                if ok:
                    self.assertEqual(validate_contract_v4_rules(c), [])
                else:
                    errs = self._assert_sample_fails(c)
                    self.assertTrue(any("textBboxCrossings" in e for e in errs), errs)

        c_partial = minimal_valid_contract()
        c_partial["attestation"]["status"] = "PARTIAL"
        c_partial["attestation"]["textBboxCrossings"] = 3
        self.assertFalse(any("contradicts textBboxCrossings" in e for e in validate_contract_v4_rules(c_partial)))

    def test_156_default_scope_used_consistently_in_consistency_checks(self):
        # Omitted scope defaults to contract-geometry everywhere: PASS + crossings=1 must be rejected.
        for explicit_scope in (False, True):
            for tbc_mode in ("zero", "absent", "none", "one"):
                with self.subTest(explicit_scope=explicit_scope, tbc=tbc_mode):
                    c = minimal_valid_contract()
                    if explicit_scope:
                        c["attestation"]["scope"] = "contract-geometry"
                    else:
                        c["attestation"].pop("scope", None)
                    if tbc_mode == "zero":
                        c["attestation"]["textBboxCrossings"] = 0
                    elif tbc_mode == "absent":
                        c["attestation"].pop("textBboxCrossings", None)
                    elif tbc_mode == "none":
                        c["attestation"]["textBboxCrossings"] = None
                    else:
                        c["attestation"]["textBboxCrossings"] = 1
                    errs = validate_contract_v4_rules(c)
                    if tbc_mode == "one":
                        self.assertTrue(any("textBboxCrossings" in e for e in errs), f"omitted/default scope must reject crossings=1: {errs}")
                        self._assert_sample_fails(c)
                    else:
                        self.assertEqual(errs, [], f"crossings {tbc_mode} with contract-geometry scope must pass: {errs}")

        # Explicit reference-raster scope is not subject to contract-geometry crossings==0 rule,
        # and omitted scope must never be misclassified as reference-raster even with pixel metrics present.
        c_ref = minimal_valid_contract()
        c_ref["attestation"].update({
            "scope": "reference-raster", "referenceRasterizer": "pdfbox", "dpi": 96,
            "mad": 0.001, "deltaGt8Ratio": 0.0, "blankFallbacksAccepted": 0, "textBboxCrossings": 1,
        })
        self.assertEqual(validate_contract_v4_rules(c_ref), [], validate_contract_v4_rules(c_ref))

        c_bad_scope = minimal_valid_contract()
        c_bad_scope["attestation"]["scope"] = "bogus-scope"
        self.assertTrue(any("bad attestation scope" in e for e in validate_contract_v4_rules(c_bad_scope)))

    def test_form_optional_appearance_style_rules(self):
        base_field = {
            "name": "txt", "fieldType": "text", "value": "杭州",
            "rect": {"x": 5, "y": 50, "width": 120, "height": 24},
        }
        def with_field(**kw):
            f = dict(base_field)
            f.update(kw)
            c = minimal_valid_contract()
            b = c["pages"][0]["blocks"][0]
            b["type"] = "layout"
            b["sourceWidth"] = 400
            b["sourceHeight"] = 200
            b["elements"] = []
            b["headings"] = []
            b["formFields"] = [f]
            b.pop("runs", None)
            b.pop("text", None)
            return validate_contract_v4_rules(c)

        self.assertEqual(with_field(fontSize=15, color="#1e50c8", align="center"), [], with_field(fontSize=15, color="#1e50c8", align="center"))
        self.assertEqual(with_field(), [])
        self.assertTrue(with_field(fontSize=0.5))
        self.assertTrue(with_field(fontSize="15px"))
        self.assertTrue(with_field(color="red"))
        self.assertTrue(with_field(align="justify"))

    def test_saved_preference_risk_source_rules(self):
        def with_risk(**risk_kw):
            c = minimal_valid_contract()
            base = {"riskFeatures": ["canvas-present"], "promptShown": False, "selectedMode": "semantic", "choiceSource": "saved-preference", "limitationsPresented": True}
            base.update(risk_kw)
            c["meta"]["risk"] = base
            return c

        self.assertEqual(validate_contract_v4_rules(with_risk()), [], validate_contract_v4_rules(with_risk()))
        self.assertTrue(validate_contract_v4_rules(with_risk(promptShown=True)))
        self.assertTrue(validate_contract_v4_rules(with_risk(limitationsPresented=False)))
        self.assertTrue(validate_contract_v4_rules(with_risk(choiceSource="default-no-risk")))
        self.assertTrue(validate_contract_v4_rules(with_risk(choiceSource="not-a-source")))

    def test_5_option_control_and_del_chars_rejected(self):
        base_field = {
            "name": "choice", "fieldType": "dropdown", "value": "a", "options": ["a", "b"],
            "rect": {"x": 5, "y": 50, "width": 120, "height": 24},
        }
        for opt in ("b\x7f", "b\x00", "b\x01", "b\t"):
            with self.subTest(opt=repr(opt)):
                c = minimal_valid_contract()
                f = copy.deepcopy(base_field)
                f["options"] = ["a", opt]
                c["pages"][0]["blocks"][0]["formFields"] = [f]
                errs = self._assert_sample_fails(c)
                self.assertTrue(any("options contain control or DEL" in e for e in errs), errs)

        c = minimal_valid_contract()
        c["pages"][0]["blocks"][0]["formFields"] = [copy.deepcopy(base_field)]
        self.assertEqual(validate_contract_v4_rules(c), [])

    def test_6_dropdown_empty_options_with_nonempty_value_rejected(self):
        base_field = {
            "name": "dd", "fieldType": "dropdown", "value": "", "options": [],
            "rect": {"x": 5, "y": 50, "width": 120, "height": 24},
        }
        c_empty_ok = minimal_valid_contract()
        c_empty_ok["pages"][0]["blocks"][0]["formFields"] = [copy.deepcopy(base_field)]
        self.assertEqual(validate_contract_v4_rules(c_empty_ok), [])

        for bad_field in (
            dict(base_field, value="orphan-value"),
            dict(base_field, value="orphan-value", options=None),
        ):
            c = minimal_valid_contract()
            c["pages"][0]["blocks"][0]["formFields"] = [bad_field]
            errs = self._assert_sample_fails(c)
            self.assertTrue(any("non-empty value with empty options" in e for e in errs), errs)

        c_with_opts = minimal_valid_contract()
        c_with_opts["pages"][0]["blocks"][0]["formFields"] = [dict(base_field, value="a", options=["a", "b"])]
        self.assertEqual(validate_contract_v4_rules(c_with_opts), [])

    def test_20_resource_decoded_size_max_5mib(self):
        limit = 5 * 1024 * 1024
        exact_b64 = _b64_for_exact_decoded_size(limit)
        over_b64 = _b64_for_exact_decoded_size(limit + 4)
        self.assertEqual(bench_common._estimate_decoded_base64_bytes(exact_b64), limit)
        self.assertEqual(bench_common._estimate_decoded_base64_bytes(over_b64), limit + 4)

        c_exact = minimal_valid_contract()
        c_exact["resources"]["img://exact"] = {"mime": "image/png", "data": exact_b64}
        self.assertEqual(validate_contract_v4_rules(c_exact), [])

        c_over = minimal_valid_contract()
        c_over["resources"]["img://too-big"] = {"mime": "image/png", "data": over_b64}
        errs = self._assert_sample_fails(c_over)
        self.assertTrue(any("exceeds 5 MiB" in e and "img://too-big" in e for e in errs), errs)


class CdpSessionReconnectTests(unittest.TestCase):
    """Round-7 #137: closed CDP session between samples rebuilds cleanly without cascading failures."""

    def test_rebuild_between_samples_and_factory_failure_not_caught_by_sample_except(self):
        class FakeBrowser:
            def __init__(self, name, closed=False):
                self.name = name
                self._closed = closed
                self.close_calls = 0

            @property
            def is_closed(self):
                return self._closed

            def close(self):
                self.close_calls += 1
                self._closed = True

            def step(self):
                if self.is_closed:
                    raise RuntimeError("CDP WebSocket is closed")
                return "ok"

        b1 = FakeBrowser("b1")
        factory_calls = []

        def factory():
            factory_calls.append(1)
            return FakeBrowser(f"b{len(factory_calls) + 1}")

        # Sample 1 succeeds on b1; socket timeout closes b1 afterwards.
        self.assertEqual(b1.step(), "ok")
        b1._closed = True

        # Between sample 1 and sample 2: reconnect helper closes b1 and builds fresh b2 -> sample 2 succeeds (no cascade).
        cur, rebuilt = rb.rebuild_cdp_browser_if_closed(b1, factory)
        self.assertTrue(rebuilt)
        self.assertEqual(cur.name, "b2")
        self.assertEqual(b1.close_calls, 1)
        self.assertEqual(cur.step(), "ok")
        self.assertEqual(len(factory_calls), 1)

        # Still healthy before sample 3 -> no unnecessary rebuild.
        cur2, rebuilt2 = rb.rebuild_cdp_browser_if_closed(cur, factory)
        self.assertFalse(rebuilt2)
        self.assertIs(cur2, cur)
        self.assertEqual(cur2.step(), "ok")

        # When rebuild factory fails, raises CdpSessionRebuildError (BaseException, not Exception) so sample
        # `except Exception` handlers cannot swallow it into cascading per-sample failures.
        self.assertFalse(issubclass(rb.CdpSessionRebuildError, Exception))
        self.assertTrue(issubclass(rb.CdpSessionRebuildError, BaseException))
        cur._closed = True

        def bad_factory():
            raise RuntimeError("simulated chrome launch failure")

        with self.assertRaises(rb.CdpSessionRebuildError):
            try:
                rb.rebuild_cdp_browser_if_closed(cur, bad_factory)
            except Exception:
                self.fail("CdpSessionRebuildError must bypass sample-level except Exception")

    def test_157_report_chrome_ws_tracks_rebuilt_browser_session(self):
        class WsBrowser:
            def __init__(self, ws_url, closed=False):
                self.browser_ws_url = ws_url
                self._closed = closed

            @property
            def is_closed(self):
                return self._closed

            def close(self):
                self._closed = True

        old_b = WsBrowser("ws://127.0.0.1:1/devtools/browser/old-session")
        chrome_ws = rb.current_chrome_browser_ws(old_b)
        self.assertIn("old-session", chrome_ws)

        # Session closes; ensure_browser_open rebuilds and syncs chrome_ws; summary reads live URL.
        old_b.close()
        new_b = WsBrowser("ws://127.0.0.1:2/devtools/browser/new-session")
        cur, rebuilt = rb.rebuild_cdp_browser_if_closed(old_b, lambda: new_b)
        self.assertTrue(rebuilt)
        if rebuilt:
            chrome_ws = rb.current_chrome_browser_ws(cur, chrome_ws)
        self.assertEqual(chrome_ws, "ws://127.0.0.1:2/devtools/browser/new-session")
        # Summary-time resolution must never fall back to stale pre-rebuild URL while browser is alive.
        summary_ws = rb.current_chrome_browser_ws(cur, "ws://127.0.0.1:1/devtools/browser/old-session")
        self.assertEqual(summary_ws, cur.browser_ws_url)
        self.assertNotIn("old-session", summary_ws)
        # Fallback only used if current browser lacks a ws URL.
        self.assertEqual(rb.current_chrome_browser_ws(object(), "ws://fallback"), "ws://fallback")

    def test_cdp_chrome_is_closed_property(self):
        from types import SimpleNamespace

        obj = CdpChrome.__new__(CdpChrome)
        obj.cdp = SimpleNamespace(is_closed=False)
        obj.cdp_shot = SimpleNamespace(is_closed=False)
        obj.proc = SimpleNamespace(poll=lambda: None)
        self.assertFalse(obj.is_closed)

        obj.cdp.is_closed = True
        self.assertTrue(obj.is_closed)

        obj.cdp.is_closed = False
        obj.cdp_shot.is_closed = True
        self.assertTrue(obj.is_closed, "shot socket timeout close also marks browser session needing rebuild")

        obj.cdp_shot.is_closed = False
        obj.proc = SimpleNamespace(poll=lambda: 0)
        self.assertTrue(obj.is_closed)


if __name__ == "__main__":
    unittest.main()
