// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
// rc.5 修复回归：① 内部 App 滚动壳展开后横向宽度从 viewport 回落导致携程右列被切；② 四处版本字段同步（当前版本 0.4.0-rc.18）。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { JSDOM } from "jsdom";
import visual from "./.build/visual.cjs";
import mainMod from "./.build/main.cjs";
import structured from "./.build/structured.cjs";
import contract from "./.build/contract-v4.cjs";

const { capturePageWidth, expandScrollContainers, withExpandedPage, linearizeHorizontalRailsForCapture, appendScrollPanelContinuationsForCapture } = visual;
const { normalizeFontGlyphs } = contract;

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

test("version alignment: App versionName/versionCode, bridge EXPECTED_SCRIPT_VERSION, @version/package.json and SCRIPT_VERSION all equal 0.4.0-rc.18", () => {
  const root = new URL("..", import.meta.url).pathname;
  const repo = new URL("../..", import.meta.url).pathname;
  const pkg = JSON.parse(fs.readFileSync(root + "package.json", "utf8"));
  const lock = JSON.parse(fs.readFileSync(root + "package-lock.json", "utf8"));
  const meta = fs.readFileSync(root + "src/meta.js", "utf8");
  const mainSrc = fs.readFileSync(root + "src/main.ts", "utf8");
  const gradle = fs.readFileSync(repo + "app/build.gradle.kts", "utf8");
  const jobStore = fs.readFileSync(repo + "bridge/src/main/java/dev/pdfblitzkrieg/bridge/JobStore.kt", "utf8");
  const prof = JSON.parse(fs.readFileSync(repo + "verifier/releases/v0.4.0-rc.1.json", "utf8"));

  assert.equal(pkg.version, "0.4.0-rc.18");
  assert.equal(lock.version, "0.4.0-rc.18");
  assert.equal(lock.packages[""].version, "0.4.0-rc.18");
  assert.ok(meta.includes("@version      0.4.0-rc.18"));
  assert.equal(mainMod.SCRIPT_VERSION, "0.4.0-rc.18");
  assert.ok(mainSrc.includes('export const SCRIPT_VERSION = "0.4.0-rc.18";'));
  assert.ok(gradle.includes('versionName = "0.4.0-rc.18"'));
  assert.ok(gradle.includes("versionCode = 58"));
  assert.ok(jobStore.includes('const val EXPECTED_SCRIPT_VERSION = "0.4.0-rc.18"'));
  assert.equal(prof.script.version, "0.4.0-rc.18");
  assert.equal(prof.appVersion, "0.4.0-rc.18");
  assert.equal(prof.versionCode, 58);
  assert.equal(prof.apk.versionCode, "58");
  assert.equal(prof.apk.appVersion, "0.4.0-rc.18");
});

test("rc.11 horizontal carousel in normally scrolling document is not expanded as a page shell", () => {
  const dom = new JSDOM(`<html><body><div id="gallery"><div id="track">wide gallery</div></div><p>content</p></body></html>`, { pretendToBeVisual: true });
  const win = dom.window, doc = win.document;
  const gallery = doc.getElementById("gallery");
  setMetrics(win, { innerWidth: 390, innerHeight: 844 });
  setMetrics(doc.documentElement, { clientWidth: 390, scrollWidth: 390, clientHeight: 844, scrollHeight: 37340 });
  setMetrics(doc.body, { scrollWidth: 390, scrollHeight: 37340 });
  doc.documentElement.getBoundingClientRect = () => box(0, 0, 390, 37340);
  gallery.getBoundingClientRect = () => box(0, 1014, 390, 510);
  setMetrics(gallery, { clientLeft: 0, clientTop: 0, clientWidth: 390, clientHeight: 510, scrollWidth: 2418, scrollHeight: 510 });
  mockStyle(win, (node) => {
    if (node === gallery) {
      return { display: "block", visibility: "visible", opacity: "1", overflowX: "scroll", overflowY: "hidden", overflow: "scroll hidden", position: "relative" };
    }
    if (node === doc.documentElement || node === doc.body) {
      return { display: "block", visibility: "visible", opacity: "1", overflowX: "visible", overflowY: "visible", overflow: "visible", position: "static" };
    }
    return { display: "block", visibility: "visible", opacity: "1", overflowX: "visible", overflowY: "visible", overflow: "visible", position: "static" };
  });
  const exp = expandScrollContainers(doc);
  try {
    assert.equal(exp.count, 0, "embedded horizontal gallery must not be classified as page shell");
    assert.equal(gallery.getAttribute("data-pdf-blitzkrieg-expand"), null);
    assert.equal(capturePageWidth(doc), 390, "source width stays viewport width");
  } finally { exp.restore(); dom.window.close(); }
});

