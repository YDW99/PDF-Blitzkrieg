// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
// PR #7 第六轮审查修复 TS 回归集（#114/#115/#119/#120/#121/#122/#123/#127/#128/#129/#133/#134/#135/#136）。
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import structured from "./.build/structured.cjs";
import raster from "./.build/raster-capture.cjs";

const { captureStructuredDocument, collectLayoutFormFields, planStructuredSlices } = structured;
const { captureVisualCompleteDocument } = raster;

function rect(left, top, width, height) {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top };
}

function makeDom(bodyHtml, { width = 400, height = 900, vpHeight = 300, url = "https://example.test/page" } = {}) {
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
    el.getBoundingClientRect = () => rect(10, 20, 200, 24);
  }
  installRangeMock(document);
  return { dom, document, view };
}

function installRangeMock(document, charW = 8, bareNodeRects = new Map()) {
  document.createRange = () => {
    let node = null, start = 0, end = 0, whole = true;
    const computeRects = () => {
      if (!node) return [];
      if (node.nodeType === 3) {
        const parent = node.parentElement;
        const base = parent ? parent.getBoundingClientRect() : bareNodeRects.get(node);
        if (!base) return [];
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

function installCanvasMock(view, toDataURLImpl = null) {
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
    };
    return new Proxy(target, { get(t, p) { return p in t ? t[p] : () => {}; }, set(t, p, v) { t[p] = v; return true; } });
  };
  proto.toDataURL = function (mime, q) {
    if (toDataURLImpl) return toDataURLImpl(this, mime, q);
    return "data:image/png;base64," + "A".repeat(1024);
  };
  return () => { proto.getContext = origGetContext; proto.toDataURL = origToDataURL; };
}

function simpleRasterProvider({ width = 400, vpH = 300, onCall } = {}) {
  const calls = [];
  return {
    calls, surfaceKind: "chrome-cdp",
    async captureViewport(req) {
      calls.push(req);
      if (onCall) await onCall(req, calls.length);
      return {
        dataUrl: `data:image/png;frame-${calls.length}`, width, height: vpH,
        scrollX: req.scrollX || 0, scrollY: req.scrollY, viewportWidth: width, viewportHeight: vpH,
      };
    },
  };
}

/** 2D affine layout mock supporting translate(...) percentages/px and scale(...) with transform-origin 50% 50%. */
function installAffineBoxMock(el, view, { cbEl = null, cbDocLeft = 0, cbDocTop = 0, cbScale = 1, cbLayoutW = 200, cbLayoutH = 300 } = {}) {
  const parseScale = (t) => {
    if (!t || t === "none") return 1;
    const m = /scale\(\s*([-0-9.]+)/.exec(t);
    return m ? Number(m[1]) : 1;
  };
  if (cbEl) {
    cbEl.getBoundingClientRect = () => {
      const s = parseScale(cbEl.style.transform) || cbScale;
      return rect(cbDocLeft - view.scrollX, cbDocTop - view.scrollY, cbLayoutW * s, cbLayoutH * s);
    };
  }
  const untransformedSize = () => {
    const cs = view.getComputedStyle(el);
    const wAttr = Number.parseFloat(el.style.width) || 0;
    const hAttr = Number.parseFloat(el.style.height) || 0;
    const extraW = (Number.parseFloat(cs.paddingLeft) || 0) + (Number.parseFloat(cs.paddingRight) || 0) +
      (Number.parseFloat(cs.borderLeftWidth) || 0) + (Number.parseFloat(cs.borderRightWidth) || 0);
    const extraH = (Number.parseFloat(cs.paddingTop) || 0) + (Number.parseFloat(cs.paddingBottom) || 0) +
      (Number.parseFloat(cs.borderTopWidth) || 0) + (Number.parseFloat(cs.borderBottomWidth) || 0);
    const borderBoxW = cs.boxSizing === "border-box" ? wAttr : wAttr + extraW;
    const borderBoxH = cs.boxSizing === "border-box" ? hAttr : hAttr + extraH;
    return { w: Math.max(0, borderBoxW), h: Math.max(0, borderBoxH) };
  };
  const screenRect = () => {
    const { w, h } = untransformedSize();
    const L = Number.parseFloat(el.style.left) || 0;
    const T = Number.parseFloat(el.style.top) || 0;
    let cbOriginX, cbOriginY, s;
    if (cbEl) {
      const cbr = cbEl.getBoundingClientRect();
      const cbs = view.getComputedStyle(cbEl);
      s = parseScale(cbEl.style.transform) || cbScale;
      cbOriginX = cbr.left + (Number.parseFloat(cbs.borderLeftWidth) || 0) * s;
      cbOriginY = cbr.top + (Number.parseFloat(cbs.borderTopWidth) || 0) * s;
    } else if (el.style.position === "fixed") {
      cbOriginX = 0; cbOriginY = 0; s = 1;
    } else {
      cbOriginX = -view.scrollX; cbOriginY = -view.scrollY; s = 1;
    }
    const t = el.style.getPropertyValue("transform");
    let ox = 0, oy = 0;
    const tm = /translate\(\s*([-0-9.]+)(px|%)?\s*,\s*([-0-9.]+)(px|%)?\s*\)/.exec(t || "");
    if (tm) {
      ox += tm[2] === "%" ? (Number(tm[1]) / 100) * w : Number(tm[1]);
      oy += tm[4] === "%" ? (Number(tm[3]) / 100) * h : Number(tm[3]);
    }
    const selfScale = parseScale(t);
    if (selfScale !== 1) {
      ox += (w / 2) * (1 - selfScale);
      oy += (h / 2) * (1 - selfScale);
    }
    return rect(cbOriginX + s * (L + ox), cbOriginY + s * (T + oy), s * w * selfScale, s * h * selfScale);
  };
  Object.defineProperty(el, "offsetWidth", { configurable: true, get: () => untransformedSize().w });
  Object.defineProperty(el, "offsetHeight", { configurable: true, get: () => untransformedSize().h });
  el.getBoundingClientRect = screenRect;
}

function approxEqual(a, b, eps = 0.01) {
  return Math.abs(a - b) <= eps;
}

// ---------------------------------------------------------------------------

test("#119/#120/#134 fixed geometry conversion: self translate(-50%,-50%) + content-box + scale(2) CB keep exact screen box and restore !important inline styles", async () => {
  const html = `
    <div id="cbScale" style="position:relative;transform:scale(2);width:200px;height:300px;border:0">
      <div id="fxScaledCb" style="position:fixed;left:10px;top:20px;width:60px;height:30px;transform:translate(-50%,-50%)">cb scaled</div>
    </div>
    <div id="fxCenter" style="position:fixed;left:300px;top:200px;right:5px;bottom:6px;width:200px;height:40px;box-sizing:content-box;padding:8px 10px;border:2px solid #000;transform:translate(-50%, -50%)!important">centered</div>
    <div id="fxScale" style="position:fixed;left:50px;top:60px;width:100px;height:40px;box-sizing:content-box;padding:10px;border:2px solid #111;transform:scale(2)">scaled</div>
    <p>body content</p>
  `;
  const { dom, document, view } = makeDom(html, { width: 600, height: 1200, vpHeight: 400 });
  const cbScale = document.getElementById("cbScale");
  const fxScaledCb = document.getElementById("fxScaledCb");
  const fxCenter = document.getElementById("fxCenter");
  const fxScale = document.getElementById("fxScale");
  installAffineBoxMock(cbScale, view, {});
  installAffineBoxMock(fxScaledCb, view, { cbEl: cbScale });
  installAffineBoxMock(fxCenter, view, { cbEl: null });
  installAffineBoxMock(fxScale, view, { cbEl: null });

  const origRects = {
    scaledCb: { ...fxScaledCb.getBoundingClientRect() },
    center: { ...fxCenter.getBoundingClientRect() },
    selfScale: { ...fxScale.getBoundingClientRect() },
  };
  // Sanity: border-box center = 224x60 at (300-112, 200-30)=(188,170); selfScale = (100+20+4)*2=248 wide.
  assert.ok(approxEqual(origRects.center.width, 224) && approxEqual(origRects.center.left, 188));
  assert.ok(approxEqual(origRects.selfScale.width, 248) && approxEqual(origRects.scaledCb.width, 120));
  assert.ok(approxEqual(origRects.scaledCb.left, -40) && approxEqual(origRects.scaledCb.top, 10));

  const during = [];
  const restoreCanvas = installCanvasMock(view);
  try {
    await captureVisualCompleteDocument(document, {
      trustedRasterProvider: simpleRasterProvider({
        width: 600, vpH: 400,
        onCall: () => {
          // Compare document-space coordinates (rect + current scroll) to initial scroll-0 positions:
          // converted absolute elements stay anchored to the document as frames scroll.
          const toDoc = (r) => ({ left: r.left + view.scrollX, top: r.top + view.scrollY, width: r.width, height: r.height });
          during.push({
            scaledCbRect: toDoc(fxScaledCb.getBoundingClientRect()),
            centerRect: toDoc(fxCenter.getBoundingClientRect()),
            scaleRect: toDoc(fxScale.getBoundingClientRect()),
            scaledCbLeft: fxScaledCb.style.left, scaledCbTop: fxScaledCb.style.top,
            centerWidth: fxCenter.style.width, centerHeight: fxCenter.style.height, centerTransform: fxCenter.style.transform,
            scaleWidth: fxScale.style.width, scaleHeight: fxScale.style.height,
          });
        },
      }),
      contentWidth: 600, contentHeightPt: 400, sleepMs: async () => {},
      decodeFrame: async () => ({ naturalWidth: 600, naturalHeight: 400 }),
    });
    assert.ok(during.length > 0);
    for (const s of during) {
      // #134: inside scale(2) containing block local left/top stay 10px/20px (not 20px/40px, not -40px).
      assert.equal(s.scaledCbLeft, "10px");
      assert.equal(s.scaledCbTop, "20px");
      // #120: content-box CSS width stays 200px (content), never border-box 224 or scaled 448; scale stays 100px.
      assert.equal(s.centerWidth, "200px");
      assert.equal(s.centerHeight, "40px");
      assert.equal(s.scaleWidth, "100px");
      assert.equal(s.scaleHeight, "40px");
      // #119: transform retained for appearance and screen visual rect identical to original.
      assert.ok(s.centerTransform.includes("translate(-50%"));
      assert.ok(approxEqual(s.scaledCbRect.left, origRects.scaledCb.left) && approxEqual(s.scaledCbRect.top, origRects.scaledCb.top));
      assert.ok(approxEqual(s.scaledCbRect.width, origRects.scaledCb.width) && approxEqual(s.scaledCbRect.height, origRects.scaledCb.height));
      assert.ok(approxEqual(s.centerRect.left, origRects.center.left) && approxEqual(s.centerRect.top, origRects.center.top));
      assert.ok(approxEqual(s.centerRect.width, origRects.center.width) && approxEqual(s.centerRect.height, origRects.center.height));
      assert.ok(approxEqual(s.scaleRect.left, origRects.selfScale.left) && approxEqual(s.scaleRect.top, origRects.selfScale.top));
      assert.ok(approxEqual(s.scaleRect.width, origRects.selfScale.width));
    }
    // Original inline styles restored after capture (including !important priority).
    assert.equal(fxScaledCb.style.position, "fixed");
    assert.equal(fxScaledCb.style.left, "10px");
    assert.equal(fxCenter.style.position, "fixed");
    assert.equal(fxCenter.style.left, "300px");
    assert.equal(fxCenter.style.right, "5px");
    assert.equal(fxCenter.style.bottom, "6px");
    assert.equal(fxCenter.style.width, "200px");
    assert.equal(fxCenter.style.transform, "translate(-50%, -50%)");
    assert.equal(fxCenter.style.getPropertyPriority("transform"), "important");
    assert.equal(fxScale.style.transform, "scale(2)");
  } finally {
    restoreCanvas();
    dom.window.close();
  }
});

test("#115/#128 screenshot timeout and cancellation race clean up UI/fixed styles and restore original scroll offsets", async () => {
  const makeFixture = () => {
    const { dom, document, view } = makeDom(
      `<button id="pdf-blitzkrieg-generate" style="position:fixed;display:block;top:4px;left:4px">取消</button>
       <div id="fx" style="position:fixed;top:20px;left:30px;width:100px;height:30px">fx</div><p>body text</p>`,
      { width: 400, height: 1200, vpHeight: 300 },
    );
    view.scrollTo(25, 140); // non-zero original scroll (horizontal + vertical)
    return { dom, document, view, btn: document.getElementById("pdf-blitzkrieg-generate"), fx: document.getElementById("fx") };
  };

  // 1) Provider never resolves -> TRUSTED_FRAME_TIMEOUT and full restoration.
  {
    const { dom, document, view, btn, fx } = makeFixture();
    const restoreCanvas = installCanvasMock(view);
    const hangingProvider = { surfaceKind: "chrome-cdp", captureViewport: () => new Promise(() => {}) };
    try {
      await assert.rejects(captureVisualCompleteDocument(document, {
        trustedRasterProvider: hangingProvider, captureFrameTimeoutMs: 70,
        contentWidth: 400, contentHeightPt: 300, sleepMs: async () => {},
        decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 300 }),
      }), /TRUSTED_FRAME_TIMEOUT/);
      assert.equal(document.querySelector("[data-pdf-blitzkrieg-hide-ui]"), null);
      assert.equal(document.querySelector("[data-pdf-blitzkrieg-freeze]"), null);
      assert.equal(view.getComputedStyle(btn).display, "block", "own cancel button visible after timeout");
      assert.equal(fx.style.position, "fixed", "fixed element position restored after timeout");
      assert.equal(view.scrollX, 25, "horizontal scroll restored after timeout");
      assert.equal(view.scrollY, 140, "vertical scroll restored after timeout");
    } finally {
      restoreCanvas();
      dom.window.close();
    }
  }

  // 2) Provider hangs while shouldCancel flips true mid-flight -> CANCELLED and full restoration.
  {
    const { dom, document, view, btn, fx } = makeFixture();
    const restoreCanvas = installCanvasMock(view);
    let cancelFlag = false;
    const hangingProvider = {
      surfaceKind: "chrome-cdp",
      captureViewport: () => {
        setTimeout(() => { cancelFlag = true; }, 35);
        return new Promise(() => {});
      },
    };
    try {
      await assert.rejects(captureVisualCompleteDocument(document, {
        trustedRasterProvider: hangingProvider, captureFrameTimeoutMs: 60_000,
        shouldCancel: () => cancelFlag,
        contentWidth: 400, contentHeightPt: 300, sleepMs: async () => {},
        decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 300 }),
      }), /CANCELLED/);
      assert.equal(document.querySelector("[data-pdf-blitzkrieg-hide-ui]"), null);
      assert.equal(document.querySelector("[data-pdf-blitzkrieg-freeze]"), null);
      assert.equal(view.getComputedStyle(btn).display, "block");
      assert.equal(fx.style.position, "fixed");
      assert.equal(view.scrollX, 25);
      assert.equal(view.scrollY, 140);
    } finally {
      restoreCanvas();
      dom.window.close();
    }
  }

  // 3) Normal completion also restores non-zero scroll.
  {
    const { dom, document, view } = makeFixture();
    const restoreCanvas = installCanvasMock(view);
    try {
      await captureVisualCompleteDocument(document, {
        trustedRasterProvider: simpleRasterProvider({ width: 400, vpH: 300 }),
        contentWidth: 400, contentHeightPt: 300, sleepMs: async () => {},
        decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 300 }),
      });
      assert.equal(view.scrollX, 25);
      assert.equal(view.scrollY, 140);
    } finally {
      restoreCanvas();
      dom.window.close();
    }
  }
});

