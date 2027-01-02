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
  collectLayoutFormFields,
  planStructuredSlices,
  parsePureLinearGradient,
  linearGradientRects,
  clipPathIsFullRect,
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
  // Mixed layers (url/radial) are not pure linear gradients and must keep the bitmap fallback.
  const multiStyle = {
    backgroundClip: "border-box, border-box", backgroundSize: "auto, auto",
    backgroundPosition: "0% 0%, 0% 0%", backgroundBlendMode: "normal, normal",
    borderTopWidth: "0px", borderRightWidth: "0px", borderBottomWidth: "0px", borderLeftWidth: "0px",
    paddingTop: "0px", paddingRight: "0px", paddingBottom: "0px", paddingLeft: "0px", borderTopLeftRadius: "0px",
  };
  assert.equal(linearGradientRects("linear-gradient(90deg, #f00, #00f), url(https://example.test/a.png)", rect(0, 0, 200, 60), multiStyle, view, { x: 0, y: 0, right: 200, bottom: 60 }), null);
  assert.equal(linearGradientRects("linear-gradient(90deg, #f00, #00f), radial-gradient(circle, #000, #fff)", rect(0, 0, 200, 60), multiStyle, view, { x: 0, y: 0, right: 200, bottom: 60 }), null);
});

test("rc.7 multi-layer pure linear gradients honor per-layer background-clip boxes, solid optimization and paint order", () => {
  const style = {
    backgroundImage: "linear-gradient(rgb(255, 255, 255), rgb(255, 255, 255)), linear-gradient(90deg, rgb(220, 241, 254) 0%, rgb(177, 219, 255) 100%)",
    backgroundClip: "padding-box, border-box",
    backgroundSize: "auto, auto",
    backgroundPosition: "0% 0%, 0% 0%",
    backgroundBlendMode: "normal, normal",
    borderTopWidth: "1px", borderRightWidth: "1px", borderBottomWidth: "1px", borderLeftWidth: "1px",
    paddingTop: "0px", paddingRight: "0px", paddingBottom: "0px", paddingLeft: "0px",
    borderTopLeftRadius: "12px",
  };
  const rects = linearGradientRects(style.backgroundImage, rect(20, 30, 333, 74), style, { scrollX: 0, scrollY: 0 }, { x: 0, y: 0, right: 500, bottom: 500 });
  assert.ok(rects && rects.length > 20, "layered gradient must emit vector rects");
  const solid = rects[rects.length - 1];
  assert.equal(solid.fill, "#FFFFFF", "topmost padding-box layer is a single solid white rect");
  assert.ok(Math.abs(solid.x - 21) < 0.01 && Math.abs(solid.y - 31) < 0.01 &&
    Math.abs(solid.width - 331) < 0.01 && Math.abs(solid.height - 72) < 0.01,
    `padding-box clip insets by 1px border: ${JSON.stringify(solid)}`);
  assert.ok(Math.abs(solid.radius - 11) < 0.01, `inner radius reduced by border inset: ${solid.radius}`);
  const bands = rects.slice(0, -1);
  assert.ok(bands.length >= 20 && bands.every(band => band.fill !== "#FFFFFF"));
  const first = parseHex(bands[0].fill);
  const last = parseHex(bands[bands.length - 1].fill);
  assert.ok(first.r > 210 && first.r < 230 && first.g > 235 && first.b > 248, `first blue band near rgb(220,241,254): ${bands[0].fill}`);
  assert.ok(last.r > 168 && last.r < 186 && last.g > 210 && last.b > 248, `last blue band near rgb(177,219,255): ${bands[bands.length - 1].fill}`);
  assert.ok(bands.every(band => band.x >= 20 && band.x + band.width <= 353.5), "bottom layer spans the border box");

  const alphaStyle = {
    backgroundClip: "border-box, border-box", backgroundSize: "auto, auto",
    backgroundPosition: "0% 0%, 0% 0%", backgroundBlendMode: "normal, normal",
    borderTopWidth: "0px", borderRightWidth: "0px", borderBottomWidth: "0px", borderLeftWidth: "0px",
    paddingTop: "0px", paddingRight: "0px", paddingBottom: "0px", paddingLeft: "0px", borderTopLeftRadius: "0px",
  };
  const alphaRects = linearGradientRects(
    "linear-gradient(rgba(255, 0, 0, 0.5), rgba(255, 0, 0, 0.5)), linear-gradient(90deg, rgb(0, 0, 255), rgb(0, 255, 0))",
    rect(0, 0, 100, 40), alphaStyle, { scrollX: 0, scrollY: 0 }, { x: 0, y: 0, right: 500, bottom: 500 },
  );
  assert.ok(alphaRects && alphaRects.length > 5);
  assert.equal(alphaRects[alphaRects.length - 1].fill, "#80FF0000", "translucent solid layer keeps alpha fill");

  const contentStyle = {
    backgroundClip: "content-box", backgroundSize: "auto", backgroundPosition: "0% 0%", backgroundBlendMode: "normal",
    borderTopWidth: "5px", borderRightWidth: "5px", borderBottomWidth: "5px", borderLeftWidth: "5px",
    paddingTop: "7px", paddingRight: "7px", paddingBottom: "7px", paddingLeft: "7px", borderTopLeftRadius: "0px",
  };
  const contentRects = linearGradientRects("linear-gradient(90deg, #f00, #00f)", rect(10, 10, 100, 40), contentStyle, { scrollX: 0, scrollY: 0 }, { x: 0, y: 0, right: 500, bottom: 500 });
  assert.ok(contentRects && contentRects.length > 5);
  assert.ok(contentRects.every(item => item.x >= 22 && item.x + item.width <= 98.01 && Math.abs(item.y - 22) < 0.01 && Math.abs(item.height - 16) < 0.01),
    `content-box insets border+padding: ${JSON.stringify(contentRects.slice(0, 2))}`);
});

