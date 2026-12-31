// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
// rc.6 定向修复回归：① 透明模块（无填充/边框/阴影/圆角）整体不跨页 + 图片不被拦腰切断；
// ② 纯 linear-gradient 背景解析为插值矢量色带 rect，不再进入局部位图 fallback。
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import structured from "./.build/structured.cjs";

globalThis.__PDF_BLITZKRIEG_NO_AUTOINSTALL = true;
const {
  captureStructuredDocument,
  collectCardKeepSpans,
  planStructuredSlices,
  parsePureLinearGradient,
  linearGradientRects,
} = structured;

function rect(left, top, width, height) {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top };
}
function setRect(node, box) {
  node.getBoundingClientRect = () => rect(...box);
}
function parseHex(color) {
  const m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(color || "");
  assert.ok(m, `expected #RRGGBB or #AARRGGBB, got ${color}`);
  const rgb = m[1];
  return {
    a: m[2] ? parseInt(m[2], 16) / 255 : 1,
    r: parseInt(rgb.slice(0, 2), 16),
    g: parseInt(rgb.slice(2, 4), 16),
    b: parseInt(rgb.slice(4, 6), 16),
  };
}

function makeDoc(html, height = 600, width = 390) {
  const dom = new JSDOM(`<!doctype html><html><body style="margin:0">${html}</body></html>`, {
    url: "https://example.test/page", pretendToBeVisual: true,
  });
  const { document } = dom.window;
  document.body.style.fontSize = "16px";
  document.body.style.color = "#111111";
  Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => width });
  Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => width });
  Object.defineProperty(document.documentElement, "scrollHeight", { configurable: true, get: () => height });
  Object.defineProperty(document.body, "scrollHeight", { configurable: true, get: () => height });
  Object.defineProperty(dom.window, "innerWidth", { configurable: true, get: () => width });
  Object.defineProperty(dom.window, "innerHeight", { configurable: true, get: () => Math.min(height, 300) });
  document.documentElement.getBoundingClientRect = () => rect(0, 0, width, height);
  document.body.getBoundingClientRect = () => rect(0, 0, width, height);
  for (const el of document.querySelectorAll("*")) {
    if (!el.getBoundingClientRect || el.tagName === "HTML" || el.tagName === "BODY") continue;
    if (!el.style.fontSize) el.style.fontSize = "16px";
    if (!el.style.color) el.style.color = "#111111";
    if (/^(P|DIV|H1|H2|SPAN)$/.test(el.tagName) && !el.__customRect) {
      el.getBoundingClientRect = () => rect(10, 40, Math.min(width - 20, 320), 28);
    }
  }
  document.createRange = () => {
    let node = null;
    return {
      selectNodeContents(n) { node = n; },
      setStart(n) { node = n; }, setEnd() {},
      getClientRects() { return node && node.parentElement ? [node.parentElement.getBoundingClientRect()] : []; },
      getBoundingClientRect() { return node && node.parentElement ? node.parentElement.getBoundingClientRect() : rect(0, 0, 0, 0); },
    };
  };
  return dom;
}