test("#127/#159 text editable control value hidden via transparent text-fill only while color/border/background/value stay intact", async () => {
  const { dom, document, view } = makeDom(
    `<input id="t1" name="edit1" type="text" value="OLD_VAL" style="background-color:#2b3a55;color:#ffffff!important;border:2px solid #123456;width:180px;height:28px;font-size:16px">
     <textarea id="ta1" name="editTa" style="background-color:#e6d2b5;color:#203040;width:180px;height:40px;font-size:16px">AREA_OLD</textarea>
     <input id="cb1" name="chk1" type="checkbox" checked style="color:#222222;width:16px;height:16px">`,
    { width: 400, height: 800, vpHeight: 300 },
  );
  const t1 = document.getElementById("t1");
  const ta1 = document.getElementById("ta1");
  const cb1 = document.getElementById("cb1");
  t1.getBoundingClientRect = () => rect(20, 40, 180, 28);
  ta1.getBoundingClientRect = () => rect(20, 90, 180, 40);
  cb1.getBoundingClientRect = () => rect(20, 150, 16, 16);
  const beforeBorder = view.getComputedStyle(t1).borderTopColor;
  const beforeInlineColor = t1.style.getPropertyValue("color");
  const isTransparent = (v) => v === "transparent" || v === "rgba(0, 0, 0, 0)" || v === "rgba(0,0,0,0)";
  const during = [];
  const restoreCanvas = installCanvasMock(view);
  try {
    const res = await captureVisualCompleteDocument(document, {
      trustedRasterProvider: simpleRasterProvider({
        width: 400, vpH: 300,
        onCall: () => {
          during.push({
            t1Color: view.getComputedStyle(t1).color,
            t1ColorInline: t1.style.getPropertyValue("color"),
            t1BorderColor: view.getComputedStyle(t1).borderTopColor,
            t1Fill: view.getComputedStyle(t1).getPropertyValue("-webkit-text-fill-color"),
            t1CaretInline: t1.style.getPropertyValue("caret-color"),
            t1Bg: view.getComputedStyle(t1).backgroundColor,
            t1Val: t1.value,
            taColor: view.getComputedStyle(ta1).color,
            taFill: view.getComputedStyle(ta1).getPropertyValue("-webkit-text-fill-color"),
            cbColor: view.getComputedStyle(cb1).color,
            cbFillInline: cb1.style.getPropertyValue("-webkit-text-fill-color"),
          });
        },
      }),
      contentWidth: 400, contentHeightPt: 400, sleepMs: async () => {},
      decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 300 }),
    });
    assert.ok(during.length > 0);
    for (const s of during) {
      assert.equal(s.t1Color, "rgb(255, 255, 255)", "#159: input color must NOT be turned transparent (currentColor preservation)");
      assert.equal(s.t1ColorInline, beforeInlineColor, "inline color value untouched during capture");
      assert.equal(s.t1BorderColor, beforeBorder, "border color unchanged during capture");
      assert.ok(!isTransparent(s.t1BorderColor));
      assert.ok(isTransparent(s.t1Fill), `input -webkit-text-fill-color transparent during screenshot, got ${s.t1Fill}`);
      assert.equal(s.t1CaretInline, "transparent", "caret-color hidden during capture");
      assert.equal(s.t1Bg, "rgb(43, 58, 85)", `dark non-white control background preserved (not filled white), got ${s.t1Bg}`);
      assert.equal(s.t1Val, "OLD_VAL", "DOM input value untouched");
      assert.equal(s.taColor, "rgb(32, 48, 64)", "textarea color unchanged during screenshot");
      assert.ok(isTransparent(s.taFill), "textarea -webkit-text-fill-color transparent during screenshot");
      assert.equal(s.cbColor, "rgb(34, 34, 34)", "checkbox glyph color not masked");
      assert.equal(s.cbFillInline, "", "checkbox text-fill inline style not touched");
    }
    assert.equal(view.getComputedStyle(t1).color, "rgb(255, 255, 255)");
    assert.equal(t1.style.getPropertyPriority("color"), "important");
    assert.equal(t1.style.getPropertyValue("-webkit-text-fill-color"), "");
    assert.equal(t1.style.getPropertyValue("caret-color"), "");
    assert.equal(t1.style.getPropertyPriority("caret-color"), "");
    assert.equal(view.getComputedStyle(ta1).color, "rgb(32, 48, 64)");
    assert.equal(t1.value, "OLD_VAL");
    const formFields = res.contract.pages.flatMap(p => p.blocks.flatMap(b => b.formFields || []));
    assert.ok(formFields.some(f => f.fieldType === "text" && f.value === "OLD_VAL"), "AcroForm field carries the value for viewer appearance");
  } finally {
    restoreCanvas();
    dom.window.close();
  }
});

