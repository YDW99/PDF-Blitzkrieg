// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import structured from "./.build/structured.cjs";

const { captureStructuredDocument } = structured;
const pixel = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNgYGBgAAAABQABeqhXUAAAAABJRU5ErkJggg==";
const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });
const proxyStyle = (base, overrides) => new Proxy(base, {
  get(target, prop) {
    if (Object.prototype.hasOwnProperty.call(overrides, prop)) return overrides[prop];
    const value = target[prop];
    return typeof value === "function" ? value.bind(target) : value;
  },
});

function setViewport(dom, width, height) {
  const { document, window: view } = dom.window;
  Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => width });
  Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => width });
  Object.defineProperty(document.body, "scrollHeight", { configurable: true, get: () => height });
  Object.defineProperty(view, "innerWidth", { configurable: true, get: () => width });
  Object.defineProperty(view, "innerHeight", { configurable: true, get: () => height });
}

test("v0.3.31 P1: icon-only header anchors center the pseudo glyph in a tall 60px line box", async () => {
  const dom = new JSDOM(`<html><body style="margin:0"><header style="height:60px"><a id="search" class="link" style="display:block;height:60px;line-height:60px;font-size:16px"></a></header></body>`, {
    url: "https://example.test/", pretendToBeVisual: true,
  });
  const { document, window: view } = dom.window;
  setViewport(dom, 400, 800);
  document.body.getBoundingClientRect = () => rect(0, 0, 400, 800);
  document.querySelector("header").getBoundingClientRect = () => rect(0, 0, 400, 60);
  const search = document.getElementById("search");
  search.getBoundingClientRect = () => rect(300, 0, 60, 60);
  document.createRange = () => ({ selectNodeContents() {}, setStart() {}, setEnd() {}, getClientRects: () => [], getBoundingClientRect: () => rect(0, 0, 0, 0) });
  document.fonts = { check: () => true };
  view.HTMLCanvasElement.prototype.getContext = function () {
    return { scale() {}, clearRect() {}, fillText() {}, measureText(t) { return { width: t.length * 8 }; } };
  };
  view.HTMLCanvasElement.prototype.toDataURL = () => pixel;
  const original = view.getComputedStyle.bind(view);
  view.getComputedStyle = (node, pseudo) => {
    const base = original(node);
    if (node === search && pseudo === "::before") {
      return proxyStyle(base, {
        content: '"' + String.fromCodePoint(0xf43a) + '"', fontFamily: "lichess", fontSize: "19.2px", fontWeight: "400", fontStyle: "normal",
        color: "rgb(190, 190, 190)", display: "inline", visibility: "visible", opacity: "1",
        position: "static", width: "auto", height: "auto", left: "auto", top: "auto",
        borderLeftWidth: "0px", borderRightWidth: "0px", paddingLeft: "0px", paddingRight: "0px",
      });
    }
    return base;
  };
  const result = await captureStructuredDocument(document, {});
  const elements = result.contract.pages[0].blocks[0].elements;
  const icon = elements.find(e => e.type === "image" && String(e.ref).startsWith("img://pseudo-icon-"));
  assert.ok(icon, `icon rasterized: ${JSON.stringify(result.warnings)}`);
  assert.equal(icon.y, 0, "the 60px box starts at the top of the header anchor");
  assert.equal(icon.height, 60, "the glyph box spans the whole 60px line box so the glyph itself is vertically centered in it");
  dom.window.close();
});

test("v0.3.31 P2: absolutely positioned solid pseudo bars honour margins (even hamburger spacing)", async () => {
  const dom = new JSDOM(`<html><body style="margin:0"><header style="height:60px"><span id="bar" style="position:absolute;left:10px;top:40px;width:34px;height:3px;background-color:#808080"></span></header></body>`, {
    url: "https://example.test/", pretendToBeVisual: true,
  });
  const { document, window: view } = dom.window;
  setViewport(dom, 400, 800);
  document.body.getBoundingClientRect = () => rect(0, 0, 400, 800);
  document.querySelector("header").getBoundingClientRect = () => rect(0, 0, 400, 60);
  const bar = document.getElementById("bar");
  bar.getBoundingClientRect = () => rect(10, 40, 34, 3);
  document.createRange = () => ({ selectNodeContents() {}, setStart() {}, setEnd() {}, getClientRects: () => [], getBoundingClientRect: () => rect(0, 0, 0, 0) });
  const original = view.getComputedStyle.bind(view);
  view.getComputedStyle = (node, pseudo) => {
    const base = original(node);
    if (node === bar && pseudo === "::before") {
      return proxyStyle(base, {
        content: '""', position: "absolute", display: "block", visibility: "visible", opacity: "1",
        width: "34px", height: "3px", left: "0px", top: "-9px", right: "auto", bottom: "auto",
        marginTop: "-1.5px", marginBottom: "0px", marginLeft: "0px", marginRight: "0px",
        backgroundImage: "none", backgroundColor: "rgb(144, 144, 144)", borderTopLeftRadius: "2px",
      });
    }
    if (node === bar && pseudo === "::after") {
      return proxyStyle(base, {
        content: '""', position: "absolute", display: "block", visibility: "visible", opacity: "1",
        width: "34px", height: "3px", left: "0px", top: "auto", right: "auto", bottom: "-10px",
        marginTop: "-1.5px", marginBottom: "0px", marginLeft: "0px", marginRight: "0px",
        backgroundImage: "none", backgroundColor: "rgb(144, 144, 144)", borderTopLeftRadius: "2px",
      });
    }
    return base;
  };
  const result = await captureStructuredDocument(document, {});
  const rects = result.contract.pages[0].blocks[0].elements.filter(e => e.type === "rect" && e.fill === "#909090");
  const before = rects.find(r => r.y === 29.5);
  const after = rects.find(r => r.y === 50);
  assert.ok(before, `::before obeys top:-9px + margin-top:-1.5px: ${JSON.stringify(rects)}`);
  assert.ok(after, `::after obeys bottom:-10px + margin-bottom:0: ${JSON.stringify(rects)}`);
  dom.window.close();
});
