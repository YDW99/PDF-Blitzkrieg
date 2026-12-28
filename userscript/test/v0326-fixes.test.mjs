// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import structured from "./.build/structured.cjs";

const { captureStructuredDocument, collectCardKeepSpans } = structured;
const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });

function setViewport(dom, width, height) {
  const { window: view, document } = dom.window;
  for (const [node, prop, value] of [
    [document.documentElement, "clientWidth", width], [document.documentElement, "scrollWidth", width], [document.documentElement, "scrollHeight", height],
    [document.body, "clientWidth", width], [document.body, "scrollWidth", width], [document.body, "scrollHeight", height],
    [view, "innerWidth", width], [view, "innerHeight", height],
  ]) Object.defineProperty(node, prop, { configurable: true, get: () => value });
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

test("v0.3.26 P1: solid-color pseudo bars (CSS hamburger) are recorded as vector rects", async () => {
  const dom = new JSDOM(`<html><body style="margin:0">
    <div id="box" style="width:10px;height:10px;background-color:#123456"></div>
    <header style="height:60px"><span id="bar" style="position:absolute;left:0;top:40px;width:34px;height:3px;background-color:#808080"></span></header>
  </body></html>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  setViewport(dom, 400, 800);
  document.getElementById("box").getBoundingClientRect = () => rect(200, 0, 10, 10);
  const bar = document.getElementById("bar");
  bar.getBoundingClientRect = () => rect(10, 40, 34, 3);
  installEmptyRange(document);
  installComputedStyle(view, (node, pseudo, base) => {
    if (node === bar && pseudo === "::before") {
      return proxyStyle(base, {
        content: '""', position: "absolute", display: "block", visibility: "visible", opacity: "1",
        width: "34px", height: "3px", left: "0px", top: "-9px", right: "auto", bottom: "auto",
        backgroundImage: "none", backgroundColor: "rgb(128, 128, 128)", borderTopLeftRadius: "2px",
      });
    }
    return null;
  });
  const result = await captureStructuredDocument(document, {});
  const rects = flatElements(result).filter(e => e.type === "rect" && e.fill === "#808080");
  const pseudoBar = rects.find(r => r.y === 31 && r.x === 10 && r.width === 34 && r.height === 3);
  assert.ok(pseudoBar, `pseudo hamburger bar recorded: ${JSON.stringify(rects)}`);
  assert.equal(pseudoBar.radius, 2);
  dom.window.close();
});

test("v0.3.26 P2: page footer is kept as one block across pagination", () => {
  const dom = new JSDOM(`<body style="margin:0">
    <main style="height:600px">正文</main>
    <footer id="foot" role="contentinfo"><a>关于 Lichess</a><a>源代码</a><a>Mastodon</a></footer>
  </body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  document.body.getBoundingClientRect = () => rect(0, 0, 400, 800);
  document.getElementById("foot").getBoundingClientRect = () => rect(0, 1000, 400, 140);
  const spans = collectCardKeepSpans(document, view, 400, 1400, 600, {});
  const footerSpan = spans.find(s => Math.abs(s.top - 1000) <= 1 && Math.abs(s.bottom - 1140) <= 1);
  assert.ok(footerSpan, `footer kept whole: ${JSON.stringify(spans)}`);
  dom.window.close();
});
