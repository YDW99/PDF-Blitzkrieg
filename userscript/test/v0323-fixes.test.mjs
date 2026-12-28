// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import structured from "./.build/structured.cjs";
import visual from "./.build/visual.cjs";

const { captureStructuredDocument } = structured;
const { textNodeLines } = visual;

const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });
const pixel = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNgYGBgAAAABQABeqhXUAAAAAABJRU5ErkJggg==";

function setViewport(dom, width, height) {
  const { window: view, document } = dom.window;
  Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, get: () => width });
  Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => width });
  Object.defineProperty(document.documentElement, "scrollHeight", { configurable: true, get: () => height });
  Object.defineProperty(document.body, "clientWidth", { configurable: true, get: () => width });
  Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => width });
  Object.defineProperty(document.body, "scrollHeight", { configurable: true, get: () => height });
  Object.defineProperty(view, "innerWidth", { configurable: true, get: () => width });
  Object.defineProperty(view, "innerHeight", { configurable: true, get: () => height });
  document.body.getBoundingClientRect = () => rect(0, 0, width, height);
}

function flatElements(result) {
  return result.contract.pages.flatMap(p => p.blocks.flatMap(b => b.elements || []));
}

function installComputedStyle(view, extra) {
  const original = view.getComputedStyle.bind(view);
  view.getComputedStyle = (node, pseudo) => {
    const base = original(node);
    if (extra) {
      const supplied = extra(node, pseudo, base);
      if (supplied) return supplied;
    }
    if (!pseudo) return base;
    return new Proxy(base, { get(target, prop) { const value = target[prop]; return typeof value === "function" ? value.bind(target) : value; } });
  };
}

