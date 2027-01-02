#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 YDW99
"""M1 W2: Trusted raster surface spike over native Chrome DevTools Protocol (CDP).

Gate runs BEFORE declaring any U_ref visual-equivalence result in benchmark/v040.
Budgets below are fixed BEFORE execution and embedded verbatim in the JSON output.
"""
import base64
import datetime
import io
import json
from pathlib import Path
import statistics
import time

import numpy as np
from PIL import Image
from playwright.sync_api import sync_playwright

from bench_common import (
    EVIDENCE_BASIS,
    RESULTS_DIR,
    browser_launch_args,
    find_chrome,
    load_rgb,
    load_rgb_from_bytes,
    sha256_bytes,
    start_site_servers,
    stop_site_servers,
)

BUDGETS = {
    "fullPageCaptureBeyondViewportMsMax": 5000.0,
    "viewportPngMedianMsMax": 1000.0,
    "lazyLoadAfterEnvelopeMinRatio": 0.95,
    "bottomRegionStdIncreaseAfterLazyMin": 5.0,
    "webglOrangePixelsMin": 500,
    "crossIframeRegionStdMin": 5.0,
    "fullPageDimensionTolerancePx": 8,
    "fullPagePixelMemoryBudgetMiB": 128.0,
    "protectedSimulatedBlankDetectionRequired": True,
}


def png_stats(png_bytes: bytes) -> tuple[np.ndarray, int, str]:
    arr = load_rgb_from_bytes(png_bytes)
    return arr, len(png_bytes), sha256_bytes(png_bytes)


def count_color_bands(arr: np.ndarray, rgb=(18, 52, 86), tol=6) -> int:
    target = np.array(rgb, dtype=np.int16)
    row_match = (np.abs(arr[:, :, :3] - target).max(axis=2) <= tol).mean(axis=1) > 0.6
    bands = 0
    prev = False
    for v in row_match:
        if v and not prev:
            bands += 1
        prev = bool(v)
    return bands


def region_stats(arr: np.ndarray, x: float, y: float, w: float, h: float) -> dict:
    x0 = max(0, int(round(x)))
    y0 = max(0, int(round(y)))
    x1 = min(arr.shape[1], int(round(x + w)))
    y1 = min(arr.shape[0], int(round(y + h)))
    crop = arr[y0:y1, x0:x1, :3]
    if crop.size == 0:
        return {"std": 0.0, "mean": 0.0, "orangePixels": 0}
    luma = 0.2126 * crop[:, :, 0] + 0.7152 * crop[:, :, 1] + 0.0722 * crop[:, :, 2]
    orange = ((crop[:, :, 0] > 200) & (crop[:, :, 1] > 50) & (crop[:, :, 1] < 180) & (crop[:, :, 2] < 90)).sum()
    return {"std": float(luma.std()), "mean": float(luma.mean()), "orangePixels": int(orange)}


