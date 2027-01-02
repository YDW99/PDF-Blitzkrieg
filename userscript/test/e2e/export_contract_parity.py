#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 YDW99
"""Export real-Chromium collector contracts for Kotlin ContractParser.parse parity tests.

Writes ONLY to --out (default /tmp/parity-payloads), clearing stale *.json first.
Reuses test/.build/e2e-browser.js built by scripts/build-test.mjs.
"""
import argparse
import base64
import glob
import http.server
import io
import json
import math
import os
import re
import shutil
import socketserver
import subprocess
import tempfile
import threading
from pathlib import Path

from PIL import Image
from playwright.sync_api import sync_playwright

USERSCRIPT_ROOT = Path(__file__).resolve().parents[2]
BUNDLE_PATH = USERSCRIPT_ROOT / "test" / ".build" / "e2e-browser.js"

SUPPORTED_MIMES = {"image/png", "image/jpeg", "image/webp"}
COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$")
DEST_RE = re.compile(r"^[A-Za-z0-9._:-]{1,128}$")
URI_ALLOWED = set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~:/?#@!$&'()*+,;=[]%")


def find_chromium():
    env_path = os.environ.get("CHROMIUM_PATH")
    if env_path and os.path.isfile(env_path) and os.access(env_path, os.X_OK):
        return env_path
    candidates = (
        sorted(glob.glob("/root/.cache/puppeteer/chrome/*/chrome-linux*/chrome"), reverse=True)
        + sorted(glob.glob("/opt/ms-playwright/chromium-*/chrome-linux*/chrome"), reverse=True)
    )
    for candidate in candidates:
        if os.path.isfile(candidate) and os.access(candidate, os.X_OK):
            return candidate
    return "/usr/bin/chromium"


def solid_png_data_uri(rgb, size=(16, 16)):
    im = Image.new("RGB", size, rgb)
    buf = io.BytesIO()
    im.save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


SPRITE_SVG = """<svg xmlns="http://www.w3.org/2000/svg">
  <symbol id="ext-star" viewBox="0 0 24 24"><path d="M12 2l3 7 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z" fill="#e0245e"/></symbol>
  <g id="ext-box"><rect width="18" height="18" fill="#1d9bf0"/></g>
</svg>"""


def start_http_server():
    userscript_root = str(USERSCRIPT_ROOT)

    class Handler(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=userscript_root, **kwargs)

        def do_GET(self):
            if self.path.startswith("/__blank.html"):
                body = b"<!doctype html><html><head><title>Blank</title></head><body></body></html>"
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if self.path.startswith("/icons.svg"):
                body = SPRITE_SVG.encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "image/svg+xml")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Access-Control-Allow-Origin", "*")
                self.end_headers()
                self.wfile.write(body)
                return
            super().do_GET()

        def log_message(self, *args):
            pass

    class QuietServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
        daemon_threads = True
        allow_reuse_address = True

    server = QuietServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server