function proxyStyle(base, values) {
  return new Proxy(base, {
    get(target, prop) {
      if (prop in values) return values[prop];
      const value = target[prop];
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

function installEmptyRange(document) {
  document.createRange = () => ({ selectNodeContents() {}, setStart() {}, setEnd() {}, getClientRects: () => [], getBoundingClientRect: () => rect(0, 0, 0, 0) });
}

test("v0.3.23 T1: textNodeLines trims leading/trailing whitespace from the record geometry", () => {
  const dom = new JSDOM(`<body style="margin:0"><p id="p" style="display:block;margin:0;font-size:16px"> and </p></body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document } = dom.window;
  document.body.getBoundingClientRect = () => rect(0, 0, 400, 800);
  document.getElementById("p").getBoundingClientRect = () => rect(100, 50, 50, 16);
  document.createRange = () => {
    let node = null, s = 0, e = 0;
    return {
      selectNodeContents(n) { node = n; s = 0; e = (n.textContent || "").length; },
      setStart(n, x) { node = n; s = x; },
      setEnd(n, x) { node = n; e = x; },
      getClientRects() {
        if (!node || e <= s) return [];
        // One fixed 10px cell per character, spaces included (Chrome gives spaces real advance).
        return [rect(100 + s * 10, 50, (e - s) * 10, 16)];
      },
      getBoundingClientRect() {
        if (!node || s >= e) return rect(0, 0, 0, 0);
        return rect(100 + s * 10, 50, (e - s) * 10, 16);
      },
    };
  };
  const p = document.getElementById("p");
  const lines = textNodeLines(document, p.firstChild, {});
  assert.equal(lines.lines.length, 1);
  assert.equal(lines.lines[0].text, "and", "text is normalised/trimmed");
  assert.equal(lines.lines[0].rect.left, 110, "leading space width is excluded from x");
  assert.equal(lines.lines[0].rect.width, 30, "trailing space width is excluded from width");
  assert.equal(lines.lines[0].rect.right, 140);
  dom.window.close();
});

test("v0.3.23 T2: inline [data-icon]::before glyph sits at the inline start, not centred over the host text", async () => {
  const dom = new JSDOM(`<html><body style="margin:0;font-size:16px">
    <strong id="host" style="display:inline;font-size:16px">NM FischyVishy</strong>
  </body></html>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  setViewport(dom, 400, 800);
  const host = document.getElementById("host");
  host.getBoundingClientRect = () => rect(20, 100, 120, 20);
  document.createRange = () => ({ selectNodeContents() {}, setStart() {}, setEnd() {}, getClientRects: () => [], getBoundingClientRect: () => rect(0, 0, 0, 0) });
  document.fonts = { check: () => true };
  view.HTMLCanvasElement.prototype.getContext = function () {
    return { scale() {}, clearRect() {}, fillText() {}, measureText(t) { return { width: t.length * 10 }; } };
  };
  view.HTMLCanvasElement.prototype.toDataURL = () => pixel;
  installComputedStyle(view, (node, pseudo, base) => {
    if (node === host && pseudo === "::before") {
      return proxyStyle(base, {
        content: '"' + String.fromCodePoint(0xf43a) + '"', fontFamily: "lichess", fontSize: "16px", fontWeight: "400", fontStyle: "normal",
        color: "rgb(0, 0, 0)", display: "inline", visibility: "visible", opacity: "1",
        position: "static", width: "auto", height: "auto", left: "auto", top: "auto",
        borderLeftWidth: "0px", borderRightWidth: "0px", paddingLeft: "0px", paddingRight: "0px",
      });
    }
    return null;
  });
  const result = await captureStructuredDocument(document, {});
  const icon = flatElements(result).find(e => e.type === "image" && String(e.ref).startsWith("img://pseudo-icon-"));
  assert.ok(icon, `inline pseudo glyph rasterized: ${JSON.stringify(result.warnings)}`);
  assert.equal(icon.x, 20, "icon starts at the host content left edge (not host centred at 60)");
  assert.equal(icon.width, 10, "icon keeps the measured glyph advance, not the 120px host width");
  assert.equal(icon.y, 100, "icon vertically fills the 20px inline line box");
  assert.equal(icon.height, 20);
  dom.window.close();
});

test("v0.3.23 T3: absolutely positioned ::before url() background is recorded as a cover image under the host children", async () => {
  const dom = new JSDOM(`<html><body style="margin:0">
    <div id="board" style="position:relative;display:block;width:200px;height:200px">
      <div id="sq" style="position:absolute;left:0;top:0;width:25px;height:25px;background-color:#7d9b3c"></div>
    </div>
  </body></html>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  setViewport(dom, 400, 800);
  const board = document.getElementById("board");
  board.getBoundingClientRect = () => rect(10, 40, 200, 200);
  const sq = document.getElementById("sq");
  sq.getBoundingClientRect = () => rect(10, 40, 25, 25);
  installEmptyRange(document);
  installComputedStyle(view, (node, pseudo, base) => {
    if (node === board && pseudo === "::before") {
      return proxyStyle(base, {
        content: '""', position: "absolute", display: "block", visibility: "visible", opacity: "1",
        width: "200px", height: "200px", left: "0px", top: "0px", right: "auto", bottom: "auto",
        backgroundImage: 'url("https://example.test/board.png")', backgroundSize: "cover", borderTopLeftRadius: "4px",
      });
    }
    return null;
  });
  const result = await captureStructuredDocument(document, {});
  const elements = flatElements(result);
  const boardImage = elements.find(e => e.type === "image" && e.role === "image" && e.fit === "cover");
  assert.ok(boardImage, `board background image recorded: ${JSON.stringify(elements.filter(e => e.type === "image"))}`);
  assert.equal(boardImage.x, 10);
  assert.equal(boardImage.y, 40);
  assert.equal(boardImage.width, 200);
  assert.equal(boardImage.height, 200);
  assert.equal(boardImage.radius, 4);
  const pending = result.images.find(i => i.ref === boardImage.ref);
  assert.ok(pending, "url is handed to the image fetcher");
  assert.equal(pending.url, "https://example.test/board.png");
  const sqIndex = elements.findIndex(e => e.type === "rect" && e.fill === "#7D9B3C");
  const imageIndex = elements.findIndex(e => e.type === "image" && e.ref === boardImage.ref);
  assert.ok(sqIndex >= 0, "last-move square still painted");
  assert.ok(imageIndex < sqIndex, "board texture paints below the child square");
  dom.window.close();
});