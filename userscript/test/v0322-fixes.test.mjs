// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import structured from "./.build/structured.cjs";

const { captureStructuredDocument, visibleTextParent, detectAriaHiddenContentTrap } = structured;
const pixel = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNgYGBgAAAABQABeqhXUAAAAAABJRU5ErkJggg==";

const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });

function setViewport(dom, width, height) {
  const { window: view, document } = dom.window;
  Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, get: () => width });
  Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => width });
  Object.defineProperty(document.documentElement, "scrollHeight", { configurable: true, get: () => height });
  Object.defineProperty(document.body, "clientWidth", { configurable: true, get: () => width });
  Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => width });
  Object.defineProperty(document.body, "scrollHeight", { configurable: true, get: () => height });
  Object.defineProperty(view, "innerWidth", { configurable: true, get: () => width });
  Object.defineProperty(view, "innerHeight", { configurable: true, get: () => height });
  document.body.getBoundingClientRect = () => rect(0, 0, width, height);
}

function installGenericRangeMock(document) {
  document.createRange = () => {
    let node = null, s = 0, e = 0;
    return {
      selectNodeContents(n) { node = n; s = 0; e = (n.textContent || "").length; },
      setStart(n, x) { node = n; s = x; },
      setEnd(n, x) { node = n; e = x; },
      getClientRects() {
        if (!node || e <= s) return [];
        const r = node.parentElement ? node.parentElement.getBoundingClientRect() : rect(0, 0, 0, 0);
        return r.width > 0 && r.height > 0 ? [r] : [];
      },
      getBoundingClientRect() {
        if (!node || s >= e) return rect(0, 0, 0, 0);
        const r = node.parentElement ? node.parentElement.getBoundingClientRect() : rect(0, 0, 0, 0);
        const len = Math.max(1, (node.textContent || "").length);
        const w = r.width * (e - s) / len;
        return rect(r.left + r.width * s / len, r.top, Math.max(2, w), r.height);
      },
    };
  };
}

function flatElements(result) {
  return result.contract.pages.flatMap(p => p.blocks.flatMap(b => b.elements || []));
}

test("v0.3.22 A1: body-level aria-hidden covering all visible text is detected as a trap", () => {
  const dom = new JSDOM(`<body aria-hidden="true" style="font-size:16px">
    <h1 style="display:block">让你的收件箱井然有序</h1>
    <p style="display:block">一站式管理多个帐户的电子邮件、日历和联系人，尽在掌控之中。</p>
  </body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  setViewport(dom, 390, 800);
  const trap = detectAriaHiddenContentTrap(document, view);
  assert.equal(trap.active, true);
  assert.equal(trap.root, "BODY");
  assert.equal(trap.hiddenChars, trap.totalChars);
  dom.window.close();
});

test("v0.3.22 A2: ordinary aria-hidden decorative labels are not a trap and stay excluded", () => {
  const dom = new JSDOM(`<body style="font-size:16px">
    <p style="display:block">可见正文比装饰文字长得多，应当保持原有的可见性判断不变。</p>
    <span id="deco" aria-hidden="true">装饰</span>
  </body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  setViewport(dom, 390, 800);
  const trap = detectAriaHiddenContentTrap(document, view);
  assert.equal(trap.active, false);
  assert.equal(visibleTextParent(document.getElementById("deco"), view), false);
  dom.window.close();
});

test("v0.3.22 A3: body aria-hidden does not wipe text, links or warnings from the structured contract", async () => {
  const dom = new JSDOM(`<body aria-hidden="true" style="margin:0;font-size:16px">
    <h1 id="title" style="display:block;font-size:24px">让你的收件箱井然有序</h1>
    <p id="copy" style="display:block;font-size:16px">一站式管理多个帐户的电子邮件、日历和联系人，尽在掌控之中。</p>
    <a id="cta" href="https://example.test/signin" style="display:block;font-size:16px">登录</a>
  </body>`, { url: "https://example.test/outlook", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  setViewport(dom, 390, 800);
  document.getElementById("title").getBoundingClientRect = () => rect(16, 20, 300, 32);
  document.getElementById("copy").getBoundingClientRect = () => rect(16, 70, 320, 48);
  document.getElementById("cta").getBoundingClientRect = () => rect(16, 140, 200, 24);
  installGenericRangeMock(document);

  const result = await captureStructuredDocument(document, {});
  const texts = flatElements(result).filter(e => e.type === "text").map(e => e.text);
  assert.ok(texts.some(t => t.includes("让你的收件箱井然有序")), `title text must survive: ${JSON.stringify(texts)}`);
  assert.ok(texts.some(t => t.includes("一站式管理多个帐户")), `body text must survive: ${JSON.stringify(texts)}`);
  assert.ok(texts.some(t => t.includes("登录")), `link text must survive: ${JSON.stringify(texts)}`);
  const links = result.contract.pages.flatMap(p => p.blocks.flatMap(b => b.links || []));
  assert.equal(links.length, 1, JSON.stringify(links));
  assert.ok(result.warnings.some(w => w.includes("aria-hidden")), JSON.stringify(result.warnings));
  dom.window.close();
});

test("v0.3.22 A4: a partial aria-hidden decorative layer is still excluded (no over-correction)", async () => {
  const dom = new JSDOM(`<body style="margin:0;font-size:16px">
    <div id="layer" aria-hidden="true" style="position:absolute;left:0;top:0;width:390px;height:600px">
      <img id="poster" src="${pixel}" style="position:absolute;left:0;top:0;width:390px;height:600px" alt="">
      <span id="secret" style="display:block;font-size:16px">ARIA_HIDDEN_LAYER_TEXT</span>
    </div>
    <p id="copy" style="position:relative;margin:10px 0 0 0;width:360px;font-size:16px">HERO_HEADLINE_VISIBLE_LONG_COPY_TEXT</p>
  </body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document } = dom.window;
  setViewport(dom, 390, 800);
  document.getElementById("layer").getBoundingClientRect = () => rect(0, 0, 390, 600);
  document.getElementById("poster").getBoundingClientRect = () => rect(0, 0, 390, 600);
  Object.defineProperty(document.getElementById("poster"), "naturalWidth", { configurable: true, get: () => 390 });
  document.getElementById("secret").getBoundingClientRect = () => rect(0, 10, 200, 20);
  document.getElementById("copy").getBoundingClientRect = () => rect(10, 20, 360, 24);
  installGenericRangeMock(document);

  const result = await captureStructuredDocument(document, {});
  const texts = flatElements(result).filter(e => e.type === "text").map(e => e.text);
  assert.ok(texts.some(t => t.includes("HERO_HEADLINE_VISIBLE_LONG_COPY_TEXT")));
  assert.ok(!texts.some(t => t.includes("ARIA_HIDDEN_LAYER_TEXT")), "partial aria-hidden layer text stays excluded");
  assert.ok(!result.warnings.some(w => w.includes("aria-hidden")), "no trap warning for ordinary decorative layer");
  dom.window.close();
});