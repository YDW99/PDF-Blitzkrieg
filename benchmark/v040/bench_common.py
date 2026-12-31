#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 YDW99
"""Shared helpers for benchmark/v040 (local dual-origin server, Chrome CDP, PDFBox/PyMuPDF audit).

All evidence produced by benchmark/v040 is explicitly labelled EVIDENCE_BASIS:
reconstructed from v4 text descriptions — NOT a rerun of the original evidence bundle.
"""
import base64
import glob
import hashlib
import http.server
import io
import json
import math
import os
import re
from pathlib import Path
import shutil
import socketserver
import subprocess
import threading
import time

import numpy as np
from PIL import Image
import pymupdf

REPO = Path(__file__).resolve().parents[2]
V040_DIR = Path(__file__).resolve().parent
SITE_DIR = V040_DIR / "site"
RESULTS_DIR = V040_DIR / "results"
ARTIFACTS_DIR = REPO / "scratch/artifacts/v040"
EVIDENCE_BASIS = "非原始证据包重跑（按 v4 文字描述重建；原始 v0.4.0-plan 证据目录不在本机）"
CHROME_DEFAULT = "/root/.cache/puppeteer/chrome/linux-160.0.8195.19/chrome-linux64/chrome"
JDK17_BIN = Path("/root/.local/share/mise/installs/java/17.0.21.1+2/bin")
GRADLE_MODULES = Path("/tmp/toolchain/gradle-home/caches/modules-2/files-2.1")


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    return sha256_bytes(Path(path).read_bytes())


def find_chrome() -> str:
    env = os.environ.get("CHROMIUM_PATH")
    if env and os.path.isfile(env) and os.access(env, os.X_OK):
        return env
    if os.path.isfile(CHROME_DEFAULT) and os.access(CHROME_DEFAULT, os.X_OK):
        return CHROME_DEFAULT
    hits = sorted(glob.glob("/root/.cache/puppeteer/chrome/*/chrome-linux*/chrome"), reverse=True)
    if hits:
        return hits[0]
    raise RuntimeError("Chrome 160 binary not found; set CHROMIUM_PATH")


def browser_launch_args() -> list[str]:
    return [
        "--no-sandbox",
        "--disable-dev-shm-usage",
        "--no-proxy-server",
        "--enable-unsafe-swiftshader",
        "--use-angle=swiftshader",
        "--disable-background-timer-throttling",
        "--disable-renderer-backgrounding",
    ]


def build_browser_bundle() -> Path:
    env = dict(os.environ, NO_PROXY="127.0.0.1,localhost", no_proxy="127.0.0.1,localhost")
    subprocess.run(["node", str(REPO / "userscript/scripts/build-test.mjs")], cwd=str(REPO / "userscript"), check=True, timeout=90, env=env)
    bundle = REPO / "userscript/test/.build/e2e-browser.js"
    if not bundle.is_file():
        raise RuntimeError("e2e-browser.js bundle missing after build-test.mjs")
    return bundle


class QuietThreadingHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def make_png_bytes(color, size=(96, 64)) -> bytes:
    im = Image.new("RGB", size, color)
    buf = io.BytesIO()
    im.save(buf, format="PNG")
    return buf.getvalue()


def start_site_servers():
    """Start two loopback HTTP servers on distinct ports (= distinct origins).

    - /icons.svg and /cors-img.png carry Access-Control-Allow-Origin: *.
    - /cross-pixel.png intentionally carries NO CORS header so drawImage() taints a canvas.
    - /lazy-<n>.png returns distinct coloured PNGs to test scroll-triggered lazy loading.
    """
    STATE = {"A": 0, "B": 0}

    class Handler(http.server.SimpleHTTPRequestHandler):
        server_role = "A"

        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(SITE_DIR), **kwargs)

        def _send_bytes(self, status, ctype, data, cors=False):
            self.send_response(status)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            if cors:
                self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            role = getattr(self.server, "role", "A")
            if self.path.startswith("/__cdp_shot__"):
                shot_cdp = getattr(self.server, "shot_cdp", None)
                if shot_cdp is None:
                    self._send_bytes(503, "application/json", b'{"error":"no cdp shot attached"}')
                    return
                try:
                    if getattr(shot_cdp, "is_closed", False):
                        raise RuntimeError("CDP screenshot WebSocket is closed")
                    info = shot_cdp.call("Runtime.evaluate", {
                        "expression": "(() => { const vw = document.documentElement.clientWidth || window.innerWidth, vh = document.documentElement.clientHeight || window.innerHeight; return {sx:window.scrollX, sy:window.scrollY, vw, vh, dpr:window.devicePixelRatio}; })()",
                        "returnByValue": True,
                    })["result"]["value"]
                    # clip is in page (document) coordinates; clipping to the live viewport client box
                    # with captureBeyondViewport=False captures real composited viewport pixels without
                    # native vertical/horizontal scrollbar tracks or thumbs.
                    shot = shot_cdp.call("Page.captureScreenshot", {
                        "format": "png",
                        "captureBeyondViewport": False,
                        "clip": {"x": info["sx"], "y": info["sy"], "width": info["vw"], "height": info["vh"], "scale": 1},
                    })
                    raw = base64.b64decode(shot["data"])
                    w, h = Image.open(io.BytesIO(raw)).size
                    payload = {
                        "dataUrl": "data:image/png;base64," + shot["data"],
                        "width": w, "height": h,
                        "scrollX": float(info["sx"]), "scrollY": float(info["sy"]),
                        "viewportWidth": float(info["vw"]), "viewportHeight": float(info["vh"]),
                    }
                    self._send_bytes(200, "application/json", json.dumps(payload).encode("utf-8"))
                except Exception as exc:
                    self._send_bytes(500, "application/json", json.dumps({"error": str(exc)}).encode("utf-8"))
                return
            if self.path.startswith("/cross-pixel.png"):
                self._send_bytes(200, "image/png", make_png_bytes((30, 110 + (17 % 100), 230), (120, 80)), cors=False)
                return
            if self.path.startswith("/cors-img.png"):
                self._send_bytes(200, "image/png", make_png_bytes((220, 60, 90), (120, 80)), cors=True)
                return
            if self.path.startswith("/lazy-"):
                try:
                    n = int(self.path.split("/lazy-")[1].split(".")[0].split("?")[0])
                except Exception:
                    n = 0
                self._send_bytes(200, "image/png", make_png_bytes(((40 * n) % 255, (90 * n) % 255, (150 + 23 * n) % 255), (120, 80)), cors=False)
                return
            if self.path.startswith("/icons.svg"):
                svg = b'<svg xmlns="http://www.w3.org/2000/svg"><symbol id="s" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#e0245e"/></symbol></svg>'
                self._send_bytes(200, "image/svg+xml", svg, cors=True)
                return
            path_only = self.path.split("?", 1)[0].lstrip("/")
            if not path_only:
                self._send_bytes(200, "text/html; charset=utf-8", b"<!doctype html><title>Index</title><p>v040 local site</p>")
                return
            candidate = (SITE_DIR / path_only).resolve()
            if not str(candidate).startswith(str(SITE_DIR.resolve())) or not candidate.is_file():
                self._send_bytes(404, "text/plain", b"not found")
                return
            if candidate.suffix.lower() == ".html":
                html = candidate.read_text(encoding="utf-8")
                html = html.replace("__ORIGIN_B__", f"http://127.0.0.1:{servers[1].server_address[1]}")
                html = html.replace("__ORIGIN_A__", f"http://127.0.0.1:{servers[0].server_address[1]}")
                ctype = "text/html; charset=utf-8"
                self._send_bytes(200, ctype, html.encode("utf-8"), cors=False)
            else:
                ctype = "application/octet-stream"
                if candidate.suffix.lower() == ".png":
                    ctype = "image/png"
                self._send_bytes(200, ctype, candidate.read_bytes(), cors=False)

        def log_message(self, *args):
            pass

    servers = [QuietThreadingHTTPServer(("127.0.0.1", 0), Handler) for _ in range(2)]
    servers[0].role = "A"
    servers[1].role = "B"
    threads = []
    for s in servers:
        t = threading.Thread(target=s.serve_forever, daemon=True)
        t.start()
        threads.append(t)
    return servers, f"http://127.0.0.1:{servers[0].server_address[1]}", f"http://127.0.0.1:{servers[1].server_address[1]}"


