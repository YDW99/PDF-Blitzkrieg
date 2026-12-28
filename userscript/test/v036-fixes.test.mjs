// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import visual from "./.build/visual.cjs";
import structured from "./.build/structured.cjs";
import extractor from "./.build/extractor.cjs";

const { textNodeLines } = visual;
const { captureStructuredDocument, findOverlappingFixedOverlays } = structured;
const { imageResource } = extractor;
const pixel = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNgYGBgAAAABQABeqhXUAAAAABJRU5ErkJggg==";

function rect(left, top, width, height) {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top };
}

function installRangeMock(document, charBoxFor, lineRectsFor) {
  document.createRange = () => {
    let s = 0, e = 0, node = null;
    return {
      selectNodeContents(n) { node = n; s = 0; e = (n.textContent || "").length; },
      setStart(_n, x) { s = x; },
      setEnd(_n, x) { e = x; },
      getBoundingClientRect() {
        if (!node || s >= e) return rect(0, 0, 0, 0);
        return charBoxFor(s, node);
      },
      getClientRects() {
        if (!node || s >= e) return [];
        const count = (node.textContent || "").length;
        return lineRectsFor(s, Math.min(e, count), count);
      },
    };
  };
}

function installGenericRangeMock(document) {
  document.createRange = () => {
    let s = 0, e = 0, node = null;
    return {
      selectNodeContents(n) { node = n; s = 0; e = (n.textContent || "").length; },
      setStart(_n, x) { s = x; },
      setEnd(_n, x) { e = x; },
      getClientRects() {
        if (!node || e <= s) return [];
        const r = node.parentElement.getBoundingClientRect();
        return r.width > 0 && r.height > 0 ? [r] : [];
      },
      getBoundingClientRect() {
        if (!node || s >= e) return rect(0, 0, 0, 0);
        const r = node.parentElement.getBoundingClientRect();
        const len = Math.max(1, (node.textContent || "").length);
        const w = r.width * (e - s) / len;
        return rect(r.left + r.width * s / len, r.top + 1, Math.max(2, w), Math.max(4, r.height - 2));
      },
    };
  };
}

function setViewport(dom, width, height) {
  const { window: view, document } = dom.window;
  Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => width });
  Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => width });
  Object.defineProperty(document.body, "scrollHeight", { configurable: true, get: () => height });
  Object.defineProperty(view, "innerWidth", { configurable: true, get: () => width });
  Object.defineProperty(view, "innerHeight", { configurable: true, get: () => height });
}

test("v0.3.6 D3: unclipped lines carry no hard clipX flag; CSS-clipped lines keep clipX", () => {
  // Normal line: native draw must be allowed to overhang the browser's narrower box.
  {
    const dom = new JSDOM(`<body><h2 id="mark" style="font-size:60px;letter-spacing:-2.4px">MiniMax</h2></body>`, { pretendToBeVisual: true });
    const { document } = dom.window;
    const mark = document.getElementById("mark");
    mark.getBoundingClientRect = () => rect(228, 374, 210, 60);
    installRangeMock(document,
      (i) => rect(228 + i * 30, 380, 30, 50),
      () => [rect(228, 380, 210, 50)]);
    const out = textNodeLines(document, mark.firstChild, {});
    assert.equal(out.lines.length, 1);
    assert.notEqual(out.lines[0].clipX, true, "normal line must not request hard clipping");
  }
  // Overflow-clipped line (truncated text): hard clip stays on.
  {
    const dom = new JSDOM(`<body><div id="tab" style="overflow:hidden;font-size:14px"></div></body>`, { pretendToBeVisual: true });
    const { document } = dom.window;
    const tab = document.getElementById("tab");
    tab.appendChild(document.createTextNode("电视"));
    tab.getBoundingClientRect = () => rect(0, 0, 20, 24);
    Object.defineProperties(tab, { clientLeft: { get: () => 0 }, clientWidth: { get: () => 17 } });
    installRangeMock(document,
      (i) => i === 0 ? rect(1, 2, 14, 20) : rect(15, 2, 14, 20),
      () => [rect(1, 2, 28, 20)]);
    const out = textNodeLines(document, tab.firstChild, {});
    assert.equal(out.lines.length, 1);
    assert.equal(out.lines[0].text, "电");
    assert.equal(out.lines[0].clipX, true);
  }
  // Ellipsis-clamped line: hard clip stays on.
  {
    const dom = new JSDOM(`<body><div id="e" style="overflow:hidden;white-space:nowrap;font-size:16px"></div></body>`, { pretendToBeVisual: true });
    const { document } = dom.window;
    const el = document.getElementById("e");
    const label = "chore: sync very long commit message that would overprint the sha column";
    const node = el.appendChild(document.createTextNode(label));
    el.getBoundingClientRect = () => rect(16, 100, 110, 22);
    Object.defineProperties(el, { clientLeft: { get: () => 0 }, clientWidth: { get: () => 110 } });
    installRangeMock(document, (i) => rect(16 + i * 8, 100, 8, 20), () => [rect(16, 100, label.length * 8, 20)]);
    const out = textNodeLines(document, node, {});
    assert.equal(out.lines.length, 1);
    assert.ok(out.lines[0].text.endsWith("…"));
    assert.equal(out.lines[0].clipX, true);
  }
});