def rich_structured_html(png_urls):
    p0, p1, p2 = png_urls[0], png_urls[1], png_urls[2]
    cards = "".join(
        f'<article class="card" style="background:oklch(0.78 0.12 {180 + i * 12});padding:10px;margin:8px;border-radius:8px">'
        f'<h3>卡片标题 {i}</h3><p style="line-height:1.05;font-size:15px;margin:0">紧行距混排文本 CJK mixed line wrapping sample number {i} 用来验证真实浏览器行框中心切分不会把两行合并叠字。</p></article>'
        for i in range(8)
    )
    return f"""<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>富契约结构化测试</title>
    <style>
      body {{ margin:0; width:390px; font-family:Arial,"Noto Sans CJK SC",sans-serif; background:#ffffff; color:#172033; }}
      .row {{ display:flex; gap:8px; align-items:center; padding:6px 10px; }}
      a {{ color:#1d4ed8; margin-right:10px; font-size:14px; }}
    </style></head><body>
    <nav style="position:fixed;left:-260px;top:0;width:240px;height:200px;background:#222222">offscreen drawer</nav>
    <div style="position:fixed;left:0;top:0;width:390px;height:34px;background:#123456;color:#fff">Fixed top bar</div>
    <main style="padding-top:44px">
      <h1>富契约跨语言测试 · Structured v3</h1>
      <div class="row">
        <a id="bad-percent" href="https://example.com/?a=100%">bad percent</a>
        <a id="pipe-query" href="https://example.com/?q=a|b&amp;x={{y}}">pipe query</a>
        <a id="goto-link" href="#section-target">内部跳转</a>
        <a href="javascript:alert(1)">bad scheme</a>
      </div>
      <svg width="0" height="0" style="position:absolute;color:#000"><defs>
        <symbol id="local-icon" viewBox="0 0 16 16"><rect x="2" y="2" width="12" height="12" fill="currentColor"/></symbol>
      </defs></svg>
      <div class="row" style="color:#ff0000">
        <svg width="28" height="28" viewBox="0 0 16 16"><use href="#local-icon"/></svg>
        <svg width="28" height="28" viewBox="0 0 24 24" style="color:#00a000"><use href="/icons.svg#ext-star" width="24" height="24"/></svg>
      </div>
      <div>{cards}</div>
      <h2 id="section-target">内部目标章节 Section target</h2>
      <table><tr><th>名称</th><th>数值</th></tr><tr><td>甲</td><td>42</td></tr><tr><td>乙</td><td>99</td></tr></table>
      <img src="{p0}" alt="图一" width="120" height="80" style="width:120px;height:80px;display:block;margin:8px">
      <img src="{p1}" alt="图二" width="100" height="60" style="width:100px;height:60px;display:block;margin:8px">
      <div style="width:120px;height:60px;background:linear-gradient(45deg,#f00,#00f);margin:8px">渐变装饰</div>
      <pre style="font-size:12px;white-space:nowrap;max-width:360px;overflow:hidden">{'longlog_' * 320}</pre>
      <p style="color:color(display-p3 0.9 0.2 0.1)">display-p3 颜色文字段落</p>
    </main></body></html>"""


def article_rich_html(png_urls):
    p0, p1 = png_urls[0], png_urls[3]
    rows = "".join(f"<tr><td>row-{i}-名称</td><td>{i * 3}</td></tr>" for i in range(1, 2105))
    return f"""<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>Rich Article Contract</title></head><body>
      <article id="story">
        <h1>富文本与超长表格正文契约</h1>
        <div>导语：裸文本出现在标题之前，长度足够让容器打分正常选中文章正文段落。{"补充文字" * 8}
          <h2>第一节标题</h2>
          标题之后的裸文本不能跑到标题前面。{"说明文字" * 8}
          <p>正文段落一 <strong>加粗重点</strong> 跨源码换行
             连续文本必须在原生排版中自然折行而不是硬换行。</p>
          <img src="{p0}" alt="插图一" width="120" height="80" style="width:120px;height:80px">
        </div>
        <table><tr><th>项目</th><th>值</th></tr>{rows}</table>
        <img src="{p1}" alt="插图二" width="90" height="60" style="width:90px;height:60px">
        <p>{"结尾正文段落 ".join(["内容"] * 30)}</p>
      </article></body></html>"""


def visual_rich_html(png_urls):
    p0, p1 = png_urls[2], png_urls[4]
    blocks = "".join(
        f'<section style="margin:12px;padding:12px;border:1px solid #99a;background:#eef4ff;border-radius:6px">'
        f'<h2>视觉卡片 {i}</h2><p style="font-size:15px;line-height:1.5">Selectable English text and 中文视觉快照文本用于测试带 textRuns 的 v1 图像契约第 {i} 块。</p>'
        f'{"<img src=\"" + p0 + "\" style=\"width:80px;height:50px\">" if i % 2 == 0 else "<svg width=\"24\" height=\"24\" aria-hidden=\"true\" viewBox=\"0 0 16 16\"><rect width=\"14\" height=\"14\" fill=\"#d03050\"/></svg>"}'
        f'</section>' for i in range(14)
    )
    return f"""<!doctype html><html><head><meta charset="utf-8"><title>Visual Text Runs Contract</title></head>
      <body style="margin:0;width:390px;background:#fff;color:#111;font-family:sans-serif">
      <header style="background:#173d7a;color:#fff;padding:12px"><h1>Visual Snapshot</h1></header>
      <main>{blocks}<img src="{p1}" style="width:60px;height:40px"></main></body></html>"""