def stop_site_servers(servers):
    for s in servers:
        try:
            s.shutdown()
            s.server_close()
        except Exception:
            pass


def find_gradle_jar(patterns: list[str]) -> list[str]:
    found = []
    for pattern in patterns:
        hits = sorted(str(p) for p in GRADLE_MODULES.glob(pattern)) if GRADLE_MODULES.is_dir() else []
        if hits:
            found.append(hits[0])
            break
    return found


def pdfbox_classpath() -> str:
    jars = []
    for group, art, ver in [
        ("org.apache.pdfbox", "pdfbox", "2.0.31"),
        ("org.apache.pdfbox", "fontbox", "2.0.31"),
        ("commons-logging", "commons-logging", "1.2"),
    ]:
        hits = sorted(GRADLE_MODULES.glob(f"{group}/{art}/{ver}/*/{art}-{ver}.jar"))
        if not hits:
            local_m2 = Path.home() / ".m2" / "repository" / group.replace(".", "/") / art / ver
            direct = local_m2 / f"{art}-{ver}.jar"
            if direct.is_file():
                hits = [direct]
        if not hits:
            raise RuntimeError(f"Missing cached jar for {group}:{art}:{ver}")
        jars.append(str(hits[0]))
    return ":".join(jars)


def compile_java_tool():
    ARTIFACTS_DIR.mkdir(parents=True, exist_ok=True)
    src = V040_DIR / "java/RasterPdfTool.java"
    classes_dir = ARTIFACTS_DIR / "java-classes"
    marker = classes_dir / ".source-sha256"
    cp = pdfbox_classpath()
    expected_marker = sha256_file(src) + "|" + cp
    classes_dir.mkdir(parents=True, exist_ok=True)
    if not marker.is_file() or marker.read_text() != expected_marker or not (classes_dir / "RasterPdfTool.class").is_file():
        for old in classes_dir.glob("*.class"):
            old.unlink()
        javac = str(JDK17_BIN / "javac")
        subprocess.run([javac, "-encoding", "UTF-8", "-cp", cp, "-d", str(classes_dir), str(src)], check=True, timeout=60)
        marker.write_text(expected_marker)
    java_cmd = [str(JDK17_BIN / "java"), "-Djava.awt.headless=true", "-cp", f"{classes_dir}:{cp}", "RasterPdfTool"]
    return java_cmd


def b64s(text: str) -> str:
    return base64.b64encode(text.encode("utf-8")).decode("ascii")


def b64d(text: str) -> str:
    return base64.b64decode(text.encode("ascii")).decode("utf-8")


def load_rgb(path: Path) -> np.ndarray:
    im = Image.open(path).convert("RGB")
    return np.asarray(im, dtype=np.int16)


def load_rgb_from_bytes(data: bytes) -> np.ndarray:
    im = Image.open(io.BytesIO(data)).convert("RGB")
    return np.asarray(im, dtype=np.int16)


def mad_and_delta(a: np.ndarray, b: np.ndarray) -> dict:
    h = min(a.shape[0], b.shape[0])
    w = min(a.shape[1], b.shape[1])
    aa = a[:h, :w, :3].astype(np.int32)
    bb = b[:h, :w, :3].astype(np.int32)
    diff = np.abs(aa - bb)
    mad255 = float(diff.mean()) if diff.size else 0.0
    pix_max = diff.max(axis=2) if diff.ndim == 3 else diff
    delta_ratio = float((pix_max > 8).sum() / pix_max.size) if pix_max.size else 0.0
    luma_b = 0.2126 * bb[:, :, 0] + 0.7152 * bb[:, :, 1] + 0.0722 * bb[:, :, 2]
    return {
        "comparedWidthPx": w,
        "comparedHeightPx": h,
        "shapeExactMatch": bool(a.shape[0] == b.shape[0] and a.shape[1] == b.shape[1]),
        "aShape": list(a.shape[:2]),
        "bShape": list(b.shape[:2]),
        "mad255": mad255,
        "madNormalized": mad255 / 255.0,
        "deltaGt8Ratio": delta_ratio,
        "refLumaStd": float(luma_b.std()),
        "pdfRenderOrangePixels": int(((aa[:, :, 0] > 200) & (aa[:, :, 1] > 50) & (aa[:, :, 1] < 180) & (aa[:, :, 2] < 90)).sum()),
        "refOrangePixels": int(((bb[:, :, 0] > 200) & (bb[:, :, 1] > 50) & (bb[:, :, 1] < 180) & (bb[:, :, 2] < 90)).sum()),
    }


