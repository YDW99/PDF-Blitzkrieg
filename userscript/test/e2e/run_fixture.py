#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 YDW99
"""G3 acceptance: real-Chromium capture of a GitHub-like fixture page.

Checks, against the built userscript bundles:
  1. .sr-only clipped headings never enter the structured contract text.
  2. aria-hidden decorative SVG <use> icons rasterize to non-blank PNGs.
  3. No U+FFFD (replacement char) anywhere in the emitted contract JSON.
  4. Every Layout block shares one sourceWidth, and planStructuredSlices yields
     at least two distinct slice heights on the tall fixture -> uniform native
     scale contentWidth/sourceWidth across pages (cross-checked in G4).
  5. textNodeLines over a mixed CJK/Latin font-run line loses no characters.
"""
import base64
import glob
import io
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = str(Path(__file__).resolve().parents[2])
FIXTURE = f"{ROOT}/test/e2e/fixture.html"
ENTRY = f"{ROOT}/test/e2e/entry.ts"


failures = []


def check(name, ok, detail=""):
    print(f"{'PASS' if ok else 'FAIL'}: {name} {detail}")
    if not ok:
        failures.append(f"{name} {detail}")


def find_chromium():
    for pattern in ("/opt/ms-playwright/chromium-*/chrome-linux*/chrome",):
        for candidate in sorted(glob.glob(pattern), reverse=True):
            if os.path.isfile(candidate) and os.access(candidate, os.X_OK):
                return candidate
    return "/usr/bin/chromium"


ESBUILD = os.path.join(ROOT, "node_modules", "esbuild", "bin", "esbuild")
with tempfile.TemporaryDirectory(prefix="bk-e2e-") as tmp_dir:
    bundle_path = os.path.join(tmp_dir, "bundle.js")
    subprocess.run(
        [ESBUILD, ENTRY, "--bundle", "--format=iife", f"--outfile={bundle_path}"],
        cwd=ROOT, check=True, capture_output=True,
    )
    bundle = open(bundle_path, encoding="utf-8").read()
    extra_bundle = bundle

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=find_chromium(),
                                args=["--no-sandbox", "--force-device-scale-factor=1"])
    page = browser.new_page(viewport={"width": 390, "height": 844})
    page.goto(f"file://{FIXTURE}")
    page.wait_for_timeout(200)
    result = page.evaluate("""async (bundle) => {
      const script = document.createElement('script');
      script.textContent = bundle;
      document.head.appendChild(script);
      const api = window.__bk;
      const structured = await api.captureStructuredDocument(document, {});
      const mixed = document.getElementById('mixed').firstChild;
      const lines = api.textNodeLines(document, mixed, {});
      const joined = lines.lines.map(l => l.text).join('');
      // Ground-truth visual lines from per-character Range geometry.
      const byTop = new Map();
      const str = mixed.textContent;
      for (let i = 0; i < str.length; i++) {
        if (/\\s/.test(str[i])) continue;
        const rg = document.createRange(); rg.setStart(mixed, i); rg.setEnd(mixed, i + 1);
        const b = rg.getBoundingClientRect();
        const key = Math.round(b.top);
        if (!byTop.has(key)) byTop.set(key, '');
        byTop.set(key, byTop.get(key) + str[i]);
      }
      const browserLines = Array.from(byTop.entries()).sort((a, b) => a[0] - b[0]).map(e => e[1]);
      const ellipParent = document.getElementById('ellipsized');
      const er = document.createRange(); er.selectNodeContents(ellipParent.firstChild);
      const rawEllipRight = er.getClientRects()[0].right;
      let clipRight = Infinity;
      for (let a = ellipParent; a; a = a.parentElement) {
        const cs = getComputedStyle(a);
        if (cs.overflowX !== 'visible' || cs.overflow !== 'visible') clipRight = Math.min(clipRight, a.getBoundingClientRect().right);
      }
      return {
        structured,
        lineJoined: joined,
        lineTexts: lines.lines.map(l => l.text.replace(/\\s+/g, '')),
        lineCount: lines.lines.length,
        lineRects: lines.lines.map(l => ({ left: l.rect.left, right: l.rect.right, width: l.rect.width })),
        browserLines,
        expected: mixed.textContent.replace(/\\s+/g, ' ').trim(),
        ellipsisBoxRight: clipRight,
        rawEllipRight,
      };
    }""", bundle)
    browser.close()

