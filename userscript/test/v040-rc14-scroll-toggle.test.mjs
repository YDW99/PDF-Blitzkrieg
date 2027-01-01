// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
// rc.14 回归：把“是否彻底展开页面中的滚动容器”做成可开关选项（默认关闭=rc.13 续页；开启=rc.12 原地展开）。
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import visual from "./.build/visual.cjs";
import mainMod from "./.build/main.cjs";

const { expandScrollablePanelsForCapture } = visual;
const { Workflow, install, THOROUGH_SCROLL_CONTAINER_EXPANSION_KEY, thoroughScrollContainerExpansionEnabled } = mainMod;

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
        if (prop === "getPropertyValue") {
          return (name) => {
            const camel = String(name).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
            if (camel in extra) return extra[camel] == null ? "" : String(extra[camel]);
            return target.getPropertyValue(name);
          };
        }
        if (prop in extra) return extra[prop];
        const value = target[prop];
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  };
}
function installStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  const prevGet = globalThis.GM_getValue, prevSet = globalThis.GM_setValue;
  globalThis.GM_getValue = (k, d) => values.has(k) ? values.get(k) : d;
  globalThis.GM_setValue = (k, v) => { values.set(k, v); };
  return { values, restore: () => {
    if (prevGet) globalThis.GM_getValue = prevGet; else delete globalThis.GM_getValue;
    if (prevSet) globalThis.GM_setValue = prevSet; else delete globalThis.GM_setValue;
  } };
}

test("rc.14 toggle default is off and reads persisted GM storage", () => {
  const original = globalThis.GM_getValue;
  try {
    delete globalThis.GM_getValue;
    assert.equal(THOROUGH_SCROLL_CONTAINER_EXPANSION_KEY, "thoroughScrollContainerExpansion");
    assert.equal(thoroughScrollContainerExpansionEnabled(), false, "default keeps rc.13 continuation behavior");
    const storage = installStorage({ [THOROUGH_SCROLL_CONTAINER_EXPANSION_KEY]: true });
    try {
      assert.equal(thoroughScrollContainerExpansionEnabled(), true);
    } finally { storage.restore(); }
  } finally {
    if (original) globalThis.GM_getValue = original; else delete globalThis.GM_getValue;
  }
});

test("rc.14 menu toggle flips and persists the thorough expansion option", () => {
  const storage = installStorage({});
  const dom = new JSDOM("<!doctype html><html><body><button id='pdf-blitzkrieg-generate'>Existing</button></body></html>", { url: "https://example.test/" });
  const prevWin = globalThis.window, prevDoc = globalThis.document, prevMenu = globalThis.GM_registerMenuCommand, prevAlert = globalThis.alert;
  const menus = [];
  const alerts = [];
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.GM_registerMenuCommand = (label, cb) => { menus.push({ label, cb }); };
  globalThis.alert = (msg) => { alerts.push(String(msg)); };
  try {
    install();
    const item = menus.find(m => m.label.includes("滚动容器彻底展开：开关"));
    assert.ok(item, "menu entry must exist");
    item.cb();
    assert.equal(storage.values.get(THOROUGH_SCROLL_CONTAINER_EXPANSION_KEY), true);
    assert.ok(alerts.at(-1).includes("已开启"), "confirm enabled behavior");
    item.cb();
    assert.equal(storage.values.get(THOROUGH_SCROLL_CONTAINER_EXPANSION_KEY), false);
    assert.ok(alerts.at(-1).includes("已关闭"), "confirm disabled behavior");
  } finally {
    if (prevWin) globalThis.window = prevWin; else delete globalThis.window;
    if (prevDoc) globalThis.document = prevDoc; else delete globalThis.document;
    if (prevMenu) globalThis.GM_registerMenuCommand = prevMenu; else delete globalThis.GM_registerMenuCommand;
    if (prevAlert) globalThis.alert = prevAlert; else delete globalThis.alert;
    storage.restore();
    dom.window.close();
  }
});