def run_pdf_pack_and_render(pdf_jobs: list[dict]) -> dict:
    """Package & audit PDFs using Java PDFBox 2.0.31 + PyMuPDF overlay text.

    Each job: {
      key, checkEVis (default True), textRenderMode ('invisible'|'visible', default 'invisible'),
      dpi (default 72.0), specPages: [{
        imagePath (Path|None for full-page raster bg), refImagePath (Path for reference pixels, optional),
        widthPt, heightPt,
        rects: [{x, y, width, height, color}],
        links: [{x, y, width, height, uri}],
        bookmarks: [{level, title, y}],
        overlayTexts: [{x, yTop, text, fontSize, color}],
        images: [{path, x, y, width, height}],
      }]
    }
    """
    ARTIFACTS_DIR.mkdir(parents=True, exist_ok=True)
    pack_dir = ARTIFACTS_DIR / "pdfs"
    pack_dir.mkdir(parents=True, exist_ok=True)

    spec_paths = []
    job_meta = {}
    for job in pdf_jobs:
        key = job["key"]
        jdir = ARTIFACTS_DIR / key
        jdir.mkdir(parents=True, exist_ok=True)
        for old_png in (jdir / "render").glob("*.png") if (jdir / "render").is_dir() else []:
            old_png.unlink()
        base_pdf = str(jdir / "base.pdf")
        spec_file = jdir / "pack.spec"
        lines = ["PDF " + b64s(base_pdf)]
        for p in job["specPages"]:
            bg = str(Path(p["imagePath"]).resolve()) if p.get("imagePath") else "NONE"
            lines.append(f"PAGE {p['widthPt']:.4f} {p['heightPt']:.4f} " + b64s(bg))
            for r in p.get("rects", []):
                c = (r.get("color") or "#FFFFFF").lstrip("#")
                if len(c) == 8:  # #AARRGGBB -> use RGB part (fill alpha approximated by solid rect in harness rect layer)
                    c = c[2:]
                if len(c) != 6:
                    c = "FFFFFF"
                lines.append(f"RECT {r['x']:.3f} {r['y']:.3f} {r['width']:.3f} {r['height']:.3f} {c}")
            for l in p.get("links", []):
                if l.get("uri"):
                    lines.append(f"LINK {l['x']:.3f} {l['y']:.3f} {l['width']:.3f} {l['height']:.3f} " + b64s(l["uri"]))
            for bm in p.get("bookmarks", []):
                lines.append(f"BOOKMARK {int(bm['level'])} {bm['y']:.3f} " + b64s(bm["title"]))
        lines.append("END")
        spec_file.write_text("\n".join(lines) + "\n", encoding="utf-8")
        spec_paths.append(str(spec_file))
        job_meta[key] = {"job": job, "basePdf": base_pdf, "jdir": jdir, "dpi": float(job.get("dpi", 72.0))}

    list_file = ARTIFACTS_DIR / f"pack-jobs-{len(pdf_jobs)}.txt"
    list_file.write_text("\n".join(spec_paths) + "\n", encoding="utf-8")
    java_cmd = compile_java_tool()
    proc = subprocess.run(java_cmd + ["packJobs", str(list_file)], capture_output=True, text=True, timeout=120)
    if proc.returncode != 0:
        raise RuntimeError(f"PDFBox packJobs failed: {proc.stderr[-2000:]}\n{proc.stdout[-1500:]}")

    render_lines = []
    for key, meta in job_meta.items():
        job = meta["job"]
        text_mode = job.get("textRenderMode", "invisible")
        render_mode = 3 if text_mode == "invisible" else 0
        doc = pymupdf.open(meta["basePdf"])
        for i, page in enumerate(doc):
            if i >= len(job["specPages"]):
                continue
            sp = job["specPages"][i]
            for im_spec in sp.get("images", []):
                p = im_spec.get("path")
                if not p or not Path(p).is_file():
                    continue
                rect = pymupdf.Rect(float(im_spec["x"]), float(im_spec["y"]), float(im_spec["x"] + im_spec["width"]), float(im_spec["y"] + im_spec["height"]))
                try:
                    page.insert_image(rect, filename=str(p))
                except Exception:
                    pass
            # Harness text layer layout: PyMuPDF's built-in china-s CJK font uses 1em full-width advance
            # for ASCII too, so unwrapped insert_text overflows page width and truncates characters.
            # Wrap by measured font width and flow non-overlapping lines sequentially so both MuPDF and
            # PDFBox extract every character without interleaving/clipping.
            next_free_top = 0.0
            for t in sp.get("overlayTexts", []):
                txt = (t.get("text") or "").replace("\r", " ").replace("\n", " ")[:1000]
                if not txt.strip():
                    continue
                x = float(t.get("x", 0))
                x_clamped = max(0.0, min(page.rect.width - 20.0, x))
                y_top = float(t.get("yTop", 0))
                fs = max(4.0, min(64.0, float(t.get("fontSize", 10))))
                line_h = fs * 1.25
                avail_w = max(20.0, page.rect.width - x_clamped - 2.0)
                wrapped = []
                buf = ""
                for ch in txt:
                    cand = buf + ch
                    if buf and pymupdf.get_text_length(cand, fontname="china-s", fontsize=fs) > avail_w:
                        wrapped.append(buf)
                        buf = ch.lstrip() if ch == " " else ch
                    else:
                        buf = cand
                if buf:
                    wrapped.append(buf)
                y_line_top = max(y_top, next_free_top)
                color = (0.0, 0.0, 0.0)
                chex = (t.get("color") or "#000000").lstrip("#")
                if render_mode == 0 and len(chex) in (6, 8):
                    rgbpart = chex[-6:]
                    color = (int(rgbpart[0:2], 16) / 255.0, int(rgbpart[2:4], 16) / 255.0, int(rgbpart[4:6], 16) / 255.0)
                for sub in wrapped:
                    baseline = min(page.rect.height - 1.0, y_line_top + fs * 0.85)
                    if baseline <= fs * 0.5:
                        baseline = fs * 0.85
                    page.insert_text(
                        (x_clamped, baseline),
                        sub, fontname="china-s", fontsize=fs, render_mode=render_mode, color=color,
                    )
                    y_line_top += line_h
                    next_free_top = max(next_free_top, y_line_top)
        final_pdf = str(meta["jdir"] / "final.pdf")
        doc.save(final_pdf)
        doc.close()
        meta["finalPdf"] = final_pdf
        render_lines.append(b64s(final_pdf) + " " + b64s(str(meta["jdir"] / "render")) + " " + str(meta["dpi"]))

    render_list = ARTIFACTS_DIR / f"render-jobs-{len(pdf_jobs)}.txt"
    render_list.write_text("\n".join(render_lines) + "\n", encoding="utf-8")
    proc2 = subprocess.run(java_cmd + ["renderJobs", str(render_list)], capture_output=True, text=True, timeout=120)
    if proc2.returncode != 0:
        raise RuntimeError(f"PDFBox renderJobs failed: {proc2.stderr[-2000:]}\n{proc2.stdout[-1500:]}")

    results = {}
    for key, meta in job_meta.items():
        job = meta["job"]
        check_evis = bool(job.get("checkEVis", True))
        final_pdf = meta["finalPdf"]
        pdf_sha = sha256_file(Path(final_pdf))
        pdf_bytes = Path(final_pdf).stat().st_size
        doc = pymupdf.open(final_pdf)
        page_audits = []
        all_pymu_text = []
        max_media_h_pt = 0.0
        max_media_w_pt = 0.0
        uri_links_total = 0
        goto_links_total = 0
        all_pass_pymu = True
        all_pass_pdfbox = True
        any_pixel_compared = False

        for i in range(doc.page_count):
            page = doc[i]
            pr = page.rect
            max_media_h_pt = max(max_media_h_pt, float(pr.height))
            max_media_w_pt = max(max_media_w_pt, float(pr.width))
            links = page.get_links()
            uri_links_total += sum(1 for l in links if l.get("kind") == pymupdf.LINK_URI)
            goto_links_total += sum(1 for l in links if l.get("kind") in (pymupdf.LINK_GOTO, pymupdf.LINK_NAMED))
            text = page.get_text("text")
            all_pymu_text.append(text)

            sp = job["specPages"][i]
            ref_p = sp.get("refImagePath") or sp.get("imagePath")
            pm_metrics = None
            pb_metrics = None
            cross_metrics = None
            pymu_ok = None
            pdfbox_ok = None
            if ref_p and Path(ref_p).is_file():
                any_pixel_compared = True
                pix = page.get_pixmap(dpi=int(round(meta["dpi"])), colorspace=pymupdf.csRGB, alpha=False)
                pm_arr = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, pix.n)[:, :, :3].astype(np.int16)
                ref_arr = load_rgb(ref_p)
                pm_metrics = mad_and_delta(pm_arr, ref_arr)
                pb_png_path = meta["jdir"] / "render" / f"pdfbox-page-{i}.png"
                pb_arr = load_rgb(pb_png_path) if pb_png_path.is_file() else np.zeros_like(ref_arr)
                pb_metrics = mad_and_delta(pb_arr, ref_arr)
                cross_metrics = mad_and_delta(pm_arr, pb_arr)
                pymu_ok = check_evis and pm_metrics["shapeExactMatch"] and pm_metrics["madNormalized"] <= (1.0 / 255.0) and pm_metrics["deltaGt8Ratio"] <= 0.001
                pdfbox_ok = check_evis and pb_metrics["shapeExactMatch"] and pb_metrics["madNormalized"] <= (1.0 / 255.0) and pb_metrics["deltaGt8Ratio"] <= 0.001
                if check_evis:
                    all_pass_pymu = all_pass_pymu and pymu_ok
                    all_pass_pdfbox = all_pass_pdfbox and pdfbox_ok
            page_audits.append({
                "pageIndex": i,
                "mediaBoxWidthPt": round(float(pr.width), 3),
                "mediaBoxHeightPt": round(float(pr.height), 3),
                "pixelCompared": pm_metrics is not None,
                "pymupdf": pm_metrics,
                "pdfboxRenderer": pb_metrics,
                "pymupdfVsPdfboxCrossRasterizer": cross_metrics,
                "pymupdfEVisPass": pymu_ok,
                "pdfboxEVisPass": pdfbox_ok,
                "uriLinks": sum(1 for l in links if l.get("kind") == pymupdf.LINK_URI),
            })
        toc = doc.get_toc(simple=True)
        toc_titles = [t[1] for t in toc]
        full_text = "".join(all_pymu_text)
        pb_text_path = meta["jdir"] / "render/pdfbox-text.txt"
        pb_text = pb_text_path.read_text(encoding="utf-8") if pb_text_path.is_file() else ""
        doc.close()

        expected_snippets = []
        for sp in job["specPages"]:
            for t in sp.get("overlayTexts", []):
                s_t = " ".join((t.get("text") or "").split()).strip()
                if len(s_t) >= 4:
                    expected_snippets.append(s_t)
        compact_py = "".join(full_text.split())
        compact_pb = "".join(pb_text.split())
        hit_py = sum(1 for s_t in expected_snippets if "".join(s_t.split()) in compact_py)
        hit_pb = sum(1 for s_t in expected_snippets if "".join(s_t.split()) in compact_pb)
        overlay_recall_py = (hit_py / len(expected_snippets)) if expected_snippets else None
        overlay_recall_pb = (hit_pb / len(expected_snippets)) if expected_snippets else None

        expected_bms = [b["title"] for sp in job["specPages"] for b in sp.get("bookmarks", [])]
        bookmark_match = (toc_titles == expected_bms) if expected_bms else (len(toc_titles) == 0)

        results[key] = {
            "finalPdfPath": final_pdf,
            "finalPdfSha256": pdf_sha,
            "finalPdfBytes": pdf_bytes,
            "pageCount": len(page_audits),
            "eVisApplicable": check_evis,
            "pixelComparedPages": sum(1 for p in page_audits if p["pixelCompared"]),
            "maxMediaBoxHeightPt": round(max_media_h_pt, 3),
            "maxMediaBoxWidthPt": round(max_media_w_pt, 3),
            "mediaBoxBelow14400Pt": max_media_h_pt < 14400.0,
            "mediaBoxWithin13999_5Pt": max_media_h_pt <= 13999.5,
            "pymupdfAllPagesEVisPass": all_pass_pymu if (check_evis and any_pixel_compared) else None,
            "pdfboxAllPagesEVisPass": all_pass_pdfbox if (check_evis and any_pixel_compared) else None,
            "worstMADNormalized": max((p["pymupdf"]["madNormalized"] for p in page_audits if p["pymupdf"]), default=None),
            "worstMAD255": max((p["pymupdf"]["mad255"] for p in page_audits if p["pymupdf"]), default=None),
            "worstDeltaGt8Ratio": max((p["pymupdf"]["deltaGt8Ratio"] for p in page_audits if p["pymupdf"]), default=None),
            "pdfboxWorstMADNormalized": max((p["pdfboxRenderer"]["madNormalized"] for p in page_audits if p["pdfboxRenderer"]), default=None),
            "pdfboxWorstDeltaGt8Ratio": max((p["pdfboxRenderer"]["deltaGt8Ratio"] for p in page_audits if p["pdfboxRenderer"]), default=None),
            "crossRasterizerWorstMADNormalized": max((p["pymupdfVsPdfboxCrossRasterizer"]["madNormalized"] for p in page_audits if p["pymupdfVsPdfboxCrossRasterizer"]), default=None),
            "uriLinkAnnotations": uri_links_total,
            "gotoLinkAnnotations": goto_links_total,
            "bookmarkTitles": toc_titles,
            "bookmarkCount": len(toc_titles),
            "bookmarksMatchExpected": bookmark_match,
            "replacementCharCountPyMuPDF": full_text.count("\ufffd"),
            "replacementCharCountPdfBox": pb_text.count("\ufffd"),
            "overlaySnippetCount": len(expected_snippets),
            "overlayRecallPyMuPDF": overlay_recall_py,
            "overlayRecallPdfBox": overlay_recall_pb,
            "extractedTextCharCountPyMuPDF": len(compact_py),
            "extractedTextPreview": full_text[:300],
            "pageAudits": page_audits,
        }
    return results


