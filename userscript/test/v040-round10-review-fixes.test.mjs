// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
// PR #7 全量审查修复回归（P1-1 URL 规范化 / P1-2 非零滚动 fixed 坐标 / P2-4 嵌套 wrapper 续页 /
// P2-5 溢出面板 loss / P2-8 viewport-sequence fixed 文本层 / P3-9 字体 fallback 顺序）。
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import structured from "./.build/structured.cjs";
import contract from "./.build/contract-v4.cjs";
import visual from "./.build/visual.cjs";
import raster from "./.build/raster-capture.cjs";

const { captureStructuredDocument, toNativeUri, collectStructuredLinks, classifyFontFamily } = structured;
const { safeSourceUrl } = contract;
const { appendScrollPanelContinuationsForCapture } = visual;
const { captureVisualCompleteDocument } = raster;

function rect(left, top, width, height) {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top };
}
function box(left, top, width, height) { return rect(left, top, width, height); }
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
function installRangeMock(document, charW = 8) {
  document.createRange = () => {
    let node = null, start = 0, end = 0, whole = true;
    const computeRects = () => {
      if (!node) return [];
      if (node.nodeType === 3) {
        const parent = node.parentElement;
        if (!parent) return [];
        const base = parent.getBoundingClientRect();
        const value = node.textContent || "";
        let prevChars = 0;
        for (let s = node.previousSibling; s; s = s.previousSibling) {
          if (s.nodeType === 3) prevChars += (s.textContent || "").length;
        }
        const from = whole ? 0 : Math.max(0, Math.min(value.length, start));
        const to = whole ? value.length : Math.max(from, Math.min(value.length, end));
        const left = base.left + (prevChars + from) * charW;
        const width = Math.max(0.5, (to - from) * charW);
        return [rect(left, base.top, width, Math.max(1, base.height))];
      }
      const r = node.getBoundingClientRect();
      return r && r.width > 0 && r.height > 0 ? [r] : [];
    };
    return {
      selectNodeContents(n) { node = n; whole = true; start = 0; end = (n.textContent || "").length; },
      setStart(n, off = 0) { node = n; whole = false; start = off; },
      setEnd(n, off = 0) { if (node !== n) node = n; end = Math.max(start, off); },
      getClientRects() { return computeRects(); },
      getBoundingClientRect() { return computeRects()[0] || rect(0, 0, 0, 0); },
    };
  };
}
function installCanvasMock(view, { toDataURLImpl = null } = {}) {
  const proto = view.HTMLCanvasElement.prototype;
  const origGetContext = proto.getContext;
  const origToDataURL = proto.toDataURL;
  proto.getContext = function () {
    const cv = this;
    const target = {
      canvas: cv, fillStyle: "#000000", strokeStyle: "#000000", font: "16px sans-serif",
      fillRect() {}, clearRect() {}, strokeRect() {}, drawImage() {}, beginPath() {}, closePath() {}, moveTo() {}, lineTo() {},
      bezierCurveTo() {}, quadraticCurveTo() {}, arc() {}, ellipse() {}, rect() {}, fill() {}, stroke() {}, clip() {},
      save() {}, restore() {}, translate() {}, scale() {}, rotate() {}, transform() {}, setTransform() {},
      fillText() {}, strokeText() {},
      measureText(t) { return { width: String(t || "").length * 8, actualBoundingBoxAscent: 10, actualBoundingBoxDescent: 2 }; },
      getImageData(x, y, w, h) {
        const ww = Math.max(1, w || cv.width || 1), hh = Math.max(1, h || cv.height || 1);
        const data = new Uint8ClampedArray(ww * hh * 4);
        for (let i = 0; i < ww * hh; i++) { data[i * 4] = 120; data[i * 4 + 1] = 80; data[i * 4 + 2] = 30; data[i * 4 + 3] = 255; }
        return { data };
      },
      putImageData() {},
    };
    return new Proxy(target, { get(t, p) { return p in t ? t[p] : () => {}; }, set(t, p, v) { t[p] = v; return true; } });
  };
  proto.toDataURL = function (mime, q) {
    if (toDataURLImpl) return toDataURLImpl(this, mime, q);
    return "data:image/png;base64," + "A".repeat(1024);
  };
  return () => { proto.getContext = origGetContext; proto.toDataURL = origToDataURL; };
}

