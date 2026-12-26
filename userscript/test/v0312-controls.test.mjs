import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import structured from "./.build/structured.cjs";

const { captureStructuredDocument } = structured;

test("v0.3.12: input values, placeholders, textarea lines and select option are captured as text", async () => {
  const dom = new JSDOM(`<html><body style="margin:0;font-size:14px">
    <input id="search" placeholder="搜索任何旅游相关" style="width:210px;height:14px;font-size:14px;padding:0;border:0;color:#666;text-indent:15px">
    <input id="dest" value="上海" style="width:227px;height:57px;font-size:16px;font-weight:700;padding:28px 14px 0;border:0;color:#333">
    <input id="kw" placeholder="机场/火车站/酒店名称..." style="width:155px;height:57px;font-size:14px;padding:26px 14px 0;border:0;color:#333">
    <textarea id="ta" style="width:200px;height:60px;font-size:14px;padding:4px;border:0">第一行
第二行</textarea>
    <select id="sel" style="width:100px;height:28px;font-size:14px"><option selected>北京</option></select>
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
});