test("rc.6 transparent module keeps title+body atomic across a page cut and images are protected", () => {
  const dom = new JSDOM(`<body style="margin:0">
    <div id="mod">
      <div id="title">企业商旅</div>
      <div id="body">
        <a id="a1" href="#1"><img id="i1" alt=""><span>一站式企业差旅服务</span></a>
        <a id="a2" href="#2"><img id="i2" alt=""><span>公对公结算</span></a>
      </div>
    </div>
    <img id="photo" alt="独立大图">
  </body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  setRect(document.body, [0, 0, 400, 1400]);
  setRect(document.getElementById("mod"), [20, 480, 360, 160]);
  setRect(document.getElementById("title"), [20, 480, 360, 24]);
  setRect(document.getElementById("body"), [20, 520, 360, 120]);
  setRect(document.getElementById("a1"), [20, 520, 175, 120]);
  setRect(document.getElementById("a2"), [205, 520, 175, 120]);
  setRect(document.getElementById("i1"), [28, 540, 44, 44]);
  setRect(document.getElementById("i2"), [213, 540, 44, 44]);
  setRect(document.getElementById("photo"), [40, 900, 300, 160]);

  const spans = collectCardKeepSpans(document, view, 400, 1400, 500, {});
  const moduleSpan = spans.find(span => span.top <= 480.5 && span.bottom >= 639.5);
  assert.ok(moduleSpan, `transparent module title+body must form one keep span: ${JSON.stringify(spans)}`);
  assert.equal(moduleSpan.atomic, true, "transparent module span must be atomic");
  const imageSpan = spans.find(span => span.top <= 900.5 && span.bottom >= 1059.5);
  assert.ok(imageSpan, `standalone image must be protected as its own keep span: ${JSON.stringify(spans)}`);
  assert.equal(imageSpan.atomic, true);
  // The two small in-module icons are already covered by the module span; no redundant image span.
  assert.ok(!spans.some(span => Math.abs(span.top - 540) <= 1 && Math.abs(span.bottom - 584) <= 1));

  const modulePlan = planStructuredSlices(1400, 500, [480, 504, 520, 640], 50, [], { softSpans: spans });
  for (const slice of modulePlan.slices.slice(0, -1)) {
    const cut = slice.top + slice.height;
    assert.ok(cut <= 480.5 || cut >= 639.5, `cut ${cut} split transparent module [480,640]: ${JSON.stringify(modulePlan.slices)}`);
  }
  const imagePlan = planStructuredSlices(1400, 500, [460, 650, 760, 1000], 50, [], {
    softSpans: [imageSpan],
  });
  for (const slice of imagePlan.slices.slice(0, -1)) {
    const cut = slice.top + slice.height;
    assert.ok(cut <= 900.5 || cut >= 1059.5, `cut ${cut} split protected image [900,1060]: ${JSON.stringify(imagePlan.slices)}`);
  }
  dom.window.close();
});

test("rc.6 pure linear-gradient emits interpolated vector bands instead of a fallback bitmap", async () => {
  const dom = makeDoc(`<div id="banner" style="width:200px;height:60px;background-color:rgba(0,0,0,0);background-image:linear-gradient(90deg, rgb(255, 0, 0) 0%, rgb(0, 0, 255) 100%)"><span id="label">横幅文字</span></div>`, 600, 390);
  const { document } = dom.window;
  const banner = document.getElementById("banner");
  const label = document.getElementById("label");
  banner.__customRect = true;
  label.__customRect = true;
  setRect(banner, [20, 100, 200, 60]);
  setRect(label, [30, 112, 100, 24]);
  const result = await captureStructuredDocument(document, {});
  const elements = result.contract.pages.flatMap(page => page.blocks.flatMap(block => block.elements || []));
  assert.ok(elements.some(element => element.type === "text" && element.text.includes("横幅文字")), "banner text still captured");
  assert.equal(elements.filter(element => element.type === "image" && element.role === "fallback").length, 0,
    "pure linear-gradient must not create a fallback bitmap");
  assert.ok(!Object.keys(result.contract.resources || {}).some(ref => ref.startsWith("img://fallback")),
    "no fallback resource for pure linear-gradient");

  const bands = elements.filter(element => element.type === "rect" &&
    Math.abs(element.y - 100) < 0.01 && Math.abs(element.height - 60) < 0.01 && element.width < 10);
  assert.ok(bands.length >= 20, `expected many vertical gradient bands, got ${bands.length}`);
  bands.sort((a, b) => a.x - b.x);
  const left = parseHex(bands[0].fill);
  const right = parseHex(bands[bands.length - 1].fill);
  assert.ok(left.r > 230 && left.b < 20, `left band near red, got ${bands[0].fill}`);
  assert.ok(right.b > 230 && right.r < 20, `right band near blue, got ${bands[bands.length - 1].fill}`);
  const mid = bands.find(band => band.x <= 120 && band.x + band.width >= 120);
  assert.ok(mid, "a band covers the horizontal midpoint");
  const midColor = parseHex(mid.fill);
  assert.ok(Math.abs(midColor.r - 127.5) <= 4 && Math.abs(midColor.b - 127.5) <= 4 && midColor.g === 0,
    `midpoint band must interpolate sRGB stops exactly, got ${mid.fill}`);
  dom.window.close();
});

test("rc.6 vertical linear-gradient interpolates multi-stop color positions (missing positions spaced evenly)", async () => {
  const dom = makeDoc(`<div id="panel" style="width:100px;height:200px;background-image:linear-gradient(180deg, rgb(255, 0, 0), rgb(0, 255, 0) 50%, rgb(0, 0, 255))"><span id="label">竖向渐变</span></div>`, 600, 390);
  const { document } = dom.window;
  const panel = document.getElementById("panel");
  const label = document.getElementById("label");
  panel.__customRect = true;
  label.__customRect = true;
  setRect(panel, [40, 80, 100, 200]);
  setRect(label, [50, 90, 80, 20]);
  const result = await captureStructuredDocument(document, {});
  const elements = result.contract.pages.flatMap(page => page.blocks.flatMap(block => block.elements || []));
  assert.equal(elements.filter(element => element.type === "image" && element.role === "fallback").length, 0);
  const bands = elements.filter(element => element.type === "rect" &&
    Math.abs(element.x - 40) < 0.01 && Math.abs(element.width - 100) < 0.01 && element.height < 10);
  assert.ok(bands.length >= 20, `expected horizontal gradient bands, got ${bands.length}`);
  bands.sort((a, b) => a.y - b.y);
  const at = (y) => parseHex(bands.find(band => band.y <= y && band.y + band.height >= y).fill);
  const middle = at(180); // 50% -> green
  assert.ok(middle.r < 20 && middle.g > 235 && middle.b < 20, `50% stop is green, got ${JSON.stringify(middle)}`);
  const threeQuarter = at(230); // 75% -> halfway green/blue
  assert.ok(threeQuarter.r < 20 && Math.abs(threeQuarter.g - 127.5) <= 6 && Math.abs(threeQuarter.b - 127.5) <= 6,
    `75% band interpolates green->blue, got ${JSON.stringify(threeQuarter)}`);
  dom.window.close();
});

test("rc.6 parsePureLinearGradient rejects stacked layers, url(), radial and repeating gradients", () => {
  assert.ok(parsePureLinearGradient("linear-gradient(90deg, rgb(255, 0, 0) 0%, rgb(0, 0, 255) 100%)", 200, 60));
  assert.ok(parsePureLinearGradient("linear-gradient(to right, #f00, #00f)", 200, 60));
  assert.equal(parsePureLinearGradient("linear-gradient(90deg, #f00, #00f), linear-gradient(90deg, #000, #fff)", 200, 60), null);
  assert.equal(parsePureLinearGradient("linear-gradient(90deg, #f00, #00f), url(https://example.test/a.png)", 200, 60), null);
  assert.equal(parsePureLinearGradient("radial-gradient(circle, #f00, #00f)", 200, 60), null);
  assert.equal(parsePureLinearGradient("repeating-linear-gradient(90deg, #f00 0px, #00f 10px)", 200, 60), null);
  // Explicit background-size tiling is not a full-box gradient -> keep bitmap fallback.
  const style = { backgroundSize: "50% 50%", borderTopLeftRadius: "0px" };
  const view = { scrollX: 0, scrollY: 0 };
  assert.equal(linearGradientRects("linear-gradient(90deg, #f00, #00f)", rect(0, 0, 200, 60), style, view, { x: 0, y: 0, right: 200, bottom: 60 }), null);
});