// ---------------------------------------------------------------------------
// P1-1: unified per-component URL normalization accepted by java.net.URI
// ---------------------------------------------------------------------------

test("P1-1: toNativeUri/safeSourceUrl encode path brackets, extra fragment '#', bad '%' and RFC3986-delimiters; IPv6 host preserved", () => {
  const cases = [
    ["https://example.com/wiki/Foo_[bar]", "https://example.com/wiki/Foo_%5Bbar%5D"],
    ["https://example.com/a#x#y", "https://example.com/a#x%23y"],
    ["https://example.com/a%b", "https://example.com/a%25b"],
    ["https://example.com/a?q=a|b", "https://example.com/a?q=a%7Cb"],
    ["https://example.com/a?q=a^b`c{d}e\\f", "https://example.com/a?q=a%5Eb%60c%7Bd%7De%5Cf"],
    ["https://example.com/a[b]?x=[1]#f[2]#z", "https://example.com/a%5Bb%5D?x=%5B1%5D#f%5B2%5D%23z"],
    ["https://[::1]/a", "https://[::1]/a"],
    ["https://example.com:8080/a?x=1#f", "https://example.com:8080/a?x=1#f"],
    ["https://example.com/a%20b?x=%zz", "https://example.com/a%20b?x=%25zz"],
    ["https://example.com/a#a%23b", "https://example.com/a#a%23b"],
  ];
  for (const [raw, expected] of cases) {
    assert.equal(toNativeUri(new URL(raw)), expected, `toNativeUri ${raw}`);
    assert.equal(safeSourceUrl(raw), expected, `safeSourceUrl ${raw}`);
  }
  // Contract invariants retained: no bare '%' escapes, no controls/space, credentials and non-http rejected.
  assert.equal(toNativeUri(new URL("https://user:pass@example.com/")), null);
  assert.equal(safeSourceUrl("https://user:pass@example.com/"), "");
  assert.equal(safeSourceUrl("file:///etc/passwd"), "");
  for (const [raw] of cases) {
    const value = safeSourceUrl(raw);
    assert.doesNotMatch(value, /%(?![0-9A-Fa-f]{2})/, `no malformed % in ${value}`);
    assert.doesNotMatch(value, /[\u0000-\u0020\u007f]/, `no controls/space in ${value}`);
  }

  // Visible links in a page use the same normalized URI.
  const dom = new JSDOM(`<body><a id="a" href="https://example.com/wiki/Foo_[bar]?q=a|b#x#y">wiki</a></body>`,
    { url: "https://example.test/page", pretendToBeVisual: true });
  try {
    const a = dom.window.document.getElementById("a");
    a.getBoundingClientRect = () => rect(10, 10, 100, 20);
    const links = collectStructuredLinks(dom.window.document, dom.window, 390, 200);
    const uri = links.links.find(l => l.action.type === "uri")?.action.uri;
    assert.equal(uri, "https://example.com/wiki/Foo_%5Bbar%5D?q=a%7Cb#x%23y");
  } finally {
    dom.window.close();
  }
});

// ---------------------------------------------------------------------------
// P1-2: non-zero initial scroll must not shift fixed elements into document depth
// ---------------------------------------------------------------------------