import select
import sys as _sys
_sys.path.insert(0, str(V040_DIR))
from cdp_ws import CdpWebSocket  # noqa: E402


class CdpChrome:
    """Pure-CDP Chrome driver (no Playwright): separate sockets for control and screenshot capture."""

    def __init__(self, bundle_path: Path, viewport=(390, 844)):
        self.chrome_bin = find_chrome()
        self.proc = None
        self.cdp = None
        self.cdp_shot = None
        self.profile_dir = Path(f"/tmp/pdfb-v040-profile-{os.getpid()}")
        if self.profile_dir.exists():
            shutil.rmtree(self.profile_dir, ignore_errors=True)
        self.profile_dir.mkdir(parents=True, exist_ok=True)
        args = [
            self.chrome_bin,
            "--headless=new",
            "--no-sandbox",
            "--disable-dev-shm-usage",
            "--no-proxy-server",
            "--enable-unsafe-swiftshader",
            "--use-angle=swiftshader",
            "--disable-background-timer-throttling",
            "--disable-renderer-backgrounding",
            f"--user-data-dir={self.profile_dir}",
            "--remote-debugging-port=0",
            "about:blank",
        ]
        try:
            self.proc = subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
            self.port = None
            self.browser_ws_url = None
            deadline = time.monotonic() + 20
            while time.monotonic() < deadline:
                r, _, _ = select.select([self.proc.stderr], [], [], 0.5)
                if r:
                    line = self.proc.stderr.readline()
                    if "DevTools listening on ws://" in line:
                        self.browser_ws_url = line.strip().split("DevTools listening on ")[1]
                        self.port = int(self.browser_ws_url.split("//")[1].split("/")[0].split(":")[1])
                        break
            if not self.port:
                raise RuntimeError("Chrome did not expose DevTools ws URL")
            self.version_info = self._http_json(f"http://127.0.0.1:{self.port}/json/version")
            targets = self._http_json(f"http://127.0.0.1:{self.port}/json/list")
            page_target = next(t for t in targets if t.get("type") == "page")
            self.target_id = page_target["id"]
            ws_url = page_target["webSocketDebuggerUrl"]
            self.cdp = CdpWebSocket(ws_url, timeout=60)
            self.cdp_shot = CdpWebSocket(ws_url, timeout=60)
            self.cdp.call("Page.enable")
            self.cdp.call("Runtime.enable")
            self.cdp_shot.call("Page.enable")
            self.cdp.call("Emulation.setDeviceMetricsOverride", {
                "width": int(viewport[0]), "height": int(viewport[1]), "deviceScaleFactor": 1, "mobile": False,
            })
            bundle_text = Path(bundle_path).read_text(encoding="utf-8")
            self.cdp.call("Page.addScriptToEvaluateOnNewDocument", {"source": bundle_text})
        except BaseException:
            self.close()
            raise

    @staticmethod
    def _http_json(url: str):
        import urllib.request
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(url, timeout=10) as r:
            return json.loads(r.read().decode("utf-8"))

    def attach_http_server_shot(self, servers):
        # server A serves /__cdp_shot__ via our independent cdp_shot socket.
        servers[0].shot_cdp = self.cdp_shot

    def navigate(self, url: str, timeout_s: float = 20.0):
        from urllib.parse import urlsplit
        if getattr(self.cdp, "is_closed", False):
            raise RuntimeError("CDP WebSocket is closed")
        nav_res = self.cdp.call("Page.navigate", {"url": url})
        if isinstance(nav_res, dict) and nav_res.get("errorText"):
            err_code = re.sub(r"[^A-Za-z0-9_.:-]", "", str(nav_res["errorText"]))[:80] or "UNKNOWN"
            raise RuntimeError(f"Page.navigate failed with errorText={err_code}")

        # #155: pass the remaining navigation budget into every Runtime.evaluate so a blocked
        # renderer cannot stall polling past timeout_s by the default 60s evaluate timeout.
        deadline = time.monotonic() + timeout_s
        complete = False
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            try:
                ready = self.evaluate("document.readyState === 'complete'", timeout_s=remaining)
            except TimeoutError as exc:
                raise TimeoutError(f"Navigation did not reach readyState complete within {timeout_s}s") from exc
            if ready is True:
                complete = True
                break
            time.sleep(min(0.1, max(0.0, deadline - time.monotonic())))
        if not complete:
            raise TimeoutError(f"Navigation did not reach readyState complete within {timeout_s}s")

        time.sleep(0.15)
        # Small bounded grace window after readyState=complete only for reading location.href,
        # never the default 60s budget and never extending an uncompleted load.
        url_deadline = time.monotonic() + min(1.0, max(0.25, timeout_s * 0.05))
        remaining_url = url_deadline - time.monotonic()
        if remaining_url <= 0:
            raise TimeoutError(f"Navigation timed out before reading final URL within {timeout_s}s")
        try:
            final_url = self.evaluate("location.href", timeout_s=remaining_url)
        except TimeoutError as exc:
            raise TimeoutError(f"Navigation timed out reading location.href after {timeout_s}s") from exc
        if not isinstance(final_url, str) or not final_url:
            raise RuntimeError("Navigation completed but location.href is unavailable")

        exp = urlsplit(url)
        got = urlsplit(final_url)
        exp_origin = (exp.scheme.lower(), exp.netloc.lower())
        got_origin = (got.scheme.lower(), got.netloc.lower())
        exp_path = exp.path or "/"
        got_path = got.path or "/"
        if exp_origin != got_origin or exp_path != got_path:
            raise RuntimeError(
                "Navigation landed on unexpected URL origin/path: "
                f"expected {exp.scheme}://{exp.netloc}{exp_path}, got {got.scheme}://{got.netloc}{got_path}"
            )
        return final_url

    def evaluate(self, expression: str, await_promise: bool = False, timeout_s: float = 60.0):
        if getattr(self.cdp, "is_closed", False):
            raise RuntimeError("CDP WebSocket is closed")
        res = self.cdp.call("Runtime.evaluate", {
            "expression": expression,
            "awaitPromise": await_promise,
            "returnByValue": True,
        }, timeout_s=timeout_s)
        if "exceptionDetails" in res:
            exc = res["exceptionDetails"]
            desc = (exc.get("exception") or {}).get("description") or exc.get("text") or str(exc)[:300]
            raise RuntimeError(f"Page JS exception: {desc[:600]}")
        return (res.get("result") or {}).get("value")

    def call_fn(self, fn_js_body: str, arg=None, timeout_s: float = 90.0):
        arg_json = json.dumps(arg, ensure_ascii=False)
        expr = f"(async (arg) => {{ {fn_js_body} }})({arg_json})"
        return self.evaluate(expr, await_promise=True, timeout_s=timeout_s)

    def screenshot_png(self, clip=None, beyond_viewport=True, fmt="png", quality=None) -> tuple[bytes, float]:
        params = {"format": fmt, "captureBeyondViewport": beyond_viewport}
        if quality is not None:
            params["quality"] = quality
        if clip is not None:
            params["clip"] = clip
        t0 = __import__("time").perf_counter()
        res = self.cdp_shot.call("Page.captureScreenshot", params)
        ms = (__import__("time").perf_counter() - t0) * 1000.0
        return base64.b64decode(res["data"]), ms

    @property
    def is_closed(self) -> bool:
        if self.cdp is None or getattr(self.cdp, "is_closed", False):
            return True
        if self.cdp_shot is not None and getattr(self.cdp_shot, "is_closed", False):
            return True
        proc = getattr(self, "proc", None)
        if proc is not None and proc.poll() is not None:
            return True
        return False

    def close(self):
        for sock in (getattr(self, "cdp", None), getattr(self, "cdp_shot", None)):
            if sock:
                try:
                    sock.close()
                except Exception:
                    pass
        proc = getattr(self, "proc", None)
        if proc is not None:
            try:
                if proc.poll() is None:
                    proc.terminate()
                    try:
                        proc.wait(timeout=5)
                    except Exception:
                        proc.kill()
                        try:
                            proc.wait(timeout=5)
                        except Exception:
                            pass
            except Exception:
                pass
            err = getattr(proc, "stderr", None)
            if err is not None and hasattr(err, "close"):
                try:
                    err.close()
                except Exception:
                    pass
        profile_dir = getattr(self, "profile_dir", None)
        if profile_dir is not None:
            shutil.rmtree(profile_dir, ignore_errors=True)


