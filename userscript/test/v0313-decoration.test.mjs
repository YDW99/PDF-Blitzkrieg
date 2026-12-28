// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import structured from "./.build/structured.cjs";

const { captureStructuredDocument } = structured;

test("v0.3.13: hex box-shadow colors are parsed instead of silently skipped", async () => {
  const dom = new JSDOM(`<html><body style="margin:0;font-size:16px">
    <div id="card" style="width:168px;height:245px;border-radius:8px;background:#fff">
      <p id="title" style="font-size:16px">酒店卡片</p>
    </div>
  </body></html>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });
  Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => 668 });
  Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => 668 });
  Object.defineProperty(document.body, "scrollHeight", { configurable: true, get: () => 500 });
  Object.defineProperty(view, "innerWidth", { configurable: true, get: () => 668 });
  Object.defineProperty(view, "innerHeight", { configurable: true, get: () => 768 });
  document.body.getBoundingClientRect = () => rect(0, 0, 668, 500);
  document.getElementById("card").getBoundingClientRect = () => rect(100, 100, 168, 245);
  document.getElementById("title").getBoundingClientRect = () => rect(100, 600, 160, 20);
  document.createRange = () => {
    let node = null;
    return {
      selectNodeContents(n) { node = n; }, setStart() {}, setEnd() {},
      getClientRects() { return node && node.parentElement ? [node.parentElement.getBoundingClientRect()] : []; },
      getBoundingClientRect() { return node && node.parentElement ? node.parentElement.getBoundingClientRect() : rect(0, 0, 0, 0); },
    };
  };
  const original = view.getComputedStyle.bind(view);
  view.getComputedStyle = (node, pseudo) => {
    const base = original(node, pseudo);
    if (node === document.getElementById("card") && !pseudo) {
      return new Proxy(base, {
        get(target, prop) {
          if (prop === "boxShadow") return "#00000033 0px 4px 16px 1px";
          if (prop === "borderTopLeftRadius") return "8px";
          if (prop === "backgroundColor") return "rgb(255, 255, 255)";
          const value = target[prop];
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    }
    return base;
  };
  const result = await captureStructuredDocument(document, {});
  const elements = result.contract.pages.flatMap(p => p.blocks.flatMap(b => b.elements || []));
  const rings = elements.filter(e => e.type === "rect" && e.stroke && !e.fill);
  assert.ok(rings.length >= 4, "hex-colored blurred shadow becomes stroked bands");
  assert.ok(rings.every(r => /^#[0-9A-F]{8}$/.test(r.stroke)), "shadow bands carry alpha");
});

test("v0.3.13: CSS box-shadow is approximated by translucent stroked rings behind the card", async () => {
  const dom = new JSDOM(`<html><body style="margin:0;font-size:16px">
    <div id="card" style="width:168px;height:245px;border-radius:8px;background:#fff;box-shadow:rgba(0, 0, 0, 0.06) 0px 4px 16px 1px">
      <p id="title" style="font-size:16px">上海徐家汇禧玥酒店</p>
    </div>
  </body></html>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });
  Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => 668 });
  Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => 668 });
  Object.defineProperty(document.body, "scrollHeight", { configurable: true, get: () => 500 });
  Object.defineProperty(view, "innerWidth", { configurable: true, get: () => 668 });
  Object.defineProperty(view, "innerHeight", { configurable: true, get: () => 768 });
  document.body.getBoundingClientRect = () => rect(0, 0, 668, 500);
  document.getElementById("card").getBoundingClientRect = () => rect(100, 100, 168, 245);
  document.getElementById("title").getBoundingClientRect = () => rect(100, 600, 160, 20);
  document.createRange = () => {
    let node = null;
    return {
      selectNodeContents(n) { node = n; }, setStart() {}, setEnd() {},
      getClientRects() { return node && node.parentElement ? [node.parentElement.getBoundingClientRect()] : []; },
      getBoundingClientRect() { return node && node.parentElement ? node.parentElement.getBoundingClientRect() : rect(0, 0, 0, 0); },
    };
  };
  // Convert the inline box-shadow into the computed-style shape the extractor reads.
  const original = view.getComputedStyle.bind(view);
  view.getComputedStyle = (node, pseudo) => {
    const base = original(node, pseudo);
    if (node === document.getElementById("card") && !pseudo) {
      return new Proxy(base, {
        get(target, prop) {
          if (prop === "boxShadow") return "rgba(0, 0, 0, 0.06) 0px 4px 16px 1px";
          if (prop === "borderTopLeftRadius") return "8px";
          if (prop === "backgroundColor") return "rgb(255, 255, 255)";
          const value = target[prop];
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    }
    return base;
  };
  const result = await captureStructuredDocument(document, {});
  const elements = result.contract.pages.flatMap(p => p.blocks.flatMap(b => b.elements || []));
  const rings = elements.filter(e => e.type === "rect" && e.stroke && !e.fill);
  assert.ok(rings.length >= 4, "blurred shadow becomes multiple stroked bands");
  assert.ok(rings.every(r => r.x <= 100 && r.y <= 104), "shadow rings sit outside/behind the card and follow the y offset");
  assert.ok(rings.some(r => r.x < 100 && r.width > 168), "outer bands expand beyond the card box");
  assert.ok(rings.every(r => /^#[0-9A-F]{8}$/.test(r.stroke)), "shadow bands carry alpha");
  assert.ok(Number.parseInt(rings[0].stroke.slice(1, 3), 16) > Number.parseInt(rings[rings.length - 1].stroke.slice(1, 3), 16), "shadow gets fainter away from the card");
  const cardFillIndex = elements.findIndex(e => e.type === "rect" && e.fill === "#FFFFFF" && e.width === 168);
  const firstRingIndex = elements.findIndex(e => e.type === "rect" && e.stroke && !e.fill);
  assert.ok(firstRingIndex >= 0 && cardFillIndex > firstRingIndex, "shadow paints behind the card fill");
});
