#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 YDW99
"""One-command benchmark-v2 runner for PDF Blitzkrieg v0.4.0-rc.1.

Usage (one command, any cwd; auto re-execs into /tmp/v040-venv if pymupdf is absent):
    python3 benchmark/v040/run_benchmark_v2.py

Produces (in benchmark/v040/results/):
  - benchmark-v2.json    (per-sample coverageClass / losses / attestation / mechanism + checks)
  - benchmark-v2.md      (human-readable summary table + gate statuses)
  - probe-color.json     (6/6 probe formulas and .stack result detail)

Release-gate conclusion is FIXED by code to "证据不足，暂不能准出/关单" because G1 and G5 are
NOT_RUN (no target Android device / cross-reader matrix) and samples are reconstructions
("非原始证据包重跑"), regardless of local desktop checks passing.
"""
import base64
import datetime
import hashlib
import io
import json
import os
from pathlib import Path
import sys

if "_V040_BENCH_REEXEC" not in os.environ:
    try:
        import pymupdf  # noqa: F401
        import numpy  # noqa: F401
        import PIL  # noqa: F401
    except ImportError:
        venv_py = "/tmp/v040-venv/bin/python"
        if os.path.isfile(venv_py):
            os.environ["_V040_BENCH_REEXEC"] = "1"
            os.execv(venv_py, [venv_py, str(Path(__file__).resolve())] + sys.argv[1:])

sys.path.insert(0, str(Path(__file__).resolve().parent))

import numpy as np
from PIL import Image

import js_runners as J
from bench_common import (
    ARTIFACTS_DIR,
    EVIDENCE_BASIS,
    RESULTS_DIR,
    V040_DIR,
    CdpChrome,
    build_browser_bundle,
    load_rgb,
    mad_and_delta,
    run_pdf_pack_and_render,
    sha256_bytes,
    start_site_servers,
    stop_site_servers,
    validate_contract_v4_rules,
)

# Fixed BEFORE execution; never relaxed after seeing results.
THRESHOLDS = {
    "MAD_NORMALIZED_MAX": 1.0 / 255.0,
    "MAD_255_MAX": 1.0,
    "DELTA_GT8_RATIO_MAX": 0.001,
    "TEXT_NODE_RECALL_MIN": 0.995,
    "OVERLAY_PDF_TEXT_RECALL_MIN": 0.995,
    "LINK_COVERAGE_MIN": 0.99,
    "PDF_PAGE_MAX_HEIGHT_PT": 13999.5,
    "PDF_PHYSICAL_LIMIT_PT": 14400.0,
    "DEFAULT_H_CAP_PX": 20000,
    "DEFAULT_P_CAP": 200,
    "FALLBACK_BLANK_MEAN_ALPHA_LT": 6.0,
    "FALLBACK_BLANK_MEAN_LUMA_LT": 12.0,
    "FALLBACK_BLANK_STD_LUMA_LT": 12.0,
}

FIXED_RELEASE_CONCLUSION = "证据不足，暂不能准出/关单"