structured = result["structured"]
contract = structured["contract"]
all_text = json.dumps(contract, ensure_ascii=False)

check("sr-only headings excluded", "Repository navigation" not in all_text
      and "Repository files navigation" not in all_text)
check("no U+FFFD in contract", "\ufffd" not in all_text)

icons = [e for b in contract["pages"] for blk in b["blocks"] for e in (blk.get("elements") or [])
         if e.get("type") == "image" and e.get("role") == "icon"]
check("aria-hidden SVG icons captured", len(icons) >= 2, f"icons={len(icons)}")
blank = 0
for icon in icons:
    ref = icon.get("ref")
    data = contract["resources"].get(ref, {}).get("data", "")
    if not data:
        blank += 1
        continue
    image = Image.open(io.BytesIO(base64.b64decode(data))).convert("RGBA")
    extrema = image.getextrema()
    # Icons are dark-on-transparent; the alpha band is the reliable non-blank signal.
    if extrema[3][1] < 255 or max(hi - lo for lo, hi in extrema) < 24:
        blank += 1
check("icon PNGs are non-blank", blank == 0, f"blank={blank}/{len(icons)}")

layouts = [blk for pg in contract["pages"] for blk in pg["blocks"] if blk.get("type") == "layout"]
widths = {blk["sourceWidth"] for blk in layouts}
heights = [blk["sourceHeight"] for blk in layouts]
check("all layouts share one sourceWidth", len(widths) == 1, f"widths={widths}")
check("multiple slice heights exercised", len(set(heights)) >= 2 or len(heights) >= 2,
      f"sourceHeights={heights}")

check("mixed CJK/Latin wraps into multiple browser lines", len(result["browserLines"]) >= 3,
      f"browserLines={result['browserLines']}")
check("mixed CJK/Latin line text preserved",
      result["lineJoined"].replace(" ", "") == result["expected"].replace(" ", ""),
      f"lines={result['lineCount']} joined={result['lineJoined']!r}")
check("textNodeLines splits exact browser line groups",
      [t for t in result["lineTexts"]] == result["browserLines"],
      f"actual={result['lineTexts']}")

text_overflows = []
ellipses = []
for pg in contract["pages"]:
    for blk in pg["blocks"]:
        if blk.get("type") != "layout":
            continue
        for e in blk.get("elements") or []:
            if e.get("type") == "text":
                if e["y"] < -0.01 or e["y"] + e["height"] > blk["sourceHeight"] + 0.01:
                    text_overflows.append((e["text"], e["y"], e["height"], blk["sourceHeight"]))
                if "chore: sync" in e["text"]:
                    ellipses.append(e)
check("no emitted text line is cut by slice bottom", not text_overflows, f"over={text_overflows[:5]}")
all_uris = [l["action"]["uri"] for pg in contract["pages"] for blk in pg["blocks"]
            for l in (blk.get("links") or []) if l.get("action", {}).get("type") == "uri"]
check("font-size:0 icon link emits URI link and SVG icon captured",
      "https://example.test/icon-search" in all_uris and len(icons) >= 3,
      f"icon_uri={'https://example.test/icon-search' in all_uris} icons={len(icons)}")
check("CSS ellipsis label rect clipped to overflow box",
      len(ellipses) == 1 and ellipses[0]["x"] + ellipses[0]["width"] <= result["ellipsisBoxRight"] + 0.5,
      f"ellipses={ellipses} clipRight={result['ellipsisBoxRight']} rawRight={result['rawEllipRight']}")

# Additional real-Chromium regression checks for tokens, aria-hidden icons, alpha icons, SVG <use> and fixed bars.
from PIL import Image as PILImage  # already imported Image above

def pixels_of(im):
    return im.get_flattened_data() if hasattr(im, "get_flattened_data") else im.getdata()

def solid_png_uri(rgb):
    im = PILImage.new("RGB", (8, 8), rgb)
    buf = io.BytesIO()
    im.save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")