test("#133 invalid/empty canvas.toDataURL (data:, empty base64) never emits empty resources and ledgers LOSSY_ENCODING with PARTIAL", async () => {
  // Case A: every toDataURL returns "data:," -> zero resources, LOSSY_ENCODING, no fake 5MiB BUDGET_IMAGE_BYTES.
  {
    const { dom, document, view } = makeDom("<p>encode failure fixture</p>", { width: 400, height: 600, vpHeight: 300 });
    const restoreCanvas = installCanvasMock(view, () => "data:,");
    try {
      const res = await captureVisualCompleteDocument(document, {
        trustedRasterProvider: simpleRasterProvider({ width: 400, vpH: 300 }),
        contentWidth: 400, contentHeightPt: 300, sleepMs: async () => {},
        decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 300 }),
      });
      assert.deepEqual(Object.keys(res.contract.resources), [], "no resources emitted for data:, encoding");
      const imageEls = res.contract.pages.flatMap(p => p.blocks).flatMap(b => (b.elements || []).filter(e => e.type === "image" && e.role === "raster"));
      assert.equal(imageEls.length, 0, "no raster image element referencing missing resource");
      const loss = res.contract.losses.find(l => l.code === "LOSSY_ENCODING" && l.reason.includes("encode-invalid"));
      assert.ok(loss, `LOSSY_ENCODING encode-invalid loss must exist: ${JSON.stringify(res.contract.losses)}`);
      assert.ok(!res.contract.losses.some(l => l.code === "BUDGET_IMAGE_BYTES" && l.reason.includes("exceeds 5 MiB")), "must not falsely claim 5 MiB overflow");
      assert.notEqual(res.contract.attestation.status, "PASS");
      assert.ok(res.warnings.some(w => w.includes("无效或空 data URL")));
    } finally { restoreCanvas(); dom.window.close(); }
  }

  // Case B: first toDataURL returns invalid "data:image/png;base64," (empty payload), later attempt valid -> succeeds.
  {
    const { dom, document, view } = makeDom("<p>encode retry fixture</p>", { width: 400, height: 300, vpHeight: 300 });
    let calls = 0;
    const restoreCanvas = installCanvasMock(view, () => {
      calls++;
      return calls === 1 ? "data:image/png;base64," : "data:image/png;base64," + "A".repeat(512);
    });
    try {
      const res = await captureVisualCompleteDocument(document, {
        trustedRasterProvider: simpleRasterProvider({ width: 400, vpH: 300 }),
        contentWidth: 400, contentHeightPt: 300, sleepMs: async () => {},
        decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 300 }),
      });
      assert.ok(Object.keys(res.contract.resources).length >= 1, "valid retry resource admitted");
      for (const r of Object.values(res.contract.resources)) assert.ok(r.data.length > 0);
    } finally { restoreCanvas(); dom.window.close(); }
  }
});