test("rc.14 rc.12 in-place expansion unfolds panel, stretches backdrop, shifts bottom decorations and restores", () => {
  const longText = "支持正文完整内容 ".repeat(20);
  const dom = new JSDOM(`<html><body>
    <div id="panel" style="overflow-y:auto"><p>${longText}</p></div>
    <div id="backdrop" style="position:absolute;background-image:url(https://example.test/paper.gif)"></div>
    <div id="deco" style="position:absolute"></div>
    <div id="footer" style="position:absolute">底部导航</div>
  </body></html>`, { pretendToBeVisual: true });
  const win = dom.window, doc = win.document;
  const panel = doc.getElementById("panel"), backdrop = doc.getElementById("backdrop");
  const deco = doc.getElementById("deco"), footer = doc.getElementById("footer");
  setMetrics(win, { innerWidth: 800, innerHeight: 600, scrollX: 0, scrollY: 0 });
  setMetrics(doc.documentElement, { clientWidth: 800, clientHeight: 600, scrollWidth: 800, scrollHeight: 1200 });
  setMetrics(doc.body, { clientWidth: 800, clientHeight: 600, scrollWidth: 800, scrollHeight: 1200 });
  doc.documentElement.getBoundingClientRect = () => box(0, 0, 800, 1200);
  doc.body.getBoundingClientRect = () => box(0, 0, 800, 1200);
  panel.getBoundingClientRect = () => box(100, 100, 300, 200);
  setMetrics(panel, { clientWidth: 300, clientHeight: 200, scrollWidth: 300, scrollHeight: 420 });
  backdrop.getBoundingClientRect = () => box(90, 80, 320, 250);
  setMetrics(backdrop, { clientWidth: 320, clientHeight: 250, scrollWidth: 320, scrollHeight: 250 });
  deco.getBoundingClientRect = () => box(120, 250, 100, 70);
  footer.getBoundingClientRect = () => box(100, 340, 300, 40);
  mockStyle(win, (node) => {
    if (node === panel) return { display: "block", visibility: "visible", opacity: "1", position: "static", overflowY: "auto", overflowX: "hidden", overflow: "auto hidden" };
    if (node === backdrop || node === deco || node === footer) return {
      display: "block", visibility: "visible", opacity: "1", position: "absolute", top: `${node.getBoundingClientRect().top}px`,
      backgroundImage: node === backdrop ? "url(https://example.test/paper.gif)" : "none",
      backgroundColor: "rgba(0, 0, 0, 0)", backgroundSize: "auto", overflowX: "visible", overflowY: "visible",
    };
    return { display: "block", visibility: "visible", opacity: "1", position: "static", overflowX: "visible", overflowY: "visible", overflow: "visible" };
  });
  const originalPanel = panel.getAttribute("style");
  const originalBackdrop = backdrop.getAttribute("style");
  const exp = expandScrollablePanelsForCapture(doc);
  try {
    assert.equal(exp.count, 1);
    assert.equal(panel.style.getPropertyValue("height"), "420px");
    assert.equal(panel.style.getPropertyValue("overflow"), "visible");
    assert.equal(backdrop.style.getPropertyValue("height"), "470px");
    assert.equal(backdrop.style.getPropertyValue("background-size"), "100% 100%");
    assert.equal(deco.style.getPropertyValue("top"), "470px");
    assert.equal(footer.style.getPropertyValue("top"), "560px");
  } finally { exp.restore(); }
  assert.equal(panel.getAttribute("style"), originalPanel);
  assert.equal(backdrop.getAttribute("style"), originalBackdrop);
  assert.equal(deco.getAttribute("style"), "position:absolute");
  assert.equal(footer.getAttribute("style"), "position:absolute");
  dom.window.close();
});

test("rc.14 main workflow passes thoroughScrollContainerExpansion option to structured capture", async () => {
  for (const enabled of [false, true]) {
    const storage = installStorage({ layoutMode: "structured", ...(enabled ? { [THOROUGH_SCROLL_CONTAINER_EXPANSION_KEY]: true } : {}) });
    const dom = new JSDOM("<!doctype html><html><body><p>toggle wiring</p></body></html>", { url: "https://example.test/" });
    const prevDoc = globalThis.document, prevWin = globalThis.window;
    globalThis.document = dom.window.document; globalThis.window = dom.window;
    try {
      let received = null;
      const wf = new Workflow(dom.window.document.createElement("button"), {
        preparePage: async () => ({ mutations: 0, scrollRounds: 0, truncated: false }),
        detectRisks: () => ({ features: [], risky: false, reasons: {}, promptText: "", semanticLimitations: [], wideGamutDetected: false }),
        captureStructuredDocument: async (_doc, opts) => {
          received = opts;
          return {
            contract: {
              contract: "pdf-blitzkrieg/page-content", version: 4,
              meta: { title: "T", sourceUrl: "https://example.test/", createdAt: new Date().toISOString(), layout: "structured", captureMode: "semantic", coverageClass: "U_sem",
                envelope: { strategy: "document", stickyMode: "in-flow", fixedMode: "once-ledger", hCap: 20000, sliced: true } },
              pages: [{ blocks: [{ type: "paragraph", runs: [{ text: "x", size: 16, color: "#111111" }] }] }],
              resources: {}, losses: [], attestation: { status: "PASS", scope: "contract-geometry", mad: null, deltaGt8Ratio: null, textBboxCrossings: 0 },
            },
            images: [], warnings: [],
          };
        },
        transport: { jsonRequest: async () => ({ status: 200, body: {} }) },
      });
      await wf.loadContract();
      assert.equal(received?.thoroughScrollContainerExpansion, enabled, "option value must follow stored toggle");
    } finally {
      if (prevDoc) globalThis.document = prevDoc; else delete globalThis.document;
      if (prevWin) globalThis.window = prevWin; else delete globalThis.window;
      storage.restore();
      dom.window.close();
    }
  }
});