BROWSER_RUNNER_JS = r"""
async ({ kind, html, printSpec, pngUrls }) => {
  const api = window.__bk;
  if (html !== null) {
    document.open();
    document.write(html);
    document.close();
    await new Promise(resolve => setTimeout(resolve, 60));
  }
  const print = api.validatePrintOptions(printSpec);
  const geo = api.computeContentGeometry(print);
  const attach = (ex) => {
    ex.contract.meta.print = {
      paper: print.paper, orientation: print.orientation,
      margins: { ...print.margins }, pageRange: print.pageRange,
    };
    return ex;
  };
  const materialize = async (ex) => {
    for (const img of ex.images) {
      try {
        let res = await api.imageResource(img, { allowBrowserFormats: ex.contract.version === 4 });
        if (ex.contract.version === 4) res = await api.normalizeImageResource(document, res, {});
        if (!["image/png", "image/jpeg", "image/webp"].includes(res.mime)) throw new Error("BAD_MIME");
        ex.contract.resources[img.ref] = { mime: res.mime, data: res.data };
      } catch (error) {
        ex.warnings.push(`图片加载失败已跳过: ${img.ref} (${String(error && error.message || error)})`);
        for (const page of ex.contract.pages) {
          page.blocks = page.blocks.filter(b => b.ref !== img.ref).map(b =>
            b.type === "layout" ? { ...b, elements: b.elements.filter(el => el.ref !== img.ref) } : b);
        }
      }
    }
    return ex;
  };
  if (kind === "structured") {
    const ex = await api.captureStructuredDocument(document, { contentRatio: geo.contentRatio });
    attach(ex);
    const loaded = await materialize(ex);
    return { contract: loaded.contract, warnings: loaded.warnings };
  }
  if (kind === "article") {
    const ex = api.extractDocument(document, location.href);
    attach(ex);
    const loaded = await materialize(ex);
    return { contract: loaded.contract, warnings: loaded.warnings };
  }
  if (kind === "visual") {
    const ex = await api.captureVisualDocument(document, { contentRatio: geo.contentRatio, contentWidth: geo.contentWidth });
    attach(ex);
    return { contract: ex.contract, warnings: ex.warnings };
  }
  throw new Error("unknown scenario kind " + kind);
}
"""


def check(cond, message):
    if not cond:
        raise AssertionError(message)