test("v0.3.6 D1: aria-hidden decorative layer contributes its poster image but never its text", async () => {
  const dom = new JSDOM(`<body style="margin:0;font-size:16px">
    <div id="layer" aria-hidden="true" style="position:absolute;left:0;top:0;width:390px;height:600px">
      <img id="poster" src="${pixel}" style="position:absolute;left:0;top:0;width:390px;height:600px" alt="">
      <span id="secret" style="display:block;font-size:16px">ARIA_HIDDEN_LAYER_TEXT</span>
    </div>
    <p id="copy" style="position:relative;margin:10px 0 0 0;width:360px;font-size:16px">HERO_HEADLINE_VISIBLE</p>
  </body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  setViewport(dom, 390, 800);
  setViewport(dom, 390, 800);
  document.body.getBoundingClientRect = () => rect(0, 0, 390, 800);
  document.getElementById("layer").getBoundingClientRect = () => rect(0, 0, 390, 600);
  document.getElementById("poster").getBoundingClientRect = () => rect(0, 0, 390, 600);
  Object.defineProperty(document.getElementById("poster"), "naturalWidth", { configurable: true, get: () => 390 });
  document.getElementById("secret").getBoundingClientRect = () => rect(0, 10, 200, 20);
  document.getElementById("copy").getBoundingClientRect = () => rect(10, 20, 360, 24);
  installGenericRangeMock(document);

  const result = await captureStructuredDocument(document, {});
  const elements = result.contract.pages.flatMap(p => p.blocks.flatMap(b => b.elements || []));
  const images = elements.filter(e => e.type === "image" && e.role === "image" && e.height === 600 && e.width === 390);
  assert.ok(images.length >= 1, "poster inside aria-hidden layer must be captured");
  assert.equal(new Set(images.map(e => e.ref)).size, 1, "the tall poster is one image resource split across slices");
  const texts = elements.filter(e => e.type === "text").map(e => e.text);
  assert.ok(texts.some(t => t.includes("HERO_HEADLINE_VISIBLE")));
  assert.ok(!texts.some(t => t.includes("ARIA_HIDDEN_LAYER_TEXT")), "aria-hidden text stays out of the text layer");
  // Every emitted text element must state clipX explicitly (false for ordinary lines).
  assert.ok(elements.filter(e => e.type === "text").every(e => typeof e.clipX === "boolean"));
});

test("v0.3.6 D2: 145px bottom consent panel with buttons is omitted like an overlapping fixed overlay", async () => {
  const dom = new JSDOM(`<body style="font-size:16px">
    <div id="hdr" style="position:fixed;left:0;top:0;width:668px;height:68px;background:#fff"><span style="font-size:16px">HEADER_KEEP</span></div>
    <div id="flow" style="height:1600px"><p id="ptext" style="font-size:16px">正文段落</p><img id="cover" src="${pixel}" style="width:300px;height:160px" alt=""></div>
    <section id="consent" style="position:fixed;left:24px;top:603px;width:620px;height:145px;background:#fff">
      <h3 style="font-size:14px">Cookie Consent</h3>
      <p id="cbody" style="font-size:13px">We use cookies to improve your experience</p>
      <button id="reject">Reject All</button><button id="accept">Accept All</button>
    </section>
  </body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  setViewport(dom, 668, 768);
  document.body.getBoundingClientRect = () => rect(0, 0, 668, 1600);
  document.getElementById("hdr").getBoundingClientRect = () => rect(0, 0, 668, 68);
  document.getElementById("hdr").firstChild.getBoundingClientRect = () => rect(10, 12, 200, 20);
  document.querySelector("#hdr span").getBoundingClientRect = () => rect(10, 12, 200, 20);
  document.getElementById("flow").getBoundingClientRect = () => rect(0, 68, 668, 1532);
  document.getElementById("ptext").getBoundingClientRect = () => rect(16, 80, 300, 24);
  document.getElementById("cover").getBoundingClientRect = () => rect(16, 560, 300, 160);
  document.getElementById("consent").getBoundingClientRect = () => rect(24, 603, 620, 145);
  document.getElementById("cbody").getBoundingClientRect = () => rect(41, 644, 580, 20);
  for (const b of document.querySelectorAll("#consent button")) {
    b.getBoundingClientRect = () => rect(400, 697, 88, 36);
  }
  document.elementsFromPoint = (x, y) => {
    if (y >= 603 && y <= 748 && x >= 24 && x <= 644) return [document.getElementById("consent"), document.getElementById("cover")];
    return [document.getElementById("cover")];
  };
  installGenericRangeMock(document);

  const found = findOverlappingFixedOverlays(document, view);
  assert.deepEqual(found.map(el => el.id), ["consent"], "large consent panel qualifies, top header does not");

  const result = await captureStructuredDocument(document, {});
  const texts = result.contract.pages.flatMap(p => p.blocks.flatMap(b => (b.elements || []).filter(e => e.type === "text").map(e => e.text)));
  assert.ok(!texts.some(t => /Cookie Consent|Reject All|Accept All|cookies to improve/i.test(t)), `consent panel text omitted: ${JSON.stringify(texts)}`);
  assert.ok(texts.some(t => t.includes("HEADER_KEEP")));
  assert.ok(result.warnings.some(w => w.includes("悬浮固定引导条")));
});

test("v0.3.6 D2b: 976px-wide desktop consent banner is also omitted; a button-less fixed panel is kept", () => {
  const dom = new JSDOM(`<body>
    <section id="wide" style="position:fixed;left:24px;top:653px;width:976px;height:95px;background:#fff"><p>x</p><button>Accept All</button></section>
    <section id="plain" style="position:fixed;left:24px;top:600px;width:300px;height:120px;background:#eee"><p>static note</p></section>
  </body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  setViewport(dom, 1024, 768);
  document.getElementById("wide").getBoundingClientRect = () => rect(24, 653, 976, 95);
  document.getElementById("plain").getBoundingClientRect = () => rect(24, 600, 300, 120);
  document.elementsFromPoint = () => [document.body];
  const found = findOverlappingFixedOverlays(document, view);
  assert.deepEqual(found.map(el => el.id), ["wide"]);
});

test("v0.3.6 D4: SVG image resources fail fast (no hang) outside a raster-capable browser", async () => {
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>').toString("base64");
  await assert.rejects(
    () => imageResource({ ref: "img://structured-0", url: `data:image/svg+xml;base64,${svg}`, widthHint: 10 }),
    /UNSUPPORTED_IMAGE/,
  );
});
