// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import visual from "./.build/visual.cjs";
import structured from "./.build/structured.cjs";

const { textNodeLines } = visual;
const {
  layoutStructuredElements, planStructuredSlices, captureStructuredDocument,
  collectCardKeepSpans, findOverlappingFixedOverlays, collectStructuredLinks,
} = structured;
const pixel = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNgYGBgAAAABQABeqhXUAAAAABJRU5ErkJggg==";

function rect(left, top, width, height) {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top };
}

/** Mock Range with per-character boxes computed from a callback charIndex -> rect and line rects. */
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

test("v0.3.5 F1: card keep-together spans prevent cuts between cover bottom and title, ignoring overlay line bottoms", () => {
  const dom = new JSDOM(`<body>
    <a id="card" href="https://example.test/v/1"><img src="${pixel}" alt=""><span>视频标题文字</span></a>
    <a id="navlink" href="https://example.test/nav"><img src="${pixel}" alt=""><span>导航</span></a>
  </body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  const card = document.getElementById("card");
  const navlink = document.getElementById("navlink");
  const coverImg = card.querySelector("img");
  const navImg = navlink.querySelector("img");
  card.getBoundingClientRect = () => rect(10, 550, 180, 180); // cover + title card (top 550..730)
  coverImg.getBoundingClientRect = () => rect(10, 552, 180, 101); // cover ends at 653
  navlink.getBoundingClientRect = () => rect(10, 20, 120, 28); // small nav bar item <44px tall
  navImg.getBoundingClientRect = () => rect(12, 22, 16, 16);

  const spans = collectCardKeepSpans(document, view, 390, 3000, 585);
  assert.equal(spans.length, 1, "only the real thumbnail+title card produces a keep span, not small icon nav links");
  assert.ok(spans[0].top <= 550 && spans[0].bottom >= 730, `span must cover full card: ${JSON.stringify(spans)}`);

  // Overlay play-count text sits inside the cover (bottom 652); without card spans its bottom is a legal cut candidate.
  const overlayTextSpan = { top: 633, bottom: 652 };
  const titleTextSpan = { top: 660, bottom: 680 };
  const plan = planStructuredSlices(2400, 585, [120, 545, 733, 930, 1140], 20, [overlayTextSpan, titleTextSpan, ...spans]);
  assert.equal(plan.linesCut, 0);
  for (const slice of plan.slices.slice(0, -1)) {
    const cut = slice.top + slice.height;
    assert.ok(cut <= spans[0].top + 0.5 || cut >= spans[0].bottom - 0.5, `slice cut ${cut} split protected card [550,730]`);
  }
});

test("v0.3.5 F1b: realistic multi-row card grid never splits a card row across page slices", () => {
  const idealHeight = 580;
  const spans = [];
  const boundaries = [];
  for (let row = 0; row < 12; row++) {
    const top = 20 + row * 204;
    spans.push({ top, bottom: top + 190 }); // keep-together card row (cover + 2 title lines)
    spans.push({ top: top + 148, bottom: top + 168 }); // overlay play count line inside cover
    boundaries.push(top + 190, top + 204);
  }
  const sourceHeight = 12 * 204 + 40;
  const plan = planStructuredSlices(sourceHeight, idealHeight, boundaries, 50, spans);
  assert.ok(plan.slices.length >= 3);
  for (const slice of plan.slices.slice(0, -1)) {
    const cut = slice.top + slice.height;
    for (let row = 0; row < 12; row++) {
      const top = 20 + row * 204;
      assert.ok(cut <= top || cut >= top + 190, `cut ${cut} splits card row ${row} [${top}, ${top + 190}]`);
    }
  }
});

test("v0.3.5 F1c: layoutStructuredElements drops hair-thin image slivers but keeps genuine cross-page portions", () => {
  // Image ends 8px into slice 1 (8px of 118px = 6.8% < 8% sliver threshold): slice 1 must not draw a stray strip.
  const sliver = { type: "image", ref: "img://sliver", x: 10, y: 890, width: 100, height: 118, role: "image", fit: "cover", radius: 0 };
  const out = layoutStructuredElements([sliver], [{ top: 0, height: 1000 }, { top: 1000, height: 1000 }], 390);
  assert.equal(out.pages[0].filter(e => e.ref === "img://sliver").length, 1);
  assert.equal(out.pages[1].filter(e => e.ref === "img://sliver").length, 0, "tiny 8px sliver at next page top omitted");

  // Substantial cross-page portion (20px) is retained on both slices as required by cross-page contract.
  const cross = { type: "image", ref: "img://cross", x: 10, y: 980, width: 100, height: 70, role: "image", fit: "cover", radius: 0 };
  const out2 = layoutStructuredElements([cross], [{ top: 0, height: 1000 }, { top: 1000, height: 1000 }], 390);
  assert.equal(out2.pages[0].length, 1);
  assert.equal(out2.pages[1].length, 1);
});

test("v0.3.5 F2: horizontally overflow-clipped text never emits a half-cut trailing glyph", () => {
  const dom = new JSDOM(`<body><div id="tab" style="overflow:hidden;font-size:14px"></div></body>`, { pretendToBeVisual: true });
  const { document } = dom.window;
  const tab = document.getElementById("tab");
  tab.appendChild(document.createTextNode("电视"));
  tab.getBoundingClientRect = () => rect(0, 0, 20, 24);
  Object.defineProperties(tab, { clientLeft: { get: () => 0 }, clientWidth: { get: () => 17 } });
  // 电 at x=1..15 (fully inside 17px clip), 视 at x=15..29 (overhangs clip by 12px -> must not be half-drawn).
  installRangeMock(document,
    (i) => i === 0 ? rect(1, 2, 14, 20) : rect(15, 2, 14, 20),
    () => [rect(1, 2, 28, 20)]);
  const out = textNodeLines(document, tab.firstChild, {});
  assert.equal(out.lines.length, 1);
  assert.equal(out.lines[0].text, "电");
  assert.ok(out.lines[0].rect.left >= 0 && out.lines[0].rect.right <= 17.5, `rect ${JSON.stringify(out.lines[0].rect)}`);
});

test("v0.3.5 F2b: left-clipped leading partial character dropped and text starts at true kept position", () => {
  const dom = new JSDOM(`<body><div id="cell" style="overflow:hidden;font-size:12px"></div></body>`, { pretendToBeVisual: true });
  const { document } = dom.window;
  const cell = document.getElementById("cell");
  cell.appendChild(document.createTextNode("ABC"));
  cell.getBoundingClientRect = () => rect(10, 0, 30, 20);
  Object.defineProperties(cell, { clientLeft: { get: () => 0 }, clientWidth: { get: () => 30 } });
  installRangeMock(document,
    (i) => rect(4 + i * 8, 0, 8, 16), // A=4..12 (centre 8 outside left 10, left <9), B=12..20, C=20..28
    () => [rect(4, 0, 24, 16)]);
  const out = textNodeLines(document, cell.firstChild, {});
  assert.equal(out.lines.length, 1);
  assert.equal(out.lines[0].text, "BC");
  assert.ok(out.lines[0].rect.left >= 10 - 0.01 && out.lines[0].rect.left <= 12 + 0.01);
});

test("v0.3.5 F3: CSS line-clamp hidden third row omitted and visible second row ends with ellipsis", () => {
  const dom = new JSDOM(`<body><div id="t" style="overflow:hidden;font-size:16px;line-height:20px;display:-webkit-box"></div></body>`, { pretendToBeVisual: true });
  const { document } = dom.window;
  const box = document.getElementById("t");
  const textValue = "0123456789abcdefghijklmnopqrst";
  const textNode = box.appendChild(document.createTextNode(textValue));
  box.getBoundingClientRect = () => rect(0, 0, 160, 40); // only 2 lines of 20px fit
  Object.defineProperties(box, {
    clientLeft: { get: () => 0 }, clientTop: { get: () => 0 },
    clientWidth: { get: () => 160 }, clientHeight: { get: () => 40 },
  });
  const charBoxFor = (i) => rect(Math.floor(i / 10) * 0 + (i % 10) * 16, Math.floor(i / 10) * 20, 16, 20);
  const lineRectsFor = (s, e) => {
    const lo = Math.floor(s / 10), hi = Math.floor((e - 1) / 10);
    const out = [];
    for (let line = lo; line <= hi; line++) out.push(rect(0, line * 20, 160, 20));
    return out;
  };
  installRangeMock(document, charBoxFor, lineRectsFor);
  const out = textNodeLines(document, textNode, {});
  assert.equal(out.lines.length, 2, `expected 2 visible lines, got ${JSON.stringify(out.lines.map(l => l.text))}`);
  assert.equal(out.lines[0].text, "0123456789");
  assert.ok(out.lines[1].text.endsWith("…"), `expected ellipsis suffix: ${out.lines[1].text}`);
  assert.ok(out.lines[1].text.startsWith("abcdefghi"), `second visible line content preserved: ${out.lines[1].text}`);
  assert.ok(!/k/.test(out.lines[1].text), `hidden third-line text must not leak: ${out.lines[1].text}`);
  assert.ok(out.lines[1].rect.left + out.lines[1].rect.width <= 160 + 0.5);
});

test("v0.3.5 F3b: single-line CSS text-overflow ellipsis label emits visible prefix plus real ellipsis", () => {
  const dom = new JSDOM(`<body><div id="e" style="overflow:hidden;white-space:nowrap;font-size:16px"></div></body>`, { pretendToBeVisual: true });
  const { document } = dom.window;
  const el = document.getElementById("e");
  const label = "chore: sync very long commit message that would overprint the sha column";
  const node = el.appendChild(document.createTextNode(label));
  el.getBoundingClientRect = () => rect(16, 100, 110, 22); // right bound 126
  Object.defineProperties(el, { clientLeft: { get: () => 0 }, clientWidth: { get: () => 110 } });
  installRangeMock(document,
    (i) => rect(16 + i * 8, 100, 8, 20),
    () => [rect(16, 100, label.length * 8, 20)]);
  const out = textNodeLines(document, node, {});
  assert.equal(out.lines.length, 1);
  assert.ok(out.lines[0].text.startsWith("chore:"), out.lines[0].text);
  assert.ok(out.lines[0].text.endsWith("…"), out.lines[0].text);
  assert.ok(out.lines[0].text.length < label.length, "hidden overflowing tail should not be emitted raw");
  assert.ok(out.lines[0].rect.left + out.lines[0].rect.width <= 126 + 0.5);
});

test("v0.3.5 F4: bottom floating fixed promo pill omitted with its links while top fixed header and bottom nav survive", async () => {
  const dom = new JSDOM(`<body style="font-size:16px">
    <div id="hdr" style="position:fixed;left:0;top:0;width:390px;height:44px;background:#ffffff"><span style="font-size:16px">FIXED_HEADER_LABEL</span></div>
    <div id="flow" style="height:1400px"><p id="ptext" style="font-size:16px">正文内容段落文字</p>
      <img id="cover" src="${pixel}" style="width:180px;height:110px" alt="">
    </div>
    <div id="pill" style="position:fixed;left:80px;top:680px;width:220px;height:44px;background:#ff6699"><a href="https://example.test/open-app" style="display:block;font-size:16px">App内打开</a></div>
    <nav id="bnav" style="position:fixed;left:0;top:740px;width:390px;height:56px;background:#ffffff"><a href="https://example.test/nav-home" style="display:block;font-size:16px">底部导航</a></nav>
  </body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => 390 });
  Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => 390 });
  Object.defineProperty(document.body, "scrollHeight", { configurable: true, get: () => 1400 });
  Object.defineProperty(view, "innerWidth", { configurable: true, get: () => 390 });
  Object.defineProperty(view, "innerHeight", { configurable: true, get: () => 800 });
  document.body.getBoundingClientRect = () => rect(0, 0, 390, 1400);
  document.getElementById("hdr").getBoundingClientRect = () => rect(0, 0, 390, 44);
  document.querySelector("#hdr span").getBoundingClientRect = () => rect(8, 12, 240, 20);
  document.getElementById("flow").getBoundingClientRect = () => rect(0, 50, 390, 1350);
  document.getElementById("ptext").getBoundingClientRect = () => rect(16, 60, 240, 24);
  document.getElementById("cover").getBoundingClientRect = () => rect(16, 640, 180, 110); // lies under pill
  document.getElementById("pill").getBoundingClientRect = () => rect(80, 680, 220, 44);
  document.querySelector("#pill a").getBoundingClientRect = () => rect(110, 684, 160, 36);
  document.getElementById("bnav").getBoundingClientRect = () => rect(0, 740, 390, 56);
  document.querySelector("#bnav a").getBoundingClientRect = () => rect(20, 746, 100, 40);
  // Deterministic hit-test stack: points over pill hit the pill's link then the underlying cover image.
  document.elementsFromPoint = (x, y) => {
    if (y >= 680 && y <= 724 && x >= 80 && x <= 300) {
      return [document.querySelector("#pill a"), document.getElementById("pill"), document.getElementById("cover")];
    }
    return [document.getElementById("cover")];
  };
  installGenericRangeMock(document);

  const found = findOverlappingFixedOverlays(document, view);
  assert.deepEqual(found.map(el => el.id), ["pill"], "only overlapping bottom floating promo pill qualifies");

  const result = await captureStructuredDocument(document, {});
  const texts = result.contract.pages.flatMap(p => p.blocks.flatMap(b => (b.elements || []).filter(e => e.type === "text").map(e => e.text)));
  const uris = result.contract.pages.flatMap(p => p.blocks.flatMap(b => (b.links || []).map(l => l.action?.uri).filter(Boolean)));
  assert.ok(texts.length >= 3, `fixture must produce real text runs: ${JSON.stringify(texts)}`);
  assert.ok(!texts.some(t => t.includes("App内打开")), `floating CTA text omitted: ${JSON.stringify(texts)}`);
  assert.ok(!uris.includes("https://example.test/open-app"), "omitted CTA must not leave a phantom link hotspot");
  assert.ok(texts.some(t => t.includes("FIXED_HEADER_LABEL")), "top fixed header preserved");
  assert.ok(uris.some(u => u === "https://example.test/nav-home"), "bottom navigation link preserved");
  assert.ok(result.warnings.some(w => w.includes("悬浮固定引导条")), `warning explains omission: ${JSON.stringify(result.warnings)}`);
});

test("v0.3.5 F4b: collectStructuredLinks honors omitElements WeakSet directly", () => {
  const dom = new JSDOM(`<body><a id="keep" href="https://example.test/a">A</a><a id="drop" href="https://example.test/b">B</a></body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  for (const a of document.querySelectorAll("a")) a.getBoundingClientRect = () => rect(10, 10, 100, 20);
  const omit = new WeakSet([document.getElementById("drop")]);
  const links = collectStructuredLinks(document, view, 390, 200, { omitElements: omit });
  const uris = links.links.filter(l => l.action.type === "uri").map(l => l.action.uri);
  assert.deepEqual(uris, ["https://example.test/a"]);
});