DOC_SCOPE_LOSS_CODES = {
    "CONTENT_TRUNCATED", "SNAPSHOT_NON_DETERMINISTIC", "MODE_SEMANTIC_LIMIT",
    "WIDE_GAMUT_L2", "MODE_FALLBACK_EXPLICIT", "BUDGET_IMAGE_BYTES", "ENVELOPE_POLICY_APPLIED",
    "INTERACTION_LIMIT_DOC", "MODE_CAPTURE_FAILED", "PAGE_BUDGET_REACHED",
    "LOSSY_ENCODING", "IMAGE_RESOURCE_SKIPPED",
}
LOSS_CODE_RE = re.compile(r"^[A-Z][A-Z0-9_]{2,63}$")
MECH_RE = re.compile(r"^M([0-9]|1[0-3])$")
SNAP_RE = re.compile(r"^[A-Za-z0-9_-]{1,128}$")
COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$")
FORM_NAME_RE = re.compile(r"^[A-Za-z0-9_.:-]{1,128}$")
DEST_ID_RE = re.compile(r"^[A-Za-z0-9._:-]{1,128}$")


def is_safe_http_url(u: str, allow_empty=True) -> bool:
    if not u:
        return allow_empty
    if len(u) > 8192 or any(ord(ch) <= 32 or ord(ch) == 127 for ch in u):
        return False
    try:
        from urllib.parse import urlsplit
        p = urlsplit(u)
        return p.scheme.lower() in ("http", "https") and bool(p.hostname) and not p.username and not p.password and (p.port is None or p.port <= 65535)
    except Exception:
        return False