test("P1-2: structured capture measures at scroll 0 so fixed header y == viewport top (20), not scrollY+top (160)", async () => {
  const dom = new JSDOM(`<!doctype html><html><head></head><body style="margin:0">
    <div id="fx" style="position:fixed;top:20px;left:10px;width:200px;height:24px">FIXED HEADER</div>
    <p id="p">Body paragraph text</p>
  </body></html>`, { url: "https://example.test/page", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  let curX = 0, curY = 0;
  Object.defineProperty(view, "scrollX", { configurable: true, get: () => curX });
  Object.defineProperty(view, "scrollY", { configurable: true, get: () => curY });
  view.scrollTo = (x, y) => { curX = x; curY = y; };
  setMetrics(document.documentElement, { scrollWidth: 400, scrollHeight: 1200, clientWidth: 400, clientHeight: 300 });
  setMetrics(document.body, { scrollWidth: 400, scrollHeight: 1200, clientWidth: 400, clientHeight: 300 });
  setMetrics(view, { innerWidth: 400, innerHeight: 300 });
  document.documentElement.getBoundingClientRect = () => rect(0, 0, 400, 1200);
  document.body.getBoundingClientRect = () => rect(0, -curY, 400, 1200);
  const fx = document.getElementById("fx");
  const p = document.getElementById("p");
  for (const el of [fx, p]) {
    if (!el.style.fontSize) el.style.fontSize = "16px";
    if (!el.style.color) el.style.color = "#111111";
  }
  // Fixed boxes keep their viewport coordinates regardless of scroll.
  fx.getBoundingClientRect = () => rect(10, 20, 200, 24);
  p.getBoundingClientRect = () => rect(10, 100 - curY, 300, 24);
  installRangeMock(document);
  view.scrollTo(0, 140);
  try {
    const result = await captureStructuredDocument(document, {});
    const elements = result.contract.pages.flatMap(page => page.blocks).flatMap(block => block.elements || []);
    const fixedText = elements.find(el => el.type === "text" && el.text.includes("FIXED HEADER"));
    const bodyText = elements.find(el => el.type === "text" && el.text.includes("Body paragraph"));
    assert.ok(fixedText, "fixed header text present");
    assert.ok(bodyText, "body text present");
    assert.equal(fixedText.y, 20, "fixed header stays at document y=20 (not 20+140)");
    assert.equal(bodyText.y, 100, "in-flow text keeps its document y");
    assert.equal(view.scrollY, 140, "original scroll restored after capture");
  } finally {
    dom.window.close();
  }
});

test("P1-2: visual-complete document strategy converts fixed at scroll 0 so frame 1 places it at viewport top 20 (not 160)", async () => {
  const dom = new JSDOM(`<!doctype html><html><body style="margin:0">
    <div id="fx" style="position:fixed;top:20px;left:30px;width:100px;height:30px">fx</div>
    <p>body text</p>
  </body></html>`, { url: "https://example.test/page", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  let curX = 0, curY = 0;
  Object.defineProperty(view, "scrollX", { configurable: true, get: () => curX });
  Object.defineProperty(view, "scrollY", { configurable: true, get: () => curY });
  view.scrollTo = (x, y) => { curX = x; curY = y; };
  setMetrics(document.documentElement, { scrollWidth: 400, scrollHeight: 1200, clientWidth: 400, clientHeight: 300 });
  setMetrics(document.body, { scrollWidth: 400, scrollHeight: 1200, clientWidth: 400, clientHeight: 300 });
  setMetrics(view, { innerWidth: 400, innerHeight: 300 });
  document.documentElement.getBoundingClientRect = () => rect(0, 0, 400, 1200);
  document.body.getBoundingClientRect = () => rect(0, -curY, 400, 1200);
  const fx = document.getElementById("fx");
  fx.style.fontSize = "16px";
  fx.style.color = "#111111";
  fx.getBoundingClientRect = () => {
    if (fx.style.position !== "absolute") return rect(30, 20, 100, 30);
    const left = Number.parseFloat(fx.style.left) || 0;
    const top = Number.parseFloat(fx.style.top) || 0;
    const width = Number.parseFloat(fx.style.width) || 100;
    const height = Number.parseFloat(fx.style.height) || 30;
    return rect(left - curX, top - curY, width, height);
  };
  installRangeMock(document);
  view.scrollTo(25, 140);
  const restoreCanvas = installCanvasMock(view);
  const fixedTops = [];
  const provider = {
    calls: [], surfaceKind: "chrome-cdp",
    async captureViewport(req) {
      this.calls.push(req);
      fixedTops.push({ scrollY: req.scrollY, position: fx.style.position, top: Number.parseFloat(fx.style.top) });
      return {
        dataUrl: `data:image/png;frame-${this.calls.length}`, width: 400, height: 300,
        scrollX: req.scrollX || 0, scrollY: req.scrollY, viewportWidth: 400, viewportHeight: 300,
      };
    },
  };
  try {
    await captureVisualCompleteDocument(document, {
      trustedRasterProvider: provider, contentWidth: 400, contentHeightPt: 300,
      sleepMs: async () => {}, decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 300 }),
    });
    assert.ok(fixedTops.length >= 1);
    assert.equal(fixedTops[0].scrollY, 0, "first frame starts at document top");
    assert.equal(fixedTops[0].position, "absolute");
    assert.equal(fixedTops[0].top, 20, "fixed element converted to document y=20, not scrollY+top=160");
    assert.equal(fixedTops[0].top, 20, "no 160 offset from non-zero initial scroll");
    assert.equal(view.scrollX, 25, "horizontal scroll restored");
    assert.equal(view.scrollY, 140, "vertical scroll restored");
  } finally {
    restoreCanvas();
    dom.window.close();
  }
});

// ---------------------------------------------------------------------------
// P2-4: continuation clone prunes a single wrapper's visible children
// ---------------------------------------------------------------------------

test("P2-4: single-wrapper scroll panel continuation contains hidden text only (no duplicated visible text)", () => {
  const longText = "支持正文完整内容 ".repeat(12);
  const dom = new JSDOM(`<html><body>
    <div id="panel" style="overflow-y:auto">
      <div id="wrapper"><p id="visible">VISIBLE-TEXT ${longText}</p><p id="hidden">HIDDEN-TEXT ${longText}</p></div>
    </div>
    <div id="footer" style="position:absolute">底部导航</div>
  </body></html>`, { pretendToBeVisual: true });
  const win = dom.window, doc = win.document;
  const panel = doc.getElementById("panel"), wrapper = doc.getElementById("wrapper");
  const visible = doc.getElementById("visible"), hidden = doc.getElementById("hidden"), footer = doc.getElementById("footer");
  setMetrics(win, { innerWidth: 800, innerHeight: 600, scrollX: 0, scrollY: 0 });
  setMetrics(doc.documentElement, { clientWidth: 800, clientHeight: 600, scrollWidth: 800, scrollHeight: 1200 });
  setMetrics(doc.body, { clientWidth: 800, clientHeight: 600, scrollWidth: 800, scrollHeight: 1200 });
  doc.documentElement.getBoundingClientRect = () => box(0, 0, 800, 1200);
  doc.body.getBoundingClientRect = () => box(0, 0, 800, 1200);
  panel.getBoundingClientRect = () => box(100, 100, 300, 200); // fold at y=300
  setMetrics(panel, { clientWidth: 300, clientHeight: 200, scrollWidth: 300, scrollHeight: 500 });
  wrapper.getBoundingClientRect = () => box(100, 100, 300, 400);
  visible.getBoundingClientRect = () => box(100, 100, 300, 100); // fully above fold
  hidden.getBoundingClientRect = () => box(100, 300, 300, 200); // fully below fold
  footer.getBoundingClientRect = () => box(100, 340, 300, 40);
  mockStyle(win, (node) => {
    if (node === panel || node.getAttribute?.("data-pdf-blitzkrieg-continuation") !== null) {
      return {
        display: "block", visibility: "visible", opacity: "1", position: "static",
        overflowY: "auto", overflowX: "hidden", overflow: "auto hidden",
        width: "300px", boxSizing: "content-box", fontSize: "16px", lineHeight: "24px",
        color: "rgb(17, 17, 17)", zIndex: "2", backgroundImage: "none", backgroundColor: "rgba(0, 0, 0, 0)",
      };
    }
    return {
      display: "block", visibility: "visible", opacity: "1", position: node === footer ? "absolute" : "static",
      overflowX: "visible", overflowY: "visible", overflow: "visible", zIndex: "0",
      backgroundImage: "none", backgroundColor: "rgba(0, 0, 0, 0)",
    };
  });
  const exp = appendScrollPanelContinuationsForCapture(doc);
  try {
    assert.equal(exp.count, 1);
    assert.deepEqual(exp.forcedBreaks, [380]);
    assert.equal(exp.losses.length, 0);
    const clone = doc.querySelector('[data-pdf-blitzkrieg-continuation="1"]');
    assert.ok(clone, "continuation clone exists");
    assert.ok(clone.textContent.includes("HIDDEN-TEXT"), "hidden text preserved");
    assert.ok(!clone.textContent.includes("VISIBLE-TEXT"), "visible wrapper child is not copied to continuation");
    assert.equal(doc.querySelectorAll("#visible, #panel #visible").length, 1, "original visible node still exists once");
  } finally {
    exp.restore();
  }
  assert.equal(doc.querySelectorAll('[data-pdf-blitzkrieg-continuation="1"]').length, 0);
  dom.window.close();
});

test("P2-4: wrapper whose only content straddles the fold is skipped with CONTINUATION_UNSUPPORTED loss, never cloned", () => {
  const longText = "支持正文完整内容 ".repeat(12);
  const dom = new JSDOM(`<html><body>
    <div id="panel" style="overflow-y:auto"><div id="wrapper"><p id="straddle">${longText}</p></div></div>
  </body></html>`, { pretendToBeVisual: true });
  const win = dom.window, doc = win.document;
  const panel = doc.getElementById("panel"), wrapper = doc.getElementById("wrapper"), straddle = doc.getElementById("straddle");
  setMetrics(win, { innerWidth: 800, innerHeight: 600, scrollX: 0, scrollY: 0 });
  setMetrics(doc.documentElement, { clientWidth: 800, clientHeight: 600, scrollWidth: 800, scrollHeight: 1000 });
  setMetrics(doc.body, { clientWidth: 800, clientHeight: 600, scrollWidth: 800, scrollHeight: 1000 });
  doc.documentElement.getBoundingClientRect = () => box(0, 0, 800, 1000);
  doc.body.getBoundingClientRect = () => box(0, 0, 800, 1000);
  panel.getBoundingClientRect = () => box(100, 100, 300, 200);
  setMetrics(panel, { clientWidth: 300, clientHeight: 200, scrollWidth: 300, scrollHeight: 500 });
  wrapper.getBoundingClientRect = () => box(100, 100, 300, 400);
  straddle.getBoundingClientRect = () => box(100, 220, 300, 280); // straddles fold at 300, leaf node
  mockStyle(win, (node) => {
    if (node === panel || node.getAttribute?.("data-pdf-blitzkrieg-continuation") !== null) {
      return { display: "block", visibility: "visible", opacity: "1", position: "static", overflowY: "auto", overflowX: "hidden", overflow: "auto hidden", width: "300px", boxSizing: "content-box", fontSize: "16px" };
    }
    return { display: "block", visibility: "visible", opacity: "1", position: "static", overflowX: "visible", overflowY: "visible", overflow: "visible" };
  });
  const exp = appendScrollPanelContinuationsForCapture(doc);
  try {
    assert.equal(exp.count, 0, "unsafe wrapper is not cloned");
    assert.equal(doc.querySelectorAll('[data-pdf-blitzkrieg-continuation="1"]').length, 0);
    const loss = exp.losses.find(l => l.code === "CONTINUATION_UNSUPPORTED");
    assert.ok(loss, "unsupported continuation is ledgered");
    assert.equal(loss.count, 1);
    assert.ok(loss.bbox && loss.bbox.width > 0 && loss.bbox.height > 0);
  } finally {
    exp.restore();
  }
  dom.window.close();
});

// ---------------------------------------------------------------------------
// P2-5: overflow panels skipped by continuation are always ledgered
// ---------------------------------------------------------------------------

test("P2-5: 7x-height overflow panel is skipped with accurate SCROLL_PANEL_OVERFLOW_DROPPED loss (no silent drop)", async () => {
  const longText = "隐藏面板正文内容 ".repeat(40);
  const dom = new JSDOM(`<html><body>
    <div id="panel" style="overflow-y:auto"><p id="child">${longText}</p></div>
  </body></html>`, { pretendToBeVisual: true });
  const win = dom.window, doc = win.document;
  const panel = doc.getElementById("panel"), child = doc.getElementById("child");
  setMetrics(win, { innerWidth: 800, innerHeight: 600, scrollX: 0, scrollY: 0 });
  setMetrics(doc.documentElement, { clientWidth: 800, clientHeight: 600, scrollWidth: 800, scrollHeight: 1000 });
  setMetrics(doc.body, { clientWidth: 800, clientHeight: 600, scrollWidth: 800, scrollHeight: 1000 });
  doc.documentElement.getBoundingClientRect = () => box(0, 0, 800, 1000);
  doc.body.getBoundingClientRect = () => box(0, 0, 800, 1000);
  panel.getBoundingClientRect = () => box(100, 100, 300, 200);
  setMetrics(panel, { clientWidth: 300, clientHeight: 200, scrollWidth: 300, scrollHeight: 5000 }); // 7x height
  child.getBoundingClientRect = () => box(100, 100, 300, 5000);
  mockStyle(win, (node) => {
    if (node === panel) {
      return { display: "block", visibility: "visible", opacity: "1", position: "static", overflowY: "auto", overflowX: "hidden", overflow: "auto hidden", width: "300px", boxSizing: "content-box", fontSize: "16px" };
    }
    return { display: "block", visibility: "visible", opacity: "1", position: "static", overflowX: "visible", overflowY: "visible", overflow: "visible" };
  });
  const exp = appendScrollPanelContinuationsForCapture(doc);
  try {
    assert.equal(exp.count, 0, "7x-height panel exceeds the 6x+400px cap");
    const loss = exp.losses.find(l => l.code === "SCROLL_PANEL_OVERFLOW_DROPPED");
    assert.ok(loss, "skipped panel must be ledgered");
    assert.equal(loss.count, 1);
    assert.deepEqual(loss.bbox, { x: 100, y: 100, width: 300, height: 200 });
    assert.match(loss.reason, /5000px/);
    assert.match(loss.reason, /6x\+400px/);
  } finally {
    exp.restore();
  }
  dom.window.close();
});

// ---------------------------------------------------------------------------
// P2-8: viewport-sequence fixed text/headings layer appears once on every page
// ---------------------------------------------------------------------------

test("P2-8: viewport-sequence fixed header text and heading appear once per page and are not duplicated on page 1", async () => {
  const dom = new JSDOM(`<!doctype html><html><head></head><body style="margin:0">
    <div id="bar" style="position:fixed;top:10px;left:0;width:400px;height:24px"><h1 id="ht">FIXED_TITLE</h1><span id="st">FIXED_HEADER</span></div>
    <p id="bodyp">BODY_TEXT</p>
  </body></html>`, { url: "https://example.test/page", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  let curX = 0, curY = 0;
  Object.defineProperty(view, "scrollX", { configurable: true, get: () => curX });
  Object.defineProperty(view, "scrollY", { configurable: true, get: () => curY });
  view.scrollTo = (x, y) => { curX = x; curY = y; };
  setMetrics(document.documentElement, { scrollWidth: 400, scrollHeight: 1200, clientWidth: 400, clientHeight: 300 });
  setMetrics(document.body, { scrollWidth: 400, scrollHeight: 1200, clientWidth: 400, clientHeight: 300 });
  setMetrics(view, { innerWidth: 400, innerHeight: 300 });
  document.documentElement.getBoundingClientRect = () => rect(0, 0, 400, 1200);
  document.body.getBoundingClientRect = () => rect(0, -curY, 400, 1200);
  const bar = document.getElementById("bar");
  const ht = document.getElementById("ht");
  const st = document.getElementById("st");
  const bodyp = document.getElementById("bodyp");
  for (const el of [bar, ht, st, bodyp]) {
    if (!el.style.fontSize) el.style.fontSize = "16px";
    if (!el.style.color) el.style.color = "#111111";
  }
  // Fixed layer stays at viewport y=10 regardless of scroll; in-flow paragraph sits at docY=200.
  bar.getBoundingClientRect = () => rect(0, 10, 400, 24);
  ht.getBoundingClientRect = () => rect(0, 10, 400, 24);
  st.getBoundingClientRect = () => rect(0, 10, 400, 24);
  bodyp.getBoundingClientRect = () => rect(10, 200 - curY, 300, 24);
  installRangeMock(document);
  const restoreCanvas = installCanvasMock(view);
  let frameIdx = 0;
  const provider = {
    surfaceKind: "chrome-cdp",
    async captureViewport(req) {
      frameIdx++;
      return {
        dataUrl: `data:image/png;f${frameIdx}`, width: 400, height: 300,
        scrollX: req.scrollX || 0, scrollY: req.scrollY, viewportWidth: 400, viewportHeight: 300,
      };
    },
  };
  try {
    const result = await captureVisualCompleteDocument(document, {
      envelopeStrategy: "viewport-sequence", maxPages: 4,
      trustedRasterProvider: provider, contentWidth: 400, contentHeightPt: 300,
      sleepMs: async () => {}, decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 300 }),
    });
    const pages = result.contract.pages;
    assert.equal(pages.length, 4, "4 viewport pages");
    for (let i = 0; i < pages.length; i++) {
      const layout = pages[i].blocks[0];
      const texts = layout.elements.filter(el => el.type === "text");
      const fixed = texts.filter(el => el.text.includes("FIXED_HEADER"));
      assert.equal(fixed.length, 1, `page ${i} has fixed header text exactly once (got ${JSON.stringify(fixed)})`);
      assert.equal(Math.round(fixed[0].y), 10, `page ${i} fixed text sits at local viewport top 10`);
      const body = texts.filter(el => el.text.includes("BODY_TEXT"));
      if (i === 0) assert.equal(body.length, 1, "page 1 contains body text");
      else assert.equal(body.length, 0, `page ${i} does not repeat flow text`);
      const headings = layout.headings.filter(h => h.text.includes("FIXED_TITLE"));
      assert.equal(headings.length, 1, `page ${i} has fixed heading exactly once`);
      assert.equal(Math.round(headings[0].y), 10, `page ${i} fixed heading at local y=10`);
    }
  } finally {
    restoreCanvas();
    dom.window.close();
  }
});

// ---------------------------------------------------------------------------
// P3-9: classifyFontFamily follows CSS fallback order
// ---------------------------------------------------------------------------

test("P3-9: classifyFontFamily respects CSS first-usable-family order", () => {
  const cases = [
    ['Arial, "Times New Roman", serif', "sans-serif"],
    ['"Inter", Georgia, serif', "sans-serif"],
    ['"Brand Sans", Georgia, serif', "serif"],
    ['Arial, "Courier New", monospace', "sans-serif"],
    ['"Times New Roman", Arial, sans-serif', "serif"],
    ['"Times New Roman", "Courier New", monospace', "serif"],
    ['"Courier New", Georgia, serif', "monospace"],
    ['"Brand", sans-serif', "sans-serif"],
    ['"Brand", monospace', "monospace"],
    ['serif', "serif"],
    ['ui-monospace', "monospace"],
    ['"Brand Webfont"', "sans-serif"],
    ['', "sans-serif"],
  ];
  for (const [families, expected] of cases) {
    assert.equal(classifyFontFamily(families), expected, `classifyFontFamily(${JSON.stringify(families)})`);
  }
});