test("rc.11 grid/flex item z-index controls paint order (hidden white card no longer covers active photo/text)", async () => {
  const dom = new JSDOM(`<html><body style="margin:0;font-size:16px">
    <div id="gallery" style="display:grid;width:400px;height:200px">
      <div id="active" style="grid-area:1/1;z-index:2;width:400px;height:200px;position:static">
        <img id="photo" src="https://example.test/photo.jpg" style="display:block;width:400px;height:160px">
        <p id="cap" style="margin:0;font-size:16px;color:#111111">活跃卡片说明</p>
      </div>
      <div id="hidden" style="grid-area:1/1;z-index:0;width:400px;height:200px;position:static;background-color:#ffffff"></div>
    </div></body></html>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });
  Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => 400 });
  Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => 400 });
  Object.defineProperty(document.body, "scrollHeight", { configurable: true, get: () => 200 });
  Object.defineProperty(view, "innerWidth", { configurable: true, get: () => 400 });
  Object.defineProperty(view, "innerHeight", { configurable: true, get: () => 200 });
  document.body.getBoundingClientRect = () => rect(0, 0, 400, 200);
  document.getElementById("gallery").getBoundingClientRect = () => rect(0, 0, 400, 200);
  document.getElementById("active").getBoundingClientRect = () => rect(0, 0, 400, 200);
  document.getElementById("hidden").getBoundingClientRect = () => rect(0, 0, 400, 200);
  document.getElementById("photo").getBoundingClientRect = () => rect(0, 0, 400, 160);
  document.getElementById("cap").getBoundingClientRect = () => rect(0, 164, 160, 24);
  document.createRange = () => {
    let node = null;
    return {
      selectNodeContents(n) { node = n; },
      setStart() {}, setEnd() {},
      getClientRects() { return node && node.parentElement ? [node.parentElement.getBoundingClientRect()] : []; },
      getBoundingClientRect() { return node && node.parentElement ? node.parentElement.getBoundingClientRect() : rect(0, 0, 0, 0); },
    };
  };
  const result = await structured.captureStructuredDocument(document, {});
  const elements = result.contract.pages.flatMap(p => p.blocks.flatMap(b => b.elements || []));
  const imageIndex = elements.findIndex(e => e.type === "image" && e.ref === "img://structured-0");
  const textIndex = elements.findIndex(e => e.type === "text" && e.text.includes("活跃卡片说明"));
  const hiddenIndex = elements.findIndex(e => e.type === "rect" && e.fill === "#FFFFFF" && e.width === 400 && e.height === 200);
  assert.ok(imageIndex >= 0 && textIndex >= 0 && hiddenIndex >= 0);
  assert.ok(hiddenIndex < imageIndex, "z-index:0 grid card paints below the z-index:2 active card photo");
  assert.ok(hiddenIndex < textIndex, "z-index:0 grid card paints below the z-index:2 active card text");
});

test("rc.11 horizontal rail linearization unfolds visible slides, hides placeholders and restores the DOM", () => {
  const dom = new JSDOM(`<html><body>
    <div id="rail" style="overflow-x:scroll">
      <div id="wrap"><ul id="track" style="display:grid">
        <li id="card1"><div id="inner1">第一张</div></li>
        <li id="card2"><div id="inner2" style="display:none"></div></li>
        <li id="card3" inert aria-hidden="true"><div id="inner3">第二张</div></li>
      </ul></div>
    </div></body></html>`, { pretendToBeVisual: true });
  const win = dom.window, doc = win.document;
  const rail = doc.getElementById("rail"), wrap = doc.getElementById("wrap"), track = doc.getElementById("track");
  const card1 = doc.getElementById("card1"), card2 = doc.getElementById("card2"), card3 = doc.getElementById("card3");
  const inner1 = doc.getElementById("inner1"), inner2 = doc.getElementById("inner2"), inner3 = doc.getElementById("inner3");
  setMetrics(win, { innerWidth: 800, innerHeight: 800 });
  setMetrics(doc.documentElement, { clientWidth: 800, scrollWidth: 800, clientHeight: 800, scrollHeight: 5000 });
  setMetrics(doc.body, { clientWidth: 800, scrollWidth: 800, clientHeight: 800, scrollHeight: 5000 });
  doc.documentElement.getBoundingClientRect = () => box(0, 0, 800, 5000);
  doc.body.getBoundingClientRect = () => box(0, 0, 800, 5000);
  rail.getBoundingClientRect = () => box(0, 0, 800, 600);
  setMetrics(rail, { clientWidth: 800, clientHeight: 600, scrollWidth: 3200, scrollHeight: 600 });
  wrap.getBoundingClientRect = () => box(0, 0, 3200, 560);
  track.getBoundingClientRect = () => box(0, 0, 3200, 560);
  card1.getBoundingClientRect = () => box(61, 0, 380, 560);
  card2.getBoundingClientRect = () => box(461, 0, 380, 560);
  card3.getBoundingClientRect = () => box(861, 0, 380, 560);
  inner1.getBoundingClientRect = () => box(61, 0, 380, 520);
  inner2.getBoundingClientRect = () => box(0, 0, 0, 0);
  inner3.getBoundingClientRect = () => box(861, 0, 380, 520);
  mockStyle(win, (node) => {
    if (node === rail) {
      return { display: "block", visibility: "visible", opacity: "1", position: "relative", overflowX: "scroll", overflowY: "hidden", overflow: "scroll hidden" };
    }
    if (node === track) {
      return { display: "grid", visibility: "visible", opacity: "1", position: "static", gridTemplateColumns: "380px 380px 380px", gridAutoFlow: "column", rowGap: "24px", columnGap: "20px", flexDirection: "row" };
    }
    if (node === inner2) {
      return { display: "none", visibility: "visible", opacity: "1", position: "static", overflowX: "visible", overflowY: "visible" };
    }
    return { display: "block", visibility: "visible", opacity: "1", position: "static", overflowX: "visible", overflowY: "visible", overflow: "visible" };
  });
  const originalRailStyle = rail.getAttribute("style");
  const originalTrackStyle = track.getAttribute("style");
  const exp = linearizeHorizontalRailsForCapture(doc);
  try {
    assert.equal(exp.count, 1, "horizontal rail unfolded");
    assert.match(track.style.getPropertyValue("grid-template-columns"), /repeat\(auto-fit, minmax\(300px, 1fr\)\)/);
    assert.equal(track.style.getPropertyValue("display"), "grid");
    assert.equal(card2.style.getPropertyValue("display"), "none", "display:none placeholder slide is removed from the grid flow");
    assert.equal(card3.getAttribute("inert"), null, "rendered non-active slide inert marker lifted for capture");
    assert.equal(card3.getAttribute("aria-hidden"), null);
    assert.equal(inner1.style.getPropertyValue("max-width"), "100%");
    assert.equal(rail.style.getPropertyValue("overflow"), "visible");
  } finally {
    exp.restore();
  }
  assert.equal(rail.getAttribute("style"), originalRailStyle, "rail inline style restored exactly");
  assert.equal(track.getAttribute("style"), originalTrackStyle, "track inline style restored exactly");
  assert.equal(card3.getAttribute("inert"), "");
  assert.equal(card3.getAttribute("aria-hidden"), "true");
  assert.equal(card2.getAttribute("style"), null, "placeholder had no inline style before capture");
  assert.equal(inner1.getAttribute("style"), null);
  dom.window.close();
});

test("rc.17 horizontally overflowing data table is not linearized as a card carousel", () => {
  const dom = new JSDOM(`<html><body>
    <div id="rail" style="overflow-x:auto">
      <table id="table" style="display:grid;grid-template-columns:326px 180px 125px">
        <thead><tr id="hrow"><th id="branch">Branch</th><th id="updated">Updated</th><th id="status">Check status</th></tr></thead>
        <tbody><tr id="brow"><td>main</td><td>3 days ago</td><td>2 / 3</td></tr></tbody>
      </table>
    </div></body></html>`, { pretendToBeVisual: true });
  const win = dom.window, doc = win.document;
  const rail = doc.getElementById("rail");
  const table = doc.getElementById("table");
  const hrow = doc.getElementById("hrow");
  const branch = doc.getElementById("branch");
  const updated = doc.getElementById("updated");
  const status = doc.getElementById("status");
  setMetrics(win, { innerWidth: 900, innerHeight: 900 });
  setMetrics(doc.documentElement, { clientWidth: 900, scrollWidth: 900, clientHeight: 900, scrollHeight: 5000 });
  setMetrics(doc.body, { clientWidth: 900, scrollWidth: 900, clientHeight: 900, scrollHeight: 5000 });
  doc.documentElement.getBoundingClientRect = () => box(0, 0, 900, 5000);
  doc.body.getBoundingClientRect = () => box(0, 0, 900, 5000);
  rail.getBoundingClientRect = () => box(0, 0, 612, 283);
  setMetrics(rail, { clientWidth: 612, clientHeight: 283, scrollWidth: 853, scrollHeight: 283 });
  table.getBoundingClientRect = () => box(0, 0, 853, 283);
  hrow.getBoundingClientRect = () => box(0, 0, 853, 38);
  branch.getBoundingClientRect = () => box(0, 0, 326, 38);
  updated.getBoundingClientRect = () => box(326, 0, 180, 38);
  status.getBoundingClientRect = () => box(506, 0, 125, 38);
  mockStyle(win, (node) => {
    if (node === rail) {
      return { display: "block", visibility: "visible", opacity: "1", position: "static", overflowX: "auto", overflowY: "auto", overflow: "auto" };
    }
    if (node === table || node === hrow) {
      return { display: "grid", visibility: "visible", opacity: "1", position: "static", overflowX: "visible", overflowY: "visible", gridTemplateColumns: "326px 180px 125px", columnGap: "normal" };
    }
    return { display: "flex", visibility: "visible", opacity: "1", position: "static", overflowX: "visible", overflowY: "visible" };
  });
  const originalHrow = hrow.getAttribute("style");
  const originalRail = rail.getAttribute("style");
  const exp = linearizeHorizontalRailsForCapture(doc);
  try {
    assert.equal(exp.count, 0, "table overflow wrapper must not be unfolded as a carousel");
    assert.equal(hrow.getAttribute("style"), originalHrow, "table header row style is untouched");
    assert.equal(rail.getAttribute("style"), originalRail, "table wrapper style is untouched");
    assert.equal(table.style.getPropertyValue("grid-template-columns"), "326px 180px 125px");
  } finally {
    exp.restore();
  }
  dom.window.close();
});

test("rc.11 normalizeFontGlyphs folds Noto-deduplicated aliases and lozenge onto bundled font glyphs", () => {
  assert.equal(normalizeFontGlyphs("USB\u2011C 6\u2010core \u2012 \u25CA"), "USB-C 6-core - *");
  assert.equal(normalizeFontGlyphs("a\u00A0b\u202Fc\u00ADd"), "a b cd");
});

test("rc.11 absolute-position-only page with collapsed body height captures via root/descendant bounds", async () => {
  const dom = new JSDOM(`<html><body style="margin:0;font-size:16px">
    <div id="abs" style="position:absolute;left:10px;top:10px;width:300px;height:200px">
      <p id="p" style="margin:0;font-size:16px;color:#111111">绝对定位正文</p>
    </div></body></html>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });
  setMetrics(view, { innerWidth: 400, innerHeight: 800 });
  setMetrics(document.documentElement, { clientWidth: 400, scrollWidth: 400 });
  setMetrics(document.body, { scrollWidth: 400 });
  Object.defineProperty(document.documentElement, "scrollHeight", { configurable: true, value: 0 });
  Object.defineProperty(document.body, "scrollHeight", { configurable: true, value: 0 });
  document.documentElement.getBoundingClientRect = () => rect(0, 0, 400, 0);
  document.body.getBoundingClientRect = () => rect(0, 0, 400, 0);
  document.getElementById("abs").getBoundingClientRect = () => rect(10, 10, 300, 200);
  document.getElementById("p").getBoundingClientRect = () => rect(10, 10, 200, 24);
  document.createRange = () => {
    let node = null;
    return {
      selectNodeContents(n) { node = n; },
      setStart() {}, setEnd() {},
      getClientRects() { return node && node.parentElement ? [node.parentElement.getBoundingClientRect()] : []; },
      getBoundingClientRect() { return node && node.parentElement ? node.parentElement.getBoundingClientRect() : rect(0, 0, 0, 0); },
    };
  };
  const result = await structured.captureStructuredDocument(document, {});
  const block = result.contract.pages[0].blocks.find(b => b.type === "layout");
  assert.ok(block, "collapsed body page still yields a layout page");
  assert.ok(block.sourceHeight >= 210, `descendant bounding boxes must supply the height, got ${block.sourceHeight}`);
  assert.ok(block.elements.some(e => e.type === "text" && e.text.includes("绝对定位正文")));
  dom.window.close();
});