def validate_contract(contract, name):
    check(isinstance(contract, dict), f"{name}: contract is object")
    check(contract.get("contract") == "pdf-blitzkrieg/page-content", f"{name}: contract name")
    version = contract.get("version")
    check(version == 4, f"{name}: version {version} must be 4")
    meta = contract.get("meta") or {}
    check(bool(meta.get("envelope")) and "captureMode" in meta and "coverageClass" in meta, f"{name}: v4 meta envelope/captureMode/coverageClass required")
    check(isinstance(contract.get("losses"), list), f"{name}: losses array required")
    resources = contract.get("resources") or {}
    for ref, item in resources.items():
        check(ref.startswith("img://"), f"{name}: bad image ref {ref}")
        check(item.get("mime") in SUPPORTED_MIMES, f"{name}: bad mime {item.get('mime')}")
        data = item.get("data") or ""
        check(len(data) > 0 and (len(data) * 3 / 4) <= 5 * 1024 * 1024 + 1024, f"{name}: image byte budget {ref}")
        decoded = base64.b64decode(data)
        check(decoded[:4] in (b"\x89PNG", b"\xff\xd8\xff\xe0", b"\xff\xd8\xff\xe1") or decoded[:2] == b"\xff\xd8" or decoded[:4] == b"RIFF",
              f"{name}: decodable image header {ref}")

    pages = contract.get("pages")
    check(isinstance(pages, list) and 1 <= len(pages) <= 500, f"{name}: page count {len(pages) if isinstance(pages, list) else None}")
    total_blocks = 0
    total_layout_elements = 0
    total_layout_chars = 0
    all_dest_ids = set()
    goto_targets = []
    uris = []
    layout_blocks_count = 0
    text_run_blocks = 0

    for pi, page in enumerate(pages):
        blocks = page.get("blocks")
        check(isinstance(blocks, list) and len(blocks) <= 2000, f"{name}: page {pi} block cap")
        total_blocks += len(blocks)
        check(total_blocks <= 20000, f"{name}: total block cap")
        page_links = []
        page_dests = []
        for b in blocks:
            t = b.get("type")
            if t == "heading":
                check(1 <= b["level"] <= 6 and bool(b["text"].strip()), f"{name}: heading")
            elif t == "paragraph":
                runs = b.get("runs") or []
                check(len(runs) >= 1, f"{name}: paragraph runs non-empty")
                total_chars = 0
                for r in runs:
                    check(6 <= r.get("size", 0) <= 96 and COLOR_RE.match(r.get("color", "")), f"{name}: paragraph run style")
                    total_chars += len(r.get("text", ""))
                check(total_chars <= 1_000_000, f"{name}: paragraph char cap")
            elif t == "table":
                rows = b.get("rows") or []
                check(1 <= len(rows) <= 2000, f"{name}: table row cap {len(rows)}")
                cols = len(rows[0])
                check(1 <= cols <= 24 and all(len(r) == cols for r in rows), f"{name}: table rectangular")
            elif t == "image":
                check(b.get("ref") in resources, f"{name}: image ref resource exists")
                check(16 <= b.get("widthHint", 0) <= 8192, f"{name}: widthHint")
                if "sourceWidth" in b or "textRuns" in b:
                    text_run_blocks += 1
                    sw, sh = b.get("sourceWidth", 0), b.get("sourceHeight", 0)
                    check(1 <= sw <= 2_000_000 and 1 <= sh <= 2_000_000, f"{name}: visual source dims")
                    runs = b.get("textRuns") or []
                    check(len(runs) <= 2000, f"{name}: per-image runs <=2000")
                    for r in runs:
                        txt = r.get("text", "")
                        check(bool(txt.strip()) and len(txt) <= 2000, f"{name}: visual run text")
                        check(r["x"] >= 0 and r["y"] >= 0 and r["width"] > 0 and r["height"] > 0, f"{name}: run geom")
                        check(r["x"] + r["width"] <= sw + 0.5 and r["y"] + r["height"] <= sh + 0.5, f"{name}: run within source")
                        check(1 <= r["fontSize"] <= 512, f"{name}: run fontSize")
            elif t == "layout":
                layout_blocks_count += 1
                check(version >= 2, f"{name}: layout requires version>=2")
                sw, sh = b["sourceWidth"], b["sourceHeight"]
                check(1 <= sw <= 2_000_000 and 1 <= sh <= 2_000_000, f"{name}: layout dims")
                els = b.get("elements") or []
                check(len(els) <= 4000, f"{name}: per-page layout elements")
                for e in els:
                    x, y, w, h = e["x"], e["y"], e["width"], e["height"]
                    check(all(math.isfinite(v) and abs(v) <= 2_000_000 for v in (x, y, w, h)), f"{name}: finite geom")
                    check(w > 0 and h > 0 and x < sw and x + w > 0 and y < sh and y + h > 0, f"{name}: element geom {e}")
                    if e["type"] == "text":
                        total_layout_chars += len(e["text"])
                        check(0 < len(e["text"]) <= 2000 and bool(e["text"].strip()), f"{name}: layout text len")
                        check(1 <= e["fontSize"] <= 512 and COLOR_RE.match(e["color"]), f"{name}: layout font/color")
                    elif e["type"] == "image":
                        check(e["ref"] in resources, f"{name}: layout image resource exists")
                        check(e["role"] in ("image", "icon", "fallback", "raster") and e["fit"] in ("fill", "cover", "contain"), f"{name}: image role/fit")
                        check(0 <= e.get("radius", 0) <= 2_000_000, f"{name}: image radius")
                    elif e["type"] == "rect":
                        check(e.get("fill") is not None or e.get("stroke") is not None, f"{name}: rect fill/stroke")
                        if e.get("fill") is not None:
                            check(COLOR_RE.match(e["fill"]), f"{name}: rect fill color")
                        if e.get("stroke") is not None:
                            check(COLOR_RE.match(e["stroke"]), f"{name}: rect stroke color")
                        check(0 <= e.get("strokeWidth", 0) <= 512 and 0 <= e.get("radius", 0) <= 2_000_000, f"{name}: rect stroke/radius")
                    else:
                        raise AssertionError(f"{name}: unknown element type {e['type']}")
                total_layout_elements += len(els)
                page_links = b.get("links") or []
                page_dests = b.get("destinations") or []
            else:
                raise AssertionError(f"{name}: unknown block type {t}")

        check(len(page_links) <= 1000 and len(page_dests) <= 500, f"{name}: per-page link/dest caps on page {pi}")
        for d in page_dests:
            check(bool(DEST_RE.match(d["id"])), f"{name}: dest id")
            check(d["id"] not in all_dest_ids, f"{name}: duplicate dest id {d['id']}")
            all_dest_ids.add(d["id"])
            # Bounds checked after collecting block dims below.

    # Second pass for layout-scoped link geometry & global counts.
    link_total = frag_total = dest_total = 0
    for page in pages:
        for b in page["blocks"]:
            if b.get("type") != "layout":
                check(not b.get("links") and not b.get("destinations"), f"{name}: links on non-layout")
                continue
            sw, sh = b["sourceWidth"], b["sourceHeight"]
            link_total += len(b.get("links") or [])
            dest_total += len(b.get("destinations") or [])
            check(len(b.get("links") or []) <= 1000 and len(b.get("destinations") or []) <= 500, f"{name}: layout link/dest page cap")
            for d in b.get("destinations") or []:
                check(0 <= d["y"] <= sh, f"{name}: dest y range")
            for l in b.get("links") or []:
                frags = l.get("fragments") or []
                check(1 <= len(frags) <= 64, f"{name}: link fragment count")
                frag_total += len(frags)
                desc = l.get("description", "")
                check(len(desc) <= 500 and "\x00" not in desc, f"{name}: link description")
                act = l.get("action") or {}
                if act.get("type") == "goto":
                    goto_targets.append(act["destination"])
                elif act.get("type") == "uri":
                    uri = act["uri"]
                    check(uri and len(uri) <= 8192 and all(ord(c) > 32 and ord(c) != 127 for c in uri), f"{name}: uri chars")
                    check(all(ch in URI_ALLOWED or ord(ch) > 127 for ch in uri), f"{name}: uri illegal char {uri}")
                    check(not re.search(r"%(?![0-9A-Fa-f]{2})", uri), f"{name}: bare percent in {uri}")
                    uris.append(uri)
                else:
                    raise AssertionError(f"{name}: bad action {act}")
                for r in frags:
                    check(r["width"] > 0 and r["height"] > 0 and r["x"] < sw and r["x"] + r["width"] > 0
                          and r["y"] < sh and r["y"] + r["height"] > 0, f"{name}: link rect bounds")

    check(link_total <= 10_000 and frag_total <= 30_000 and dest_total <= 5_000, f"{name}: global link budgets")
    check(all(t in all_dest_ids for t in goto_targets), f"{name}: goto target closure")
    check(total_layout_elements <= 30_000 and total_layout_chars <= 600_000, f"{name}: global layout element/char budgets")
    return {"pages": len(pages), "blocks": total_blocks, "uris": len(uris), "links": link_total,
            "destinations": dest_total, "layoutPages": layout_blocks_count, "visualTextPages": text_run_blocks, "uriList": uris}


