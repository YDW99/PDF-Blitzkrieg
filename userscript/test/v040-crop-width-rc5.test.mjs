// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
// rc.5 修复回归：① 内部 App 滚动壳展开后横向宽度从 viewport 回落导致携程右列被切；② 四处版本字段同步（当前版本 0.4.0-rc.10）。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { JSDOM } from "jsdom";
import visual from "./.build/visual.cjs";
import mainMod from "./.build/main.cjs";

const { capturePageWidth, expandScrollContainers, withExpandedPage } = visual;

function box(left, top, width, height) {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top };
}
function setMetrics(element, metrics) {
  for (const [key, value] of Object.entries(metrics)) {
    Object.defineProperty(element, key, { configurable: true, value });
  }
}
function mockStyle(win, overrides) {
  const original = win.getComputedStyle.bind(win);
  win.getComputedStyle = (node, pseudo) => {
    const base = original(node, pseudo);
    const extra = overrides(node) || {};
    return new Proxy(base, {
      get(target, prop) {
        if (prop in extra) return extra[prop];
        const value = target[prop];
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  };
}

test("Ctrip inner app-shell horizontal scroll content survives width pinning and capturePageWidth after expansion", async () => {
  const dom = new JSDOM(`<html><body><div id="shell"><div id="wide">宽内容</div></div></body></html>`, { pretendToBeVisual: true });
  const win = dom.window, doc = win.document;
  const shell = doc.getElementById("shell");
  setMetrics(win, { innerWidth: 1070, innerHeight: 844, scrollX: 0, scrollY: 0 });
  setMetrics(doc.documentElement, { clientWidth: 1070, scrollWidth: 1070 });
  setMetrics(doc.body, { scrollWidth: 1070 });
  doc.documentElement.getBoundingClientRect = () => box(0, 0, 1070, 844);

  // Simulate Ctrip's root__content_container: left=77, border-box width 993, horizontal scrollWidth 1116,
  // vertical page-scroll shell (clientHeight 844, scrollHeight 3043).
  const currentBoxW = () => {
    const pin = shell.getAttribute("data-pdf-blitzkrieg-expand");
    if (pin === "pin") {
      const v = parseFloat(shell.style.getPropertyValue("--pdf-blitzkrieg-expand-width"));
      if (Number.isFinite(v) && v > 0) return v;
    }
    return 993;
  };
  shell.getBoundingClientRect = () => box(77, 0, currentBoxW(), 844);
  setMetrics(shell, { clientLeft: 0, clientTop: 0, clientHeight: 844, scrollHeight: 3043 });
  Object.defineProperty(shell, "clientWidth", { configurable: true, get: () => Math.round(currentBoxW()) });
  Object.defineProperty(shell, "offsetWidth", { configurable: true, get: () => Math.round(currentBoxW()) });
  Object.defineProperty(shell, "scrollWidth", { configurable: true, get: () => 1116 });

  mockStyle(win, (node) => {
    const expanded = node.getAttribute && node.getAttribute("data-pdf-blitzkrieg-expand") !== null;
    if (node === shell) {
      return {
        display: "block", visibility: "visible", opacity: "1",
        overflowY: expanded ? "visible" : "auto", overflowX: expanded ? "visible" : "auto",
        boxSizing: "border-box", position: "relative", overflow: expanded ? "visible" : "auto",
      };
    }
    return { display: "block", visibility: "visible", opacity: "1", overflowY: expanded ? "visible" : "visible", overflowX: "visible", position: "static" };
  });

  const beforeW = capturePageWidth(doc);
  assert.equal(beforeW, 1193, "pre-expansion width already sees 77+1116=1193");

  const exp = expandScrollContainers(doc);
  try {
    assert.equal(exp.count, 1);
    // Pinned border-box width widened to horizontal scroll extent (1116), not narrow box width (993).
    assert.equal(shell.style.getPropertyValue("--pdf-blitzkrieg-expand-width"), "1116px");
    const duringW = capturePageWidth(doc);
    assert.ok(duringW >= 1190, `width must NOT fall back to viewport 1070 after expansion: got ${duringW}`);
  } finally {
    exp.restore();
  }
  assert.equal(shell.getAttribute("data-pdf-blitzkrieg-expand"), null, "pin attribute restored");

  const insideWith = await withExpandedPage(doc, async () => capturePageWidth(doc));
  assert.ok(insideWith >= 1190, `withExpandedPage callback width preserved (structured.ts call site): ${insideWith}`);
  assert.equal(shell.getAttribute("data-pdf-blitzkrieg-expand"), null, "withExpandedPage restores in finally");
  dom.window.close();
});

test("CSS zoom 0.8 inner shell width is not narrowed after expansion", async () => {
  const dom = new JSDOM(`<html><body><div id="cc"><div></div></div></body></html>`, { pretendToBeVisual: true });
  const win = dom.window, doc = win.document;
  const cc = doc.getElementById("cc");
  setMetrics(win, { innerWidth: 522, innerHeight: 844 });
  setMetrics(doc.documentElement, { clientWidth: 522, scrollWidth: 522 });
  setMetrics(doc.body, { scrollWidth: 522 });
  doc.documentElement.getBoundingClientRect = () => box(0, 0, 522, 844);

  const currentW = () => {
    if (cc.getAttribute("data-pdf-blitzkrieg-expand") === "pin") {
      const v = parseFloat(cc.style.getPropertyValue("--pdf-blitzkrieg-expand-width"));
      if (Number.isFinite(v) && v > 0) return v;
    }
    return 460;
  };
  cc.getBoundingClientRect = () => box(62, 0, currentW(), 768);
  setMetrics(cc, { clientLeft: 0, clientTop: 0, clientHeight: 768, scrollHeight: 3045, clientWidth: 575 });
  Object.defineProperty(cc, "offsetWidth", { configurable: true, get: () => currentW() / 0.8 });
  Object.defineProperty(cc, "scrollWidth", { configurable: true, value: 1116 });
  mockStyle(win, (node) => {
    const expanded = node.getAttribute && node.getAttribute("data-pdf-blitzkrieg-expand") !== null;
    if (node === cc) {
      return {
        display: "block", visibility: "visible", opacity: "1",
        overflowY: expanded ? "visible" : "auto", overflowX: expanded ? "visible" : "auto",
        boxSizing: "border-box", position: "static", overflow: expanded ? "visible" : "auto",
      };
    }
    return { display: "block", visibility: "visible", opacity: "1", overflowY: "visible", overflowX: "visible", position: "static" };
  });

  const insideW = await withExpandedPage(doc, async () => capturePageWidth(doc));
  assert.ok(insideW >= 955, `zoom 0.8 shell visual extent 62+1116*0.8=954.8 preserved: ${insideW}`);
  assert.equal(capturePageWidth(doc), 955, "unexpanded capturePageWidth still returns v0.3.10's 955");
  dom.window.close();
});

test("nested SPA app-shell clipping ancestors expand, widen and reset shifted scrollLeft", () => {
  const dom = new JSDOM(`<html><body><div id="outer"><div id="mid"><div id="shell"><div id="wide">宽内容</div></div></div></div></body></html>`, { pretendToBeVisual: true });
  const win = dom.window, doc = win.document;
  const outer = doc.getElementById("outer");
  const mid = doc.getElementById("mid");
  const shell = doc.getElementById("shell");
  setMetrics(win, { innerWidth: 623, innerHeight: 900, scrollX: 0, scrollY: 0 });
  setMetrics(doc.documentElement, { clientWidth: 623, scrollWidth: 623 });
  setMetrics(doc.body, { scrollWidth: 623 });
  doc.documentElement.getBoundingClientRect = () => box(0, 0, 623, 900);
  /** Width reacts to the pin CSS var; left shifts by the outer wrapper's scrollLeft like Chrome. */
  const pinnedW = (el, base) => {
    if (el.getAttribute("data-pdf-blitzkrieg-expand") === "pin") {
      const v = parseFloat(el.style.getPropertyValue("--pdf-blitzkrieg-expand-width"));
      if (Number.isFinite(v) && v > 0) return v;
    }
    return base;
  };
  let outerScrollLeft = 86;
  Object.defineProperty(outer, "scrollLeft", { configurable: true, get: () => outerScrollLeft, set: value => { outerScrollLeft = value; } });
  const childLeft = () => (outerScrollLeft === 0 ? 0 : -86);
  outer.getBoundingClientRect = () => box(0, 0, pinnedW(outer, 623), 900);
  setMetrics(outer, { clientLeft: 0, clientTop: 0, clientHeight: 900, scrollHeight: 900, clientWidth: 623, scrollWidth: 1280 });
  mid.getBoundingClientRect = () => box(childLeft(), 57, pinnedW(mid, 1280), 843);
  setMetrics(mid, { clientLeft: 0, clientTop: 0, clientHeight: 843, scrollHeight: 843, clientWidth: 1280, scrollWidth: 1280 });
  shell.getBoundingClientRect = () => box(childLeft(), 174, pinnedW(shell, 1280), 726);
  setMetrics(shell, { clientLeft: 0, clientTop: 0, clientHeight: 726, scrollHeight: 1084, clientWidth: 1280, scrollWidth: 1280 });
  for (const el of [outer, mid, shell]) {
    Object.defineProperty(el, "offsetWidth", { configurable: true, get: () => el.getBoundingClientRect().width });
  }
  mockStyle(win, (node) => {
    const expanded = node.getAttribute && node.getAttribute("data-pdf-blitzkrieg-expand") !== null;
    if (node === outer || node === mid || node === shell) {
      const verticalAuto = node === shell;
      return {
        display: "block", visibility: "visible", opacity: "1", boxSizing: "border-box", position: "relative",
        overflowX: expanded ? "visible" : "auto",
        overflowY: expanded ? "visible" : (verticalAuto ? "auto" : "hidden"),
        overflow: expanded ? "visible" : (verticalAuto ? "auto" : "auto hidden"),
      };
    }
    return { display: "block", visibility: "visible", opacity: "1", overflowX: "visible", overflowY: "visible", position: "static" };
  });

  const exp = expandScrollContainers(doc);
  try {
    assert.ok(exp.count >= 1);
    for (const el of [outer, mid, shell]) {
      assert.equal(el.getAttribute("data-pdf-blitzkrieg-expand"), "pin", `${el.id} pinned as shell`);
      assert.equal(el.style.getPropertyValue("--pdf-blitzkrieg-expand-width"), "1280px", `${el.id} width pinned to full scroll extent`);
    }
    assert.equal(outer.scrollLeft, 0, "shifted outer scrollLeft reset during expansion");
    const width = capturePageWidth(doc);
    assert.ok(width >= 1279 && width <= 1281, `nested shell capture width must be 1280, got ${width}`);
  } finally {
    exp.restore();
  }
  assert.equal(outer.scrollLeft, 86, "outer scrollLeft restored after capture");
  for (const el of [outer, mid, shell]) assert.equal(el.getAttribute("data-pdf-blitzkrieg-expand"), null);
  dom.window.close();
});

test("version alignment: App versionName/versionCode, bridge EXPECTED_SCRIPT_VERSION, @version/package.json and SCRIPT_VERSION all equal 0.4.0-rc.10", () => {
  const root = new URL("..", import.meta.url).pathname;
  const repo = new URL("../..", import.meta.url).pathname;
  const pkg = JSON.parse(fs.readFileSync(root + "package.json", "utf8"));
  const lock = JSON.parse(fs.readFileSync(root + "package-lock.json", "utf8"));
  const meta = fs.readFileSync(root + "src/meta.js", "utf8");
  const mainSrc = fs.readFileSync(root + "src/main.ts", "utf8");
  const gradle = fs.readFileSync(repo + "app/build.gradle.kts", "utf8");
  const jobStore = fs.readFileSync(repo + "bridge/src/main/java/dev/pdfblitzkrieg/bridge/JobStore.kt", "utf8");
  const prof = JSON.parse(fs.readFileSync(repo + "verifier/releases/v0.4.0-rc.1.json", "utf8"));

  assert.equal(pkg.version, "0.4.0-rc.10");
  assert.equal(lock.version, "0.4.0-rc.10");
  assert.equal(lock.packages[""].version, "0.4.0-rc.10");
  assert.ok(meta.includes("@version      0.4.0-rc.10"));
  assert.equal(mainMod.SCRIPT_VERSION, "0.4.0-rc.10");
  assert.ok(mainSrc.includes('export const SCRIPT_VERSION = "0.4.0-rc.10";'));
  assert.ok(gradle.includes('versionName = "0.4.0-rc.10"'));
  assert.ok(gradle.includes("versionCode = 50"));
  assert.ok(jobStore.includes('const val EXPECTED_SCRIPT_VERSION = "0.4.0-rc.10"'));
  assert.equal(prof.script.version, "0.4.0-rc.10");
  assert.equal(prof.appVersion, "0.4.0-rc.10");
  assert.equal(prof.versionCode, 50);
  assert.equal(prof.apk.versionCode, "50");
  assert.equal(prof.apk.appVersion, "0.4.0-rc.10");
});
