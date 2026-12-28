// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import visual from "./.build/visual.cjs";
import structured from "./.build/structured.cjs";

const { captureViewportWidth, capturePageWidth, visibleElementClipBox, expandScrollContainers } = visual;
const { layoutStructuredElements, captureStructuredDocument } = structured;

function box(left, top, width, height) {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top };
}
function setMetrics(element, metrics) {
  for (const [key, value] of Object.entries(metrics)) {
    Object.defineProperty(element, key, { configurable: true, value });
  }
}
function mockStyle(win, overrides) {
  const original = win.getComputedStyle.bind(win);
  win.getComputedStyle = (node, pseudo) => {
    const base = original(node, pseudo);
    const extra = overrides(node) || {};
    return new Proxy(base, {
      get(target, prop) {
        if (prop in extra) return extra[prop];
        const value = target[prop];
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  };
}

test("v0.3.9: captureViewportWidth ignores offscreen content inflating body.scrollWidth", () => {
  const dom = new JSDOM(`<html><body><div style="width:1200px"></div></body></html>`, { pretendToBeVisual: true });
  const doc = dom.window.document;
  setMetrics(dom.window, { innerWidth: 668 });
  setMetrics(doc.documentElement, { clientWidth: 668, scrollWidth: 668 });
  setMetrics(doc.body, { scrollWidth: 835 });
  assert.equal(captureViewportWidth(doc), 668);
});

test("v0.3.9: expandScrollContainers pins scroller width and restores everything", () => {
  const dom = new JSDOM(`<html><head></head><body><div id="cc" style="--pdf-blitzkrieg-expand-width: 500px"><div id="inner"></div></div></body></html>`, { pretendToBeVisual: true });
  const win = dom.window, doc = win.document;
  const cc = doc.getElementById("cc");
  setMetrics(win, { innerWidth: 668 });
  setMetrics(doc.documentElement, { clientWidth: 668 });
  cc.getBoundingClientRect = () => box(62, 0, 606, 768);
  setMetrics(cc, { clientHeight: 768, scrollHeight: 3045, clientLeft: 0, clientTop: 0, clientWidth: 606 });
  mockStyle(win, (node) => node === cc ? {
    display: "block", visibility: "visible", opacity: "1", overflowY: "auto", overflowX: "auto",
    boxSizing: "border-box", position: "static", overflow: "auto",
  } : { display: "block", visibility: "visible", opacity: "1", overflowY: "visible", overflowX: "visible", position: "static" });
  const expansion = expandScrollContainers(doc);
  assert.equal(expansion.count, 1);
  assert.equal(cc.getAttribute("data-pdf-blitzkrieg-expand"), "pin");
  assert.equal(cc.style.getPropertyValue("--pdf-blitzkrieg-expand-width"), "606px");
  assert.equal(doc.body.getAttribute("data-pdf-blitzkrieg-expand"), "root");
  assert.ok(doc.getElementById("pdf-blitzkrieg-expand-style"));
  expansion.restore();
  assert.equal(cc.getAttribute("data-pdf-blitzkrieg-expand"), null);
  assert.equal(doc.body.getAttribute("data-pdf-blitzkrieg-expand"), null);
  assert.equal(cc.style.getPropertyValue("--pdf-blitzkrieg-expand-width"), "500px");
  assert.equal(doc.getElementById("pdf-blitzkrieg-expand-style"), null);
});

test("v0.3.10: visibleElementClipBox intersects overflow ancestors with CSS zoom and ignores the viewport", () => {
  const dom = new JSDOM(`<html><body><div id="clip"><img id="slide"><img id="off"></div></body></html>`, { pretendToBeVisual: true });
  const win = dom.window, doc = win.document;
  const clip = doc.getElementById("clip"), slide = doc.getElementById("slide"), off = doc.getElementById("off");
  setMetrics(win, { innerWidth: 522 });
  setMetrics(doc.documentElement, { clientWidth: 522 });
  // Ctrip-style zoom 0.8: rect is 312 wide, layout clientWidth is 390 (312 / 390 = 0.8).
  setMetrics(clip, { clientWidth: 390, clientHeight: 620, clientLeft: 0, clientTop: 0, offsetWidth: 390, offsetHeight: 620 });
  clip.getBoundingClientRect = () => box(628, 58, 312, 496);
  slide.getBoundingClientRect = () => box(628, 58, 312, 496);
  off.getBoundingClientRect = () => box(940, 58, 312, 496);
  mockStyle(win, (node) => node === clip ? {
    overflowX: "hidden", overflowY: "hidden", overflow: "hidden", display: "block", visibility: "visible", opacity: "1", position: "static",
  } : { overflowX: "visible", overflowY: "visible", display: "block", visibility: "visible", opacity: "1", position: "static" });
  assert.deepEqual(visibleElementClipBox(doc, slide), { left: 628, top: 58, right: 940, bottom: 554 });
  assert.equal(visibleElementClipBox(doc, off), null);
});

test("v0.3.10: capturePageWidth includes horizontally scrollable shell content under CSS zoom", () => {
  const dom = new JSDOM(`<html><body><div id="cc"><div id="inner"></div></div></body></html>`, { pretendToBeVisual: true });
  const win = dom.window, doc = win.document;
  const cc = doc.getElementById("cc");
  setMetrics(win, { innerWidth: 522 });
  setMetrics(doc.documentElement, { clientWidth: 522, scrollWidth: 522, offsetWidth: 522 });
  doc.documentElement.getBoundingClientRect = () => box(0, 0, 522, 768);
  setMetrics(doc.body, { scrollWidth: 653, offsetWidth: 653 });
  doc.body.getBoundingClientRect = () => box(0, 0, 522, 768);
  cc.getBoundingClientRect = () => box(62, 0, 460, 768);
  setMetrics(cc, { clientHeight: 768, scrollHeight: 3045, clientLeft: 0, clientTop: 0, clientWidth: 575, scrollWidth: 1116, offsetWidth: 575 });
  mockStyle(win, (node) => node === cc ? {
    display: "block", visibility: "visible", opacity: "1", overflowY: "auto", overflowX: "auto",
    boxSizing: "border-box", position: "static", overflow: "auto",
  } : { display: "block", visibility: "visible", opacity: "1", overflowY: "visible", overflowX: "visible", position: "static" });
  assert.equal(capturePageWidth(doc), 955);
});

test("v0.3.9: layoutStructuredElements crops clipped images natively and drops offscreen images", () => {
  const elements = [
    { type: "image", ref: "a", x: 628, y: 58, width: 312, height: 496, clipLeft: 628, clipTop: 58, clipRight: 668, clipBottom: 554 },
    { type: "image", ref: "b", x: -400, y: 58, width: 312, height: 496, clipLeft: 0, clipTop: 58, clipRight: 4, clipBottom: 554 },
    { type: "image", ref: "c", x: 10, y: 900, width: 100, height: 200, clipLeft: 10, clipTop: 900, clipRight: 110, clipBottom: 1050 },
  ];
  const { pages } = layoutStructuredElements(elements, [{ top: 0, height: 940 }, { top: 940, height: 940 }], 668);
  assert.equal(pages[0].length, 2);
  assert.equal(pages[1].length, 1);
  const a = pages[0].find((e) => e.ref === "a");
  assert.equal(a.x, 628);
  assert.equal(a.width, 312);
  assert.equal(a.clipRight, 668);
  assert.equal(a.height, 496);
  assert.ok(!pages[0].some((e) => e.ref === "b"));
  const c2 = pages[1].find((e) => e.ref === "c");
  assert.equal(c2.y, -40);
  assert.equal(c2.clipTop, -40);
  assert.equal(c2.clipBottom, 110);
});


test("v0.3.11: positioned placeholder label paints after later white input background", async () => {
  const dom = new JSDOM(`<html><body style="margin:0;font-size:16px">
    <div id="search" style="position:relative;width:260px;height:60px">
      <label id="ph" style="position:absolute;left:10px;top:12px;font-size:14px;color:#666">目的地/酒店名称</label>
      <input id="field" style="width:260px;height:60px;background:#fff;border:0;font-size:14px">
    </div>
  </body></html>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });
  Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => 320 });
  Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => 320 });
  Object.defineProperty(document.body, "scrollHeight", { configurable: true, get: () => 200 });
  Object.defineProperty(view, "innerWidth", { configurable: true, get: () => 320 });
  Object.defineProperty(view, "innerHeight", { configurable: true, get: () => 200 });
  document.body.getBoundingClientRect = () => rect(0, 0, 320, 200);
  document.getElementById("search").getBoundingClientRect = () => rect(0, 0, 260, 60);
  document.getElementById("ph").getBoundingClientRect = () => rect(10, 12, 100, 18);
  document.getElementById("field").getBoundingClientRect = () => rect(0, 0, 260, 60);
  document.createRange = () => {
    let node = null;
    return {
      selectNodeContents(n) { node = n; },
      setStart() {}, setEnd() {},
      getClientRects() { return node && node.parentElement ? [node.parentElement.getBoundingClientRect()] : []; },
      getBoundingClientRect() { return node && node.parentElement ? node.parentElement.getBoundingClientRect() : rect(0, 0, 0, 0); },
    };
  };
  const result = await captureStructuredDocument(document, {});
  const elements = result.contract.pages.flatMap(p => p.blocks.flatMap(b => b.elements || []));
  const textIndex = elements.findIndex(e => e.type === "text" && e.text.includes("目的地"));
  const inputIndex = elements.findIndex(e => e.type === "rect" && e.fill === "#FFFFFF" && e.width >= 259 && e.height >= 59);
  assert.ok(textIndex >= 0, "placeholder text is preserved in the text layer");
  assert.ok(inputIndex >= 0, "input background rect is present");
  assert.ok(inputIndex < textIndex, "input background paints before the absolutely positioned placeholder label");
});