def verify_java_uris(all_uris):
    if not all_uris:
        return
    java = shutil.which("java")
    if not java:
        print("INFO: java not available; skipped JVM URI check")
        return
    source = """import java.io.*; import java.net.URI;
public class CheckParityUris {
  public static void main(String[] args) throws Exception {
    BufferedReader r = new BufferedReader(new InputStreamReader(System.in, "UTF-8"));
    String s; int n = 0;
    while ((s = r.readLine()) != null) {
      URI u = new URI(s);
      String scheme = u.getScheme();
      if (scheme == null || !(scheme.equalsIgnoreCase("http") || scheme.equalsIgnoreCase("https"))
          || u.getHost() == null || u.getHost().isEmpty()) throw new IllegalArgumentException("bad uri: " + s);
      n++;
    }
    System.out.println("JAVA_URI_OK=" + n);
  }
}"""
    with tempfile.TemporaryDirectory(prefix="bk-uri-check-") as d:
        src = Path(d) / "CheckParityUris.java"
        src.write_text(source, encoding="utf-8")
        proc = subprocess.run([java, str(src)], input="\n".join(all_uris) + "\n",
                              text=True, capture_output=True, timeout=60)
        check(proc.returncode == 0, f"java.net.URI rejected exported URIs: {proc.stderr[-2000:]}")
        print(proc.stdout.strip())



