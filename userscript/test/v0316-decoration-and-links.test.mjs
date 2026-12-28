// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import structured from "./.build/structured.cjs";

const { collectStructuredLinks, resolvedTextDecoration, captureStructuredDocument } = structured;

function rect(left, top, width, height) {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top };
}

// ---- v0.3.16 D3: link hotspots must stay in getBoundingClientRect space under CSS zoom ----

test("v0.3.16 link clipping ignores zoomed clientWidth and clips to the ancestor's rect box", () => {
  // Mirror Ctrip's body { zoom: 0.8 }: the ancestor's getBoundingClientRect() is zoomed (955 * 0.8
  // style widths) while offsetWidth / clientWidth report layout pixels. v0.3.15 mixed the two and
  // truncated every hotspot on the right third of the page.
  const dom = new JSDOM(`<body><div id="c" style="overflow:hidden"><a id="a" href="https://example.test/right">right nav</a></div></body>`,
    { url: "https://example.test/", pretendToBeVisual: true });
  const { document } = dom.window;
  const view = dom.window;
  const container = document.getElementById("c");
  const anchor = document.getElementById("a");
  Object.defineProperty(container, "offsetWidth", { configurable: true, value: 1117 });
  Object.defineProperty(container, "clientWidth", { configurable: true, value: 668 }); // legacy/layout mismatch
  container.getBoundingClientRect = () => rect(61.8, 0, 893.2, 1408);
  anchor.getClientRects = () => [rect(800, 100, 100, 20)];
  const result = collectStructuredLinks(document, view, 955, 1408);
  assert.equal(result.links.length, 1, JSON.stringify(result.links));
  const fragment = result.links[0].fragments[0];
  assert.equal(fragment.x, 800);
  assert.equal(fragment.width, 100, "hotspot to the right of x=730 must survive an overflow ancestor");
  dom.window.close();
});

test("v0.3.16 link clipping still trims to the rect border box (minus borders scaled by zoom)", () => {
  const dom = new JSDOM(`<body><div id="c" style="overflow:hidden;border:0 solid #000"><a id="a" href="https://example.test/a">partial</a></div></body>`,
    { url: "https://example.test/", pretendToBeVisual: true });
  const { document } = dom.window;
  const view = dom.window;
  const container = document.getElementById("c");
  // zoom 0.5: layout 200x100 -> rect 100x50; border 2 layout px -> 1 rect px on each side.
  Object.defineProperty(container, "offsetWidth", { configurable: true, value: 200 });
  Object.defineProperty(container, "offsetHeight", { configurable: true, value: 100 });
  container.getBoundingClientRect = () => rect(0, 0, 100, 50);
  container.style.borderLeftWidth = "2px";
  container.style.borderRightWidth = "2px";
  document.getElementById("a").getClientRects = () => [rect(10, 10, 200, 20)];
  const result = collectStructuredLinks(document, view, 390, 200);
  const fragment = result.links[0].fragments[0];
  assert.equal(fragment.x, 10);
  assert.equal(fragment.width, 89, "clip ends at rect.right - borderRight(1)");
  dom.window.close();
});

// ---- v0.3.16 D2: CSS text-decoration-line propagates to the text it paints ----

