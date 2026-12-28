// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import structured from "./.build/structured.cjs";

const { captureStructuredDocument, findDuplicateFixedOverlays } = structured;
const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });
const setViewport = (dom, width, height) => {
  const { document, window: view } = dom.window;
  for (const [node, key, val] of [
    [document.documentElement, "scrollWidth", width], [document.body, "scrollWidth", width],
    [document.body, "scrollHeight", height], [view, "innerWidth", width], [view, "innerHeight", height],
  ]) Object.defineProperty(node, key, { configurable: true, get: () => val });
};
const allText = result => result.contract.pages.flatMap(p => p.blocks.flatMap(b => b.elements || [])).filter(e => e.type === "text").map(e => e.text);

test("v0.3.34 P1: visible aria-hidden ticker slide text is kept while clipped sibling stays out", async () => {
  const dom = new JSDOM(`<body style="margin:0;background:#fff">
    <div id="clip" style="height:27px;overflow:hidden;position:relative">
      <span id="weather" aria-hidden="true" style="display:block;position:relative;font-size:16px;color:#000">2026.12.28 成都 多云 3~11°</span>
      <span id="notice" aria-hidden="true" style="display:block;position:relative;font-size:16px;color:#000">隐藏的公告文本</span>
    </div>
  </body>`, { url: "https://m.sohu.com/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  setViewport(dom, 752, 979);
  document.body.getBoundingClientRect = () => rect(0, 0, 752, 979);
  document.getElementById("clip").getBoundingClientRect = () => rect(0, 44, 654, 27);
  document.getElementById("weather").getBoundingClientRect = () => rect(0, 44, 654, 27);
  document.getElementById("notice").getBoundingClientRect = () => rect(0, 71, 654, 27);
  document.createRange = () => {
    let node = null;
    const boxFor = () => node?.parentElement?.id === "weather" ? rect(13, 48, 220, 20)
      : node?.parentElement?.id === "notice" ? rect(13, 75, 160, 20) : rect(0, 0, 0, 0);
    return {
      selectNodeContents(n) { node = n; }, setStart(n) { node = n; }, setEnd() {},
      getClientRects() { return [boxFor()]; }, getBoundingClientRect() { return boxFor(); },
    };
  };
  const result = await captureStructuredDocument(document, {});
  const texts = allText(result);
  assert.ok(texts.some(t => t.includes("2026.12.28 成都 多云 3~11°")), `visible weather slide kept: ${JSON.stringify(texts)}`);
  assert.equal(texts.some(t => t.includes("隐藏的公告文本")), false, `clipped slide stays out: ${JSON.stringify(texts)}`);
  dom.window.close();
});

test("v0.3.34 P2: fixed sticky clone duplicating an in-flow heading is omitted, real heading stays", async () => {
  const dom = new JSDOM(`<body style="margin:0;background:#fff;font-size:16px">
    <div id="suspend" style="position:fixed;left:0;top:-1px;width:654px;height:48px;background:#fff">
      <header id="clone" style="font-size:16px">为你推荐 明日头条</header>
    </div>
    <main>
      <header id="real" style="height:37px"><div id="a" style="display:block;font-size:16px">为你推荐</div><div id="b" style="display:block;font-size:16px">明日头条</div></header>
      <p id="body" style="font-size:16px">正文内容</p>
    </main>
  </body>`, { url: "https://m.sohu.com/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  setViewport(dom, 752, 979);
  document.body.getBoundingClientRect = () => rect(0, 0, 752, 979);
  const suspend = document.getElementById("suspend");
  suspend.getBoundingClientRect = () => rect(0, -1, 654, 48);
  document.getElementById("clone").getBoundingClientRect = () => rect(0, 0, 654, 48);
  document.getElementById("real").getBoundingClientRect = () => rect(0, 44, 654, 37);
  document.getElementById("a").getBoundingClientRect = () => rect(48, 50, 64, 20);
  document.getElementById("b").getBoundingClientRect = () => rect(527, 50, 80, 20);
  document.getElementById("body").getBoundingClientRect = () => rect(16, 100, 300, 24);
  document.createRange = () => {
    let node = null;
    const boxFor = () => {
      const id = node?.parentElement?.id;
      if (id === "a") return rect(48, 50, 64, 20);
      if (id === "b") return rect(527, 50, 80, 20);
      if (id === "clone") return rect(0, 0, 300, 20);
      if (id === "body") return rect(16, 100, 100, 20);
      return rect(0, 0, 0, 0);
    };
    return {
      selectNodeContents(n) { node = n; }, setStart(n) { node = n; }, setEnd() {},
      getClientRects() { return [boxFor()]; }, getBoundingClientRect() { return boxFor(); },
    };
  };
  assert.deepEqual(findDuplicateFixedOverlays(document, view).map(el => el.id), ["suspend"]);
  const result = await captureStructuredDocument(document, {});
  const texts = allText(result);
  assert.equal(texts.filter(t => t === "为你推荐").length, 1, `duplicate fixed heading removed: ${JSON.stringify(texts)}`);
  assert.ok(texts.includes("明日头条"));
  const headingY = result.contract.pages[0].blocks.flatMap(b => b.elements || []).find(e => e.type === "text" && e.text === "为你推荐")?.y;
  assert.ok(headingY >= 44, `remaining heading comes from in-flow position, got y=${headingY}`);
  assert.ok(result.warnings.some(w => w.includes("吸顶悬浮导航")));
  dom.window.close();
});
