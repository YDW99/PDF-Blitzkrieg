# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 YDW99
"""Minimal dependency-free WebSocket client for Chrome DevTools Protocol (stdlib only).

Runs on its own TCP socket per instance, so HTTP server threads / Playwright binding callbacks
can issue native CDP commands without re-entering the Playwright event loop.
"""
import base64
import json
import os
import socket
import struct
import time
import urllib.parse
import urllib.request


class CdpWebSocket:
    def __init__(self, ws_url: str, timeout: float = 20.0):
        self._closed = False
        self._default_timeout = float(timeout) if timeout is not None else 20.0
        self._leftover = b""
        self._next_id = 1
        u = urllib.parse.urlparse(ws_url)
        self.sock = socket.create_connection((u.hostname, u.port or 80), timeout=timeout)
        try:
            self.sock.settimeout(timeout)
            path = (u.path or "/") + (("?" + u.query) if u.query else "")
            key = base64.b64encode(os.urandom(16)).decode("ascii")
            req = (
                f"GET {path} HTTP/1.1\r\n"
                f"Host: {u.hostname}:{u.port}\r\n"
                "Upgrade: websocket\r\n"
                "Connection: Upgrade\r\n"
                f"Sec-WebSocket-Key: {key}\r\n"
                "Sec-WebSocket-Version: 13\r\n\r\n"
            )
            self.sock.sendall(req.encode("ascii"))
            resp = b""
            while b"\r\n\r\n" not in resp:
                chunk = self.sock.recv(4096)
                if not chunk:
                    raise RuntimeError("CDP WS handshake closed prematurely")
                resp += chunk
            if b"101" not in resp.split(b"\r\n", 1)[0]:
                raise RuntimeError(f"CDP WS handshake failed: {resp[:120]!r}")
            self._leftover = resp.split(b"\r\n\r\n", 1)[1]
        except BaseException:
            self.close()
            raise

    @property
    def is_closed(self) -> bool:
        return bool(getattr(self, "_closed", True))

    def _read_exact(self, n: int, deadline: float | None = None, base_timeout: float | None = None) -> bytes:
        out = bytearray()
        if self._leftover:
            take = min(n, len(self._leftover))
            out.extend(self._leftover[:take])
            self._leftover = self._leftover[take:]
        while len(out) < n:
            if deadline is not None:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError("CDP WS frame read deadline exceeded")
                to = min(remaining, base_timeout) if base_timeout is not None else remaining
                self.sock.settimeout(max(1e-3, to))
            try:
                chunk = self.sock.recv(n - len(out))
            except TimeoutError:
                if deadline is not None and time.monotonic() < deadline:
                    continue
                raise
            if not chunk:
                raise ConnectionError("CDP WS socket closed mid-frame")
            out.extend(chunk)
        return bytes(out)

    def _send_frame(self, payload: bytes, opcode: int = 1) -> None:
        header = bytearray([0x80 | opcode])
        n = len(payload)
        if n < 126:
            header.append(0x80 | n)
        elif n < 65536:
            header.append(0x80 | 126)
            header.extend(struct.pack("!H", n))
        else:
            header.append(0x80 | 127)
            header.extend(struct.pack("!Q", n))
        mask = os.urandom(4)
        header.extend(mask)
        masked = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
        self.sock.sendall(bytes(header) + masked)

    def _recv_frame(self, deadline: float | None = None, base_timeout: float | None = None) -> tuple[int, bytes]:
        parts = []
        while True:
            b0, b1 = self._read_exact(2, deadline=deadline, base_timeout=base_timeout)
            fin = bool(b0 & 0x80)
            opcode = b0 & 0x0F
            masked = bool(b1 & 0x80)
            length = b1 & 0x7F
            if length == 126:
                length = struct.unpack("!H", self._read_exact(2, deadline=deadline, base_timeout=base_timeout))[0]
            elif length == 127:
                length = struct.unpack("!Q", self._read_exact(8, deadline=deadline, base_timeout=base_timeout))[0]
            mask = self._read_exact(4, deadline=deadline, base_timeout=base_timeout) if masked else None
            data = self._read_exact(length, deadline=deadline, base_timeout=base_timeout)
            if mask:
                data = bytes(b ^ mask[i % 4] for i, b in enumerate(data))
            if opcode == 9:  # ping -> pong
                self._send_frame(data, opcode=10)
                continue
            if opcode == 10:
                continue
            parts.append(data)
            if fin:
                return opcode, b"".join(parts)

    def call(self, method: str, params: dict | None = None, timeout_s: float | None = None) -> dict:
        if self._closed:
            raise RuntimeError("CDP WebSocket is closed")
        sock_timeout = self.sock.gettimeout()
        base_timeout = float(sock_timeout) if sock_timeout is not None else (self._default_timeout or 30.0)
        if base_timeout <= 0:
            base_timeout = 30.0
        call_timeout = float(timeout_s) if timeout_s is not None else base_timeout
        if call_timeout <= 0:
            raise ValueError("timeout_s must be positive")
        deadline = time.monotonic() + call_timeout
        mid = self._next_id
        self._next_id += 1
        try:
            try:
                remaining_send = deadline - time.monotonic()
                if remaining_send <= 0:
                    self.close()
                    raise TimeoutError(f"CDP call {method} timed out after {call_timeout}s during send")
                self.sock.settimeout(max(1e-3, remaining_send))
                self._send_frame(json.dumps({"id": mid, "method": method, "params": params or {}}).encode("utf-8"))
            except BaseException as exc:
                self.close()
                if isinstance(exc, TimeoutError):
                    raise TimeoutError(f"CDP call {method} timed out after {call_timeout}s during send") from exc
                raise
            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    self.close()
                    raise TimeoutError(f"CDP call {method} timed out after {call_timeout}s")
                try:
                    opcode, raw = self._recv_frame(deadline=deadline, base_timeout=base_timeout)
                except BaseException as exc:
                    self.close()
                    if isinstance(exc, TimeoutError):
                        raise TimeoutError(f"CDP call {method} timed out after {call_timeout}s") from exc
                    raise
                if opcode != 1:
                    continue
                msg = json.loads(raw.decode("utf-8"))
                if msg.get("id") == mid:
                    if "error" in msg:
                        raise RuntimeError(f"CDP error on {method}: {msg['error']}")
                    return msg.get("result", {})
        finally:
            if not self._closed:
                try:
                    self.sock.settimeout(sock_timeout)
                except Exception:
                    pass

    def close(self) -> None:
        self._closed = True
        sock = getattr(self, "sock", None)
        if sock is not None:
            try:
                sock.close()
            except Exception:
                pass


def connect_browser_targets(http_port: int, page_url_substr: str | None = None, timeout: float = 20.0) -> CdpWebSocket:
    url = f"http://127.0.0.1:{http_port}/json/list"
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(url, timeout=10) as r:
        targets = json.loads(r.read().decode("utf-8"))
    pages = [t for t in targets if t.get("type") == "page"]
    if page_url_substr:
        pages = [t for t in pages if page_url_substr in t.get("url", "")] or pages
    if not pages:
        raise RuntimeError(f"No page target on CDP http port {http_port}: {targets}")
    ws_url = pages[0]["webSocketDebuggerUrl"]
    cdp = CdpWebSocket(ws_url, timeout=timeout)
    cdp.call("Page.enable")
    return cdp