def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", default="/tmp/parity-payloads", help="Output directory for pure contract JSON files")
    args = parser.parse_args()
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    for old in out_dir.glob("*.json"):
        old.unlink()

    subprocess.run(["node", str(USERSCRIPT_ROOT / "scripts" / "build-test.mjs")],
                   cwd=str(USERSCRIPT_ROOT), check=True)
    bundle_text = BUNDLE_PATH.read_text(encoding="utf-8")

    png_urls = [
        solid_png_data_uri((220, 30, 40)), solid_png_data_uri((30, 160, 70)),
        solid_png_data_uri((30, 90, 220)), solid_png_data_uri((240, 170, 20)),
        solid_png_data_uri((140, 40, 200)),
    ]
    default_print = {"paper": "a4", "orientation": "portrait", "margins": {"top": 48, "right": 48, "bottom": 48, "left": 48}, "pageRange": "all"}
    landscape_a4 = {"paper": "a4", "orientation": "landscape", "margins": {"top": 48, "right": 48, "bottom": 48, "left": 48}, "pageRange": "all"}
    landscape_letter = {"paper": "letter", "orientation": "landscape", "margins": {"top": 24, "right": 36, "bottom": 48, "left": 36}, "pageRange": "all"}

    many_paras = "".join(f"<p>多页正文段落 {i}：用于测试 article 模式按每页 2000 块和总块预算确定性切分，文本长度充足并且包含中文混排。</p>" for i in range(2250))
    long_article_html = f"""<!doctype html><html><head><meta charset="utf-8"><title>Long Article</title></head><body><article><h1>长文分页契约</h1>{many_paras}</article></body></html>"""

    server = start_http_server()
    port = server.server_address[1]
    base_url = f"http://127.0.0.1:{port}"
    outputs = {}
    summary = {}
    all_uris = []
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=find_chromium(), args=["--no-sandbox", "--disable-dev-shm-usage"])
            scenarios = [
                ("structured-bilibili-like.json", "structured", None, default_print, "fixture.html"),
                ("structured-rich-landscape.json", "structured", rich_structured_html(png_urls), landscape_a4, None),
                ("article-rich.json", "article", article_rich_html(png_urls), default_print, None),
                ("article-landscape.json", "article", long_article_html, landscape_letter, None),
                ("visual-text.json", "visual", visual_rich_html(png_urls), default_print, None),
                ("visual-text-landscape.json", "visual", visual_rich_html(png_urls), landscape_a4, None),
            ]
            for filename, kind, html, print_spec, fixture in scenarios:
                page = browser.new_page(viewport={"width": 390, "height": 844})
                goto_url = f"{base_url}/test/e2e/{fixture}" if fixture else f"{base_url}/__blank.html"
                page.goto(goto_url, wait_until="load")
                page.add_script_tag(content=bundle_text)
                result = page.evaluate(BROWSER_RUNNER_JS, {
                    "kind": kind, "html": html, "printSpec": print_spec, "pngUrls": png_urls,
                })
                contract = result["contract"]
                outputs[filename] = json.dumps(contract, ensure_ascii=False, separators=(",", ":"))
                stats = validate_contract(contract, filename)
                all_uris.extend(stats.pop("uriList"))
                stats["warnings"] = result["warnings"]
                summary[filename] = stats
                page.close()

            # 7th: external SVG sprite <use href="/icons.svg#..."> inlined via HTTP sprite fetch.
            page = browser.new_page(viewport={"width": 390, "height": 844})
            page.goto(f"{base_url}/__blank.html", wait_until="load")
            page.add_script_tag(content=bundle_text)
            ext_html = """<!doctype html><html><head><title>External Sprite</title></head><body style="width:390px;margin:0">
              <h1>外部 Sprite 图标内联</h1><p>外部同源 SVG sprite 引用展开，图标保留实际像素与独立几何，正文也有足够文本供解析。</p>
              <svg width="48" height="48" viewBox="0 0 24 24"><use href="/icons.svg#ext-star" width="48" height="48"/></svg>
              <svg width="40" height="40" viewBox="0 0 24 24"><use href="/icons.svg#ext-box" width="18" height="18"/></svg>
              <p>后续可见文本段落保证页面包含可选择文本与非空独立元素集合。</p></body></html>"""
            result = page.evaluate(BROWSER_RUNNER_JS, {
                "kind": "structured", "html": ext_html, "printSpec": default_print, "pngUrls": png_urls,
            })
            contract = result["contract"]
            fname = "structured-external-sprite.json"
            outputs[fname] = json.dumps(contract, ensure_ascii=False, separators=(",", ":"))
            stats = validate_contract(contract, fname)
            all_uris.extend(stats.pop("uriList"))
            icon_els = [e for pg in contract["pages"] for b in pg["blocks"] for e in b.get("elements", []) if e.get("type") == "image" and e.get("role") == "icon"]
            check(len(icon_els) >= 2 and all(e["ref"] in contract["resources"] for e in icon_els), "external sprite produced inlined icon resources")
            check(not any("外部 SVG 图标" in w for w in result["warnings"]), f"external SVG unexpectedly failed: {result['warnings']}")
            stats["warnings"] = result["warnings"]
            summary[fname] = stats
            page.close()
            browser.close()
    finally:
        server.shutdown()
        server.server_close()

    # Structured minimum sanity on specific required shapes.
    check(json.loads(outputs["visual-text.json"])["pages"][0]["blocks"][0].get("textRuns"), "visual-text has textRuns")
    check(json.loads(outputs["structured-rich-landscape.json"])["meta"]["print"]["orientation"] == "landscape", "landscape structured print")
    rich_uris = [l["action"]["uri"] for pg in json.loads(outputs["structured-rich-landscape.json"])["pages"] for b in pg["blocks"] for l in b.get("links", []) if l["action"]["type"] == "uri"]
    check(any("a=100%25" in u for u in rich_uris), f"bare percent encoded and retained: {rich_uris}")
    check(any("q=a%7Cb" in u for u in rich_uris), f"pipe encoded and retained: {rich_uris}")

    for filename, text in outputs.items():
        (out_dir / filename).write_text(text, encoding="utf-8")
    verify_java_uris(all_uris)
    print(json.dumps({"out": str(out_dir), "count": len(outputs), "files": summary}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
