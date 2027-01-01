// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
// Regressions from the five-PDF fidelity report (#219 / #189 / Font Awesome).
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import visual from "./.build/visual.cjs";
import structured from "./.build/structured.cjs";

const { expandScrollContainers } = visual;
const { captureStructuredDocument, collectStructuredLinks } = structured;

function box(left, top, width, height) {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top };
}
function setMetrics(element, metrics) {
  for (const [key, value] of Object.entries(metrics)) Object.defineProperty(element, key, { configurable: true, value });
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

test("#219: BODY itself as a 100vh overflow:auto page scroller is expanded as root-scroll and restored", () => {
  const dom = new JSDOM("<!doctype html><html><body><main><p>below the fold</p></main></body></html>", { pretendToBeVisual: true });
  const win = dom.window, doc = win.document;
  const body = doc.body, root = doc.documentElement;
  setMetrics(win, { innerWidth: 1070, innerHeight: 900, scrollX: 0, scrollY: 0 });
  setMetrics(root, { clientWidth: 1070, clientHeight: 900, scrollWidth: 1070, scrollHeight: 900 });
  setMetrics(body, { clientWidth: 1070, clientHeight: 900, scrollWidth: 1070, scrollHeight: 4447 });
  root.getBoundingClientRect = () => box(0, 0, 1070, 900);
  body.getBoundingClientRect = () => box(0, 0, 1070, 900);
  mockStyle(win, (node) => {
    if (node === root) return { display: "block", visibility: "visible", opacity: "1", overflowX: "hidden", overflowY: "hidden", overflow: "hidden" };
    if (node === body) return {
      display: "block", visibility: "visible", opacity: "1", position: "absolute", overflowX: "auto", overflowY: "auto", overflow: "auto",
    };
    return undefined;
  });
  const exp = expandScrollContainers(doc);
  try {
    assert.equal(exp.count, 1, "the body scroll shell itself must be selected");
    assert.equal(body.getAttribute("data-pdf-blitzkrieg-expand"), "root-scroll");
    assert.equal(root.getAttribute("data-pdf-blitzkrieg-expand"), "root");
    const styleText = doc.getElementById("pdf-blitzkrieg-expand-style").textContent;
    assert.ok(styleText.includes('body[data-pdf-blitzkrieg-expand="root-scroll"]'));
    assert.ok(styleText.includes("position:relative!important"), "absolute body keeps a containing block without the viewport pin");
    assert.ok(!styleText.includes("position:static"), "position:static would move absolutely positioned children to the initial containing block");
    assert.ok(styleText.includes("top:auto!important") && styleText.includes("bottom:auto!important"), "inset constraints are released");
  } finally { exp.restore(); }
  assert.equal(body.getAttribute("data-pdf-blitzkrieg-expand"), null);
  assert.equal(root.getAttribute("data-pdf-blitzkrieg-expand"), null);
  assert.equal(doc.getElementById("pdf-blitzkrieg-expand-style"), null);
  dom.window.close();
});

test("#189: opaque background-color is recorded as a vector rect underneath a complex transparent background image", async () => {
  const dom = new JSDOM(`<html><body style="margin:0">
    <div id="bg" style="width:100px;height:50px;background-color:#000000;background-image:url(data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7)"></div>
  </body></html>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  const rect = box(0, 0, 100, 50);
  Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => 200 });
  Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => 200 });
  Object.defineProperty(document.body, "scrollHeight", { configurable: true, get: () => 100 });
  Object.defineProperty(view, "innerWidth", { configurable: true, get: () => 200 });
  Object.defineProperty(view, "innerHeight", { configurable: true, get: () => 100 });
  document.body.getBoundingClientRect = () => box(0, 0, 200, 100);
  const bg = document.getElementById("bg");
  bg.getBoundingClientRect = () => box(10, 10, 100, 50);
  document.createRange = () => ({ selectNodeContents() {}, setStart() {}, setEnd() {}, getClientRects() { return []; }, getBoundingClientRect() { return box(0, 0, 0, 0); } });
  const result = await captureStructuredDocument(document, {});
  const els = result.contract.pages.flatMap(p => p.blocks.flatMap(b => b.elements || []));
  const rectEl = els.find(e => e.type === "rect" && e.fill === "#000000" && e.x === 10 && e.y === 10 && e.width === 100 && e.height === 50);
  assert.ok(rectEl, "black base fill must be emitted independently of the rasterized transparent background");
  dom.window.close();
});

test("Font Awesome: empty AcroForm input keeps its placeholder in the static text layer", async () => {
  const dom = new JSDOM(`<html><body style="margin:0;font-size:14px">
    <input id="q" placeholder="Search 65,928 icons..." style="width:300px;height:40px;font-size:14px;padding:10px;border:1px solid #ccc;color:#000">
  </body></html>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  const rect = box(0, 0, 20, 30);
  Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => 390 });
  Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => 390 });
  Object.defineProperty(document.body, "scrollHeight", { configurable: true, get: () => 100 });
  Object.defineProperty(view, "innerWidth", { configurable: true, get: () => 390 });
  Object.defineProperty(view, "innerHeight", { configurable: true, get: () => 100 });
  document.body.getBoundingClientRect = () => box(0, 0, 390, 100);
  const input = document.getElementById("q");
  input.getBoundingClientRect = () => box(20, 10, 300, 40);
  document.createRange = () => ({ selectNodeContents() {}, setStart() {}, setEnd() {}, getClientRects() { return []; }, getBoundingClientRect() { return rect; } });
  const result = await captureStructuredDocument(document, {});
  const els = result.contract.pages.flatMap(p => p.blocks.flatMap(b => b.elements || []));
  const forms = result.contract.pages.flatMap(p => p.blocks.flatMap(b => b.formFields || []));
  assert.equal(forms.length, 1, "empty input still exports an AcroForm text field");
  assert.equal(forms[0].value, "");
  assert.ok(els.some(e => e.type === "text" && e.text.includes("Search 65,928 icons...")), "placeholder must not be removed as if it duplicated the empty field value");
  dom.window.close();
});

test("Font Awesome: href with internal space is accepted and percent-encoded, control characters remain rejected", () => {
  const dom = new JSDOM(`<body>
    <a id="maps" href="https://www.google.com/maps/place/Bentonville, AR">Bentonville</a>
    <a id="ctrl" href="https://example.test/a\x1fb">bad</a>
  </body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  for (const anchor of document.querySelectorAll("a")) {
    anchor.getBoundingClientRect = () => box(10, 10, 100, 20);
  }
  const result = collectStructuredLinks(document, view, 390, 200);
  assert.equal(result.links.length, 1);
  assert.equal(result.links[0].action.type, "uri");
  assert.equal(result.links[0].action.uri, "https://www.google.com/maps/place/Bentonville,%20AR");
  assert.equal(result.skipped, 1);
  assert.equal(result.skippedItems[0].reason, "empty or control-character href");
  dom.window.close();
});