test("#121 form fields intersect original left/right with [0, canvasWidth) before clamping and omit fully off-canvas controls with loss", async () => {
  const { dom, document } = makeDom(`
    <input id="farLeft" name="far_left" type="text" value="X" style="font-size:16px">
    <input id="partLeft" name="part_left" type="text" value="Y" style="font-size:16px">
    <input id="inside" name="inside_f" type="text" value="Z" style="font-size:16px">
  `, { width: 400, height: 600, vpHeight: 300 });
  try {
    document.getElementById("farLeft").getBoundingClientRect = () => rect(-200, 20, 100, 24); // [-200,-100) -> empty
    document.getElementById("partLeft").getBoundingClientRect = () => rect(-40, 60, 100, 24); // [-40,60) -> [0,60)
    document.getElementById("inside").getBoundingClientRect = () => rect(50, 100, 100, 24);
    const r = collectLayoutFormFields(document, {});
    const names = r.items.map(i => i.field.name);
    assert.ok(!names.includes("far_left"), `far_left must not be emitted: ${JSON.stringify(names)}`);
    assert.ok(names.includes("part_left") && names.includes("inside_f"));
    const part = r.items.find(i => i.field.name === "part_left").field.rect;
    assert.ok(part.x === 0 && part.width === 60, `partial visible intersection [0,60), got ${JSON.stringify(part)}`);
    const uns = r.unsupported.find(u => u.reason.includes("outside horizontal page bounds"));
    assert.ok(uns && uns.bbox.x >= 0 && uns.bbox.width >= 0.5);

    const res = await captureStructuredDocument(document, {});
    const fields = res.contract.pages.flatMap(p => p.blocks.flatMap(b => b.formFields || [])).map(f => f.name);
    assert.ok(!fields.includes("far_left"), "far_left not in structured contract formFields");
    assert.ok(fields.some(n => n.startsWith("part_left")), `part_left in structured contract formFields: ${JSON.stringify(fields)}`);
    assert.ok(res.contract.losses.some(l => l.code === "UNSUPPORTED_INTERACTION" && l.reason.includes("outside horizontal page bounds")));
  } finally { dom.window.close(); }
});

