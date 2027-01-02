// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
// PR #7 第八轮审查修复 TS 回归集（#159 currentColor 保留、#160 祖先 overflow 裁剪交集）。
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import structured from "./.build/structured.cjs";
import raster from "./.build/raster-capture.cjs";

const { captureStructuredDocument, collectLayoutFormFields } = structured;
const { captureVisualCompleteDocument } = raster;

function rect(left, top, width, height) {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top };
}

function installRangeMock(document, charW = 8) {
  document.createRange = () => {
    let node = null, start = 0, end = 0, whole = true;
    const computeRects = () => {
      if (!node || node.nodeType !== 3) return [];
      const parent = node.parentElement;
      if (!parent) return [];
      const base = parent.getBoundingClientRect();
      const value = node.textContent || "";
      const from = whole ? 0 : Math.max(0, Math.min(value.length, start));
      const to = whole ? value.length : Math.max(from, Math.min(value.length, end));
      const w = Math.max(0.5, (to - from) * charW);
      return [rect(base.left + from * charW, base.top, w, Math.max(1, base.height))];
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

function makeDom(bodyHtml, { width = 400, height = 900, vpHeight = 400, url = "https://example.test/page" } = {}) {
  const dom = new JSDOM(`<!doctype html><html><head></head><body style="margin:0">${bodyHtml}</body></html>`, {
    url, pretendToBeVisual: true,
  });
  const { document, window: view } = dom.window;
  let curX = 0, curY = 0;
  Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => width });
  Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => width });
  Object.defineProperty(document.documentElement, "scrollHeight", { configurable: true, get: () => height });
  Object.defineProperty(document.body, "scrollHeight", { configurable: true, get: () => height });
  Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, get: () => width });
  Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, get: () => vpHeight });
  Object.defineProperty(view, "innerWidth", { configurable: true, get: () => width });
  Object.defineProperty(view, "innerHeight", { configurable: true, get: () => vpHeight });
  Object.defineProperty(view, "scrollX", { configurable: true, get: () => curX });
  Object.defineProperty(view, "scrollY", { configurable: true, get: () => curY });
  view.scrollTo = (x, y) => { curX = x; curY = y; };
  document.documentElement.getBoundingClientRect = () => rect(0, 0, width, height);
  document.body.getBoundingClientRect = () => rect(0, -view.scrollY, width, height);
  for (const el of document.querySelectorAll("body *")) {
    if (el.tagName === "STYLE" || el.tagName === "SCRIPT") continue;
    if (!el.style.fontSize) el.style.fontSize = "16px";
    if (!el.style.color) el.style.color = "#111111";
    if (!el.style.width) el.style.width = "200px";
    if (!el.style.height) el.style.height = "24px";
    el.getBoundingClientRect = () => rect(10, 20 - view.scrollY, 200, 24);
  }
  installRangeMock(document);
  return { dom, document, view };
}

function installCanvasMock(view, { onFillText } = {}) {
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
      fillText(t) { if (onFillText) onFillText(String(t)); },
      strokeText() {},
      measureText(t) { return { width: String(t || "").length * 8, actualBoundingBoxAscent: 10, actualBoundingBoxDescent: 2 }; },
      getImageData(x, y, w, h) {
        const ww = Math.max(1, w || cv.width || 1), hh = Math.max(1, h || cv.height || 1);
        const data = new Uint8ClampedArray(ww * hh * 4);
        for (let i = 0; i < ww * hh; i++) { data[i * 4] = 120; data[i * 4 + 1] = 80; data[i * 4 + 2] = 30; data[i * 4 + 3] = 255; }
        return { data };
      },
    };
    return new Proxy(target, { get(t, p) { return p in t ? t[p] : () => {}; }, set(t, p, v) { t[p] = v; return true; } });
  };
  proto.toDataURL = function () { return "data:image/png;base64," + "A".repeat(1024); };
  return () => { proto.getContext = origGetContext; proto.toDataURL = origToDataURL; };
}

function simpleRasterProvider({ width = 400, vpH = 400, onCall, throwOnCall } = {}) {
  const calls = [];
  return {
    calls, surfaceKind: "chrome-cdp",
    async captureViewport(req) {
      calls.push(req);
      if (onCall) await onCall(req, calls.length);
      if (throwOnCall) throw new Error("SIMULATED_CAPTURE_FAILURE");
      return { dataUrl: `data:image/png;frame-${calls.length}`, width, height: vpH, scrollX: 0, scrollY: req.scrollY, viewportWidth: width, viewportHeight: vpH };
    },
  };
}

const allFormFields = (contract) => contract.pages.flatMap(p => p.blocks).flatMap(b => b.formFields || []);
const allTextElements = (contract) => contract.pages.flatMap(p => p.blocks).flatMap(b => (b.elements || []).filter(e => e.type === "text"));
const isTransparent = (v) => v === "transparent" || v === "rgba(0, 0, 0, 0)" || v === "rgba(0,0,0,0)";