test("v0.3.16 resolvedTextDecoration reads own and ancestor line-through/underline", () => {
  const dom = new JSDOM(`<body>
    <p id="p" style="text-decoration:line-through;color:rgb(102,102,102)"><span id="s">¥268</span></p>
    <div id="u" style="text-decoration:underline"><a id="link" href="#">docs</a></div>
    <div id="atomic" style="text-decoration:underline"><span id="ib" style="display:inline-block">block</span></div>
    <div id="abs" style="text-decoration:line-through"><span id="absChild" style="position:absolute">floating</span></div>
  </body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document } = dom.window;
  const view = dom.window;
  const struck = resolvedTextDecoration(document.getElementById("s"), view);
  assert.equal(struck.line, "line-through");
  assert.ok(!struck.color || /102/.test(struck.color), "explicit decoration color is kept when the engine reports it");
  assert.equal(resolvedTextDecoration(document.getElementById("link"), view).line, "underline");
  assert.equal(resolvedTextDecoration(document.getElementById("ib"), view).line, "", "inline-block stops decoration propagation");
  assert.equal(resolvedTextDecoration(document.getElementById("absChild"), view).line, "", "out-of-flow boxes are not decorated by ancestors");
  assert.equal(resolvedTextDecoration(document.body, view).line, "");
  dom.window.close();
});

test("v0.3.16 structured capture attaches textDecoration to struck text only", async () => {
  const dom = new JSDOM(`<body>
    <p id="old" style="font-size:12px;text-decoration:line-through;color:rgb(102,102,102)">¥268</p>
    <p id="now" style="font-size:12px;color:rgb(0,134,246)">¥219</p>
  </body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document } = dom.window;
  Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => 390 });
  Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => 390 });
  Object.defineProperty(document.body, "scrollHeight", { configurable: true, get: () => 200 });
  Object.defineProperty(document.defaultView, "innerWidth", { configurable: true, get: () => 390 });
  document.body.getBoundingClientRect = () => rect(0, 0, 390, 200);
  const oldPrice = document.getElementById("old");
  const newPrice = document.getElementById("now");
  oldPrice.getBoundingClientRect = () => rect(0, 20, 390, 20);
  newPrice.getBoundingClientRect = () => rect(0, 40, 390, 20);
  let rangeTarget = null;
  document.createRange = () => ({
    selectNodeContents(node) { rangeTarget = node; },
    getClientRects() { return [rangeTarget === oldPrice ? rect(10, 22, 30, 16) : rect(10, 42, 30, 16)]; },
    getBoundingClientRect() { return rangeTarget === oldPrice ? rect(10, 22, 30, 16) : rect(10, 42, 30, 16); },
  });
  const result = await captureStructuredDocument(document);
  const texts = result.contract.pages[0].blocks[0].elements.filter(element => element.type === "text");
  const struck = texts.find(element => element.text === "¥268");
  const plain = texts.find(element => element.text === "¥219");
  assert.ok(struck && plain, JSON.stringify(texts.map(element => element.text)));
  assert.equal(struck.textDecoration, "line-through");
  assert.equal(plain.textDecoration, undefined, "plain text must not carry a decoration field");
  dom.window.close();
});
test("v0.3.16 D3 follow-up: a narrow-viewport page shell (body) never clips link hotspots", () => {
  // Android desktop-mode tab: layout viewport 535 CSS px, page laid out at 955 px through
  // min-width + body{zoom:0.8}. During capture html/body carry the expand marker and
  // overflow-x:clip; their rects end at 535 while content (and painted text) runs to 955.
  const dom = new JSDOM(`<body data-pdf-blitzkrieg-expand="root"><div id="wrap" style="overflow-x:clip"><a id="a" href="https://example.test/far">far right</a></div></body>`,
    { url: "https://example.test/", pretendToBeVisual: true });
  const { document } = dom.window;
  const view = dom.window;
  const body = document.body;
  body.style.overflowX = "clip";
  Object.defineProperty(body, "offsetWidth", { configurable: true, value: 668 });
  Object.defineProperty(body, "clientWidth", { configurable: true, value: 668 });
  body.getBoundingClientRect = () => rect(0, 0, 535, 768);
  const wrap = document.getElementById("wrap");
  wrap.setAttribute("data-pdf-blitzkrieg-expand", "pin");
  wrap.getBoundingClientRect = () => rect(0, 0, 535, 768);
  const anchor = document.getElementById("a");
  anchor.getClientRects = () => [rect(800, 100, 100, 20)];
  const result = collectStructuredLinks(document, view, 955, 1408);
  assert.equal(result.links.length, 1, JSON.stringify(result.links));
  const fragment = result.links[0].fragments[0];
  assert.equal(fragment.x, 800);
  assert.equal(fragment.width, 100, "x=800..900 must survive a viewport-sized page shell");
  dom.window.close();
});

test("v0.3.16 D3 follow-up: an inner overflow-hidden card still clips its links", () => {
  const dom = new JSDOM(`<body><div id="card" style="overflow:hidden"><a id="a" href="https://example.test/in">inside</a></div></body>`,
    { url: "https://example.test/", pretendToBeVisual: true });
  const { document } = dom.window;
  const view = dom.window;
  document.body.getBoundingClientRect = () => rect(0, 0, 955, 768);
  const card = document.getElementById("card");
  card.getBoundingClientRect = () => rect(100, 0, 300, 200);
  Object.defineProperty(card, "offsetWidth", { configurable: true, value: 300 });
  document.getElementById("a").getClientRects = () => [rect(200, 20, 300, 20)];
  const result = collectStructuredLinks(document, view, 955, 1408);
  const fragment = result.links[0].fragments[0];
  assert.equal(fragment.x, 200);
  assert.equal(fragment.width, 200, "card clips at its own rect right edge 400");
  dom.window.close();
});
