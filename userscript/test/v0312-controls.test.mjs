// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import structured from "./.build/structured.cjs";

const { captureStructuredDocument } = structured;

test("v0.3.12: placeholder opacity is applied to the captured text color", async () => {
  const cases = [
    { color: "rgb(0, 0, 0)", opacity: "0.5", expected: "#80000000" },
    { color: "rgba(200, 100, 50, 0.5)", opacity: "0.5", expected: "#40C86432" },
  ];
  for (const item of cases) {
    const dom = new JSDOM(`<html><body style="margin:0;font-size:14px">
      <input id="q" disabled placeholder="Search here" style="width:200px;height:30px;font-size:14px;color:#000">
    </body></html>`, { url: "https://example.test/", pretendToBeVisual: true });
    const { document, window: view } = dom.window;
    const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });
    Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => 390 });
    Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => 390 });
    Object.defineProperty(document.body, "scrollHeight", { configurable: true, get: () => 200 });
    Object.defineProperty(view, "innerWidth", { configurable: true, get: () => 390 });
    Object.defineProperty(view, "innerHeight", { configurable: true, get: () => 200 });
    document.body.getBoundingClientRect = () => rect(0, 0, 390, 200);
    document.getElementById("q").getBoundingClientRect = () => rect(10, 10, 200, 30);
    document.createRange = () => ({ selectNodeContents() {}, setStart() {}, setEnd() {}, getClientRects() { return []; }, getBoundingClientRect() { return rect(0, 0, 0, 0); } });
    const original = view.getComputedStyle.bind(view);
    view.getComputedStyle = (node, pseudo) => {
      const base = original(node, pseudo);
      if (node === document.getElementById("q") && pseudo === "::placeholder") {
        return new Proxy(base, {
          get(target, prop) {
            if (prop === "color") return item.color;
            if (prop === "opacity") return item.opacity;
            if (prop === "fontSize") return "14px";
            const value = target[prop];
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
      }
      return base;
    };
    const result = await captureStructuredDocument(document, {});
    const texts = result.contract.pages.flatMap(p => p.blocks.flatMap(b => b.elements || [])).filter(e => e.type === "text");
    assert.equal(texts.length, 1, "disabled control has no AcroForm field so static text layer retains placeholder (#147)");
    assert.equal(texts[0].color, item.expected);
    dom.window.close();
  }
});

test("v0.3.12: input values, placeholders, textarea lines and select option are captured as text", async () => {
  const dom = new JSDOM(`<html><body style="margin:0;font-size:14px">
    <input id="search" disabled placeholder="搜索任何旅游相关" style="width:210px;height:14px;font-size:14px;padding:0;border:0;color:#666;text-indent:15px">
    <input id="dest" disabled value="上海" style="width:227px;height:57px;font-size:16px;font-weight:700;padding:28px 14px 0;border:0;color:#333">
    <input id="kw" disabled placeholder="机场/火车站/酒店名称..." style="width:155px;height:57px;font-size:14px;padding:26px 14px 0;border:0;color:#333">
    <textarea id="ta" disabled style="width:200px;height:60px;font-size:14px;padding:4px;border:0">第一行
第二行</textarea>
    <select id="sel" disabled style="width:100px;height:28px;font-size:14px"><option selected>北京</option></select>
    <input id="pw" type="password" value="PASSWORD_SECRET">
    <input id="hid" type="hidden" value="HIDDEN_VALUE">
  </body></html>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });
  Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => 668 });
  Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => 668 });
  Object.defineProperty(document.body, "scrollHeight", { configurable: true, get: () => 500 });
  Object.defineProperty(view, "innerWidth", { configurable: true, get: () => 668 });
  Object.defineProperty(view, "innerHeight", { configurable: true, get: () => 768 });
  document.body.getBoundingClientRect = () => rect(0, 0, 668, 500);
  const boxes = {
    search: [256, 22, 210, 14], dest: [91, 120, 227, 57], kw: [318, 189, 155, 57],
    ta: [10, 300, 200, 60], sel: [10, 380, 100, 28], pw: [10, 420, 150, 30], hid: [0, 0, 0, 0],
  };
  for (const [id, [x, y, w, h]] of Object.entries(boxes)) {
    document.getElementById(id).getBoundingClientRect = () => rect(x, y, w, h);
  }
  document.createRange = () => {
    let node = null;
    return {
      selectNodeContents(n) { node = n; }, setStart() {}, setEnd() {},
      getClientRects() { return node && node.parentElement ? [node.parentElement.getBoundingClientRect()] : []; },
      getBoundingClientRect() { return node && node.parentElement ? node.parentElement.getBoundingClientRect() : rect(0, 0, 0, 0); },
    };
  };
  const result = await captureStructuredDocument(document, {});
  const elements = result.contract.pages.flatMap(p => p.blocks.flatMap(b => b.elements || []));
  const texts = elements.filter(e => e.type === "text");
  const has = (needle) => texts.find(e => e.text.includes(needle));
  assert.ok(has("搜索任何旅游相关"), "placeholder of empty input is captured");
  assert.ok(has("机场/火车站/酒店名称"), "placeholder under custom label is captured");
  assert.equal(has("上海")?.color, "#333333", "input value uses control color and is captured");
  assert.ok(has("第一行") && has("第二行"), "textarea lines are captured");
  assert.equal(has("第一行").y, 304, "textarea text starts below top padding");
  assert.ok(has("北京"), "selected select option is captured");
  assert.ok(!texts.some(e => e.text.includes("PASSWORD_SECRET")), "password input is never printed");
  assert.ok(!texts.some(e => e.text.includes("HIDDEN_VALUE")), "hidden input is never printed");
  // Placeholder/value text is bounded horizontally by the control content box.
  const search = has("搜索任何旅游相关");
  assert.equal(search.x, 271, "header search placeholder honors CSS text-indent 15px");
  assert.ok(search.x + search.width <= 466, "input text stays inside the control");
  assert.equal(result.contract.pages.flatMap(p => p.blocks.flatMap(b => b.formFields || [])).length, 0, "disabled controls emit static text only (mutual exclusion #147)");
});