test("#159 currentColor border/outline/background/box-shadow and color preserved while text-fill+caret masked, inline styles/priorities restored", async () => {
  const { dom, document, view } = makeDom(`
    <input id="redBox" name="red_box" type="text" value="SECRET_RED_VALUE"
      style="color:red;border:2px solid currentColor;outline:3px solid currentColor;box-shadow:1px 1px 0 currentColor;background-color:#fff3cd;width:180px;height:28px;font-size:16px;-webkit-text-fill-color:#223344;caret-color:#445566">
    <input id="curBg" name="cur_bg" type="text" value="CURRENT_BG_VAL"
      style="color:#ff0000;background-color:currentColor;border:1px solid currentColor;width:180px;height:28px;font-size:16px">
  `, { width: 400, height: 800, vpHeight: 400 });
  const redBox = document.getElementById("redBox");
  const curBg = document.getElementById("curBg");
  redBox.getBoundingClientRect = () => rect(20, 40, 180, 28);
  curBg.getBoundingClientRect = () => rect(20, 90, 180, 28);

  const cs = (el) => view.getComputedStyle(el);
  const before = {
    redColor: cs(redBox).color, redBorderColor: cs(redBox).borderTopColor, redBorderWidth: cs(redBox).borderTopWidth,
    redOutlineColor: cs(redBox).outlineColor, redOutlineStyle: cs(redBox).outlineStyle,
    redShadow: cs(redBox).boxShadow, redBg: cs(redBox).backgroundColor,
    curBgBg: cs(curBg).backgroundColor, curBgBorderColor: cs(curBg).borderTopColor,
  };
  assert.equal(before.redColor, "rgb(255, 0, 0)");
  const inlineBefore = {
    fill: redBox.style.getPropertyValue("-webkit-text-fill-color"), fillPri: redBox.style.getPropertyPriority("-webkit-text-fill-color"),
    caret: redBox.style.getPropertyValue("caret-color"), caretPri: redBox.style.getPropertyPriority("caret-color"),
    color: redBox.style.getPropertyValue("color"), colorPri: redBox.style.getPropertyPriority("color"),
  };

  const during = [];
  const restoreCanvas = installCanvasMock(view);
  try {
    await captureVisualCompleteDocument(document, {
      trustedRasterProvider: simpleRasterProvider({
        width: 400, vpH: 400,
        onCall: () => {
          during.push({
            redColor: cs(redBox).color, redFill: cs(redBox).getPropertyValue("-webkit-text-fill-color"),
            redCaretInline: redBox.style.getPropertyValue("caret-color"),
            redBorderColor: cs(redBox).borderTopColor, redBorderWidth: cs(redBox).borderTopWidth,
            redOutlineColor: cs(redBox).outlineColor, redOutlineStyle: cs(redBox).outlineStyle,
            redShadow: cs(redBox).boxShadow, redBg: cs(redBox).backgroundColor,
            curBgBg: cs(curBg).backgroundColor, curBgBorderColor: cs(curBg).borderTopColor,
          });
        },
      }),
      contentWidth: 400, contentHeightPt: 400, sleepMs: async () => {},
      decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 400 }),
    });
    assert.ok(during.length > 0);
    for (const s of during) {
      assert.equal(s.redColor, "rgb(255, 0, 0)", "color:red must stay red during screenshot (#159)");
      assert.ok(isTransparent(s.redFill), `glyph fill must be transparent during screenshot, got ${s.redFill}`);
      assert.equal(s.redCaretInline, "transparent", "caret-color inline transparent during screenshot");
      assert.equal(s.redBorderColor, before.redBorderColor, "currentColor border color must not change during screenshot");
      assert.equal(s.redBorderWidth, "2px");
      assert.ok(!isTransparent(s.redBorderColor));
      assert.equal(s.redOutlineColor, before.redOutlineColor, "currentColor outline color must not change during screenshot");
      assert.equal(s.redOutlineStyle, before.redOutlineStyle);
      assert.equal(s.redShadow, before.redShadow, "box-shadow must not change during screenshot");
      assert.equal(s.redBg, before.redBg, "background-color must not change during screenshot");
      assert.equal(s.curBgBg, before.curBgBg, "background-color:currentColor must not become transparent");
      assert.ok(!isTransparent(s.curBgBg));
      assert.equal(s.curBgBorderColor, before.curBgBorderColor);
    }
    // Full inline value AND priority restoration.
    assert.equal(redBox.style.getPropertyValue("-webkit-text-fill-color"), inlineBefore.fill);
    assert.equal(redBox.style.getPropertyPriority("-webkit-text-fill-color"), inlineBefore.fillPri);
    assert.equal(redBox.style.getPropertyValue("caret-color"), inlineBefore.caret);
    assert.equal(redBox.style.getPropertyPriority("caret-color"), inlineBefore.caretPri);
    assert.equal(redBox.style.getPropertyValue("color"), inlineBefore.color);
    assert.equal(redBox.style.getPropertyPriority("color"), inlineBefore.colorPri);
    assert.equal(curBg.style.getPropertyValue("-webkit-text-fill-color"), "");
    assert.equal(curBg.style.getPropertyValue("caret-color"), "");
    assert.equal(cs(redBox).color, "rgb(255, 0, 0)");

    // Rejection path (provider throws) also restores styles in finally.
    await assert.rejects(captureVisualCompleteDocument(document, {
      trustedRasterProvider: simpleRasterProvider({ width: 400, vpH: 400, throwOnCall: true }),
      contentWidth: 400, contentHeightPt: 400, sleepMs: async () => {},
      decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 400 }),
    }), /SIMULATED_CAPTURE_FAILURE/);
    assert.equal(redBox.style.getPropertyValue("-webkit-text-fill-color"), inlineBefore.fill);
    assert.equal(redBox.style.getPropertyPriority("-webkit-text-fill-color"), inlineBefore.fillPri);
    assert.equal(redBox.style.getPropertyValue("caret-color"), inlineBefore.caret);
    assert.equal(redBox.style.getPropertyValue("color"), inlineBefore.color);
    assert.equal(cs(redBox).color, "rgb(255, 0, 0)");
    assert.equal(document.querySelector("[data-pdf-blitzkrieg-hide-ui]"), null);
  } finally {
    restoreCanvas();
    dom.window.close();
  }
});

