// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import visual from "./.build/visual.cjs";
import structured from "./.build/structured.cjs";

const { expandScrollContainers } = visual;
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
const setViewport = (dom, width, height) => {
  const { document, window: view } = dom.window;
  for (const [node, key, val] of [
    [document.documentElement, "scrollWidth", width], [document.body, "scrollWidth", width],
    [document.body, "scrollHeight", height], [view, "innerWidth", width], [view, "innerHeight", height],
  ]) Object.defineProperty(node, key, { configurable: true, get: () => val });
};
const elements = result => result.contract.pages[0].blocks[0].elements;

test("v0.3.32 P1: a fixed-height inner scroll widget is not expanded as a page shell", () => {
  const dom = new JSDOM(`<body style="margin:0"><div id="feed"></div></body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  setViewport(dom, 669, 800);
  const feed = document.getElementById("feed");
  feed.getBoundingClientRect = () => rect(0, 1300, 669, 256);
  Object.defineProperty(feed, "clientHeight", { configurable: true, get: () => 256 });
  Object.defineProperty(feed, "scrollHeight", { configurable: true, get: () => 693 });
  const original = view.getComputedStyle.bind(view);
  view.getComputedStyle = (node, pseudo) => {
    const base = original(node);
    if (node === feed && !pseudo) {
      return proxyStyle(base, { display: "block", visibility: "visible", opacity: "1", overflowY: "auto", overflowX: "visible", position: "static" });
    }
    return base;
  };
  const expansion = expandScrollContainers(document);
  assert.equal(expansion.count, 0, "lichess lobby feed (256px in an 800px viewport) must keep its native clip");
  expansion.restore();
  dom.window.close();
});

test("v0.3.32 P2: text below an overflow-clipped container's fold is not extracted", async () => {
  const dom = new JSDOM(`<body style="margin:0;background:#fff"><div id="vis" style="font-size:16px;color:#000">可见文字</div><div id="feed" style="height:100px;overflow-y:auto"><div id="hidden" style="font-size:16px;color:#000">隐藏文字</div></div></body>`, {
    url: "https://example.test/", pretendToBeVisual: true,
  });
  const { document, window: view } = dom.window;
  setViewport(dom, 400, 800);
  document.body.getBoundingClientRect = () => rect(0, 0, 400, 800);
  document.getElementById("vis").getBoundingClientRect = () => rect(0, 10, 200, 20);
  const feed = document.getElementById("feed");
  feed.getBoundingClientRect = () => rect(0, 0, 400, 100);
  Object.defineProperty(feed, "clientHeight", { configurable: true, get: () => 100 });
  Object.defineProperty(feed, "clientWidth", { configurable: true, get: () => 400 });
  document.getElementById("hidden").getBoundingClientRect = () => rect(0, 200, 200, 20);
  document.createRange = () => {
    let node = null;
    const boxFor = () => node?.parentElement?.id === "hidden" ? rect(10, 202, 80, 18) : rect(10, 12, 80, 18);
    return {
      selectNodeContents(n) { node = n; }, setStart(n) { node = n; }, setEnd() {},
      getClientRects() { return [boxFor()]; }, getBoundingClientRect() { return boxFor(); },
    };
  };
  const result = await captureStructuredDocument(document, {});
  const texts = result.contract.pages.flatMap(p => p.blocks.flatMap(b => b.elements)).filter(e => e.type === "text").map(e => e.text);
  assert.ok(texts.some(t => t.includes("可见文字")), `visible line kept: ${JSON.stringify(texts)}`);
  assert.equal(texts.some(t => t.includes("隐藏文字")), false, `clipped line dropped: ${JSON.stringify(texts)}`);
  dom.window.close();
});

test("v0.3.32 P3: flex ::before icon accounts for its bare text-node sibling and relative offset", async () => {
  const dom = new JSDOM(`<body style="margin:0"><header style="height:60px"><a id="donate" style="display:flex;padding:0 14px 0 17px;height:48px">赞助</a></header></body>`, {
    url: "https://example.test/", pretendToBeVisual: true,
  });
  const { document, window: view } = dom.window;
  setViewport(dom, 669, 800);
  document.body.getBoundingClientRect = () => rect(0, 0, 669, 800);
  document.querySelector("header").getBoundingClientRect = () => rect(0, 0, 669, 60);
  const donate = document.getElementById("donate");
  donate.getBoundingClientRect = () => rect(135, 6, 97, 48);
  document.createRange = () => {
    let node = null;
    const box = () => node?.nodeType === 3 ? rect(167, 21, 51, 18) : rect(0, 0, 0, 0);
    return {
      selectNodeContents(n) { node = n; }, setStart(n) { node = n; }, setEnd() {},
      getClientRects() { return [box()]; }, getBoundingClientRect() { return box(); },
    };
  };
  document.fonts = { check: () => true };
  view.HTMLCanvasElement.prototype.getContext = function () {
    return { scale() {}, clearRect() {}, fillText() {}, measureText(t) { return { width: t.length * 5 }; } };
  };
  view.HTMLCanvasElement.prototype.toDataURL = () => pixel;
  const original = view.getComputedStyle.bind(view);
  view.getComputedStyle = (node, pseudo) => {
    const base = original(node);
    if (node === donate && pseudo === "::before") {
      return proxyStyle(base, {
        content: '"' + String.fromCodePoint(0xe06c) + '"', fontFamily: "lichess", fontSize: "15.38px", fontWeight: "400", fontStyle: "normal",
        color: "rgb(0, 0, 0)", display: "block", visibility: "visible", opacity: "1", position: "relative",
        width: "15px", height: "16px", left: "-5px", right: "5px", top: "-1px", bottom: "auto",
        marginLeft: "0px", marginRight: "0px", marginTop: "0px", marginBottom: "0px",
      });
    }
    return base;
  };
  const result = await captureStructuredDocument(document, {});
  const icon = elements(result).find(e => e.type === "image" && String(e.ref).startsWith("img://pseudo-icon-"));
  assert.ok(icon, `icon rendered: ${JSON.stringify(result.warnings)}`);
  assert.equal(icon.x, 147, "icon sits left of the text run and applies position:relative right:5px (167 - 15 - 5)");
  assert.equal(icon.y, 21, "icon is centred on the text line and applies top:-1px");
  dom.window.close();
});