test("#135 form 2,000 quota applies AFTER hidden/visibility filtering and records exact quotaOmittedControls", () => {
  // Case A: 2,000 type=hidden + 100 display:none controls before visible input -> visible input NOT pushed out.
  const hiddenHtml = Array.from({ length: 2000 }, () => `<input type="hidden" value="h">`).join("") +
    Array.from({ length: 100 }, () => `<input type="text" value="d" style="display:none">`).join("");
  {
    const { dom, document } = makeDom(`${hiddenHtml}<input id="vis" name="vis_ok" type="text" value="yes" style="font-size:16px">`, { width: 400, height: 600 });
    document.getElementById("vis").getBoundingClientRect = () => rect(10, 20, 120, 24);
    const r = collectLayoutFormFields(document, {});
    assert.equal(r.items.length, 1);
    assert.equal(r.quotaOmittedControls, 0);
    assert.equal(r.items[0].field.name, "vis_ok");
    dom.window.close();
  }
});

test("#135 visible controls beyond 2,000 quota are exactly counted and produce PAGE_BUDGET_REACHED + PARTIAL", async () => {
  const visHtml = Array.from({ length: 2002 }, (_, i) => `<input id="v${i}" name="field_${i}" type="text" value="v" style="font-size:16px">`).join("");
  const { dom, document, view } = makeDom(visHtml, { width: 400, height: 90000, vpHeight: 300 });
  document.querySelectorAll("input").forEach((el, i) => {
    el.getBoundingClientRect = () => rect(10, 10 + i * 40 - view.scrollY, 100, 20);
  });
  try {
    const r = collectLayoutFormFields(document, {});
    assert.equal(r.items.length, 2000);
    assert.equal(r.quotaOmittedControls, 2);
    assert.equal(r.textFieldElements.length, 2000);

    const res = await captureStructuredDocument(document, {});
    const qLoss = res.contract.losses.find(l => l.code === "PAGE_BUDGET_REACHED" && l.reason.includes("2,000-item form collection quota"));
    assert.ok(qLoss, `quota PAGE_BUDGET_REACHED loss must exist: ${JSON.stringify(res.contract.losses.map(l => l.reason))}`);
    assert.equal(qLoss.count, 2);
    assert.equal(res.contract.attestation.status, "PARTIAL");
  } finally { dom.window.close(); }
});

