// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import structured from "./.build/structured.cjs";

const { captureStructuredDocument } = structured;

test("v0.3.30 P1: an element's own overflow:hidden does not clip its bottom border (lichess active tab underline)", async () => {
  const dom = new JSDOM(`<body style="margin:0;background:#161512"><div id="tabs"><button id="b" style="border:none;border-bottom:2px solid #d64f00;background:transparent;color:#d64f00;font-size:16px;padding:12px 20px;overflow:hidden">快速匹配</button></div></body>`, {
    url: "https://example.test/", pretendToBeVisual: true,
  });
  const { document, window: w } = dom.window;
  // JSDOM cannot compute pseudo-element styles; the capture tolerates that, but returning the
  // element style avoids noisy console errors.
  const originalComputed = w.getComputedStyle.bind(w);
  w.getComputedStyle = (element) => originalComputed(element);
  Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => 390 });
  Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => 390 });
  Object.defineProperty(document.body, "scrollHeight", { configurable: true, get: () => 200 });
  Object.defineProperty(w, "innerWidth", { configurable: true, get: () => 390 });
  const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });
  document.body.getBoundingClientRect = () => rect(0, 0, 390, 200);
  document.getElementById("tabs").getBoundingClientRect = () => rect(0, 0, 390, 50);
  const button = document.getElementById("b");
  button.getBoundingClientRect = () => rect(0, 0, 200, 48);
  // A real browser reports clientHeight as the padding box (48 - 2px bottom border).
  Object.defineProperty(button, "clientHeight", { configurable: true, get: () => 46 });
  Object.defineProperty(button, "clientWidth", { configurable: true, get: () => 200 });
  Object.defineProperty(button, "clientTop", { configurable: true, get: () => 0 });
  Object.defineProperty(button, "clientLeft", { configurable: true, get: () => 0 });
  document.createRange = () => ({
    selectNodeContents() {},
    getClientRects() { return [rect(20, 12, 80, 22)]; },
  });
  const result = await captureStructuredDocument(document);
  const elements = result.contract.pages[0].blocks[0].elements;
  const underline = elements.find(e => e.type === "rect" && e.fill === "#D64F00");
  assert.ok(underline, `bottom border must survive the element's own overflow clip: ${JSON.stringify(elements)}`);
  assert.equal(underline.x, 0);
  assert.equal(underline.y, 46);
  assert.equal(underline.width, 200);
  assert.equal(underline.height, 2);
  dom.window.close();
});