def main() -> int:
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    servers, base_a, base_b = start_site_servers()
    report = {
        "gate": "M1-W2 trusted raster surface spike",
        "evidenceBasis": EVIDENCE_BASIS,
        "generatedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "budgets": BUDGETS,
        "budgetsDeclaredBeforeRun": True,
        "fixtureRevisionNotes": ["Run 1 placed lazy cards inside initial 600px viewport so 10/10 loaded before scroll (lazyPixelsPresentInCdpFullFrame=false, W2_NO_GO). Fixed fixture layout by adding a 1000px spacer so lazy grid starts below fold. Budgets and check formulas unchanged."],
    }
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=find_chrome(), headless=True, args=browser_launch_args())
            context = browser.new_context(viewport={"width": 800, "height": 600}, device_scale_factor=1)
            page = context.new_page()
            cdp = context.new_cdp_session(page)

            report["browserVersion"] = browser.version
            report["chromeBinary"] = find_chrome()
            report["cdpTransport"] = "Playwright context.new_cdp_session -> native CDP Page.captureScreenshot / Page.getLayoutMetrics"

            page.goto(f"{base_a}/spike-page.html", wait_until="load", timeout=30_000)
            page.wait_for_timeout(400)

            before_lazy = page.evaluate("""() => {
              const imgs = Array.from(document.querySelectorAll('.lazy-card img'));
              return { total: imgs.length, loaded: imgs.filter(i => i.complete && i.naturalWidth > 0).length };
            }""")
            layout_before = cdp.send("Page.getLayoutMetrics")

            t0 = time.perf_counter()
            shot_before = cdp.send("Page.captureScreenshot", {"format": "png", "captureBeyondViewport": True})
            ms_before = (time.perf_counter() - t0) * 1000.0
            png_before = base64.b64decode(shot_before["data"])
            arr_before, bytes_before, sha_before = png_stats(png_before)

            # Default document envelope: scroll to trigger IntersectionObserver lazy-load, then return to top and freeze.
            page.evaluate("""async () => {
              const step = Math.max(64, Math.floor(window.innerHeight * 0.75));
              const maxY = Math.max(document.documentElement.scrollHeight, document.body.scrollHeight);
              for (let y = step; y <= maxY + step; y += step) {
                window.scrollTo(0, y);
                await new Promise(r => setTimeout(r, 40));
              }
              window.scrollTo(0, 0);
              const st = document.createElement('style');
              st.id = 'spikeFreezeStyle';
              st.textContent = '*,*::before,*::after{animation-play-state:paused!important;transition:none!important}';
              document.head.appendChild(st);
            }""")
            page.wait_for_timeout(350)
            page.evaluate("() => { if (typeof window.__freezeGl === 'function') window.__freezeGl(); }")
            page.wait_for_timeout(100)

            after_lazy = page.evaluate("""() => {
              const imgs = Array.from(document.querySelectorAll('.lazy-card img'));
              return { total: imgs.length, loaded: imgs.filter(i => i.complete && i.naturalWidth > 0).length };
            }""")
            metrics = cdp.send("Page.getLayoutMetrics")
            css_content = metrics.get("cssContentSize") or metrics.get("contentSize") or {}
            expected_w = float(css_content.get("width", 800))
            expected_h = float(css_content.get("height", 3000))
            rects = page.evaluate("""() => {
              const g = document.getElementById('glCanvas').getBoundingClientRect();
              const f = document.querySelector('iframe').getBoundingClientRect();
              const cards = Array.from(document.querySelectorAll('.lazy-card')).map(el => {
                const r = el.getBoundingClientRect(); return { top: r.top + window.scrollY, bottom: r.bottom + window.scrollY };
              });
              return {
                gl: { x: g.left + window.scrollX, y: g.top + window.scrollY, w: g.width, h: g.height },
                iframe: { x: f.left + window.scrollX, y: f.top + window.scrollY, w: f.width, h: f.height },
                lastLazyBottom: cards.length ? Math.max(...cards.map(c => c.bottom)) : 1000,
                scrollY: window.scrollY,
              };
            }""")

            t1 = time.perf_counter()
            shot_full = cdp.send("Page.captureScreenshot", {"format": "png", "captureBeyondViewport": True})
            full_ms = (time.perf_counter() - t1) * 1000.0
            png_full = base64.b64decode(shot_full["data"])
            arr_full, full_bytes, full_sha = png_stats(png_full)

            # Bottom lazy band region: from first lazy card top to last lazy bottom.
            lazy_top = page.evaluate("() => document.querySelector('.lazy-card').getBoundingClientRect().top + window.scrollY")
            lazy_h = max(10, rects["lastLazyBottom"] - lazy_top)
            bottom_stats_before = region_stats(arr_before, 0, lazy_top, 780, lazy_h)
            bottom_stats_after = region_stats(arr_full, 0, lazy_top, 780, lazy_h)
            fixed_bands_full = count_color_bands(arr_full)

            # Naive viewport stitching without fixed de-duplication (capture 4 frames at distinct scroll offsets).
            vp_frame_bands = []
            vp_png_sizes = []
            for sy in (0, 600, 1200, 1800):
                page.evaluate(f"() => window.scrollTo(0, {sy})")
                page.wait_for_timeout(60)
                s = cdp.send("Page.captureScreenshot", {"format": "png", "captureBeyondViewport": False})
                b = base64.b64decode(s["data"])
                a = load_rgb_from_bytes(b)
                vp_frame_bands.append(count_color_bands(a))
                vp_png_sizes.append(len(b))

            # Latency & size comparison PNG vs JPEG q85 over 5 viewport frames.
            png_ms_list, png_bytes_list, jpg_ms_list, jpg_bytes_list = [], [], [], []
            for sy in (0, 500, 1000, 1500, 2000):
                page.evaluate(f"() => window.scrollTo(0, {sy})")
                page.wait_for_timeout(50)
                tp = time.perf_counter()
                s_png = cdp.send("Page.captureScreenshot", {"format": "png", "captureBeyondViewport": False})
                png_ms_list.append((time.perf_counter() - tp) * 1000.0)
                png_bytes_list.append(len(base64.b64decode(s_png["data"])))
                tj = time.perf_counter()
                s_jpg = cdp.send("Page.captureScreenshot", {"format": "jpeg", "quality": 85, "captureBeyondViewport": False})
                jpg_ms_list.append((time.perf_counter() - tj) * 1000.0)
                jpg_bytes_list.append(len(base64.b64decode(s_jpg["data"])))
            page.evaluate("() => window.scrollTo(0, 0)")
            page.wait_for_timeout(80)

            gl_region = region_stats(arr_full, rects["gl"]["x"], rects["gl"]["y"], rects["gl"]["w"], rects["gl"]["h"])
            iframe_region = region_stats(arr_full, rects["iframe"]["x"], rects["iframe"]["y"], rects["iframe"]["w"], rects["iframe"]["h"])
            webgl_ok = bool(page.evaluate("() => Boolean(window.__webglOk)"))

            # Simulated protected plane (solid black full-viewport overlay — NOT real EME DRM).
            page.evaluate("""() => {
              const d = document.createElement('div');
              d.id = 'simProtectedPlane';
              d.style.cssText = 'position:fixed;left:0;top:0;width:100vw;height:100vh;background:#000000;z-index:2147483647';
              document.body.appendChild(d);
            }""")
            page.wait_for_timeout(120)
            s_prot = cdp.send("Page.captureScreenshot", {"format": "png", "captureBeyondViewport": False})
            prot_arr = load_rgb_from_bytes(base64.b64decode(s_prot["data"]))
            pluma = 0.2126 * prot_arr[:, :, 0] + 0.7152 * prot_arr[:, :, 1] + 0.0722 * prot_arr[:, :, 2]
            prot_mean = float(pluma.mean())
            prot_std = float(pluma.std())
            page.evaluate("() => { const d = document.getElementById('simProtectedPlane'); if (d) d.remove(); }")

            lazy_ratio = after_lazy["loaded"] / max(1, after_lazy["total"])
            dim_ok = (abs(arr_full.shape[1] - expected_w) <= BUDGETS["fullPageDimensionTolerancePx"]
                      and abs(arr_full.shape[0] - expected_h) <= BUDGETS["fullPageDimensionTolerancePx"])
            pixel_mem_mib = (arr_full.shape[0] * arr_full.shape[1] * 4) / (1024.0 * 1024.0)
            black_detector_hit = bool(prot_mean < 5.0 and prot_std < 2.0)

            checks = {
                "fullPageDimensionsWithinBudget": dim_ok,
                "fullPageCaptureWithinMsBudget": full_ms <= BUDGETS["fullPageCaptureBeyondViewportMsMax"],
                "viewportPngMedianWithinMsBudget": statistics.median(png_ms_list) <= BUDGETS["viewportPngMedianMsMax"],
                "lazyLoadTriggeredByDocumentEnvelope": lazy_ratio >= BUDGETS["lazyLoadAfterEnvelopeMinRatio"],
                "lazyPixelsPresentInCdpFullFrame": bottom_stats_after["std"] >= bottom_stats_before["std"] + BUDGETS["bottomRegionStdIncreaseAfterLazyMin"],
                "pixelMemoryWithinBudget": pixel_mem_mib <= BUDGETS["fullPagePixelMemoryBudgetMiB"],
                "crossOriginIframeAppearanceInCdpFrame": iframe_region["std"] >= BUDGETS["crossIframeRegionStdMin"],
                "simulatedProtectedBlackPlaneDetected": black_detector_hit,
                "scrollReturnedToTop": abs(rects["scrollY"]) < 1.0,
            }
            if webgl_ok:
                checks["webglAppearanceInCdpFrame"] = gl_region["orangePixels"] >= BUDGETS["webglOrangePixelsMin"]
            else:
                # Record SwiftShader WebGL availability explicitly; do not fake pixel presence.
                checks["webglAppearanceInCdpFrame"] = False

            go = all(checks.values())
            report.update({
                "webglAvailableInHeadlessSwiftShader": webgl_ok,
                "measurements": {
                    "lazyBeforeEnvelope": before_lazy,
                    "lazyAfterEnvelope": after_lazy,
                    "lazyAfterEnvelopeRatio": lazy_ratio,
                    "preEnvelopeFullPageCaptureMs": round(ms_before, 2),
                    "preEnvelopeFullPagePngBytes": bytes_before,
                    "preEnvelopeFullPageSha256": sha_before,
                    "postEnvelopeFullPageCaptureMs": round(full_ms, 2),
                    "postEnvelopeFullPagePngBytes": full_bytes,
                    "postEnvelopeFullPageSha256": full_sha,
                    "fullFrameWidthPx": arr_full.shape[1],
                    "fullFrameHeightPx": arr_full.shape[0],
                    "expectedCssContentWidth": expected_w,
                    "expectedCssContentHeight": expected_h,
                    "estimatedFullFrameRgbaMiB": round(pixel_mem_mib, 2),
                    "bottomLazyRegionStdBeforeEnvelope": round(bottom_stats_before["std"], 3),
                    "bottomLazyRegionStdAfterEnvelope": round(bottom_stats_after["std"], 3),
                    "fixedBarColorBandsInFullPageCaptureBeyondViewport": fixed_bands_full,
                    "fixedBarColorBandsPerViewportFrame": vp_frame_bands,
                    "fixedBarColorBandsNaiveViewportStitchTotal": sum(vp_frame_bands),
                    "viewportPngMedianMs": round(statistics.median(png_ms_list), 2),
                    "viewportPngMedianBytes": int(statistics.median(png_bytes_list)),
                    "viewportJpegQ85MedianMs": round(statistics.median(jpg_ms_list), 2),
                    "viewportJpegQ85MedianBytes": int(statistics.median(jpg_bytes_list)),
                    "jpegQ85ByteCompressionRatioVsPng": round(statistics.median(png_bytes_list) / max(1, statistics.median(jpg_bytes_list)), 2),
                    "webglRegion": gl_region,
                    "crossIframeRegion": iframe_region,
                    "simulatedProtectedPlaneMeanLuma": round(prot_mean, 3),
                    "simulatedProtectedPlaneStdLuma": round(prot_std, 3),
                },
                "checks": checks,
                "decision": "W2_GO" if go else "W2_NO_GO",
                "go": go,
                "surfaceCandidates": {
                    "chromeCdpPageCaptureScreenshot": "TESTED_DESKTOP_GO" if go else "TESTED_DESKTOP_NO_GO",
                    "chromeExtensionCaptureVisibleTab": "DESIGN_CANDIDATE_NOT_PACKAGED (NOT_RUN)",
                    "androidWebViewOrMediaProjection": "NOT_RUN_DEVICE (no Android device/emulator on this host)",
                    "plainTampermonkeyForeignObjectClone": "REJECTED_AS_TRUSTED_SURFACE (not compositor output; never labelled U_ref)",
                    "realEmeDrmSample": "NOT_RUN (no DRM license stream/sample; simulated black overlay measured separately)",
                },
                "uRefScopeStatement": (
                    "W2 Go 仅适用于桌面 Chrome 160 调试协议 CDP Page.captureScreenshot 宿主入口（S1–S3 合成像素，对声明参考光栅器/DPI）。"
                    "Android WebView/MediaProjection 捕获面、真机 DRM 与扩展打包入口未在本机验证，不作 U_ref 保证。"
                    if go else
                    "W2 spike 未达预算门槛（W2_NO_GO）：按恢复指南执行 M1′ 撤销 U_ref 视觉等价承诺，仅保留语义模式与账本声明。"
                ),
            })
            browser.close()
    finally:
        stop_site_servers(servers)

    out = RESULTS_DIR / "w2-cdp-spike.json"
    out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({
        "decision": report["decision"],
        "webglOk": report.get("webglAvailableInHeadlessSwiftShader"),
        "checks": report.get("checks"),
        "fullPageMs": report.get("measurements", {}).get("postEnvelopeFullPageCaptureMs"),
        "fullPageBytes": report.get("measurements", {}).get("postEnvelopeFullPagePngBytes"),
        "fullPageDims": [report.get("measurements", {}).get("fullFrameWidthPx"), report.get("measurements", {}).get("fullFrameHeightPx")],
        "lazyBeforeAfter": [report.get("measurements", {}).get("lazyBeforeEnvelope"), report.get("measurements", {}).get("lazyAfterEnvelope")],
        "fixedBandsFullVsNaiveStitch": [report.get("measurements", {}).get("fixedBarColorBandsInFullPageCaptureBeyondViewport"), report.get("measurements", {}).get("fixedBarColorBandsNaiveViewportStitchTotal")],
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