MAX_IMAGE_RESOURCE_BYTES = 5 * 1024 * 1024


def _estimate_decoded_base64_bytes(data: str) -> int:
    s = "".join(data.split())
    if s.startswith("data:") and "," in s:
        s = "".join(s.split(",", 1)[1].split())
    n = len(s)
    if n == 0:
        return 0
    pad = min(2, n - len(s.rstrip("=")))
    return (n // 4) * 3 - pad if n % 4 == 0 else (n * 3) // 4


def _attestation_scope(att: dict) -> str:
    """#156: single default-scope source so omitted scope always means contract-geometry."""
    return att.get("scope", "contract-geometry")


def validate_contract_v4_rules(c: dict) -> list[str]:
    """Mirror of Kotlin ContractV4Schema / validateLayout cross checks so benchmark fails fast
    if any TS producer emits a contract that App ContractParser would reject."""
    errors = []

    def rect_ok(r, sw, sh, label):
        if not isinstance(r, dict):
            errors.append(f"{label}: rect not object")
            return
        vals = [r.get(k) for k in ("x", "y", "width", "height")]
        if any(not isinstance(v, (int, float)) or isinstance(v, bool) or not math.isfinite(v) or abs(v) > 2_000_000 for v in vals):
            errors.append(f"{label}: non-finite bbox")
            return
        if r["width"] <= 0 or r["height"] <= 0 or r["x"] >= sw or r["x"] + r["width"] <= 0 or r["y"] >= sh or r["y"] + r["height"] <= 0:
            errors.append(f"{label}: invalid rect {r} within {sw}x{sh}")

    if not isinstance(c, dict):
        return ["contract is not object"]
    if c.get("contract") != "pdf-blitzkrieg/page-content":
        errors.append("bad contract name")
    if c.get("version") != 4 or isinstance(c.get("version"), bool):
        errors.append(f"version != 4: {c.get('version')}")
    meta = c.get("meta") or {}
    cm = meta.get("captureMode", "semantic")
    cc = meta.get("coverageClass", "U_sem")
    ts = meta.get("trustedSurface", "") or ""
    if cm not in ("semantic", "visual-complete", "article", "visual-clone"):
        errors.append(f"bad captureMode {cm}")
    if cc not in ("U_sem", "U_ref", "U_ref_sem", "U_cur"):
        errors.append(f"bad coverageClass {cc}")
    if ts not in ("", "chrome-cdp", "extension-captureVisibleTab", "android-webview", "media-projection", "host-injected"):
        errors.append(f"bad trustedSurface {ts}")
    if not is_safe_http_url(meta.get("sourceUrl", ""), allow_empty=True):
        errors.append(f"unsafe sourceUrl {meta.get('sourceUrl')}")
    env = meta.get("envelope") or {}
    if not env:
        errors.append("missing meta.envelope")
    else:
        if env.get("colorSpace") != "srgb":
            errors.append("envelope colorSpace != srgb")
        st = env.get("strategy")
        if st not in ("document", "viewport-sequence"):
            errors.append("bad envelope strategy")
        if env.get("interactionState") not in ("visible", "expand-all"):
            errors.append("bad interactionState")
        if st == "document" and (env.get("stickyMode") != "in-flow" or not env.get("scrollLazyLoad") or not env.get("lazyReturnToTop")):
            errors.append("document envelope policy fields inconsistent")
        if not (isinstance(env.get("hCap"), (int, float)) and 64 <= env["hCap"] <= 1_000_000):
            errors.append("hCap out of range")
        if not (isinstance(env.get("pCap"), int) and 1 <= env["pCap"] <= 500):
            errors.append("pCap out of range")
        if not (isinstance(env.get("coverageRatio"), (int, float)) and 0 <= env["coverageRatio"] <= 1):
            errors.append("coverageRatio out of range")
        if env.get("stopReason") not in ("complete", "h-cap", "p-cap", "viewport-end", "budget", "user"):
            errors.append("bad stopReason")
        if not SNAP_RE.match(str(env.get("snapshotId", ""))):
            errors.append("bad snapshotId")
    if cm == "visual-clone" and cc not in ("U_sem", "U_cur"):
        errors.append("visual-clone claimed U_ref")
    if cm == "visual-complete" and not ts:
        errors.append("visual-complete missing trustedSurface")
    if cc in ("U_ref", "U_ref_sem"):
        if cm != "visual-complete" or not ts or env.get("snapshotId") == "default":
            errors.append("U_ref claimed without visual-complete trusted surface or snapshotId")

    risk = meta.get("risk") or {}
    rf = risk.get("riskFeatures", [])
    if not isinstance(rf, list) or len(rf) > 64 or len(set(rf)) != len(rf):
        errors.append("bad riskFeatures list")
    else:
        for f in rf:
            if not re.match(r"^[a-z0-9-]{1,64}$", str(f)):
                errors.append(f"bad risk feature token {f}")
    choice_source = risk.get("choiceSource", "default-no-risk")
    if rf:
        if choice_source == "saved-preference":
            if risk.get("promptShown") is not False:
                errors.append("saved-preference risk choice requires promptShown=false")
            if risk.get("selectedMode") == "semantic" and risk.get("limitationsPresented") is not True:
                errors.append("risky semantic without limitationsPresented")
        else:
            if risk.get("promptShown") is not True:
                errors.append("riskFeatures non-empty but promptShown != true")
            if choice_source == "default-no-risk":
                errors.append("riskFeatures non-empty with default-no-risk choiceSource")
            if risk.get("selectedMode") == "semantic" and risk.get("limitationsPresented") is not True:
                errors.append("risky semantic without limitationsPresented")
    if choice_source not in ("user", "explicit-menu", "default-no-risk", "benchmark-explicit", "saved-preference"):
        errors.append("bad choiceSource")

    losses = c.get("losses", [])
    if not isinstance(losses, list) or len(losses) > 10000:
        errors.append("losses invalid or >10000")
    else:
        for i, l in enumerate(losses):
            if not LOSS_CODE_RE.match(str(l.get("code", ""))):
                errors.append(f"loss[{i}] bad code {l.get('code')}")
            if not MECH_RE.match(str(l.get("mechanism", ""))):
                errors.append(f"loss[{i}] bad mechanism {l.get('mechanism')}")
            cnt = l.get("count")
            if not isinstance(cnt, int) or isinstance(cnt, bool) or cnt < 1 or cnt > 10_000_000:
                errors.append(f"loss[{i}] bad count {cnt}")
            reason = str(l.get("reason", ""))
            if not reason.strip() or len(reason) > 500 or "\n" in reason or "\r" in reason or any(ord(ch) < 32 and ch != "\t" for ch in reason):
                errors.append(f"loss[{i}] invalid single-line reason")
            b = l.get("bbox")
            if b is None:
                if l.get("code") not in DOC_SCOPE_LOSS_CODES:
                    errors.append(f"loss[{i}] region code {l.get('code')} missing bbox")
            else:
                if any(not isinstance(b.get(k), (int, float)) or b[k] <= 0 for k in ("width", "height")):
                    errors.append(f"loss[{i}] bbox non-positive width/height")

    att = c.get("attestation") or {}
    if att.get("status", "NOT_RUN") not in ("PASS", "PARTIAL", "NOT_RUN", "REFUSED"):
        errors.append("bad attestation status")
    if _attestation_scope(att) not in ("contract-geometry", "reference-raster"):
        errors.append("bad attestation scope")
    if att.get("status") == "PASS" and _attestation_scope(att) == "reference-raster":
        mad = att.get("mad")
        d8 = att.get("deltaGt8Ratio")
        if not att.get("referenceRasterizer") or not (att.get("dpi") or 0) > 0 or mad is None or d8 is None:
            errors.append("reference-raster PASS missing measured fields")
        elif mad > (1.0 / 255.0) + 1e-9 or d8 > 0.001 or att.get("blankFallbacksAccepted", 0) != 0:
            errors.append("reference-raster PASS exceeds pixel thresholds")
    if _attestation_scope(att) == "contract-geometry" and att.get("status") == "PASS":
        tbc = att.get("textBboxCrossings")
        if isinstance(tbc, (int, float)) and not isinstance(tbc, bool) and tbc > 0:
            errors.append(f"contract-geometry PASS contradicts textBboxCrossings={tbc} > 0")

    # #95: only missing key or None defaults to {}; explicit []/""/false must fail type check like Android.
    if "resources" not in c or c["resources"] is None:
        resources = {}
    else:
        resources = c["resources"]
    if not isinstance(resources, dict):
        errors.append("resources must be an object")
        resources = {}
    else:
        for ref, rdata in resources.items():
            if isinstance(rdata, dict):
                b64 = rdata.get("data")
                if isinstance(b64, str) and b64:
                    decoded_bytes = _estimate_decoded_base64_bytes(b64)
                    if decoded_bytes > MAX_IMAGE_RESOURCE_BYTES:
                        errors.append(f"resource {ref} decoded size {decoded_bytes} exceeds 5 MiB ({MAX_IMAGE_RESOURCE_BYTES})")
    pages = c.get("pages") or []
    if not isinstance(pages, list) or not (1 <= len(pages) <= 500):
        errors.append("pages count out of range")
        return errors
    dest_ids = set()
    goto_ids = []
    total_headings = 0
    total_form_fields = 0
    for pi, pg in enumerate(pages):
        page_heading_count = 0
        page_form_count = 0
        for b in pg.get("blocks") or []:
            if b.get("type") == "layout":
                page_heading_count += len(b.get("headings") or [])
                page_form_count += len(b.get("formFields") or [])
        if page_heading_count > 200:
            errors.append(f"page {pi} cumulative layout headings {page_heading_count} exceeds 200")
        if page_form_count > 200:
            errors.append(f"page {pi} cumulative layout formFields {page_form_count} exceeds 200")
        # #96: Kotlin Limits.MAX_LAYOUT_HEADINGS / MAX_LAYOUT_FORM_FIELDS are also capped at 2,000 per contract.
        total_headings += page_heading_count
        total_form_fields += page_form_count
        if total_headings > 2_000:
            errors.append(f"contract total layout headings {total_headings} exceeds 2000")
        if total_form_fields > 2_000:
            errors.append(f"contract total layout formFields {total_form_fields} exceeds 2000")
        for b in pg.get("blocks") or []:
            if b.get("type") != "layout":
                continue
            sw, sh = b.get("sourceWidth", 0), b.get("sourceHeight", 0)
            if not (isinstance(sw, (int, float)) and isinstance(sh, (int, float)) and 1 <= sw <= 2_000_000 and 1 <= sh <= 2_000_000):
                errors.append(f"page {pi} layout bad source dims")
                continue
            for e in b.get("elements") or []:
                et = e.get("type")
                vals = [e.get(k) for k in ("x", "y", "width", "height")]
                if any(not isinstance(v, (int, float)) or not math.isfinite(v) for v in vals) or e.get("width", 0) <= 0 or e.get("height", 0) <= 0 or e["x"] >= sw or e["y"] >= sh or e["x"] + e["width"] <= 0 or e["y"] + e["height"] <= 0:
                    errors.append(f"page {pi} bad element geom {e}")
                if et == "text":
                    if not (e.get("text") or "").strip() or len(e["text"]) > 2000 or not COLOR_RE.match(e.get("color", "")):
                        errors.append(f"page {pi} bad text style/content")
                    op = e.get("opacity", 1.0)
                    if not (isinstance(op, (int, float)) and 0 <= op <= 1):
                        errors.append(f"page {pi} bad text opacity {op}")
                    ls = e.get("letterSpacing", 0.0)
                    if not (isinstance(ls, (int, float)) and abs(ls) <= 100):
                        errors.append(f"page {pi} bad letterSpacing {ls}")
                    if e.get("textTransform", "") not in ("", "none", "uppercase", "lowercase", "capitalize"):
                        errors.append("bad textTransform")
                    if e.get("writingMode", "horizontal-tb") not in ("horizontal-tb", "vertical-rl", "vertical-lr"):
                        errors.append("bad writingMode")
                elif et == "image":
                    if e.get("role", "image") not in ("image", "icon", "fallback", "raster") or e.get("ref") not in resources:
                        errors.append(f"page {pi} image bad role or missing resource {e.get('ref')}")
                elif et == "rect":
                    if not e.get("fill") and not e.get("stroke"):
                        errors.append("rect missing fill and stroke")
                else:
                    errors.append(f"unknown element type {et}")
            for d in b.get("destinations") or []:
                if not DEST_ID_RE.match(str(d.get("id", ""))) or not (0 <= d.get("y", -1) <= sh):
                    errors.append(f"bad destination {d}")
                if d.get("id") in dest_ids:
                    errors.append(f"duplicate destination id {d.get('id')}")
                dest_ids.add(d.get("id"))
            for l in b.get("links") or []:
                if not l.get("fragments"):
                    errors.append("link empty fragments")
                for r in l.get("fragments") or []:
                    rect_ok(r, sw, sh, f"page {pi} link fragment")
                act = l.get("action") or {}
                if act.get("type") == "uri":
                    if not is_safe_http_url(act.get("uri", ""), allow_empty=False):
                        errors.append(f"unsafe link uri {str(act.get('uri'))[:60]}")
                elif act.get("type") == "goto":
                    goto_ids.append(act.get("destination"))
                else:
                    errors.append("bad link action")
            for h in b.get("headings") or []:
                if h.get("level") not in (1, 2, 3, 4, 5, 6) or not str(h.get("text", "")).strip() or len(h["text"]) > 300 or not (0 <= h.get("y", -1) <= sh):
                    errors.append(f"bad heading {h}")
            for f in b.get("formFields") or []:
                if not FORM_NAME_RE.match(str(f.get("name", ""))) or f.get("fieldType") not in ("text", "checkbox", "radio", "dropdown"):
                    errors.append(f"bad form field name/type {f.get('name')}")
                val = str(f.get("value", ""))
                if len(val) > 2000 or any(ord(ch) < 32 for ch in val):
                    errors.append("bad form value control chars")
                rect_ok(f.get("rect") or {}, sw, sh, f"form {f.get('name')}")
                ft = f.get("fieldType")
                opts = f.get("options") or []
                if any(not isinstance(o, str) or any(ord(ch) < 0x20 or ord(ch) == 0x7f for ch in o) for o in opts):
                    errors.append(f"form {f.get('name')} options contain control or DEL characters")
                if ft == "checkbox" and val not in ("true", "false"):
                    errors.append("checkbox value not true/false")
                if ft == "dropdown" and opts and val not in opts:
                    errors.append("dropdown value not in options")
                if ft == "dropdown" and not opts and f.get("value"):
                    errors.append(f"dropdown {f.get('name')} has non-empty value with empty options")
                if ft == "radio":
                    if not opts or any(not isinstance(o, str) or not re.match(r"^[A-Za-z0-9_.-]{1,64}$", o) for o in opts):
                        errors.append(f"radio {f.get('name')} options must be non-empty ASCII tokens")
                    if any(o == "Off" for o in opts):
                        errors.append(f"radio {f.get('name')} option 'Off' is reserved for PDF appearance state")
                    if val not in opts:
                        errors.append(f"radio {f.get('name')} value not in options")
                if "fontSize" in f and f["fontSize"] is not None:
                    fs_val = f["fontSize"]
                    if isinstance(fs_val, bool) or not isinstance(fs_val, (int, float)) or not math.isfinite(fs_val) or fs_val < 1 or fs_val > 512:
                        errors.append("bad form fontSize")
                if "color" in f and f["color"] is not None and not re.match(r"^#[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$", str(f["color"])):
                    errors.append("bad form color")
                if "align" in f and f["align"] is not None and f["align"] not in ("left", "center", "right"):
                    errors.append("bad form align")
    for g in goto_ids:
        if g not in dest_ids:
            errors.append(f"goto target missing {g}")
    return errors