test("#129 last page-cap-truncated slice cut point is recorded in forcedCuts and linesCut", () => {
  const p = planStructuredSlices(1000, 500, [], 1, [{ top: 0, bottom: 900 }]);
  assert.equal(p.slices.length, 1);
  assert.equal(p.truncated, true);
  assert.ok(p.forcedCuts.some(c => c.sliceIndex === 0 && c.y === 500), `forcedCuts must contain y=500, got ${JSON.stringify(p.forcedCuts)}`);
  assert.equal(p.linesCut, 1, "protected span crossing cut y=500 counted in linesCut");

  const complete = planStructuredSlices(1000, 500, [500], 5, []);
  assert.equal(complete.truncated, false);
  assert.deepEqual(complete.forcedCuts, [], "clean boundary complete output has no forced cuts (interior or final)");
  assert.equal(complete.linesCut, 0);
  // Even with no boundaries (interior hard cut at 500 marked forced by existing rules), final slice reaching sourceHeight is never a forced cut.
  const noBounds = planStructuredSlices(1000, 500, [], 5, []);
  assert.equal(noBounds.truncated, false);
  assert.ok(!noBounds.forcedCuts.some(c => c.sliceIndex === noBounds.slices.length - 1), "final complete slice ending at sourceHeight is never in forcedCuts");
});