test("rc.7 capture renders multi-layer pure gradient card as vector rects without fallback bitmap", async () => {
  const dom = makeDoc(`<div id="layered" style="width:200px;height:60px;border:1px solid rgba(0,0,0,0);border-radius:8px;background-image:linear-gradient(rgb(255,255,255),rgb(255,255,255)),linear-gradient(90deg,rgb(220,241,254) 0%,rgb(177,219,255) 100%);background-clip:padding-box,border-box"><span id="t">分层渐变</span></div>`, 600, 390);
  const { document, window: view } = dom.window;
  const layered = document.getElementById("layered");
  const label = document.getElementById("t");
  setRect(layered, [20, 100, 200, 60]);
  setRect(label, [28, 112, 120, 24]);
  const original = view.getComputedStyle.bind(view);
  view.getComputedStyle = (node, pseudo) => {
    const base = original(node, pseudo);
    if (node !== layered || pseudo) return base;
    return new Proxy(base, {
      get(target, prop) {
        if (prop === "backgroundClip") return "padding-box, border-box";
        if (prop === "backgroundSize") return "auto, auto";
        if (prop === "backgroundPosition") return "0% 0%, 0% 0%";
        if (prop === "backgroundBlendMode") return "normal, normal";
        if (prop === "borderTopWidth" || prop === "borderRightWidth" || prop === "borderBottomWidth" || prop === "borderLeftWidth") return "1px";
        if (prop === "borderTopLeftRadius") return "8px";
        const value = target[prop];
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  };
  try {
    const result = await captureStructuredDocument(document, {});
    const elements = result.contract.pages.flatMap(page => page.blocks.flatMap(block => block.elements || []));
    assert.equal(elements.filter(element => element.type === "image" && element.role === "fallback").length, 0,
      "multi-layer pure linear-gradient must not create a fallback bitmap");
    assert.ok(elements.some(element => element.type === "text" && element.text.includes("分层渐变")));
    const white = elements.find(element => element.type === "rect" && element.fill === "#FFFFFF" && Math.abs(element.width - 198) < 0.01 && Math.abs(element.height - 58) < 0.01);
    assert.ok(white, `inner padding-box solid layer present: ${JSON.stringify(elements.filter(e => e.type === "rect").slice(0, 5))}`);
    const blueBands = elements.filter(element => element.type === "rect" && element.width < 10 && Math.abs(element.height - 60) < 0.01);
    assert.ok(blueBands.length >= 20, `border-box gradient bands present: ${blueBands.length}`);
  } finally {
    view.getComputedStyle = original;
    dom.window.close();
  }
});

test("rc.7 planner keeps module keep-span edges in candidate pool despite dense text boundaries", () => {
  const boundaries = [];
  for (let y = 1760; y <= 1782; y++) boundaries.push(y);
  const softSpans = [
    { top: 1607, bottom: 1759, atomic: true },
    { top: 1759, bottom: 2100, atomic: true },
  ];
  const result = planStructuredSlices(3539, 1783, boundaries, 20, [], { softSpans });
  assert.equal(result.slices[0].height, 1759,
    `planner must pick the shared module edge 1759 rather than retreating before 1607: ${JSON.stringify(result.slices)}`);
  assert.equal(result.slices[1].height, 1780);
});

test("rc.8 no-op full-rectangle clip-path does not force complex fallback or drop dark button backgrounds", async () => {
  assert.equal(clipPathIsFullRect("polygon(0px 0px, 100% 0px, 100% 100%, 100% 100%, 0px 100%, 0px 0px)", 394, 48), true);
  assert.equal(clipPathIsFullRect("inset(0px)", 200, 40), true);
  assert.equal(clipPathIsFullRect("polygon(0% 0%, 100% 0%, 0% 100%)", 200, 40), false);
  assert.equal(clipPathIsFullRect("inset(10% 0px)", 200, 40), false);

  const dom = makeDoc(`<div id="card" style="width:394px;height:48px;background-color:rgb(255,255,255)"><a id="btn" style="display:flex;width:394px;height:48px;background-color:rgb(10,10,10);color:rgb(244,246,248);border:1px solid rgb(10,10,10)"><span id="bt">浏览计划</span></a></div>`, 600, 500);
  const { document, window: view } = dom.window;
  const card = document.getElementById("card");
  const btn = document.getElementById("btn");
  const bt = document.getElementById("bt");
  setRect(card, [20, 100, 394, 48]);
  setRect(btn, [20, 100, 394, 48]);
  setRect(bt, [120, 113, 70, 22]);
  const original = view.getComputedStyle.bind(view);
  view.getComputedStyle = (node, pseudo) => {
    const base = original(node, pseudo);
    if (node !== btn || pseudo) return base;
    return new Proxy(base, {
      get(target, prop) {
        if (prop === "clipPath") return "polygon(0px 0px, 100% 0px, 100% 100%, 100% 100%, 0px 100%, 0px 0px)";
        if (prop === "backgroundColor") return "rgb(10, 10, 10)";
        if (prop === "borderTopWidth" || prop === "borderRightWidth" || prop === "borderBottomWidth" || prop === "borderLeftWidth") return "1px";
        if (prop === "borderTopStyle" || prop === "borderRightStyle" || prop === "borderBottomStyle" || prop === "borderLeftStyle") return "solid";
        if (prop === "borderTopColor" || prop === "borderRightColor" || prop === "borderBottomColor" || prop === "borderLeftColor") return "rgb(10, 10, 10)";
        const value = target[prop];
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  };
  try {
    const result = await captureStructuredDocument(document, {});
    const elements = result.contract.pages.flatMap(page => page.blocks.flatMap(block => block.elements || []));
    assert.equal(elements.filter(element => element.type === "image" && element.role === "fallback").length, 0,
      "full-rect clip-path must stay vector instead of raster fallback");
    const dark = elements.find(element => element.type === "rect" && element.fill === "#0A0A0A" && Math.abs(element.width - 394) < 0.01 && Math.abs(element.height - 48) < 0.01);
    assert.ok(dark, "dark button background rect must be present");
    assert.ok(elements.some(element => element.type === "text" && element.text.includes("浏览计划")));
  } finally {
    view.getComputedStyle = original;
    dom.window.close();
  }
});

test("rc.8 closed <details> content is hidden while open details content stays visible", async () => {
  const dom = makeDoc(`<details id="d1"><summary id="s1">折叠问题</summary><div id="a1">隐藏答案不应导出</div></details><details id="d2" open><summary id="s2">展开问题</summary><div id="a2">可见答案必须保留</div></details>`, 600, 390);
  const { document } = dom.window;
  setRect(document.getElementById("d1"), [20, 60, 350, 80]);
  setRect(document.getElementById("s1"), [20, 60, 350, 24]);
  setRect(document.getElementById("a1"), [20, 88, 350, 40]);
  setRect(document.getElementById("d2"), [20, 180, 350, 80]);
  setRect(document.getElementById("s2"), [20, 180, 350, 24]);
  setRect(document.getElementById("a2"), [20, 208, 350, 40]);
  const result = await captureStructuredDocument(document, {});
  const texts = result.contract.pages.flatMap(page => page.blocks.flatMap(block => block.elements || []))
    .filter(element => element.type === "text").map(element => element.text).join("\n");
  assert.ok(texts.includes("折叠问题"), "closed details summary stays visible");
  assert.ok(!texts.includes("隐藏答案不应导出"), "closed details body must be excluded");
  assert.ok(texts.includes("可见答案必须保留"), "open details body stays visible");
  assert.ok(result.warnings.some(warning => warning.includes("折叠 <details>")), "collapsed details limit warning is preserved");
  dom.window.close();
});

test("rc.8 thin 2px decoration elements (hamburger bars) are captured", async () => {
  const dom = makeDoc(`<div id="box" style="width:44px;height:44px;border:1px solid rgb(212,212,212)"><span id="bar" style="display:block;width:16px;height:2px;background-color:rgb(10,10,10)"></span></div>`, 600, 390);
  const { document } = dom.window;
  setRect(document.getElementById("box"), [20, 100, 44, 44]);
  setRect(document.getElementById("bar"), [34, 114, 16, 2]);
  const result = await captureStructuredDocument(document, {});
  const elements = result.contract.pages.flatMap(page => page.blocks.flatMap(block => block.elements || []));
  assert.ok(elements.some(element => element.type === "rect" && element.fill === "#0A0A0A" &&
    Math.abs(element.width - 16) < 0.01 && Math.abs(element.height - 2) < 0.01),
    "2px-high bar must be emitted instead of dropped by the old 2.5px filter");
  dom.window.close();
});

test("rc.10 visible aria-hidden icon-font glyphs rasterize as images while visible punctuation ellipsis stays text", async () => {
  const pixel = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNgYGBgAAAABQABeqhXUAAAAABJRU5ErkJggg==";
  const dom = makeDoc(`<div id="filter" style="display:flex;width:90px;height:36px;background-color:rgb(255,255,255)"><span id="ico" aria-hidden="true">&#xe5d2;</span><span id="cnt">2</span><span id="chev" aria-hidden="true">&#xe313;</span></div>
    <div id="tags" style="display:flex;gap:4px"><span id="es">es2015</span><span id="dots" aria-hidden="true" style="background-color:rgb(239,242,249)">...</span></div>
    <span id="secret" aria-hidden="true">ARIA_SECRET_WORD_LABEL</span>
    <span id="echo" aria-hidden="true">3</span>`, 700, 500);
  const { document, window: view } = dom.window;
  const filter = document.getElementById("filter");
  const ico = document.getElementById("ico");
  const chev = document.getElementById("chev");
  const cnt = document.getElementById("cnt");
  const tags = document.getElementById("tags");
  const es = document.getElementById("es");
  const dots = document.getElementById("dots");
  const secret = document.getElementById("secret");
  const echo = document.getElementById("echo");
  setRect(filter, [20, 50, 90, 36]);
  setRect(ico, [24, 58, 20, 20]);
  setRect(cnt, [48, 59, 10, 18]);
  setRect(chev, [84, 58, 20, 20]);
  setRect(tags, [20, 120, 240, 20]);
  setRect(es, [20, 120, 48, 20]);
  setRect(dots, [72, 120, 20, 20]);
  setRect(secret, [20, 180, 180, 18]);
  setRect(echo, [20, 230, 16, 16]);
  document.fonts = { check: () => true };
  const ops = [];
  view.HTMLCanvasElement.prototype.getContext = function () {
    const ctx = {
      fillStyle: "", font: "", textAlign: "", textBaseline: "",
      scale() {}, clearRect() {},
      fillText(text, x, y) { ops.push({ text, x, y, font: ctx.font, fill: ctx.fillStyle, align: ctx.textAlign, baseline: ctx.textBaseline }); },
      measureText(text) { return { width: text.length * 10 }; },
    };
    return ctx;
  };
  view.HTMLCanvasElement.prototype.toDataURL = () => pixel;
  const original = view.getComputedStyle.bind(view);
  view.getComputedStyle = (node, pseudo) => {
    const base = original(node, pseudo);
    if (pseudo) return base;
    const patch = node === ico || node === chev
      ? { fontFamily: '"Material Symbols Rounded"', fontSize: "18px", color: "rgb(62, 67, 87)", opacity: "0.5" }
      : node === echo
        ? { fontFamily: "Echoes", fontSize: "16px", color: "rgb(140, 94, 30)", opacity: "1" }
        : node === dots
          ? { backgroundColor: "rgb(239, 242, 249)", color: "rgb(62, 67, 87)", fontSize: "12px" }
          : null;
    if (!patch) return base;
    return new Proxy(base, {
      get(target, prop) {
        if (prop in patch) return patch[prop];
        const value = target[prop];
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  };
  try {
    const result = await captureStructuredDocument(document, {});
    const elements = result.contract.pages.flatMap(page => page.blocks.flatMap(block => block.elements || []));
    const icons = elements.filter(element => element.type === "image" && String(element.ref).startsWith("img://text-icon-"));
    assert.equal(icons.length, 3, `Material PUA icons + Echoes compact glyph must rasterize, got ${JSON.stringify(icons)}`);
    assert.deepEqual(icons.map(icon => [icon.x, icon.y, icon.width, icon.height]).sort((a, b) => a[0] - b[0] || a[1] - b[1]),
      [[20, 230, 16, 16], [24, 58, 20, 20], [84, 58, 20, 20]], "icon glyph images keep DOM glyph boxes");
    const puaOp = ops.find(op => op.text === "\ue5d2" && op.font.includes("Material Symbols Rounded"));
    assert.ok(puaOp, `pseudo-sized canvas draws the PUA glyph with page font: ${JSON.stringify(ops)}`);
    assert.ok(/rgba\(62, 67, 87, 0\.5\)/.test(String(puaOp.fill)), `glyph alpha is composed once in the bitmap: ${puaOp.fill}`);
    assert.equal(icons.find(icon => icon.x === 24 && icon.y === 58).opacity, undefined,
      "opacity is not applied twice on the rasterized icon element");
    assert.ok(ops.some(op => op.text === "3" && op.font.includes("Echoes")), "compact aria-hidden Echoes glyph uses its icon font");
    assert.ok(elements.some(element => element.type === "text" && element.text === "..."),
      "visible aria-hidden ellipsis stays selectable text instead of an empty pill");
    const allText = elements.filter(element => element.type === "text").map(element => element.text).join("\n");
    assert.ok(!allText.includes("ARIA_SECRET_WORD_LABEL"), "ordinary aria-hidden words stay excluded");
    for (const icon of icons) {
      assert.ok(result.contract.resources[icon.ref] && result.contract.resources[icon.ref].mime === "image/png");
    }
    assert.ok(!elements.some(element => element.type === "text" && element.text.includes("\ue5d2")),
      "icon glyph must not leak into the text layer");
  } finally {
    view.getComputedStyle = original;
    dom.window.close();
  }
});

test("rc.10 form field rect uses the full control box, not the input's own overflow content box", () => {
  const { collectLayoutFormFields } = structured;
  const dom = makeDoc(`<div id="wrap" style="width:300px;height:120px"><input id="sort" name="sort_sel" type="text" value="Priority" style="display:block;width:173px;height:36px"></div>`, 600, 500);
  const { document } = dom.window;
  const wrap = document.getElementById("wrap");
  const input = document.getElementById("sort");
  setRect(wrap, [30, 80, 300, 120]);
  setRect(input, [50, 100, 173, 36]);
  Object.defineProperty(input, "clientLeft", { configurable: true, value: 13 });
  Object.defineProperty(input, "clientTop", { configurable: true, value: 1 });
  Object.defineProperty(input, "clientWidth", { configurable: true, value: 135 });
  Object.defineProperty(input, "clientHeight", { configurable: true, value: 34 });
  const original = dom.window.getComputedStyle.bind(dom.window);
  dom.window.getComputedStyle = (node, pseudo) => {
    const base = original(node, pseudo);
    if (node !== input || pseudo) return base;
    return new Proxy(base, {
      get(target, prop) {
        if (prop === "overflow" || prop === "overflowX" || prop === "overflowY") return "clip";
        if (prop === "fontSize") return "14px";
        if (prop === "color") return "rgb(29, 33, 47)";
        const value = target[prop];
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  };
  try {
    const r = collectLayoutFormFields(document, {});
    const field = r.items.find(item => item.field.name === "sort_sel");
    assert.ok(field, JSON.stringify(r.items));
    assert.deepEqual(field.field.rect, { x: 50, y: 100, width: 173, height: 36 },
      "AcroForm widget rect must cover the whole styled input (padding/right section included)");
    assert.equal(field.field.value, "Priority");
  } finally {
    dom.window.getComputedStyle = original;
    dom.window.close();
  }
});