function buildOverflowDom() {
  const { dom, document, view } = makeDom(`
    <div id="ghostBox" style="overflow:hidden;width:200px;height:40px;position:relative">
      <input id="ghostIn" name="ghost_in" type="text" value="GHOST_VALUE_999" style="position:relative;top:100px;width:120px;height:24px">
    </div>
    <div id="partBox" style="overflow:hidden;width:200px;height:30px;position:relative">
      <input id="partIn" name="part_in" type="text" value="PART_VALUE" style="position:relative;width:120px;height:24px">
    </div>
    <div id="partXBox" style="overflow-x:hidden;overflow-y:visible;width:80px;height:40px;position:relative">
      <input id="partXIn" name="part_x_in" type="text" value="PARTX_VAL" style="position:relative;width:120px;height:24px">
    </div>
    <input id="okIn" name="ok_in" type="text" value="OK_VALUE" style="width:120px;height:24px">
    <p>filler body text for pagination</p>
  `, { width: 400, height: 900, vpHeight: 400 });

  const setBox = (el, r, cw, ch) => {
    el.getBoundingClientRect = () => r;
    Object.defineProperty(el, "clientWidth", { configurable: true, value: cw });
    Object.defineProperty(el, "clientHeight", { configurable: true, value: ch });
    Object.defineProperty(el, "clientLeft", { configurable: true, value: 0 });
    Object.defineProperty(el, "clientTop", { configurable: true, value: 0 });
  };
  setBox(document.getElementById("ghostBox"), rect(20, 40, 200, 40), 200, 40);
  setBox(document.getElementById("ghostIn"), rect(20, 140, 120, 24), 120, 24); // [140,164) outside [40,80)
  setBox(document.getElementById("partBox"), rect(20, 100, 200, 30), 200, 30);
  setBox(document.getElementById("partIn"), rect(20, 90, 120, 24), 120, 24); // [90,114) ∩ [100,130) = [100,114) h=14
  setBox(document.getElementById("partXBox"), rect(20, 200, 80, 40), 80, 40);
  setBox(document.getElementById("partXIn"), rect(50, 200, 120, 24), 120, 24); // [50,170) ∩ [20,100) = [50,100) w=50
  setBox(document.getElementById("okIn"), rect(20, 300, 120, 24), 120, 24);
  return { dom, document, view };
}

test("#160 collectLayoutFormFields intersects ancestor overflow clip (empty omitted + loss, partial intersection kept)", () => {
  const { dom, document } = buildOverflowDom();
  try {
    const r = collectLayoutFormFields(document, {});
    const byName = Object.fromEntries(r.items.map(i => [i.field.name, i]));
    assert.ok(!("ghost_in" in byName), "fully overflow-clipped control must NOT be exported");
    assert.ok(!r.textFieldElements.includes(document.getElementById("ghostIn")), "ghost control not in textFieldElements (mask candidates)");
    assert.ok(byName.part_in && byName.part_x_in && byName.ok_in);
    const p1 = byName.part_in;
    assert.equal(p1.docY, 100);
    assert.equal(p1.heightCss, 14);
    assert.deepEqual([p1.field.rect.x, p1.field.rect.y, p1.field.rect.width, p1.field.rect.height], [20, 100, 120, 14]);
    const p2 = byName.part_x_in;
    assert.equal(p2.field.rect.x, 50);
    assert.equal(p2.field.rect.width, 50);
    assert.equal(byName.ok_in.field.rect.width, 120);
    const ovLoss = r.unsupported.find(u => u.reason.includes("ancestor overflow"));
    assert.ok(ovLoss && ovLoss.bbox && ovLoss.bbox.width > 0 && ovLoss.bbox.height > 0, `overflow clip omission loss with positive bbox required: ${JSON.stringify(r.unsupported)}`);
  } finally {
    dom.window.close();
  }
});