test("#122/#123/#136 nested open shadow text, direct ShadowRoot bare text and shadow letter-spacing clamp loss", async () => {
  const { dom, document, view } = makeDom(`<p>Light DOM paragraph</p><outer-box id="oh" style="display:block;font-size:16px;color:#111111"></outer-box>`, { width: 500, height: 800, vpHeight: 300 });
  const outerHost = document.getElementById("oh");
  outerHost.getBoundingClientRect = () => rect(10, 60, 460, 180);
  const outerRoot = outerHost.attachShadow({ mode: "open" });

  const mkP = (text, top, extraCss = "") => {
    const p = document.createElement("p");
    p.style.fontSize = "16px";
    p.style.color = "#111111";
    if (extraCss) p.setAttribute("style", `font-size:16px;color:#111111;${extraCss}`);
    p.textContent = text;
    p.getBoundingClientRect = () => rect(20, top - view.scrollY, 440, 20);
    return p;
  };
  outerRoot.appendChild(mkP("OUTER_SHADOW_UNIQUE_TEXT", 60));

  // Direct bare text node appended to ShadowRoot (parentElement === null).
  const bare = document.createTextNode("DIRECT_SHADOW_BARE_UNIQUE");
  outerRoot.appendChild(bare);
  const bareNodeRects = new Map([[bare, rect(20, 90, 300, 20)]]);

  const innerHost = document.createElement("inner-box");
  innerHost.style.display = "block";
  innerHost.style.fontSize = "16px";
  innerHost.style.color = "#111111";
  innerHost.getBoundingClientRect = () => rect(20, 120, 440, 90);
  outerRoot.appendChild(innerHost);
  const innerRoot = innerHost.attachShadow({ mode: "open" });
  innerRoot.appendChild(mkP("INNER_SPACING_LETTER_TEXT", 120, "letter-spacing:150px"));
  innerRoot.appendChild(mkP("DEEP_NESTED_SHADOW_UNIQUE", 155));

  installRangeMock(document, 8, bareNodeRects);
  const restoreCanvas = installCanvasMock(view);
  try {
    const res = await captureStructuredDocument(document, {});
    const textEls = res.contract.pages.flatMap(p => p.blocks).flatMap(b => (b.elements || []).filter(e => e.type === "text"));
    const allText = textEls.map(e => e.text);
    const countSubstr = (needle) => allText.filter(t => t.includes(needle)).length;

    assert.equal(countSubstr("OUTER_SHADOW_UNIQUE_TEXT"), 1, `outer shadow text once: ${JSON.stringify(allText)}`);
    assert.equal(countSubstr("DIRECT_SHADOW_BARE_UNIQUE"), 1, `direct shadow bare text emitted once via host context: ${JSON.stringify(allText)}`);
    assert.equal(countSubstr("INNER_SPACING_LETTER_TEXT"), 1, `nested inner shadow text emitted once: ${JSON.stringify(allText)}`);
    assert.equal(countSubstr("DEEP_NESTED_SHADOW_UNIQUE"), 1, `second nested inner shadow text emitted once: ${JSON.stringify(allText)}`);
    assert.ok(allText.some(t => t.includes("Light DOM paragraph")), "light DOM text still present");

    const lsEl = textEls.find(e => e.text.includes("INNER_SPACING_LETTER_TEXT"));
    assert.equal(lsEl.letterSpacing, 100, "shadow letter-spacing clamped to contract bound 100");
    assert.ok(res.contract.losses.some(l => l.code === "UNSUPPORTED_TEXT" && l.reason.includes("letter-spacing 150px clamped to 100px")),
      `shadow letter-spacing clamp UNSUPPORTED_TEXT loss required: ${JSON.stringify(res.contract.losses)}`);
    assert.equal(res.contract.attestation.status, "PARTIAL");
  } finally {
    restoreCanvas();
    dom.window.close();
  }
});