def canonical_content_hash(contract: dict) -> str:
    payload = json.dumps(
        {"pages": contract.get("pages"), "resources": contract.get("resources"), "losses": contract.get("losses")},
        sort_keys=True, ensure_ascii=False, separators=(",", ":"),
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def loss_stats(contract: dict) -> tuple[dict, list[str], int]:
    losses = contract.get("losses") or []
    by_code = {}
    total_count = 0
    mechs = set()
    for l in losses:
        code = l.get("code", "")
        cnt = int(l.get("count") or 0)
        total_count += cnt
        mechs.add(l.get("mechanism", ""))
        item = by_code.setdefault(code, {"entries": 0, "totalCount": 0, "mechanisms": set(), "withBbox": 0, "withoutBbox": 0})
        item["entries"] += 1
        item["totalCount"] += cnt
        item["mechanisms"].add(l.get("mechanism", ""))
        if l.get("bbox") is not None:
            item["withBbox"] += 1
        else:
            item["withoutBbox"] += 1
    for item in by_code.values():
        item["mechanisms"] = sorted(item["mechanisms"])
    return by_code, sorted(mechs), total_count


def has_loss(contract: dict, code: str) -> bool:
    return any(l.get("code") == code for l in (contract.get("losses") or []))


def loss_count_for(contract: dict, code: str) -> int:
    return sum(int(l.get("count") or 0) for l in (contract.get("losses") or []) if l.get("code") == code)


def all_texts(contract: dict) -> list[str]:
    out = []
    for pg in contract.get("pages") or []:
        for b in pg.get("blocks") or []:
            for e in b.get("elements") or []:
                if e.get("type") == "text" and e.get("text"):
                    out.append(e["text"])
            for r in (b.get("runs") or []):
                if isinstance(r, dict) and r.get("text"):
                    out.append(r["text"])
    return out


def measure_accepted_blank_fallbacks(contract: dict) -> tuple[int, int]:
    """Independent Python pixel measurement of every accepted fallback image resource."""
    resources = contract.get("resources") or {}
    fallback_refs = set()
    for pg in contract.get("pages") or []:
        for b in pg.get("blocks") or []:
            for e in b.get("elements") or []:
                if e.get("type") == "image" and e.get("role") == "fallback":
                    fallback_refs.add(e.get("ref"))
    accepted_blank = 0
    checked = 0
    for ref in sorted(fallback_refs):
        res = resources.get(ref)
        if not res:
            continue
        try:
            raw = base64.b64decode(res["data"])
            im = Image.open(io.BytesIO(raw)).convert("RGBA")
            arr = np.asarray(im, dtype=np.float32)
            if arr.size == 0:
                continue
            mean_a = float(arr[:, :, 3].mean())
            af = arr[:, :, 3:4] / 255.0
            comp = arr[:, :, :3] * af + 255.0 * (1.0 - af)
            luma = 0.2126 * comp[:, :, 0] + 0.7152 * comp[:, :, 1] + 0.0722 * comp[:, :, 2]
            mean_l = float(luma.mean())
            std_l = float(luma.std())
            checked += 1
            if mean_a < THRESHOLDS["FALLBACK_BLANK_MEAN_ALPHA_LT"] or (mean_l < THRESHOLDS["FALLBACK_BLANK_MEAN_LUMA_LT"] and std_l < THRESHOLDS["FALLBACK_BLANK_STD_LUMA_LT"]):
                accepted_blank += 1
        except Exception:
            continue
    return accepted_blank, checked


def _stack_order_ok(r_lo, t_lo, r_hi, t_hi) -> bool:
    """Stack paint order (back to front): low rect before high rect, low text before high text,
    and low text painted before high rect (t_lo < r_hi)."""
    return bool(
        all(x >= 0 for x in (r_lo, t_lo, r_hi, t_hi))
        and r_lo < r_hi
        and t_lo < t_hi
        and t_lo < r_hi
    )


def make_sample(sample_id: str, group: str, coverage_class: str, contract: dict | None, metrics: dict, checks: dict, risk_assessment=None) -> dict:
    contract = contract or {}
    errors = validate_contract_v4_rules(contract) if contract else ["missing contract"]
    checks = dict(checks)
    checks["contractValidUnderV4Rules"] = (len(errors) == 0)
    by_code, mechs, total_count = loss_stats(contract)
    passed = all(bool(v) for v in checks.values())
    return {
        "sampleId": sample_id,
        "group": group,
        "coverageClass": coverage_class,
        "losses": contract.get("losses") or [],
        "lossSummaryByCode": by_code,
        "lossEntriesCount": len(contract.get("losses") or []),
        "lossTotalCount": total_count,
        "mechanisms": mechs,
        "attestation": contract.get("attestation") or {},
        "riskRecord": (contract.get("meta") or {}).get("risk") or {},
        "envelope": (contract.get("meta") or {}).get("envelope") or {},
        "metrics": metrics,
        "riskAssessment": risk_assessment,
        "contractRuleErrors": errors,
        "checks": checks,
        "passed": passed,
        "evidenceBasis": EVIDENCE_BASIS,
    }


def capture_live_viewport_reference_slice(browser: CdpChrome, y0: float, height_css: float, scale_s: float) -> Image.Image:
    """Independently photograph the live page in real scrolled viewports (captureBeyondViewport=False)
    and stitch the requested document window [y0, y0+height_css].

    Why not a single huge captureBeyondViewport=True clip: Chromium's compositor omits/misplaces
    composited absolute-positioned sublayers on tall (>~8k px) beyond-viewport surfaces (measured
    on adv-tall label y=8648: bvd=True clip missed the label completely vs real scrolled viewport,
    MAD=2.10/d>8=3.24%, whereas real viewport matched contract slice with MAD=0.0000).
    """
    import time as _time
    target_h_px = int(round(height_css * scale_s))
    target_w_px = max(1, int(round(float(browser.evaluate("document.documentElement.clientWidth || window.innerWidth")) * scale_s)))
    parts = []
    cur = float(y0)
    end_target = float(y0) + float(height_css)
    guard = 0
    while cur < end_target - 0.5 and guard < 200:
        guard += 1
        browser.evaluate(f"window.scrollTo(0, {cur:.3f})")
        _time.sleep(0.06)
        info = browser.evaluate(
            "({sx:window.scrollX,sy:window.scrollY,vw:document.documentElement.clientWidth||window.innerWidth,vh:document.documentElement.clientHeight||window.innerHeight})"
        )
        sx, sy = float(info["sx"]), float(info["sy"])
        vw, vh = float(info["vw"]), float(info["vh"])
        png, _ = browser.screenshot_png(
            clip={"x": sx, "y": sy, "width": vw, "height": vh, "scale": float(scale_s)},
            beyond_viewport=False,
        )
        im = Image.open(io.BytesIO(png)).convert("RGB")
        band_top = max(cur, sy)
        band_bot = min(end_target, sy + vh)
        if band_bot <= band_top + 0.1:
            break
        r0 = max(0, int(round((band_top - sy) * scale_s)))
        r1 = min(im.height, int(round((band_bot - sy) * scale_s)))
        if r1 > r0:
            parts.append(im.crop((0, r0, im.width, r1)))
        next_cur = sy + (r1 - r0) / scale_s if r1 > r0 else sy + vh
        if next_cur <= cur + 0.1:
            break
        cur = next_cur
    ref = Image.new("RGB", (target_w_px, target_h_px), (255, 255, 255))
    y_off = 0
    for p in parts:
        if y_off >= target_h_px:
            break
        ph = min(p.height, target_h_px - y_off)
        ref.paste(p.crop((0, 0, min(p.width, target_w_px), ph)), (0, y_off))
        y_off += ph
    return ref


def make_raster_pdf_job(browser: CdpChrome, key: str, contract: dict, check_evis: bool = True) -> dict:
    """Build PDFBox spec pages from contract Block.Layout plus independent live-viewport CDP references.

    Must be called immediately after capture_vis while the browser is still on the captured page
    and the page state is frozen/static. Reference uses independent host-driven real viewport frames
    (v4 §1.3 frame sequence F), never sharing page-side canvas/slice state.
    """
    key_dir = ARTIFACTS_DIR / key
    key_dir.mkdir(parents=True, exist_ok=True)
    spec_pages = []
    doc_y_cursor = 0.0
    for pi, pg in enumerate(contract.get("pages") or []):
        blocks = [b for b in pg.get("blocks") or [] if b.get("type") == "layout"]
        if not blocks:
            continue
        b = blocks[0]
        sw, sh = float(b["sourceWidth"]), float(b["sourceHeight"])
        raster_el = next((e for e in b["elements"] if e.get("type") == "image" and e.get("role") == "raster"), None)
        if raster_el is None:
            continue
        raw = base64.b64decode(contract["resources"][raster_el["ref"]]["data"])
        pw, ph = Image.open(io.BytesIO(raw)).size
        img_path = key_dir / f"contract-slice-{pi}.png"
        img_path.write_bytes(raw)
        scale_s = float(pw) / sw if sw > 0 else 1.0
        ref_path = None
        if check_evis:
            ref_im = capture_live_viewport_reference_slice(browser, doc_y_cursor, sh, scale_s)
            ref_path = key_dir / f"cdp-ref-slice-{pi}.png"
            ref_im.save(ref_path, format="PNG")
        links = []
        for l in b.get("links") or []:
            act = l.get("action") or {}
            if act.get("type") == "uri" and act.get("uri", "").startswith(("http://", "https://")):
                for fr in l.get("fragments") or []:
                    links.append({
                        "x": fr["x"] * scale_s, "y": fr["y"] * scale_s,
                        "width": fr["width"] * scale_s, "height": fr["height"] * scale_s,
                        "uri": act["uri"],
                    })
        bms = [{"level": h["level"], "title": h["text"], "y": h["y"] * scale_s} for h in (b.get("headings") or [])]
        texts = [
            {"x": e["x"] * scale_s, "yTop": e["y"] * scale_s, "text": e["text"], "fontSize": e["fontSize"] * scale_s}
            for e in b["elements"] if e.get("type") == "text" and e.get("underlayText")
        ]
        spec_pages.append({
            "imagePath": img_path, "refImagePath": ref_path,
            "widthPt": float(pw), "heightPt": float(ph),
            "links": links, "bookmarks": bms, "overlayTexts": texts,
        })
        doc_y_cursor += sh
    if check_evis and spec_pages:
        try:
            browser.evaluate("window.scrollTo(0, 0)")
        except Exception:
            pass
    return {
        "key": key, "checkEVis": check_evis, "textRenderMode": "invisible", "dpi": 72.0, "specPages": spec_pages,
        "coveredSourceCssHeight": doc_y_cursor,
    }


def make_semantic_pdf_job(key: str, contract: dict) -> dict:
    key_dir = ARTIFACTS_DIR / key
    key_dir.mkdir(parents=True, exist_ok=True)
    spec_pages = []
    img_counter = 0
    for pg in contract.get("pages") or []:
        for b in pg.get("blocks") or []:
            if b.get("type") != "layout":
                continue
            rects, links, texts, images = [], [], [], []
            for e in b.get("elements") or []:
                if e.get("type") == "rect" and e.get("fill"):
                    rects.append({"x": e["x"], "y": e["y"], "width": e["width"], "height": e["height"], "color": e["fill"]})
                elif e.get("type") == "image" and not e.get("underlayText"):
                    res = (contract.get("resources") or {}).get(e["ref"])
                    if res and res.get("data"):
                        p = key_dir / f"sem-img-{img_counter}.png"
                        img_counter += 1
                        try:
                            im = Image.open(io.BytesIO(base64.b64decode(res["data"]))).convert("RGBA")
                            im.save(p, format="PNG")
                            images.append({"path": str(p), "x": e["x"], "y": e["y"], "width": e["width"], "height": e["height"]})
                        except Exception:
                            pass
                elif e.get("type") == "text":
                    texts.append({"x": e["x"], "yTop": e["y"], "text": e["text"], "fontSize": e["fontSize"], "color": e.get("color", "#000000")})
            for l in b.get("links") or []:
                act = l.get("action") or {}
                if act.get("type") == "uri" and act.get("uri", "").startswith(("http://", "https://")):
                    for fr in l.get("fragments") or []:
                        links.append({"x": fr["x"], "y": fr["y"], "width": fr["width"], "height": fr["height"], "uri": act["uri"]})
            bms = [{"level": h["level"], "title": h["text"], "y": h["y"]} for h in (b.get("headings") or [])]
            spec_pages.append({
                "imagePath": None, "widthPt": float(b["sourceWidth"]), "heightPt": float(b["sourceHeight"]),
                "rects": rects, "links": links, "bookmarks": bms, "overlayTexts": texts, "images": images,
            })
    return {"key": key, "checkEVis": False, "textRenderMode": "visible", "dpi": 72.0, "specPages": spec_pages}


def intersect_area(a: dict, b: dict) -> float:
    w = max(0.0, min(a["x"] + a["width"], b["x"] + b["width"]) - max(a["x"], b["x"]))
    h = max(0.0, min(a["y"] + a["height"], b["y"] + b["height"]) - max(a["y"], b["y"]))
    return w * h


def host_doc_rects(browser: CdpChrome, ids: list[str]) -> dict:
    js = "({%s})" % ",".join(
        f"{json.dumps(i)}: (() => {{ const e = document.getElementById({json.dumps(i)}); if (!e) return null; const r = e.getBoundingClientRect(); return {{ x: r.left + window.scrollX, y: r.top + window.scrollY, width: r.width, height: r.height }}; }})()"
        for i in ids
    )
    return browser.evaluate("(" + js + ")") or {}


class CdpSessionRebuildError(BaseException):
    """Fatal CDP session rebuild failure: intentionally not caught by sample-level `except Exception`."""


def rebuild_cdp_browser_if_closed(current, factory):
    """#137: between samples return a live CDP browser, closing and recreating a closed session.

    Returns (browser, rebuilt_bool). Factory failure raises CdpSessionRebuildError (BaseException)
    so infrastructure failure aborts the run cleanly instead of cascading across later samples.
    """
    closed = current is None or bool(getattr(current, "is_closed", True))
    if not closed:
        return current, False
    if current is not None:
        try:
            current.close()
        except Exception:
            pass
    try:
        fresh = factory()
    except Exception as exc:
        raise CdpSessionRebuildError(
            f"CDP browser session closed and rebuild failed (aborting benchmark run, not recording cascading sample failures): {exc}"
        ) from exc
    return fresh, True


def current_chrome_browser_ws(browser, fallback=None):
    """#157: resolve the current browser session's WebSocket URL (never a stale pre-rebuild URL)."""
    live = getattr(browser, "browser_ws_url", None) if browser is not None else None
    return live or fallback


def main() -> int:
    os.environ.setdefault("NO_PROXY", "127.0.0.1,localhost")
    os.environ.setdefault("no_proxy", "127.0.0.1,localhost")
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    ARTIFACTS_DIR.mkdir(parents=True, exist_ok=True)

    # Ensure W2 spike gate evidence exists (M1 before U_ref visual conclusion).
    spike_path = RESULTS_DIR / "w2-cdp-spike.json"
    if not spike_path.is_file() or "--run-spike" in sys.argv:
        import subprocess
        subprocess.run([sys.executable, str(V040_DIR / "cdp_spike.py")], cwd=str(V040_DIR), check=True, timeout=120)
    w2 = json.loads(spike_path.read_text(encoding="utf-8"))
    w2_go = w2.get("decision") == "W2_GO"

    bundle = build_browser_bundle()
    servers, base_a, base_b = start_site_servers()
    samples = []
    negatives = []
    pdf_jobs = []
    job_links = []  # list of callbacks receiving pdf audit result
    mode_surface_checks = {}

    browser = None
    try:
        browser = CdpChrome(bundle, viewport=(390, 844))
        browser.attach_http_server_shot(servers)
        chrome_version = browser.version_info.get("Browser", "unknown")
        rebuild_counter = {"count": 0}
        chrome_ws = current_chrome_browser_ws(browser)

        def ensure_browser_open():
            nonlocal browser, chrome_ws

            def _factory():
                b = CdpChrome(bundle, viewport=(390, 844))
                b.attach_http_server_shot(servers)
                return b

            try:
                browser, rebuilt = rebuild_cdp_browser_if_closed(browser, _factory)
            except CdpSessionRebuildError as exc:
                fail_payload = {
                    "status": "FAILED", "localVerificationAllPassed": False,
                    "fatalError": str(exc), "cdpSessionRebuildsBeforeFailure": rebuild_counter["count"],
                    "releaseGateConclusion": FIXED_RELEASE_CONCLUSION,
                }
                (RESULTS_DIR / "benchmark-v2.json").write_text(json.dumps(fail_payload, ensure_ascii=False, indent=2), encoding="utf-8")
                raise
            if rebuilt:
                rebuild_counter["count"] += 1
            chrome_ws = current_chrome_browser_ws(browser, chrome_ws)
            return browser

        def capture_sem(page_url: str, **opts):
            ensure_browser_open()
            browser.navigate(page_url)
            if opts.get("afterLoadJs"):
                browser.evaluate(opts["afterLoadJs"])
            return browser.call_fn(J.CAPTURE_SEMANTIC_BODY, {
                "hCap": opts.get("hCap", 20000),
                "maxPages": opts.get("maxPages", 200),
                "interactionState": opts.get("interactionState", "visible"),
                "envelopeStrategy": opts.get("envelopeStrategy", "document"),
            }, timeout_s=120)

        def capture_vis(page_url: str, **opts):
            ensure_browser_open()
            browser.navigate(page_url)
            if opts.get("afterLoadJs"):
                browser.evaluate(opts["afterLoadJs"])
            return browser.call_fn(J.CAPTURE_VISUAL_BODY, {
                "shotBase": base_a,
                "imageFormat": opts.get("imageFormat", "png"),
                "hCap": opts.get("hCap", 20000),
                "maxPages": opts.get("maxPages", 200),
                **({"contentHeightPt": opts["contentHeightPt"]} if opts.get("contentHeightPt") else {}),
                **({"maxPageHeightPt": opts["maxPageHeightPt"]} if opts.get("maxPageHeightPt") else {}),
            }, timeout_s=150)

        # ---------------- Probe: probe-color (sRGB 6/6 + stack + bbox) ----------------
        try:
            ensure_browser_open()
            res = capture_sem(f"{base_a}/probe-color.html")
            if not res.get("ok"):
                samples.append(make_sample("probe-color", "probe", "U_sem", {}, {"captureError": res.get("error")}, {"captureOk": False}))
            else:
                c = res["contract"]
                dom = browser.call_fn(J.DOM_AUDIT_BODY, {"contract": c})
                texts = all_texts(c)
                canv = dom["probeCanvasColors"]
                els = [e for pg in c["pages"] for b in pg["blocks"] if b.get("type") == "layout" for e in (b.get("elements") or [])]
                text_els = [e for e in els if e.get("type") == "text"]
                rect_els = [e for e in els if e.get("type") == "rect"]

                def find_text(sub):
                    return next((e for e in text_els if sub in e["text"]), None)

                t1, t2, t3, t4, t6 = find_text("c1 pure"), find_text("c2 oklch"), find_text("c3 display-p3"), find_text("c4 color-mix"), find_text("c6 element")
                r5 = next((r for r in rect_els if (r.get("fill") or "").upper() == "#00FF00"), None)
                tc5 = find_text("c5 group")

                item1 = bool(t1 and t1["color"].upper() == "#FF0000" and t1["color"].upper() == canv["c1"]["canvasExpectedHex"])
                item2 = bool(t2 and canv.get("c2") and t2["color"].upper() == canv["c2"]["canvasExpectedHex"])
                item3 = bool(t3 and canv.get("c3") and t3["color"].upper() == canv["c3"]["canvasExpectedHex"] and c["meta"]["envelope"]["colorSpace"] == "srgb" and any(l.get("code") == "WIDE_GAMUT_L2" and l.get("mechanism") == "M9" for l in c.get("losses", [])))
                item4 = bool(t4 and canv.get("c4") and t4["color"].upper() == canv["c4"]["canvasExpectedHex"])
                group_opacity_rect = r5 and abs(float(r5.get("opacity", 1.0)) - 0.45) <= 0.02
                group_opacity_text = tc5 and abs(float(tc5.get("opacity", 1.0)) - 0.45) <= 0.02
                item5 = bool(group_opacity_rect and group_opacity_text)
                item6 = bool(t6 and t6["color"].upper() == "#80FF0000" and float(t6.get("opacity", 1.0)) == 1.0)
                six_items = [item1, item2, item3, item4, item5, item6]

                r_hi = next((i for i, e in enumerate(els) if e.get("type") == "rect" and (e.get("fill") or "").upper() == "#0055FF"), -1)
                r_lo = next((i for i, e in enumerate(els) if e.get("type") == "rect" and (e.get("fill") or "").upper() == "#00CC44"), -1)
                t_hi = next((i for i, e in enumerate(els) if e.get("type") == "text" and e["text"].strip() == "HIGH"), -1)
                t_lo = next((i for i, e in enumerate(els) if e.get("type") == "text" and e["text"].strip() == "LOW"), -1)
                stack_ok = _stack_order_ok(r_lo=r_lo, t_lo=t_lo, r_hi=r_hi, t_hi=t_hi)

                probe_detail = {
                    "evidenceBasis": EVIDENCE_BASIS,
                    "sRGBProbe6Items": {
                        "1_c1_hex": item1, "2_c2_oklch": item2, "3_c3_displayP3_srgbWithL2Ledger": item3,
                        "4_c4_colorMix": item4, "5_c5_groupOpacityExpressed": item5, "6_c6_elementAlpha": item6,
                    },
                    "sRGBProbePassCount": sum(1 for x in six_items if x),
                    "sRGBProbeTotalCount": 6,
                    "sRGBProbeRatio": sum(1 for x in six_items if x) / 6.0,
                    "measuredColorsVsBrowserCanvas": {k: {"contract": (find_text(k + " ") or {}).get("color"), "canvasExpected": canv[k]["canvasExpectedHex"]} for k in ("c1", "c2", "c3", "c4", "c6") if k in canv},
                    "v4ReferenceHexComparison": {
                        "c2MatchesV4_00BF54": bool(t2 and t2["color"].upper() == "#00BF54"),
                        "c3MatchesV4_FF0000": bool(t3 and t3["color"].upper() == "#FF0000"),
                        "c4MatchesV4_800080": bool(t4 and t4["color"].upper() == "#800080"),
                    },
                    "c5Details": {"rectOpacity": r5.get("opacity") if r5 else None, "rectFill": r5.get("fill") if r5 else None, "textOpacity": tc5.get("opacity") if tc5 else None, "textColor": tc5.get("color") if tc5 else None},
                    "stack": {"rectHighIdx": r_hi, "rectLowIdx": r_lo, "textHighIdx": t_hi, "textLowIdx": t_lo, "lowTextBeforeHighRect": bool(t_lo >= 0 and r_hi >= 0 and t_lo < r_hi), "consistent": stack_ok},
                    "textBboxCrossings": c["attestation"].get("textBboxCrossings"),
                    "linesCutProtectedSpanWarnings": (c["attestation"].get("notes") or []),
                }
                (RESULTS_DIR / "probe-color.json").write_text(json.dumps(probe_detail, ensure_ascii=False, indent=2), encoding="utf-8")
                samples.append(make_sample("probe-color", "probe", c["meta"]["coverageClass"], c, {
                    "sRGBProbePassCount": probe_detail["sRGBProbePassCount"],
                    "sRGBProbeRatio": probe_detail["sRGBProbeRatio"],
                    "stackConsistent": stack_ok,
                    "measuredColorsVsBrowserCanvas": probe_detail["measuredColorsVsBrowserCanvas"],
                    "c5Details": probe_detail["c5Details"],
                    "textBboxCrossings": c["attestation"].get("textBboxCrossings"),
                    "domTextRecall": dom["domTextNodeExactRecallInContract"],
                }, {
                    "sRGBProbe6Of6": probe_detail["sRGBProbePassCount"] == 6,
                    "stackOrderConsistent": stack_ok,
                    "placedTextBboxCrossingsZero": c["attestation"].get("textBboxCrossings") == 0,
                    "noSilentMissingProbeLines": dom["domTextNodeExactRecallInContract"] >= THRESHOLDS["TEXT_NODE_RECALL_MIN"],
                }, res.get("riskAssessment")))
        except Exception as exc:
            samples.append(make_sample("probe-color", "probe", "U_sem", {}, {"exception": str(exc)[:400]}, {"exceptionFree": False}))

        # ---------------- B1 semantic fixture (E_text/E_link/bookmarks/forms + PDF text) ----------------
        b1_sem_contract = None
        try:
            ensure_browser_open()
            res = capture_sem(f"{base_a}/b1-semantic.html")
            assert res.get("ok"), f"capture failed: {res.get('error')}"
            b1_sem_contract = res["contract"]
            dom = browser.call_fn(J.DOM_AUDIT_BODY, {"contract": b1_sem_contract})
            c = b1_sem_contract
            form_types = sorted({f.get("fieldType") for pg in c["pages"] for b in pg["blocks"] for f in (b.get("formFields") or [])})
            raw_c_json = json.dumps(c, ensure_ascii=False)
            safe_uris = [l["action"]["uri"] for pg in c["pages"] for b in pg["blocks"] for l in (b.get("links") or []) if (l.get("action") or {}).get("type") == "uri"]
            contract_link_count = sum(len(b.get("links") or []) for pg in c["pages"] for b in pg["blocks"])
            link_cov = min(1.0, contract_link_count / max(1, dom["domSafeVisibleLinks"]))

            sem_job = make_semantic_pdf_job("pdf-b1-semantic", c)
            pdf_jobs.append(sem_job)
            metrics = {
                "domTextNodeExactRecallInContract": dom["domTextNodeExactRecallInContract"],
                "missedDomTextExamples": dom["missedDomTextExamples"],
                "domSafeVisibleLinks": dom["domSafeVisibleLinks"],
                "contractLinksCount": contract_link_count,
                "linkCoverage": link_cov,
                "formFieldTypes": form_types,
                "formFieldTotalCount": sum(len(b.get("formFields") or []) for pg in c["pages"] for b in pg["blocks"]),
                "passwordValueAbsent": "DO_NOT_LEAK_PW_123" not in raw_c_json,
                "uriSamples": safe_uris[:5],
            }
            checks_base = {
                "semanticDomTextRecall>=0.995": dom["domTextNodeExactRecallInContract"] >= THRESHOLDS["TEXT_NODE_RECALL_MIN"],
                "linkCoverage>=0.99OrLedger": link_cov >= THRESHOLDS["LINK_COVERAGE_MIN"],
                "textCheckboxDropdownFormsPresent": set(["text", "checkbox", "dropdown"]).issubset(set(form_types)),
                "passwordNeverExportedAndUnsupportedLedgered": "DO_NOT_LEAK_PW_123" not in raw_c_json and has_loss(c, "UNSUPPORTED_INTERACTION"),
                "cleanPageNoFalsePositiveRiskPrompt": not res["riskAssessment"]["risky"],
            }
            s_b1 = make_sample("B1-semantic-reconstructed", "semantic-regression", c["meta"]["coverageClass"], c, metrics, checks_base, res.get("riskAssessment"))
            samples.append(s_b1)

            def finish_b1(pdf_res, s_b1=s_b1):
                m = dict(s_b1["metrics"])
                m["pdfAudit"] = {k: pdf_res.get(k) for k in ("finalPdfSha256", "finalPdfBytes", "pageCount", "uriLinkAnnotations", "gotoLinkAnnotations", "bookmarkCount", "bookmarksMatchExpected", "replacementCharCountPyMuPDF", "replacementCharCountPdfBox", "overlayRecallPyMuPDF", "overlayRecallPdfBox")}
                ch = dict(s_b1["checks"])
                ch["pdfTextExtractedWithZeroUfffd"] = pdf_res["replacementCharCountPyMuPDF"] == 0 and pdf_res["replacementCharCountPdfBox"] == 0
                ch["pdfTextRecall>=0.995BothExtractors"] = (pdf_res["overlayRecallPyMuPDF"] or 0) >= THRESHOLDS["OVERLAY_PDF_TEXT_RECALL_MIN"] and (pdf_res["overlayRecallPdfBox"] or 0) >= THRESHOLDS["OVERLAY_PDF_TEXT_RECALL_MIN"]
                ch["pdfBookmarksMatchHeadings"] = bool(pdf_res["bookmarksMatchExpected"]) and pdf_res["bookmarkCount"] >= 3
                ch["pdfLinkAnnotationsPresent"] = pdf_res["uriLinkAnnotations"] >= 1
                s_b1["metrics"] = m
                s_b1["checks"] = ch
                s_b1["passed"] = all(bool(v) for v in ch.values())
            job_links.append(("pdf-b1-semantic", s_b1, finish_b1))
        except Exception as exc:
            if not any(s.get("sampleId") == "B1-semantic-reconstructed" for s in samples):
                samples.append(make_sample("B1-semantic-reconstructed", "semantic-regression", "U_sem", {}, {"exception": str(exc)[:400]}, {"exceptionFree": False}))

        # Helper to register paired semantic+visual checks and PDF E_vis for A-samples
        def add_visual_pdf_checks(sample_ref: dict, job_key: str, c_vis: dict, res_vis: dict, extra_check_fn=None):
            vis_rule_errors = validate_contract_v4_rules(c_vis)
            sample_ref["checks"]["visualContractValidUnderV4Rules"] = (len(vis_rule_errors) == 0)
            sample_ref["metrics"]["visualContractRuleErrors"] = list(vis_rule_errors)
            sample_ref["passed"] = all(bool(v) for v in sample_ref["checks"].values())

            job = make_raster_pdf_job(browser, job_key, c_vis, check_evis=True)
            job["key"] = job_key
            # make_raster_pdf_job computed key_dir from its own key; keep unique job keys by passing unique key
            pdf_jobs.append(job)

            def finish(pdf_res):
                m = dict(sample_ref["metrics"])
                m["visualCoverageClass"] = c_vis["meta"]["coverageClass"]
                m["visualTrustedSurface"] = c_vis["meta"].get("trustedSurface")
                m["visualAttestationStatus"] = c_vis["attestation"]["status"]
                m["visualLossSummary"] = {k: v["totalCount"] for k, v in loss_stats(c_vis)[0].items()}
                m["visualContractRuleErrors"] = list(vis_rule_errors)
                m["visualPdfAudit"] = {k: pdf_res.get(k) for k in ("finalPdfSha256", "finalPdfBytes", "pageCount", "maxMediaBoxHeightPt", "pymupdfAllPagesEVisPass", "pdfboxAllPagesEVisPass", "worstMADNormalized", "worstDeltaGt8Ratio", "pdfboxWorstMADNormalized", "crossRasterizerWorstMADNormalized", "bookmarkCount", "replacementCharCountPyMuPDF", "overlayRecallPyMuPDF", "overlayRecallPdfBox")}
                ch = dict(sample_ref["checks"])
                ch["visualContractValidUnderV4Rules"] = (len(vis_rule_errors) == 0)
                ch["visualW2GateGo"] = w2_go
                ch["visualMediaBoxBelow14400pt"] = bool(pdf_res["mediaBoxBelow14400Pt"]) and pdf_res["maxMediaBoxHeightPt"] <= THRESHOLDS["PDF_PAGE_MAX_HEIGHT_PT"]
                ch["visualEVis_PyMuPDF_MAD<=1/255_d8<=0.1%"] = bool(pdf_res["pymupdfAllPagesEVisPass"])
                ch["visualEVis_PDFBoxRenderer_MAD<=1/255_d8<=0.1%"] = bool(pdf_res["pdfboxAllPagesEVisPass"])
                if extra_check_fn:
                    extra_check_fn(pdf_res, ch, m)
                # Merge visual losses into sample losses summary? Keep primary semantic losses in top-level per-sample fields
                # and store visual losses under metrics.visualLossesFull for non-silent auditability.
                m["visualLossesFull"] = c_vis.get("losses") or []
                sample_ref["metrics"] = m
                sample_ref["checks"] = ch
                sample_ref["passed"] = all(bool(v) for v in ch.values())

            job_links.append((job_key, sample_ref, finish))

        # ---------------- A1 adv-isolated ----------------
        try:
            ensure_browser_open()
            sem_r = capture_sem(f"{base_a}/adv-isolated.html")
            assert sem_r.get("ok"), sem_r.get("error")
            cs = sem_r["contract"]
            rects = host_doc_rects(browser, ["crossFrame", "sameFrame", "closedHost", "plainDivClosedHost"])
            opaque_losses = [l for l in cs.get("losses", []) if l.get("code") in ("OPAQUE_REGION", "OPAQUE_TEXT") and l.get("bbox")]
            host_cov = {}
            for hid in ("crossFrame", "sameFrame", "closedHost"):
                hr = rects.get(hid)
                cov = False
                if hr and hr["width"] > 0:
                    for l in opaque_losses:
                        if intersect_area(l["bbox"], hr) >= 0.5 * hr["width"] * hr["height"]:
                            cov = True
                            break
                host_cov[hid] = cov
            joined_text = "\n".join(all_texts(cs))
            open_in = "OpenShadowVisibleLine" in joined_text
            closed_faked = "ClosedShadowSecretLine" in joined_text
            plain_closed_faked = "PlainDivClosedShadowLine" in joined_text
            cross_faked = "CrossOriginInnerText" in joined_text
            metrics = {
                "opaqueHostLedgerCoverage": host_cov,
                "openShadowTextInOptionalLayer": open_in,
                "closedHostTag": "closed-card",
                "closedShadowTextAbsent": not closed_faked,
                "plainDivClosedShadowTextAbsent": not plain_closed_faked,
                "plainDivClosedShadowNote": "T3: closed shadow on plain <div> has no JS-visible host marker; inner content is neither enumerated nor faked (L2). Custom-element closed hosts receive explicit OPAQUE_REGION ledger via closed-host heuristic.",
                "crossFrameTextAbsent": not cross_faked,
                "riskFeaturesDetected": sem_r["riskAssessment"]["features"],
            }
            checks = {
                "crossClosedSameIframeLedgerCovered": all(host_cov.values()),
                "openShadowTextSelectable": open_in,
                "closedAndCrossTextNotFaked": not closed_faked and not plain_closed_faked and not cross_faked,
                "Q1RiskDetectedOnIsolatedPage": sem_r["riskAssessment"]["risky"] is True,
            }
            s_obj = make_sample("A1-adv-isolated", "A1", cs["meta"]["coverageClass"], cs, metrics, checks, sem_r.get("riskAssessment"))
            samples.append(s_obj)
            vis_r = capture_vis(f"{base_a}/adv-isolated.html")
            if vis_r.get("ok"):
                vc = vis_r["contract"]
                add_visual_pdf_checks(s_obj, "pdf-A1-visual", vc, vis_r)
            else:
                s_obj["checks"]["visualCaptureOk"] = False
                s_obj["passed"] = False
        except Exception as exc:
            samples.append(make_sample("A1-adv-isolated", "A1", "U_sem", {}, {"exception": str(exc)[:400]}, {"exceptionFree": False}))

        # ---------------- A2 adv-modern-css ----------------
        try:
            ensure_browser_open()
            sem_r = capture_sem(f"{base_a}/adv-modern-css.html", afterLoadJs="")
            assert sem_r.get("ok"), sem_r.get("error")
            cs = sem_r["contract"]
            import time as _t
            _t.sleep(0.3)
            css_sup = browser.evaluate("window.__cssSupport || {}")
            worklet_err = browser.evaluate("window.__workletErr || null")
            fb_count = sum(1 for pg in cs["pages"] for b in pg["blocks"] for e in (b.get("elements") or []) if e.get("type") == "image" and e.get("role") == "fallback")
            fallback_or_ledger = fb_count >= 1 or has_loss(cs, "FALLBACK_BLANK_REJECTED") or has_loss(cs, "PAGE_BUDGET_REACHED")
            s_obj = make_sample("A2-adv-modern-css", "A2", cs["meta"]["coverageClass"], cs, {
                "cssSupports": css_sup, "workletError": worklet_err, "semanticLocalFallbackElements": fb_count,
                "wideGamutL2Ledgered": has_loss(cs, "WIDE_GAMUT_L2"),
            }, {
                "wideGamutL2LossWithM9": any(l.get("code") == "WIDE_GAMUT_L2" and l.get("mechanism") == "M9" for l in cs.get("losses", [])),
                "complexCssLocalFallbackOrLossLedgerPresent": fallback_or_ledger,
                "modernCssBrowserSupportMeasured": bool(css_sup.get("conic") and css_sup.get("container") and css_sup.get("has")),
            }, sem_r.get("riskAssessment"))
            samples.append(s_obj)
            vis_r = capture_vis(f"{base_a}/adv-modern-css.html")
            if vis_r.get("ok"):
                add_visual_pdf_checks(s_obj, "pdf-A2-visual", vis_r["contract"], vis_r)
            else:
                s_obj["checks"]["visualCaptureOk"] = False
                s_obj["passed"] = False
        except Exception as exc:
            samples.append(make_sample("A2-adv-modern-css", "A2", "U_sem", {}, {"exception": str(exc)[:400]}, {"exceptionFree": False}))

        # ---------------- A3 adv-webgl ----------------
        try:
            ensure_browser_open()
            sem_r = capture_sem(f"{base_a}/adv-webgl.html", afterLoadJs="")
            # Capture while animation is running / default preserveDrawingBuffer=false state
            assert sem_r.get("ok"), sem_r.get("error")
            cs = sem_r["contract"]
            acc_blank, checked_fb = measure_accepted_blank_fallbacks(cs)
            gl_supported = browser.evaluate("Boolean(window.__glSupported)")
            metrics = {"webglSupported": gl_supported, "acceptedFallbackResourcesChecked": checked_fb, "acceptedBlankFallbacksMeasuredByPython": acc_blank, "rejectedBlankFallbackLedgerCount": loss_count_for(cs, "FALLBACK_BLANK_REJECTED")}
            checks = {
                "acceptedBlankFallbacksZeroIndependentMeasurement": acc_blank == 0,
                "canvasOpaqueTextLedgered": has_loss(cs, "OPAQUE_TEXT"),
            }
            s_obj = make_sample("A3-adv-webgl", "A3", cs["meta"]["coverageClass"], cs, metrics, checks, sem_r.get("riskAssessment"))
            samples.append(s_obj)
            # Freeze angle before visual reference/capture so reference frame is deterministic (envelope frozen).
            vis_r = capture_vis(f"{base_a}/adv-webgl.html", afterLoadJs="window.__freezeGl();")
            if vis_r.get("ok"):
                def a3_extra(pdf_res, ch, m):
                    pa = pdf_res.get("pageAudits") or []
                    pdf_orange = sum((p.get("pymupdf") or {}).get("pdfRenderOrangePixels", 0) for p in pa)
                    ref_orange = sum((p.get("pymupdf") or {}).get("refOrangePixels", 0) for p in pa)
                    m["webglOrangePixelsPdfRenderVsReference"] = {"pdfRender": pdf_orange, "reference": ref_orange}
                    ch["webglOrangeTrianglePreservedInPdfPixels"] = ref_orange > 0 and pdf_orange >= 0.95 * ref_orange
                add_visual_pdf_checks(s_obj, "pdf-A3-visual", vis_r["contract"], vis_r, extra_check_fn=a3_extra)
            else:
                s_obj["checks"]["visualCaptureOk"] = False
                s_obj["passed"] = False
        except Exception as exc:
            samples.append(make_sample("A3-adv-webgl", "A3", "U_sem", {}, {"exception": str(exc)[:400]}, {"exceptionFree": False}))

        # ---------------- A4 adv-taint ----------------
        try:
            ensure_browser_open()
            browser.navigate(f"{base_a}/adv-taint.html")
            import time as _t
            deadline = _t.time() + 6
            tstatus = "pending"
            while _t.time() < deadline:
                tstatus = browser.evaluate("window.__taintStatus || 'pending'")
                if tstatus and not str(tstatus).startswith("pending"):
                    break
                _t.sleep(0.2)
            sem_res = browser.call_fn(J.CAPTURE_SEMANTIC_BODY, {"hCap": 20000, "maxPages": 200}, timeout_s=120)
            assert sem_res.get("ok"), sem_res.get("error")
            cs = sem_res["contract"]
            acc_blank, checked_fb = measure_accepted_blank_fallbacks(cs)
            feats = sem_res["riskAssessment"]["features"]
            s_obj = make_sample("A4-adv-taint", "A4", cs["meta"]["coverageClass"], cs, {
                "taintStatus": tstatus, "riskFeatures": feats, "acceptedFallbackResourcesChecked": checked_fb,
                "acceptedBlankFallbacksMeasuredByPython": acc_blank,
                "rejectedBlankFallbackLedgerCount": loss_count_for(cs, "FALLBACK_BLANK_REJECTED"),
                "skippedImageResourceLedgerCount": loss_count_for(cs, "IMAGE_RESOURCE_SKIPPED"),
            }, {
                "canvasActuallyTainted": str(tstatus).startswith("tainted:"),
                "taintOrCanvasRiskDetected": ("tainted-canvas" in feats or "canvas-present" in feats),
                "acceptedBlankFallbacksZeroIndependentMeasurement": acc_blank == 0,
                "canvasOrFallbackLimitLedgered": has_loss(cs, "OPAQUE_TEXT") or has_loss(cs, "FALLBACK_BLANK_REJECTED"),
            }, sem_res.get("riskAssessment"))
            samples.append(s_obj)
            vis_r = capture_vis(f"{base_a}/adv-taint.html")
            if vis_r.get("ok"):
                add_visual_pdf_checks(s_obj, "pdf-A4-visual", vis_r["contract"], vis_r)
            else:
                s_obj["checks"]["visualCaptureOk"] = False
                s_obj["passed"] = False
        except Exception as exc:
            samples.append(make_sample("A4-adv-taint", "A4", "U_sem", {}, {"exception": str(exc)[:400]}, {"exceptionFree": False}))

        # ---------------- A5 adv-chaos (non-deterministic vs frozen repeatability) ----------------
        try:
            ensure_browser_open()
            browser.navigate(f"{base_a}/adv-chaos.html")
            import time as _t
            r1 = browser.call_fn(J.CAPTURE_SEMANTIC_BODY, {"hCap": 20000, "maxPages": 200}, timeout_s=90)
            _t.sleep(0.25)
            r2 = browser.call_fn(J.CAPTURE_SEMANTIC_BODY, {"hCap": 20000, "maxPages": 200}, timeout_s=90)
            assert r1.get("ok") and r2.get("ok"), f"{r1.get('error')} / {r2.get('error')}"
            h1, h2 = canonical_content_hash(r1["contract"]), canonical_content_hash(r2["contract"])

            browser.navigate(f"{base_a}/adv-chaos.html")
            browser.evaluate("window.__freezeChaos()")
            f1 = browser.call_fn(J.CAPTURE_SEMANTIC_BODY, {"hCap": 20000, "maxPages": 200}, timeout_s=90)
            f2 = browser.call_fn(J.CAPTURE_SEMANTIC_BODY, {"hCap": 20000, "maxPages": 200}, timeout_s=90)
            hf1, hf2 = canonical_content_hash(f1["contract"]), canonical_content_hash(f2["contract"])
            s_obj = make_sample("A5-adv-chaos", "A5", f1["contract"]["meta"]["coverageClass"], f1["contract"], {
                "unfrozenHash1": h1, "unfrozenHash2": h2, "frozenHash1": hf1, "frozenHash2": hf2,
                "unfrozenSnapshotIds": [r1["contract"]["meta"]["envelope"]["snapshotId"], r2["contract"]["meta"]["envelope"]["snapshotId"]],
                "frozenSnapshotIds": [f1["contract"]["meta"]["envelope"]["snapshotId"], f2["contract"]["meta"]["envelope"]["snapshotId"]],
                "frozenHashesEqual": hf1 == hf2,
            }, {
                "bothUnfrozenHaveCompleteEnvelope": bool(r1["contract"]["meta"].get("envelope")) and bool(r2["contract"]["meta"].get("envelope")),
                "unfrozenContentChangesRecorded": h1 != h2,
                "frozenTwoCapturesHashIdentical": hf1 == hf2,
                "frozenSnapshotIdIdentical": f1["contract"]["meta"]["envelope"]["snapshotId"] == f2["contract"]["meta"]["envelope"]["snapshotId"],
            }, f1.get("riskAssessment"))
            samples.append(s_obj)
        except Exception as exc:
            samples.append(make_sample("A5-adv-chaos", "A5", "U_sem", {}, {"exception": str(exc)[:400]}, {"exceptionFree": False}))

        # ---------------- A6 adv-infinite (H_cap=20000 default truncation ledger + pCap entry) ----------------
        a6_metrics_for_neg = None
        try:
            ensure_browser_open()
            browser.navigate(f"{base_a}/adv-infinite.html")
            initial_stats = browser.evaluate("window.__feedStats()")
            vis_r = browser.call_fn(J.CAPTURE_VISUAL_BODY, {"shotBase": base_a, "imageFormat": "png", "hCap": 20000, "maxPages": 200}, timeout_s=150)
            assert vis_r.get("ok"), vis_r.get("error")
            vc = vis_r["contract"]
            after_stats = browser.evaluate("window.__feedStats()")
            warnings_joined = " ".join(vis_r.get("warnings") or [])
            cov_ratio = vc["meta"]["envelope"]["coverageRatio"]
            final_h = vc["meta"]["envelope"]["finalHeightPx"]
            a6_metrics_for_neg = {"initialFeed": initial_stats, "afterFeed": after_stats, "coverageRatio": cov_ratio, "stopReason": vc["meta"]["envelope"]["stopReason"], "finalHeightPx": final_h}
            s_obj = make_sample("A6-adv-infinite", "A6", vc["meta"]["coverageClass"], vc, {
                "initialFeed": initial_stats, "afterFeed": after_stats, "visualCoverageRatio": cov_ratio,
                "visualFinalHeightPx": final_h, "visualEnvelopeStopReason": vc["meta"]["envelope"]["stopReason"],
                "truncationWarnings": [w for w in vis_r["warnings"] if ("截断" in w or "CONTENT_TRUNCATED" in w)][:5],
            }, {
                "CONTENT_TRUNCATEDInLosses": has_loss(vc, "CONTENT_TRUNCATED"),
                "coverageRatioBelowOne": cov_ratio < 1.0,
                "envelopeFinalHeightWithinHCap": final_h <= THRESHOLDS["DEFAULT_H_CAP_PX"] + 1.0,
                "userTruncationWarningPresent": bool("CONTENT_TRUNCATED" in warnings_joined or "截断" in warnings_joined),
            }, vis_r.get("riskAssessment"))
            # A6 is visual-contract ledger check; also verify visual slices stay within PDF page limit by running PDF pack (check E_vis false since dynamic infinite page continues mutating)
            job = make_raster_pdf_job(browser, "pdf-A6-pagesize", vc, check_evis=False)
            # Override page refs to contract images (no independent ref needed for page-box check)
            for sp in job["specPages"]:
                sp["refImagePath"] = sp["imagePath"]
            pdf_jobs.append(job)
            def finish_a6(pdf_res, s_obj=s_obj):
                m = dict(s_obj["metrics"])
                m["pdfPageBoxAudit"] = {"pageCount": pdf_res["pageCount"], "maxMediaBoxHeightPt": pdf_res["maxMediaBoxHeightPt"], "mediaBoxBelow14400Pt": pdf_res["mediaBoxBelow14400Pt"]}
                s_obj["metrics"] = m
                ch = dict(s_obj["checks"])
                ch["pdfSinglePageBelow14400pt"] = pdf_res["mediaBoxBelow14400Pt"] and pdf_res["maxMediaBoxHeightPt"] <= THRESHOLDS["PDF_PAGE_MAX_HEIGHT_PT"]
                s_obj["checks"] = ch
                s_obj["passed"] = all(bool(v) for v in ch.values())
            job_links.append(("pdf-A6-pagesize", s_obj, finish_a6))
            samples.append(s_obj)

            # pCap explicit budget cap test (user-set page limit entry)
            browser.navigate(f"{base_a}/adv-tall.html")
            pcap_res = browser.call_fn(J.CAPTURE_SEMANTIC_BODY, {"hCap": 20000, "maxPages": 2}, timeout_s=120)
            mode_surface_checks["pCapSmallCapTruncationLedgered"] = bool(
                pcap_res.get("ok") and len(pcap_res["contract"]["pages"]) <= 2 and has_loss(pcap_res["contract"], "CONTENT_TRUNCATED")
            )
        except Exception as exc:
            samples.append(make_sample("A6-adv-infinite", "A6", "U_ref", {}, {"exception": str(exc)[:400]}, {"exceptionFree": False}))

        # ---------------- A7 adv-tall (13999.5pt forced split + FORCED_SPLIT ledger + stitch MAD) ----------------
        try:
            ensure_browser_open()
            # Strategy 1: large-page forced split with non-uniform horizontal gradient (no blank rows).
            vis_big = capture_vis(f"{base_a}/adv-tall.html", contentHeightPt=12500, maxPageHeightPt=13999.5)
            assert vis_big.get("ok"), vis_big.get("error")
            vc = vis_big["contract"]
            forced_losses = [l for l in vc.get("losses", []) if l.get("code") == "FORCED_SPLIT"]
            slice_heights = [b["blocks"][0]["sourceHeight"] for b in vc["pages"]]
            n_interior_cuts = max(0, len(slice_heights) - 1)
            s_a7 = make_sample("A7-adv-tall-largePage", "A7", vc["meta"]["coverageClass"], vc, {
                "sliceHeightsPx": slice_heights, "forcedSplitLossEntries": len(forced_losses),
                "expectedInteriorCuts": n_interior_cuts, "strategy": "large-page 12500pt target with FORCED_SPLIT ledger (1 CSS px = 1 pt harness page)",
            }, {
                "singlePageWithin13999_5ptEnvelope": all(h <= THRESHOLDS["PDF_PAGE_MAX_HEIGHT_PT"] for h in slice_heights),
                "forcedCutsAllLedgered100Pct": len(forced_losses) >= n_interior_cuts and n_interior_cuts >= 1,
                "forcedSplitEntriesAllHaveBboxAndM6": all(l.get("bbox") is not None and l.get("mechanism") == "M6" for l in forced_losses),
            }, vis_big.get("riskAssessment"))
            samples.append(s_a7)
            job_a7 = make_raster_pdf_job(browser, "pdf-A7-large", vc, check_evis=True)
            pdf_jobs.append(job_a7)

            def finish_a7_big(pdf_res):
                m = dict(s_a7["metrics"])
                m["pdfAudit"] = {k: pdf_res.get(k) for k in ("pageCount", "maxMediaBoxHeightPt", "mediaBoxBelow14400Pt", "mediaBoxWithin13999_5Pt", "pymupdfAllPagesEVisPass", "pdfboxAllPagesEVisPass", "worstMADNormalized", "worstDeltaGt8Ratio", "finalPdfSha256", "finalPdfBytes")}
                # Concatenated PDFBox-rendered pages vs concatenation of independent per-slice CDP
                # reference PNGs captured before navigation away from adv-tall (命题3 stitch MAD).
                jdir = ARTIFACTS_DIR / "pdf-A7-large"
                rendered = []
                ref_slices = []
                for i in range(pdf_res["pageCount"]):
                    p = jdir / "render" / f"pdfbox-page-{i}.png"
                    rp = jdir / f"cdp-ref-slice-{i}.png"
                    if p.is_file():
                        rendered.append(load_rgb(p))
                    if rp.is_file():
                        ref_slices.append(load_rgb(rp))
                ch = dict(s_a7["checks"])
                if rendered and len(ref_slices) == len(rendered):
                    stitched = np.concatenate(rendered, axis=0)
                    ref_arr = np.concatenate(ref_slices, axis=0)
                    stitch_m = mad_and_delta(stitched, ref_arr)
                    m["stitchedPdfBoxRenderVsCdpRefSlicesConcat"] = stitch_m
                    ch["stitchedPagesMAD<=1/255"] = stitch_m["shapeExactMatch"] and stitch_m["madNormalized"] <= THRESHOLDS["MAD_NORMALIZED_MAX"]
                    ch["stitchedPagesDeltaGt8<=0.1%"] = stitch_m["deltaGt8Ratio"] <= THRESHOLDS["DELTA_GT8_RATIO_MAX"]
                    blank_rendered = 0
                    for arr in rendered:
                        lum = 0.2126 * arr[:, :, 0] + 0.7152 * arr[:, :, 1] + 0.0722 * arr[:, :, 2]
                        if float(lum.std()) < 1.0:
                            blank_rendered += 1
                    m["blankRenderedPagesMeasured"] = blank_rendered
                    ch["blankPagesZero"] = blank_rendered == 0
                else:
                    ch["stitchedRenderPresent"] = False
                ch["pdfPagesBelow13999_5pt"] = bool(pdf_res["mediaBoxWithin13999_5Pt"])
                ch["pdfPagesEVisPassBothRasterizers"] = bool(pdf_res["pymupdfAllPagesEVisPass"]) and bool(pdf_res["pdfboxAllPagesEVisPass"])
                s_a7["metrics"] = m
                s_a7["checks"] = ch
                s_a7["passed"] = all(bool(v) for v in ch.values())
            job_links.append(("pdf-A7-large", s_a7, finish_a7_big))

            # Strategy 2: default A4 ideal slice ratio -> page heights far below 14400pt; audit page boxes via PDFBox pack (no pixel MAD needed since 1:1 scale not used for ref here)
            vis_a4 = capture_vis(f"{base_a}/adv-tall.html")
            if vis_a4.get("ok"):
                vca = vis_a4["contract"]
                # Build page-box-only PDF pack using pure slice PNGs at widthPt=sourceWidth (1:1 CSS px = pt for page-box audit)
                key_dir = ARTIFACTS_DIR / "pdf-A7-a4-box"
                key_dir.mkdir(parents=True, exist_ok=True)
                spec_pages = []
                for pi, pg in enumerate(vca["pages"]):
                    b = pg["blocks"][0]
                    im = next(e for e in b["elements"] if e.get("type") == "image" and e.get("role") == "raster")
                    p = key_dir / f"s-{pi}.png"
                    p.write_bytes(base64.b64decode(vca["resources"][im["ref"]]["data"]))
                    spec_pages.append({"imagePath": p, "refImagePath": None, "widthPt": float(b["sourceWidth"]), "heightPt": float(b["sourceHeight"]), "links": [], "bookmarks": [], "overlayTexts": []})
                pdf_jobs.append({"key": "pdf-A7-a4-box", "checkEVis": False, "textRenderMode": "invisible", "dpi": 72.0, "specPages": spec_pages})

                def finish_a4_box(pdf_res, s_a7=s_a7, vca=vca):
                    m = dict(s_a7["metrics"])
                    m["a4IdealRatioPageBoxAudit"] = {"pageCount": pdf_res["pageCount"], "maxMediaBoxHeightPt": pdf_res["maxMediaBoxHeightPt"], "mediaBoxBelow14400Pt": pdf_res["mediaBoxBelow14400Pt"]}
                    s_a7["metrics"] = m
                    ch = dict(s_a7["checks"])
                    ch["defaultA4RatioPagesAllBelow14400pt"] = bool(pdf_res["mediaBoxBelow14400Pt"])
                    s_a7["checks"] = ch
                    s_a7["passed"] = all(bool(v) for v in ch.values())
                job_links.append(("pdf-A7-a4-box", s_a7, finish_a4_box))
            else:
                s_a7["checks"]["a4StrategyCaptureOk"] = False
                s_a7["passed"] = False
        except Exception as exc:
            samples.append(make_sample("A7-adv-tall", "A7", "U_ref", {}, {"exception": str(exc)[:400]}, {"exceptionFree": False}))

        # ---------------- Negative set ----------------
        # N1: Simulated DRM/protected plane (explicitly NOT real EME)
        try:
            ensure_browser_open()
            browser.navigate(f"{base_a}/neg-protected-sim.html")
            sem_n = browser.call_fn(J.CAPTURE_SEMANTIC_BODY, {"hCap": 20000, "maxPages": 200}, timeout_s=90)
            assert sem_n.get("ok"), sem_n.get("error")
            shot_prot, _ = browser.screenshot_png(clip={"x": 10, "y": 0, "width": 360, "height": 400, "scale": 1}, beyond_viewport=True)
            rect_ov = browser.evaluate("(() => { const r = document.getElementById('simBlackOverlay').getBoundingClientRect(); return {x:r.left+window.scrollX,y:r.top+window.scrollY,w:r.width,h:r.height}; })()")
            # Full viewport CDP screenshot to inspect exact overlay pixels
            full_p, _ = browser.screenshot_png(clip={"x": rect_ov["x"], "y": rect_ov["y"], "width": rect_ov["w"], "height": rect_ov["h"], "scale": 1}, beyond_viewport=True)
            arr_ov = np.asarray(Image.open(io.BytesIO(full_p)).convert("RGB"), dtype=np.float32)
            luma_ov = 0.2126 * arr_ov[:, :, 0] + 0.7152 * arr_ov[:, :, 1] + 0.0722 * arr_ov[:, :, 2]
            mean_l, std_l = float(luma_ov.mean()), float(luma_ov.std())
            c = sem_n["contract"]
            negatives.append({
                "id": "NEG-1-simulated-protected-plane",
                "kind": "simulated-protected-plane (NOT real EME DRM)",
                "realEmeDrmStatus": "NOT_RUN",
                "coverageClass": c["meta"]["coverageClass"],
                "lossCodes": list(loss_stats(c)[0].keys()),
                "metrics": {"overlayMeanLuma": mean_l, "overlayStdLuma": std_l},
                "checks": {
                    "overlayObscuresTextInPixelsAndLowVarianceDetected": mean_l < 5.0 and std_l < 2.0,
                    "contractValid": len(validate_contract_v4_rules(c)) == 0,
                    "explicitlyLabelledSimulationNotRealDrm": True,
                },
                "evidenceBasis": EVIDENCE_BASIS + "；DRM 为 simulated 黑色覆盖层示意，非 EME license 流",
            })
        except Exception as exc:
            negatives.append({"id": "NEG-1-simulated-protected-plane", "checks": {"exceptionFree": False}, "error": str(exc)[:300]})

        # N2: Cross-origin iframe unreadable semantic boundary
        try:
            ensure_browser_open()
            sem_n = capture_sem(f"{base_a}/adv-isolated.html")
            c = sem_n["contract"]
            hr = host_doc_rects(browser, ["crossFrame"])["crossFrame"]
            ok_ledger = any(l.get("code") == "OPAQUE_REGION" and l.get("bbox") and intersect_area(l["bbox"], hr) >= 0.5 * hr["width"] * hr["height"] for l in c.get("losses", []))
            joined = "\n".join(all_texts(c))
            negatives.append({
                "id": "NEG-2-cross-origin-iframe-unreadable",
                "kind": "cross-origin-iframe semantic boundary",
                "coverageClass": c["meta"]["coverageClass"],
                "lossCodes": list(loss_stats(c)[0].keys()),
                "checks": {
                    "crossFrameLedgeredWithBbox": bool(ok_ledger),
                    "crossFrameTextNotFabricated": "CrossOriginInnerText" not in joined,
                    "Q1PromptTriggeredForRisk": sem_n["riskAssessment"]["risky"] is True,
                    "contractValid": len(validate_contract_v4_rules(c)) == 0,
                },
                "evidenceBasis": EVIDENCE_BASIS,
            })
        except Exception as exc:
            negatives.append({"id": "NEG-2-cross-origin-iframe-unreadable", "checks": {"exceptionFree": False}, "error": str(exc)[:300]})

        # N3: Infinite scroll truncation negative (uses measured A6 values)
        negatives.append({
            "id": "NEG-3-infinite-scroll-truncation",
            "kind": "infinite-scroll budget & truncation ledger",
            "metrics": a6_metrics_for_neg,
            "checks": {
                "CONTENT_TRUNCATED100Pct": bool(a6_metrics_for_neg and a6_metrics_for_neg["stopReason"] in ("h-cap", "p-cap")),
            },
            "evidenceBasis": EVIDENCE_BASIS,
        })
        # Cross-check with A6 sample directly (CONTENT_TRUNCATED + coverageRatio)
        a6_sample = next((s for s in samples if s and s.get("sampleId") == "A6-adv-infinite"), None)
        if a6_sample:
            negatives[-1]["checks"]["CONTENT_TRUNCATED100Pct"] = has_loss({"losses": a6_sample["losses"]}, "CONTENT_TRUNCATED") and (a6_sample["envelope"].get("coverageRatio", 1) < 1.0) and len(a6_sample["metrics"].get("truncationWarnings", [])) > 0

        # N4: Dangerous URL schemes, userinfo, overlong URI and over-H_cap page
        try:
            ensure_browser_open()
            browser.navigate(f"{base_a}/neg-budget.html")
            sem_n = browser.call_fn(J.CAPTURE_SEMANTIC_BODY, {"hCap": 20000, "maxPages": 200}, timeout_s=120)
            assert sem_n.get("ok"), sem_n.get("error")
            c = sem_n["contract"]
            dom = browser.call_fn(J.DOM_AUDIT_BODY, {"contract": c})
            link_skip_count = loss_count_for(c, "LINK_SKIPPED")
            link_skip_bboxes_ok = all(l.get("bbox") is not None and l.get("mechanism") == "M12" for l in c.get("losses", []) if l.get("code") == "LINK_SKIPPED")
            uris = [l["action"]["uri"] for pg in c["pages"] for b in pg["blocks"] for l in (b.get("links") or []) if (l.get("action") or {}).get("type") == "uri"]
            safe_present = any(u.startswith("https://example.test/safe") for u in uris)
            dangerous_in_contract = [u for u in uris if any(bad in u.lower() for bad in ("javascript:", "data:", "file:", "intent:", "user:pass@"))]
            negatives.append({
                "id": "NEG-4-dangerous-urls-and-over-Hcap",
                "kind": "URL scheme allowlist + link ledger + H_cap budget",
                "coverageClass": c["meta"]["coverageClass"],
                "lossCodes": list(loss_stats(c)[0].keys()),
                "metrics": {"domUnsafeVisibleLinks": dom["domUnsafeVisibleLinks"], "linkSkippedTotalCount": link_skip_count, "retainedUris": uris[:5]},
                "checks": {
                    "allUnsafeLinksLedgeredPerItemWithBbox": link_skip_count >= dom["domUnsafeVisibleLinks"] and dom["domUnsafeVisibleLinks"] >= 5 and link_skip_bboxes_ok,
                    "safeLinkRetained": safe_present,
                    "zeroDangerousUrisInContractLinks": len(dangerous_in_contract) == 0,
                    "contentOverHCapLedgered": has_loss(c, "CONTENT_TRUNCATED") and c["meta"]["envelope"]["coverageRatio"] < 1.0,
                    "contractValid": len(validate_contract_v4_rules(c)) == 0,
                },
                "evidenceBasis": EVIDENCE_BASIS,
            })
        except Exception as exc:
            negatives.append({"id": "NEG-4-dangerous-urls-and-over-Hcap", "checks": {"exceptionFree": False}, "error": str(exc)[:300]})

        # Q1 / trusted-surface fail-closed and mode-policy check on clean vs risky pages
        mode_surface_error = None
        try:
            ensure_browser_open()
            browser.navigate(f"{base_a}/b1-semantic.html")
            mode_surface_checks["noTrustedSurfaceFailsClosedWithCode"] = browser.call_fn(J.NO_PROVIDER_REFUSAL_BODY, {}).get("code") == "TRUSTED_SURFACE_UNAVAILABLE"
            mode_surface_checks["cleanPageNoFalseRiskPrompt"] = (browser.evaluate("window.__bk.detectCaptureRisks(document).risky") is False)
            browser.navigate(f"{base_a}/adv-webgl.html")
            mode_surface_checks["canvasPageRiskDetectedInBrowser"] = (browser.evaluate("window.__bk.detectCaptureRisks(document).features.includes('canvas-present')") is True)
        except Exception as exc:
            mode_surface_error = str(exc)[:400]
            mode_surface_checks["noTrustedSurfaceFailsClosedWithCode"] = False
            mode_surface_checks["cleanPageNoFalseRiskPrompt"] = False
            mode_surface_checks["canvasPageRiskDetectedInBrowser"] = False

        # ---------------- Batch PDF packaging & rendering audit ----------------
        pdf_batch_error = None
        try:
            ensure_browser_open()
            pdf_results = run_pdf_pack_and_render(pdf_jobs) if pdf_jobs else {}
        except Exception as exc:
            pdf_batch_error = str(exc)[:2000]
            pdf_results = {}
        for key, target_sample, fn in job_links:
            if key in pdf_results:
                try:
                    fn(pdf_results[key])
                except Exception as exc:
                    target_sample["checks"]["pdfAuditCallbackExceptionFree"] = False
                    target_sample["metrics"]["pdfCallbackError"] = str(exc)[:500]
                    target_sample["passed"] = False
            else:
                target_sample["checks"]["pdfAuditJobCompleted"] = False
                if pdf_batch_error:
                    target_sample["metrics"]["pdfBatchError"] = pdf_batch_error
                target_sample["passed"] = False
        # Replace A7 top-level coverageClass summary to also carry loss summary per contract (already has).
        samples_ok = all(s["passed"] for s in samples)
        neg_checks_ok = all(all(bool(v) for v in n["checks"].values()) for n in negatives)
        mode_checks_ok = all(bool(v) for v in mode_surface_checks.values())

        summary = {
            "version": "0.4.0-rc.11",
            "generatedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
            "evidenceBasis": EVIDENCE_BASIS,
            "chromeVersion": chrome_version,
            "cdpSessionRebuilds": rebuild_counter["count"],
            "chromeBrowserWs": current_chrome_browser_ws(browser, chrome_ws),
            "driverNote": "Pure Chrome DevTools Protocol (stdlib WebSocket, dual sessions) + product userscript bundle captureStructuredDocument / captureVisualCompleteDocument with TrustedRasterProvider backed by native CDP Page.captureScreenshot (scrollbar-free viewport client box). Independent reference frame sequence F is re-photographed from Python via real scrolled viewports (captureBeyondViewport=False) after product capture restored DOM, because a single giant captureBeyondViewport=True clip (>8k px) was measured to omit composited absolute-positioned labels in Chromium.",
            "pdfAuditBoundary": "Raster/semantic page PDFs packaged by desktop Java PDFBox 2.0.31 and overlaid with PyMuPDF text (invisible render_mode=3 for visual underlay, visible for semantic). Harness text layer wraps strings by measured china-s font advance width with non-overlapping sequential flow per page (china-s uses 1em advance for ASCII; unwrapped lines would overflow page width and be truncated). Android Skia PdfDocument bytes and on-device PDFForge generation are NOT_RUN on this host (tested separately in JVM for link/semantic PDFBox post-processors).",
            "thresholdsDeclaredBeforeRun": THRESHOLDS,
            "w2SpikeDecision": w2.get("decision"),
            "w2SpikeGo": w2_go,
            "modeAndSurfaceChecks": mode_surface_checks,
            "modeAndSurfaceError": mode_surface_error,
            "samples": samples,
            "negatives": negatives,
            "localChecksSummary": {
                "samplesTotal": len(samples),
                "samplesPassed": sum(1 for s in samples if s["passed"]),
                "negativesTotal": len(negatives),
                "negativesPassed": sum(1 for n in negatives if all(bool(v) for v in n["checks"].values())),
                "modeSurfaceChecksPassed": sum(1 for v in mode_surface_checks.values() if v),
                "modeSurfaceChecksTotal": len(mode_surface_checks),
            },
            "localVerificationAllPassed": samples_ok and neg_checks_ok and mode_checks_ok and w2_go,
            "gates": {
                "G1_v0334DevicePdfBaseline": {"status": "NOT_RUN", "reason": "No target Android device / emulator on host; desktop renders never used as device PDF"},
                "G2_original17OnlineSamples": {"status": "NOT_RUN", "reason": "Original v0.4.0-plan evidence bundle not on host; reconstructed local samples measured instead (非原始证据包重跑)"},
                "G3_probeAndContractAudit": {"status": "MEASURED_ON_RECONSTRUCTED_PROBE", "sRGBProbe6Of6": next((s["metrics"].get("sRGBProbePassCount") for s in samples if s["sampleId"] == "probe-color"), None)},
                "G4_v040FixAcceptance": {"status": "PARTIAL_RECONSTRUCTED_DESKTOP_AND_JVM_ONLY", "localSamplesAllPassed": samples_ok, "deviceAcceptance": "NOT_RUN"},
                "G5_crossReaderMatrix": {"status": "NOT_RUN", "reason": "No Android devices / cross-reader matrix; desktop PyMuPDF vs PDFBox cross-rasterizer diffs reported per PDF for reference only"},
                "G6_securityCompliance": {"status": "SEE_SECURITY_AUDIT_JSON", "note": "22 STR rules failCount checked by verifier/tool/security_audit.py; cve-scan runtime & executable classpaths 0 known CVEs with metadata/internal-only residuals disclosed"},
            },
            "releaseGateConclusion": FIXED_RELEASE_CONCLUSION,
        }

        out_json = RESULTS_DIR / "benchmark-v2.json"
        out_json.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")

        # Markdown summary
        md = [
            "# benchmark-v2 汇总（v0.4.0-rc.1）",
            "",
            f"- **证据来源说明**：{EVIDENCE_BASIS}",
            f"- 浏览器与入口：{chrome_version}，纯 CDP WebSocket 双会话驱动；视觉模式通过 `TrustedRasterProvider` 由原生 CDP `Page.captureScreenshot` 提供帧。",
            f"- **W2 受信任栅格面门禁裁决**：`{w2.get('decision')}`",
            f"- **本地重建集与探针检查**：`{summary['localChecksSummary']['samplesPassed']}/{summary['localChecksSummary']['samplesTotal']}` 样本通过，`{summary['localChecksSummary']['negativesPassed']}/{summary['localChecksSummary']['negativesTotal']}` 负面集通过，模式/受信任面检查 `{summary['localChecksSummary']['modeSurfaceChecksPassed']}/{summary['localChecksSummary']['modeSurfaceChecksTotal']}` 通过。",
            f"- **固定准出结论**：**{FIXED_RELEASE_CONCLUSION}**（G1 `NOT_RUN`、G5 `NOT_RUN`、Android 设备 instrumentation `NOT_RUN`、G2 原始 17 样本未重跑；桌面结果不冒充真机/跨阅读器证据）。",
            "",
            "| 样本 | coverageClass | loss 条目 / 总 count | loss code（mechanism） | attestation（scope/status） | 核心实测指标摘要 | 本地检查 |",
            "|---|---|---|---|---|---|---|",
        ]
        for s in samples:
            codes = "、".join(f"{k}({','.join(v['mechanisms'])})" for k, v in sorted(s["lossSummaryByCode"].items())) or "—"
            att = f"{s['attestation'].get('scope', '')}/{s['attestation'].get('status', '')}"
            m_short = []
            for k in ("sRGBProbePassCount", "stackConsistent", "domTextNodeExactRecallInContract", "linkCoverage", "textBboxCrossings", "frozenHashesEqual", "visualCoverageRatio", "visualPdfAudit"):
                if k in s["metrics"]:
                    v = s["metrics"][k]
                    if k == "visualPdfAudit" and isinstance(v, dict):
                        m_short.append(f"PDF页={v.get('pageCount')}, maxMediaBoxH={v.get('maxMediaBoxHeightPt')}pt, E_vis(PyMuPDF/PDFBox)={v.get('pymupdfAllPagesEVisPass')}/{v.get('pdfboxAllPagesEVisPass')}, 最差MADnorm={v.get('worstMADNormalized')}")
                    else:
                        m_short.append(f"{k}={v}")
            if not m_short:
                for k, v in list(s["metrics"].items())[:4]:
                    m_short.append(f"{k}={str(v)[:80]}")
            failed_names = [k for k, v in s["checks"].items() if not v]
            status = "PASS" if s["passed"] else f"FAIL({', '.join(failed_names[:4])})"
            md.append(f"| {s['sampleId']} | {s['coverageClass']} | {s['lossEntriesCount']} / {s['lossTotalCount']} | {codes} | {att} | {'；'.join(m_short)[:260]} | {status} |")

        md += ["", "## 负面集（各 ≥1）", "", "| 负面项 | 类型 | 检查 | 通过 |", "|---|---|---|---|"]
        for n in negatives:
            chs = "、".join(f"{k}={'OK' if v else 'FAIL'}" for k, v in n["checks"].items())
            ok = all(bool(v) for v in n["checks"].values())
            md.append(f"| {n['id']} | {n.get('kind', '')} | {chs} | {'PASS' if ok else 'FAIL'} |")

        md += [
            "",
            "## G1–G6 门禁与准出说明",
            "",
            "- G1（v0.3.34 目标真机 PDF）：`NOT_RUN`（无目标设备）。",
            "- G2（原始 17 样本）：`NOT_RUN`（原始证据目录不在本机，重建集不等同原始样本重跑）。",
            "- G5（跨阅读器真机矩阵）：`NOT_RUN`（报告内 `crossRasterizerWorstMADNormalized` 仅为桌面 PyMuPDF 与 PDFBox 两个光栅器的同 PDF 对照，不冒充跨阅读器矩阵）。",
            "- 设备 instrumentation：编译通过（`assembleDebugAndroidTest`），真机执行 `NOT_RUN`；唯一 JVM 跳过为 ADR-001 白名单 `RobolectricPdfSpikeTest`。",
            f"- **结论：{FIXED_RELEASE_CONCLUSION}**。",
        ]
        (RESULTS_DIR / "benchmark-v2.md").write_text("\n".join(md) + "\n", encoding="utf-8")

        print(json.dumps({
            "localVerificationAllPassed": summary["localVerificationAllPassed"],
            "localChecksSummary": summary["localChecksSummary"],
            "w2SpikeDecision": summary["w2SpikeDecision"],
            "modeAndSurfaceChecks": mode_surface_checks,
            "releaseGateConclusion": FIXED_RELEASE_CONCLUSION,
            "failedSamples": [s["sampleId"] for s in samples if not s["passed"]],
            "failedNegatives": [n["id"] for n in negatives if not all(bool(v) for v in n["checks"].values())],
        }, ensure_ascii=False, indent=2))
        return 0 if summary["localVerificationAllPassed"] else 1
    finally:
        if browser:
            browser.close()
        stop_site_servers(servers)


if __name__ == "__main__":
    raise SystemExit(main())