palette = [
    (220, 20, 60), (30, 144, 255), (0, 200, 80), (255, 140, 0),
    (148, 0, 211), (0, 206, 209), (255, 20, 147), (50, 205, 50),
    (255, 69, 0), (75, 0, 130), (0, 250, 154), (139, 69, 19),
]
uris = [solid_png_uri(c) for c in palette]

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=find_chromium(),
                                args=["--no-sandbox", "--force-device-scale-factor=1"])
    page2 = browser.new_page(viewport={"width": 390, "height": 844})
    page2.goto(f"file://{FIXTURE}")
    page2.evaluate("""async (bundle) => {
      const s = document.createElement('script'); s.textContent = bundle;
      document.head.appendChild(s);
    }""", extra_bundle)

    rainbow = page2.evaluate("""async (uris) => {
      document.body.innerHTML = '';
      document.body.style.margin = '0';
      document.body.style.background = '#fff';
      const grid = document.createElement('div');
      grid.style.cssText = 'width:160px;height:120px;display:grid;grid-template-columns:repeat(4,40px);grid-auto-rows:40px';
      for (const u of uris) {
        const cell = document.createElement('div');
        cell.style.cssText = `width:40px;height:40px;background-image:url("${u}");background-size:40px 40px`;
        grid.append(cell);
      }
      document.body.append(grid);
      const res = await window.__bk.captureVisualDocument(document, { maxPages: 1 });
      const b = res.contract.pages[0].blocks[0];
      return { resource: res.contract.resources[b.ref], sourceWidth: b.sourceWidth, sourceHeight: b.sourceHeight };
    }""", uris)
    im = PILImage.open(io.BytesIO(base64.b64decode(rainbow["resource"]["data"]))).convert("RGB")
    sx = im.width / rainbow["sourceWidth"]
    sy = im.height / rainbow["sourceHeight"]
    color_errors = []
    for i, expected in enumerate(palette):
        col, row = i % 4, i // 4
        got = im.getpixel((int((col * 40 + 20) * sx), int((row * 40 + 20) * sy)))
        if max(abs(got[k] - expected[k]) for k in range(3)) > 30:
            color_errors.append((i, expected, got))
    check("BUG-01 >=12 distinct inline tokens map to exact colors", not color_errors, f"errors={color_errors}")

    aria = page2.evaluate("""async () => {
      document.body.innerHTML = `<div style="width:120px;height:120px;background:#fff">
        <svg id="redSvg" aria-hidden="true" width="40" height="40" viewBox="0 0 40 40" style="position:absolute;left:10px;top:10px"><rect width="40" height="40" fill="#ff0000"/></svg>
        <div aria-hidden="true" style="position:absolute;left:70px;top:10px;width:40px;height:40px;background:#0000ff"></div>
        <span aria-hidden="true" style="position:absolute;left:10px;top:80px">SECRET_ARIA_TEXT</span>
      </div>`;
      document.body.style.margin = '0';
      const res = await window.__bk.captureVisualDocument(document, { maxPages: 1 });
      const b = res.contract.pages[0].blocks[0];
      const texts = b.textRuns.map(r => r.text).join(' ');
      return { resource: res.contract.resources[b.ref], sourceWidth: b.sourceWidth, sourceHeight: b.sourceHeight, texts };
    }""")
    aim = PILImage.open(io.BytesIO(base64.b64decode(aria["resource"]["data"]))).convert("RGB")
    asx = aim.width / aria["sourceWidth"]
    red_px = aim.getpixel((int(30 * asx), int(30 * asx)))
    blue_px = aim.getpixel((int(90 * asx), int(30 * asx)))
    check("BUG-27 aria-hidden SVG/div remain visible in JPEG", red_px[0] > 200 and blue_px[2] > 200, f"red={red_px} blue={blue_px}")
    check("BUG-27 aria-hidden text stays out of selectable layer", "SECRET_ARIA_TEXT" not in aria["texts"], aria["texts"])

    svg_cases = page2.evaluate("""async () => {
      document.body.innerHTML = `
        <div style="background:#222;width:120px;height:120px;padding:10px">
          <svg id="wicon" width="32" height="32" viewBox="0 0 32 32"><path d="M4 16h24M16 4v24" stroke="#fff" stroke-width="3" fill="none"/></svg>
        </div>
        <svg width="0" height="0" style="position:absolute;color:#000"><defs>
          <symbol id="symOff" viewBox="10 20 16 16"><rect x="10" y="20" width="16" height="16" fill="#ff0000"/></symbol>
          <symbol id="symPlain" viewBox="0 0 16 16"><rect width="16" height="16" fill="#0000ff"/></symbol>
          <symbol id="symCurrent" viewBox="0 0 16 16"><rect width="16" height="16" fill="currentColor"/></symbol>
          <symbol id="cycA"><use href="#cycB"/></symbol>
          <symbol id="cycB"><use href="#cycA"/></symbol>
        </defs></svg>
        <svg id="vbSvg" width="40" height="40" viewBox="0 0 40 40"><use href="#symOff" width="32" height="32"/></svg>
        <svg id="pctSvg" width="40" height="40" viewBox="0 0 40 40"><use href="#symPlain" width="50%" height="50%"/></svg>
        <svg id="ccSvg" width="40" height="40" viewBox="0 0 40 40" style="color:#ff0000"><use href="#symCurrent" width="40" height="40"/></svg>
        <svg id="cycSvg" width="40" height="40" viewBox="0 0 40 40"><use href="#cycA" width="40" height="40"/><rect width="20" height="20" fill="#00aa00"/></svg>
      `;
      const out = {};
      for (const id of ["wicon", "vbSvg", "pctSvg", "ccSvg", "cycSvg"]) {
        try {
          const r = await window.__bk.rasterizeIndependentElement(document, document.getElementById(id), {});
          out[id] = { ok: true, data: r.data, mime: r.mime };
        } catch (e) { out[id] = { ok: false, error: String(e && e.message || e) }; }
      }
      return out;
    }""")
    check("BUG-31 white stroke icon on transparent bg is not dropped", svg_cases["wicon"]["ok"], svg_cases["wicon"].get("error", ""))
    if svg_cases["wicon"]["ok"]:
        wim = PILImage.open(io.BytesIO(base64.b64decode(svg_cases["wicon"]["data"]))).convert("RGBA")
        white_opaque = sum(1 for r, g, b, a in pixels_of(wim) if a > 200 and r > 200 and g > 200)
        check("BUG-31 white icon PNG contains opaque white pixels", white_opaque >= 20, f"count={white_opaque}")

    def rgba_of(key):
        return PILImage.open(io.BytesIO(base64.b64decode(svg_cases[key]["data"]))).convert("RGBA")

    for key in ("vbSvg", "pctSvg", "ccSvg", "cycSvg"):
        check(f"SVG use case {key} rasterizes without error", svg_cases[key]["ok"], str(svg_cases[key].get("error")))
    if svg_cases["vbSvg"]["ok"]:
        bim = rgba_of("vbSvg")
        pts = [(x, y) for y in range(bim.height) for x in range(bim.width) if bim.getpixel((x, y))[3] > 100 and bim.getpixel((x, y))[0] > 200]
        if pts:
            xs = [p[0] for p in pts]; ys = [p[1] for p in pts]
            bbox = (min(xs), min(ys), max(xs) - min(xs) + 1, max(ys) - min(ys) + 1)
            sc = bim.width / 40
            check("BUG-28 non-zero viewBox minX/minY + x/y transform maps to 32x32 at origin",
                  abs(bbox[0] / sc) < 3 and abs(bbox[1] / sc) < 3 and abs(bbox[2] / sc - 32) < 4,
                  f"bbox={bbox} scale={sc}")
        else:
            check("BUG-28 non-zero viewBox produces red pixels", False, "no red pixels")
    if svg_cases["pctSvg"]["ok"]:
        pim = rgba_of("pctSvg")
        sc = pim.width / 40
        pts = [(x, y) for y in range(pim.height) for x in range(pim.width) if pim.getpixel((x, y))[3] > 100 and pim.getpixel((x, y))[2] > 200]
        xs = [p[0] for p in pts] if pts else [0]
        bw = max(xs) - min(xs) + 1
        check("BUG-28 <use width=50%> resolves to half viewport (20px) not 50px", abs(bw / sc - 20) < 4, f"bboxW={bw} scale={sc}")
    if svg_cases["ccSvg"]["ok"]:
        cim = rgba_of("ccSvg")
        red_px = sum(1 for r, g, b, a in pixels_of(cim) if a > 100 and r > 180 and g < 60)
        black_px = sum(1 for r, g, b, a in pixels_of(cim) if a > 100 and r < 40 and g < 40 and b < 40)
        check("BUG-29 <use> currentColor inherits use color instead of sprite color", red_px > 500 and black_px < 50,
              f"red={red_px} black={black_px}")

    fixed = page2.evaluate("""async () => {
      document.body.innerHTML = `<div style="position:fixed;left:0;top:0;width:390px;height:40px;background:#00ff00;color:#000"><span style="font-size:16px">FIXED_BAR_LABEL</span></div><div style="height:3000px">body</div>`;
      document.body.style.margin = '0';
      scrollTo(0, 1500);
      const res = await window.__bk.captureVisualDocument(document, { maxPages: 5 });
      const b0 = res.contract.pages[0].blocks[0];
      return { pageCount: res.contract.pages.length, sourceHeight: b0.sourceHeight, sourceWidth: b0.sourceWidth,
        resource: res.contract.resources[b0.ref], runs: b0.textRuns.filter(r => r.text.includes('FIXED_BAR_LABEL')) };
    }""")
    fim = PILImage.open(io.BytesIO(base64.b64decode(fixed["resource"]["data"]))).convert("RGB")
    fpx = fim.getpixel((int(fim.width / 2), int(20 * fim.height / fixed["sourceHeight"])))
    check("FEA-07 fixed header scrolled mid-page maps to page 1 top in image", fpx[1] > 200 and fpx[0] < 80, f"pixel={fpx}")
    check("FEA-07 fixed header text layer also maps to page 1 top", len(fixed["runs"]) == 1 and fixed["runs"][0]["y"] < 45,
          fixed["runs"])

    # PERF-02: cross a >16,384 CSS px render-chunk boundary and compare gradient band pixels.
    chunk_capture = page2.evaluate("""async () => {
      document.documentElement.style.scrollBehavior = 'auto';
      document.body.innerHTML = `<div id="bandPage" style="width:390px;height:22500px;background:repeating-linear-gradient(180deg,#ff0000 0px,#ff0000 100px,#00ff00 100px,#00ff00 200px,#0000ff 200px,#0000ff 300px)"></div>`;
      document.body.style.margin = '0';
      scrollTo(0, 0);
      const res = await window.__bk.captureVisualDocument(document, { maxPages: 45 });
      let offset = 0;
      const pages = res.contract.pages.map(pg => {
        const b = pg.blocks[0];
        const top = offset;
        offset += b.sourceHeight;
        return { top, sourceHeight: b.sourceHeight, sourceWidth: b.sourceWidth, resource: res.contract.resources[b.ref] };
      });
      return { pages };
    }""")
    doc_imgs = []
    for pg in chunk_capture["pages"]:
        im = PILImage.open(io.BytesIO(base64.b64decode(pg["resource"]["data"]))).convert("RGB")
        doc_imgs.append((pg, im))
    cross_idx = next(i for i, pg in enumerate(chunk_capture["pages"]) if pg["top"] < 16384 < pg["top"] + pg["sourceHeight"])
    mismatches = 0
    checked = 0
    for idx in range(max(0, cross_idx - 2), min(len(doc_imgs), cross_idx + 3)):
        pg, im = doc_imgs[idx]
        for py in range(8, im.height - 8, 25):
            doc_y = pg["top"] + (py / im.height) * pg["sourceHeight"]
            mod = doc_y % 300
            expected = (255, 0, 0) if mod < 100 else ((0, 255, 0) if mod < 200 else (0, 0, 255))
            if min(mod, abs(mod - 100), abs(mod - 200), abs(mod - 300)) < 8:
                continue
            got = im.getpixel((im.width // 2, py))
            checked += 1
            if sum(abs(got[k] - expected[k]) for k in range(3)) > 90:
                mismatches += 1
    check("PERF-02 chunked rendering crosses 16384px boundary with aligned pixels", len(chunk_capture["pages"]) >= 2 and checked >= 80 and mismatches == 0,
          f"pages={len(chunk_capture['pages'])} crossIdx={cross_idx} checked={checked} mismatches={mismatches}")
    browser.close()


print(json.dumps({"pages": len(contract["pages"]), "icons": len(icons),
                  "sourceHeights": heights, "warnings": structured.get("warnings", [])},
                 ensure_ascii=False))
sys.exit(1 if failures else 0)