test("#114 viewport-sequence fixed links clickable on every page while flow links appear only once", async () => {
  const { dom, document, view } = makeDom(`
    <a id="fxNav" href="https://fixed.test/menu" style="position:fixed;top:12px;left:16px;display:block;width:140px;height:24px;font-size:16px;color:#111111">Fixed Menu</a>
    <a id="flowA" href="https://flow.test/a" style="position:static;display:block;width:140px;height:24px;font-size:16px;color:#111111">Flow Link</a>
    <p>flow body text</p>
  `, { width: 400, height: 900, vpHeight: 300 });
  const fxNav = document.getElementById("fxNav");
  const flowA = document.getElementById("flowA");
  fxNav.getBoundingClientRect = () => rect(16, 12, 140, 24);
  fxNav.getClientRects = () => [rect(16, 12, 140, 24)];
  flowA.getBoundingClientRect = () => rect(16, 420 - view.scrollY, 140, 24);
  flowA.getClientRects = () => [rect(16, 420 - view.scrollY, 140, 24)];
  const restoreCanvas = installCanvasMock(view);
  try {
    const res = await captureVisualCompleteDocument(document, {
      envelopeStrategy: "viewport-sequence", maxPages: 3,
      trustedRasterProvider: simpleRasterProvider({ width: 400, vpH: 300 }),
      contentWidth: 400, contentHeightPt: 300, sleepMs: async () => {},
      decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 300 }),
    });
    assert.equal(res.contract.pages.length, 3);
    let flowCount = 0;
    for (let i = 0; i < res.contract.pages.length; i++) {
      const links = res.contract.pages[i].blocks.flatMap(b => b.links || []);
      const fixedLinks = links.filter(l => l.action && l.action.type === "uri" && l.action.uri === "https://fixed.test/menu");
      assert.equal(fixedLinks.length, 1, `page ${i} must contain clickable fixed menu link, got ${JSON.stringify(links)}`);
      const frag = fixedLinks[0].fragments[0];
      // #161: exact page-local coordinates [16, 12, 140, 24] on every page (not just width>0/y>=0).
      assert.ok(frag && fixedLinks[0].fragments.length === 1, `exactly one fixed link fragment on page ${i}`);
      assert.deepEqual([frag.x, frag.y, frag.width, frag.height], [16, 12, 140, 24],
        `fixed link page-local rect on page ${i} must be [16, 12, 140, 24], got ${JSON.stringify(frag)}`);
      const blk = res.contract.pages[i].blocks[0];
      assert.ok(frag.y >= 0 && frag.x >= 0 && frag.y + frag.height <= blk.sourceHeight && frag.y + frag.height <= 300,
        `fixed link fragment within page height ${blk.sourceHeight}: ${JSON.stringify(frag)}`);
      assert.ok(frag.x + frag.width <= blk.sourceWidth, `fixed link fragment within page width ${blk.sourceWidth}: ${JSON.stringify(frag)}`);
      flowCount += links.filter(l => l.action && l.action.type === "uri" && l.action.uri === "https://flow.test/a").length;
    }
    assert.equal(flowCount, 1, "flow link must appear on exactly ONE page, never repeated on all viewport pages");
  } finally {
    restoreCanvas();
    dom.window.close();
  }
});
