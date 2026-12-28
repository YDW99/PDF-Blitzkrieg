// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import structured from "./.build/structured.cjs";

const { captureStructuredDocument } = structured;

// v0.3.18: CSS paint order is a stacking-context tree, not a flat [layer, z, index] tuple.
// Microsoft's Outlook page paints a full-section absolutely positioned background image
// (`section-master__image`, z-index:auto) that sits in the DOM *before* the cards which are
// inside relatively positioned columns. Flattening every positioned ancestor into "layer 1"
// ranked the background above those cards, so it was emitted last and covered the whole page.
test("v0.3.18: absolute section background (z-index auto) paints before later positioned cards", async () => {
  const dom = new JSDOM(`<html><body style="margin:0;font-size:16px">
    <section id="sec" style="position:relative;width:400px;height:600px">
      <div id="bg" style="position:absolute;left:0;top:0;width:400px;height:600px">
        <img id="bgimg" src="https://example.test/bg.png" style="display:block;width:400px;height:600px">
      </div>
      <div id="content" style="width:400px">
        <div id="card" style="position:relative;margin-top:100px;width:300px;height:120px;background:#ffffff">
          <p id="label" style="position:relative;margin:0;font-size:16px;color:#111111">背景之上的卡片文字</p>
        </div>
      </div>
    </section>
  </body></html>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });
  Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => 400 });
  Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => 400 });
  Object.defineProperty(document.body, "scrollHeight", { configurable: true, get: () => 600 });
  Object.defineProperty(view, "innerWidth", { configurable: true, get: () => 400 });
  Object.defineProperty(view, "innerHeight", { configurable: true, get: () => 600 });
  document.body.getBoundingClientRect = () => rect(0, 0, 400, 600);
  document.getElementById("sec").getBoundingClientRect = () => rect(0, 0, 400, 600);
  document.getElementById("bg").getBoundingClientRect = () => rect(0, 0, 400, 600);
  document.getElementById("bgimg").getBoundingClientRect = () => rect(0, 0, 400, 600);
  document.getElementById("content").getBoundingClientRect = () => rect(0, 0, 400, 600);
  document.getElementById("card").getBoundingClientRect = () => rect(20, 100, 300, 120);
  document.getElementById("label").getBoundingClientRect = () => rect(20, 120, 280, 24);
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
  const imageIndex = elements.findIndex(e => e.type === "image" && e.ref === "img://structured-0");
  const textIndex = elements.findIndex(e => e.type === "text" && e.text.includes("背景之上的卡片文字"));
  assert.ok(imageIndex >= 0, "background image is kept");
  assert.ok(textIndex >= 0, "card text is kept");
  assert.ok(imageIndex < textIndex, "absolute background image paints before the relatively positioned card text it sits behind");
});

test("v0.3.18: explicitly positive z-index still paints above later in-flow content", async () => {
  const dom = new JSDOM(`<html><body style="margin:0;font-size:16px">
    <div id="wrap" style="position:relative;width:400px;height:200px">
      <p id="early" style="margin:0;font-size:16px;color:#111111">正文在前</p>
      <div id="badge" style="position:absolute;top:0;left:0;width:200px;height:80px;z-index:5;background:#000000"><span id="badgeLabel" style="display:block;font-size:16px;color:#ffffff">置顶徽标</span></div>
    </div>
  </body></html>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });
  Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => 400 });
  Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => 400 });
  Object.defineProperty(document.body, "scrollHeight", { configurable: true, get: () => 200 });
  Object.defineProperty(view, "innerWidth", { configurable: true, get: () => 400 });
  Object.defineProperty(view, "innerHeight", { configurable: true, get: () => 200 });
  document.body.getBoundingClientRect = () => rect(0, 0, 400, 200);
  document.getElementById("wrap").getBoundingClientRect = () => rect(0, 0, 400, 200);
  document.getElementById("early").getBoundingClientRect = () => rect(10, 40, 120, 24);
  document.getElementById("badge").getBoundingClientRect = () => rect(0, 0, 200, 80);
  document.getElementById("badgeLabel").getBoundingClientRect = () => rect(10, 10, 120, 24);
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
  const textIndex = elements.findIndex(e => e.type === "text" && e.text.includes("正文在前"));
  const badgeTextIndex = elements.findIndex(e => e.type === "text" && e.text.includes("置顶徽标"));
  const badgeRectIndex = elements.findIndex(e => e.type === "rect" && e.fill === "#000000" && e.width === 200);
  assert.ok(textIndex >= 0 && badgeTextIndex >= 0 && badgeRectIndex >= 0);
  assert.ok(badgeRectIndex > textIndex, "positive z-index badge background keeps painting above the earlier in-flow text");
  assert.ok(badgeTextIndex > badgeRectIndex, "badge text stays above its own background");
});