test("#160 structured mode: ghost control neither field nor static text; partial fields emit only clipped rect", async () => {
  const { dom, document } = buildOverflowDom();
  try {
    const res = await captureStructuredDocument(document, {});
    const fields = allFormFields(res.contract);
    const texts = allTextElements(res.contract);
    assert.ok(!fields.some(f => f.name.startsWith("ghost_in")), `ghost_in must not appear in structured formFields: ${JSON.stringify(fields.map(f => f.name))}`);
    assert.ok(!texts.some(t => t.text.includes("GHOST_VALUE_999")), `fully clipped control must not leave static text: ${JSON.stringify(texts.map(t => t.text))}`);
    const part = fields.find(f => f.name.startsWith("part_in"));
    assert.ok(part, "part_in emitted as AcroForm field");
    assert.deepEqual([part.rect.x, part.rect.y, part.rect.width, part.rect.height], [20, 100, 120, 14], `part_in clipped rect, got ${JSON.stringify(part.rect)}`);
    const partX = fields.find(f => f.name.startsWith("part_x_in"));
    assert.ok(partX);
    assert.equal(partX.rect.x, 50);
    assert.equal(partX.rect.width, 50);
    assert.ok(fields.some(f => f.name.startsWith("ok_in")), "unclipped control still emitted");
    assert.ok(res.contract.losses.some(l => l.code === "UNSUPPORTED_INTERACTION" && l.reason.includes("ancestor overflow") && l.bbox && l.bbox.width > 0));
  } finally {
    dom.window.close();
  }
});

test("#160 raster mode: ghost control neither field nor mask candidate nor fallback fillText; partial fields emit clipped rect", async () => {
  const { dom, document, view } = buildOverflowDom();
  const ghostEl = document.getElementById("ghostIn");
  const partEl = document.getElementById("partIn");
  const fillTexts = [];
  const during = [];
  const restoreCanvas = installCanvasMock(view, { onFillText: (t) => fillTexts.push(t) });
  try {
    const res = await captureVisualCompleteDocument(document, {
      trustedRasterProvider: simpleRasterProvider({
        width: 400, vpH: 400,
        onCall: () => {
          during.push({
            ghostFillInline: ghostEl.style.getPropertyValue("-webkit-text-fill-color"),
            ghostColor: view.getComputedStyle(ghostEl).color,
            partFill: view.getComputedStyle(partEl).getPropertyValue("-webkit-text-fill-color"),
          });
        },
      }),
      contentWidth: 400, contentHeightPt: 400, sleepMs: async () => {},
      decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 400 }),
    });
    assert.ok(during.length > 0);
    for (const s of during) {
      assert.equal(s.ghostFillInline, "", "fully clipped control must NOT be masked (not in maskCandidates)");
      assert.ok(!isTransparent(s.ghostColor));
      assert.ok(isTransparent(s.partFill), "partially visible text control still masked for its visible area");
    }
    assert.ok(!fillTexts.some(t => t.includes("GHOST_VALUE_999")), `raster fallback must not draw ghost control value: ${fillTexts.slice(0, 10)}`);
    const fields = allFormFields(res.contract);
    assert.ok(!fields.some(f => f.name.startsWith("ghost_in")));
    const part = fields.find(f => f.name.startsWith("part_in"));
    assert.ok(part, `part_in emitted in raster mode: ${JSON.stringify(fields.map(f => f.name))}`);
    assert.equal(part.rect.y, 100);
    assert.equal(part.rect.height, 14);
    assert.equal(part.rect.width, 120);
    const partX = fields.find(f => f.name.startsWith("part_x_in"));
    assert.ok(partX);
    assert.equal(partX.rect.x, 50);
    assert.equal(partX.rect.width, 50);
    assert.ok(res.contract.losses.some(l => l.code === "UNSUPPORTED_INTERACTION" && l.reason.includes("ancestor overflow")));
    assert.equal(ghostEl.style.getPropertyValue("-webkit-text-fill-color"), "");
  } finally {
    restoreCanvas();
    dom.window.close();
  }
});