test("rc.13 inner scroll panel appends continuation clone below forced break without moving original layout or stretching backdrop", () => {
  const longText = "支持正文完整内容 ".repeat(12);
  const dom = new JSDOM(`<html><body>
    <div id="panel" style="overflow-y:auto"><p id="visible">可见正文 ${longText}</p><p id="hidden">${longText}</p></div>
    <div id="backdrop" style="position:absolute;background-image:url(https://example.test/paper.gif);width:320px;height:250px;background-size:auto"></div>
    <div id="deco" style="position:absolute"></div>
    <div id="footer" style="position:absolute">底部导航</div>
  </body></html>`, { pretendToBeVisual: true });
  const win = dom.window, doc = win.document;
  const panel = doc.getElementById("panel"), backdrop = doc.getElementById("backdrop");
  const deco = doc.getElementById("deco"), footer = doc.getElementById("footer");
  const visibleChild = doc.getElementById("visible"), hiddenChild = doc.getElementById("hidden");
  setMetrics(win, { innerWidth: 800, innerHeight: 600, scrollX: 0, scrollY: 0 });
  setMetrics(doc.documentElement, { clientWidth: 800, clientHeight: 600, scrollWidth: 800, scrollHeight: 1200 });
  setMetrics(doc.body, { clientWidth: 800, clientHeight: 600, scrollWidth: 800, scrollHeight: 1200 });
  doc.documentElement.getBoundingClientRect = () => box(0, 0, 800, 1200);
  doc.body.getBoundingClientRect = () => box(0, 0, 800, 1200);
  panel.getBoundingClientRect = () => box(100, 100, 300, 200);
  setMetrics(panel, { clientWidth: 300, clientHeight: 200, scrollWidth: 300, scrollHeight: 420 });
  visibleChild.getBoundingClientRect = () => box(100, 100, 300, 120);
  hiddenChild.getBoundingClientRect = () => box(100, 220, 300, 220);
  backdrop.getBoundingClientRect = () => box(90, 80, 320, 250);
  setMetrics(backdrop, { clientWidth: 320, clientHeight: 250, scrollWidth: 320, scrollHeight: 250 });
  deco.getBoundingClientRect = () => box(120, 250, 100, 70);
  footer.getBoundingClientRect = () => box(100, 340, 300, 40);
  mockStyle(win, (node) => {
    if (node === panel || node.getAttribute && node.getAttribute("data-pdf-blitzkrieg-continuation") !== null) {
      return {
        display: "block", visibility: "visible", opacity: "1", position: "static",
        overflowY: "auto", overflowX: "hidden", overflow: "auto hidden",
        width: "300px", boxSizing: "content-box", fontSize: "16px", lineHeight: "24px",
        color: "rgb(17, 17, 17)", zIndex: "2", backgroundImage: "none", backgroundColor: "rgba(0, 0, 0, 0)",
      };
    }
    if (node === backdrop || node === deco || node === footer) {
      return {
        display: "block", visibility: "visible", opacity: "1", position: "absolute", top: `${node.getBoundingClientRect().top}px`,
        width: node === backdrop ? "320px" : "", height: node === backdrop ? "250px" : "",
        backgroundImage: node === backdrop ? "url(https://example.test/paper.gif)" : "none",
        backgroundColor: "rgba(0, 0, 0, 0)", backgroundSize: "auto", backgroundPosition: "0% 0%",
        backgroundRepeat: "no-repeat", zIndex: "0", overflowX: "visible", overflowY: "visible",
      };
    }
    return { display: "block", visibility: "visible", opacity: "1", position: "static", overflowX: "visible", overflowY: "visible", overflow: "visible" };
  });
  const originalPanel = panel.getAttribute("style");
  const originalBackdrop = backdrop.getAttribute("style");
  const originalVisibleRect = visibleChild.getBoundingClientRect();
  const exp = appendScrollPanelContinuationsForCapture(doc);
  try {
    assert.equal(exp.count, 1);
    assert.deepEqual(exp.forcedBreaks, [380], "forced page break sits at the original content bottom, not the expanded panel bottom");
    assert.equal(panel.getAttribute("style"), originalPanel, "original panel is never mutated");
    assert.equal(panel.style.getPropertyValue("height"), "", "original panel keeps its clipped screen height");
    assert.equal(backdrop.getAttribute("style"), originalBackdrop, "original backdrop keeps natural size");
    assert.equal(backdrop.style.getPropertyValue("height"), "250px", "backdrop keeps its original natural height (never stretched to 470px)");
    assert.equal(backdrop.style.getPropertyValue("background-size"), "auto");
    assert.equal(deco.style.getPropertyValue("top"), "", "bottom decorations are not shifted");
    assert.equal(footer.style.getPropertyValue("top"), "", "footer absolute bar is not pushed down");
    assert.deepEqual(visibleChild.getBoundingClientRect(), originalVisibleRect);
    const clones = Array.from(doc.querySelectorAll('[data-pdf-blitzkrieg-continuation="1"]'));
    assert.equal(clones.length, 2, "continuation clone plus one backdrop shell");
    const clone = clones.find(node => node.id === "panel");
    assert.ok(clone, "panel continuation clone exists");
    assert.ok(clone.textContent.includes(longText), "hidden child content is preserved");
    assert.ok(!clone.textContent.includes("可见正文"), "already visible children are not duplicated");
    assert.equal(clone.style.getPropertyValue("position"), "absolute");
    assert.equal(clone.style.getPropertyValue("left"), "100px");
    assert.equal(clone.style.getPropertyValue("top"), "422px", "continuation starts below base height + gap");
    assert.equal(clone.style.getPropertyValue("height"), "auto", "continuation uses natural content height");
    assert.equal(clone.style.getPropertyValue("overflow-y"), "visible");
    assert.equal(clone.style.getPropertyValue("width"), "300px");
    const shell = clones.find(node => node.id !== "panel");
    assert.ok(shell, "natural-size backdrop shell exists");
    assert.equal(shell.style.getPropertyValue("top"), "402px", "backdrop keeps its original offset above the panel");
    assert.equal(shell.style.getPropertyValue("left"), "90px");
    assert.equal(shell.style.getPropertyValue("width"), "320px");
    assert.equal(shell.style.getPropertyValue("height"), "250px", "backdrop height is copied at natural size, never 100% 100%");
    assert.equal(shell.style.getPropertyValue("background-size"), "auto");
  } finally {
    exp.restore();
  }
  assert.equal(doc.querySelectorAll('[data-pdf-blitzkrieg-continuation="1"]').length, 0, "all continuation nodes removed");
  assert.equal(panel.getAttribute("style"), originalPanel);
  assert.equal(backdrop.getAttribute("style"), originalBackdrop);
  assert.equal(deco.getAttribute("style"), "position:absolute");
  assert.equal(footer.getAttribute("style"), "position:absolute");
  dom.window.close();
});
