// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
// PR #7 审查修复 TS 回归集（Sonar 三项 + CodeRabbit TS 项）。
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import structured from "./.build/structured.cjs";
import raster from "./.build/raster-capture.cjs";
import cv4 from "./.build/contract-v4.cjs";
import extractor from "./.build/extractor.cjs";
import visual from "./.build/visual.cjs";
import policy from "./.build/mode-policy.cjs";

globalThis.__PDF_BLITZKRIEG_NO_AUTOINSTALL = true;
const mainMod = await import("./.build/main.cjs");
const main = mainMod.default ?? mainMod;
const { Workflow, defaultPromptModeChoice } = main;
const { captureStructuredDocument, collectStructuredLinks, collectLayoutFormFields, planStructuredSlices } = structured;
const { captureVisualCompleteDocument, appendShadowOrNodeText, rasterLineTrimEnd, base64DecodedByteLength, MAX_RASTER_IMAGE_BYTES } = raster;
const { planVisualSlices } = visual;

function rect(left, top, width, height) {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top };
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

function makeDom(bodyHtml, { width = 390, height = 800, vpHeight, url = "https://example.test/page" } = {}) {
  const dom = new JSDOM(`<!doctype html><html><head></head><body style="margin:0">${bodyHtml}</body></html>`, {
    url, pretendToBeVisual: true,
  });
  const { document, window: view } = dom.window;
  const vh = vpHeight ?? Math.min(height, 400);
  Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => width });
  Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => width });
  Object.defineProperty(document.documentElement, "scrollHeight", { configurable: true, get: () => height });
  Object.defineProperty(document.body, "scrollHeight", { configurable: true, get: () => height });
  Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, get: () => width });
  Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, get: () => vh });
  Object.defineProperty(view, "innerWidth", { configurable: true, get: () => width });
  Object.defineProperty(view, "innerHeight", { configurable: true, get: () => vh });
  document.documentElement.getBoundingClientRect = () => rect(0, 0, width, height);
  document.body.getBoundingClientRect = () => rect(0, 0, width, height);
  let autoY = 20;
  for (const el of document.querySelectorAll("body *")) {
    if (el.tagName === "STYLE" || el.tagName === "SCRIPT") continue;
    if (!el.style.fontSize) el.style.fontSize = "16px";
    if (!el.style.color) el.style.color = "#111111";
    const w = Math.min(width - 20, 340);
    const h = el.tagName === "P" || /^H\d$/.test(el.tagName) ? 24 : 50;
    const slot = autoY;
    autoY += h + 20;
    el.getBoundingClientRect = () => rect(10, slot, w, h);
  }
  installRangeMock(document);
  return { dom, document, view };
}

function installCanvasMock(view, { pixelsFor, toDataURL } = {}) {
  const proto = view.HTMLCanvasElement.prototype;
  const origGetContext = proto.getContext;
  const origToDataURL = proto.toDataURL;
  proto.getContext = function () {
    const cv = this;
    const target = {
      canvas: cv,
      fillStyle: "#000000",
      strokeStyle: "#000000",
      font: "16px sans-serif",
      fillRect() {}, clearRect() {}, strokeRect() {}, drawImage() {},
      beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, bezierCurveTo() {}, quadraticCurveTo() {},
      arc() {}, arcTo() {}, ellipse() {}, rect() {}, roundRect() {}, fill() {}, stroke() {}, clip() {},
      save() {}, restore() {}, translate() {}, scale() {}, rotate() {}, transform() {}, setTransform() {}, resetTransform() {},
      fillText() {}, strokeText() {}, setLineDash() {},
      measureText(t) { return { width: String(t || "").length * 8, actualBoundingBoxAscent: 10, actualBoundingBoxDescent: 2 }; },
      getImageData(x, y, w, h) {
        const ww = Math.max(1, w || cv.width || 1), hh = Math.max(1, h || cv.height || 1);
        if (pixelsFor) return { data: pixelsFor(ww, hh, cv) };
        const data = new Uint8ClampedArray(ww * hh * 4);
        for (let i = 0; i < ww * hh; i++) {
          const v = (i * 37) % 200;
          data[i * 4] = v; data[i * 4 + 1] = 120; data[i * 4 + 2] = 255 - v; data[i * 4 + 3] = 255;
        }
        return { data };
      },
      putImageData() {},
    };
    return new Proxy(target, {
      get(t, prop) { return prop in t ? t[prop] : () => {}; },
      set(t, prop, val) { t[prop] = val; return true; },
    });
  };
  proto.toDataURL = function (mime, quality) {
    if (toDataURL) return toDataURL.call(this, mime, quality);
    return "data:image/png;base64," + "A".repeat(1024);
  };
  return () => {
    proto.getContext = origGetContext;
    proto.toDataURL = origToDataURL;
  };
}

function installFakeImage(view, { pngDelayMs = 8, svgDelayMs = 2, w = 64, h = 64 } = {}) {
  const OrigImage = view.Image;
  class FakeImage {
    constructor() { this.naturalWidth = w; this.naturalHeight = h; this.onload = null; this.onerror = null; }
    set src(v) {
      this._src = v;
      const delay = String(v).startsWith("data:image/png") ? pngDelayMs : svgDelayMs;
      const t = setTimeout(() => { if (this.onload) this.onload(); }, delay);
      t.unref?.();
    }
    get src() { return this._src; }
  }
  view.Image = FakeImage;
  return () => { view.Image = OrigImage; };
}

function installStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  const prevGet = globalThis.GM_getValue, prevSet = globalThis.GM_setValue;
  globalThis.GM_getValue = (k, d) => values.has(k) ? values.get(k) : d;
  globalThis.GM_setValue = (k, v) => { values.set(k, v); };
  return () => {
    if (prevGet) globalThis.GM_getValue = prevGet; else delete globalThis.GM_getValue;
    if (prevSet) globalThis.GM_setValue = prevSet; else delete globalThis.GM_setValue;
  };
}

function allElements(contract) {
  return contract.pages.flatMap(p => p.blocks).flatMap(b => b.elements || []);
}

function allTexts(contract) {
  return allElements(contract).filter(e => e.type === "text");
}

function decodeBytesOfResources(resources) {
  return Object.values(resources).map(r => Buffer.from(r.data, "base64").length);
}

function simpleRasterProvider({ width = 400, vpH = 300, onCall } = {}) {
  const calls = [];
  return {
    calls,
    surfaceKind: "chrome-cdp",
    async captureViewport(req) {
      calls.push(req);
      if (onCall) await onCall(req, calls.length);
      return {
        dataUrl: `data:image/png;frame-${calls.length}`,
        width,
        height: vpH,
        scrollX: 0,
        scrollY: req.scrollY,
        viewportWidth: width,
        viewportHeight: vpH,
      };
    },
  };
}

// ---------------------------------------------------------------------------
// SonarCloud items (S8786 trimEnd, S2871 canonical sort, S3403 Object.is prompt)
// ---------------------------------------------------------------------------

test("Sonar S8786: trimEnd preserves leading whitespace, avoids backtracking, skips blanks and truncates after trim", () => {
  assert.equal(rasterLineTrimEnd("  标题  "), "  标题", "leading whitespace preserved, trailing removed");

  const longInner = "A" + " ".repeat(50_000) + "B";
  const t0 = performance.now();
  const trimmed = rasterLineTrimEnd(longInner);
  const elapsed = performance.now() - t0;
  assert.equal(trimmed, longInner, "internal long whitespace + non-space tail returns input unchanged");
  assert.ok(elapsed < 500, `trimEnd on 50k internal spaces took too long: ${elapsed}ms`);

  assert.equal(rasterLineTrimEnd("  "), null, "whitespace-only line skipped (equivalent to !t.trim())");
  assert.equal(rasterLineTrimEnd("\t \n\u00a0"), null);

  // Order check: trimEnd runs BEFORE slice(0, 2000).
  const trailingHeavy = "x".repeat(1999) + "     ";
  const t1 = rasterLineTrimEnd(trailingHeavy);
  assert.equal(t1.slice(0, 2000), "x".repeat(1999));
  assert.equal(t1.slice(0, 2000).length, 1999);

  // Full appendShadowOrNodeText path: >2000 char line sliced to 2000, whitespace-only skipped.
  const { dom, document, view } = makeDom(`<p id="a" style="font-size:16px">` + "字".repeat(2500) + `</p><p id="b" style="font-size:16px">   </p>`);
  try {
    document.getElementById("a").getBoundingClientRect = () => rect(10, 20, 3000, 28);
    document.getElementById("b").getBoundingClientRect = () => rect(10, 60, 300, 28);
    const texts = [];
    appendShadowOrNodeText(document, document.body, view, {}, texts, { n: 0 }, 0);
    assert.equal(texts.length, 1, "whitespace-only paragraph skipped");
    assert.equal(texts[0].text.length, 2000);
    assert.equal(texts[0].text, "字".repeat(2000));
  } finally { dom.window.close(); }
});

test("Sonar S2871 + charCodeAt unchanged: canonical sort uses UTF-16 code unit order with zero hash drift", () => {
  const payloadA = {
    pages: [{ blocks: [{ type: "rect", radius: 0, fill: "#FF0000", y: 10, x: 5, width: 100, height: 20 }] }],
    resources: { "img://b": { data: "AAA=", mime: "image/png" }, "img://a": { data: "BBB=", mime: "image/jpeg" } },
    losses: [{ count: 2, code: "LINK_SKIPPED", mechanism: "M12", reason: "x" }],
  };
  const payloadAShuffled = {
    losses: [{ reason: "x", mechanism: "M12", count: 2, code: "LINK_SKIPPED" }],
    resources: { "img://a": { mime: "image/jpeg", data: "BBB=" }, "img://b": { mime: "image/png", data: "AAA=" } },
    pages: [{ blocks: [{ height: 20, width: 100, y: 10, x: 5, fill: "#FF0000", radius: 0, type: "rect" }] }],
  };
  assert.equal(cv4.computeContentFingerprint(payloadA), "f88cb0bbe83fa727aebbd581dd6d19cb", "canonical fingerprint unchanged from default sort");
  assert.equal(cv4.computeContentFingerprint(payloadAShuffled), "f88cb0bbe83fa727aebbd581dd6d19cb", "insertion order does not affect fingerprint");

  // UTF-16 code unit sort puts U+D83D surrogate (\uD83D\uDE00) before U+FFFD, unlike localeCompare/code-point sort.
  const tricky = { pages: [{ "\uD83D\uDE00": 1, "\uFFFD": 2, "b": 3, "B": 4 }], resources: {}, losses: [] };
  const explicitCanonical = `{"losses":[],"pages":[{"B":4,"b":3,"\uD83D\uDE00":1,"\uFFFD":2}],"resources":{}}`;
  assert.equal(cv4.computeContentFingerprint(tricky), "8057c5a1d882779d1d57297bbe46ac51", "pre-change UTF-16 sort fingerprint snapshot preserved");
  assert.equal(cv4.computeContentFingerprint(tricky), cv4.fingerprintText(explicitCanonical), "exact canonical key order B < b < U+1F600 < U+FFFD (localeCompare would sort differently)");

  // fingerprintText charCodeAt FNV-1a streams unchanged.
  assert.equal(cv4.fingerprintText("abc"), "1a47e90b58756287629f59959d0977db");
  assert.equal(cv4.fingerprintText("PDF-Blitzkrieg-中文-😀"), "73a0f642f6f762a6103f9114fbb587d2");
});

test("Sonar S3403: defaultPromptModeChoice distinguishes null cancel, undefined fail-closed and empty invalid", async () => {
  const assessment = { features: ["canvas-present"], risky: true, reasons: {}, promptText: "choose", semanticLimitations: [], wideGamutDetected: false };
  const prevPrompt = globalThis.prompt;
  try {
    globalThis.prompt = () => null;
    assert.equal(defaultPromptModeChoice(assessment, "structured"), null, "null returns null (cancel)");

    globalThis.prompt = () => undefined;
    assert.throws(() => defaultPromptModeChoice(assessment, "structured"), (err) => {
      assert.equal(err.message, "MODE_PROMPT_REQUIRED");
      assert.notEqual(err.message, "CANCELLED");
      return true;
    }, "undefined is fail-closed MODE_PROMPT_REQUIRED, never cancel");

    let emptyCalls = 0;
    globalThis.prompt = () => { emptyCalls++; return ""; };
    assert.throws(() => defaultPromptModeChoice(assessment, "structured"), (err) => {
      assert.equal(err.message, "MODE_PROMPT_INVALID");
      return true;
    }, "empty string is invalid (MODE_PROMPT_INVALID), not CANCELLED");
    assert.equal(emptyCalls, 2, "empty input is re-asked once then rejected");

    const answers = ["", "2"];
    globalThis.prompt = () => answers.shift();
    assert.deepEqual(defaultPromptModeChoice(assessment, "structured"), { mode: "visual-complete" }, "empty answer then valid choice succeeds");

    // Full workflow on cancel rejects CANCELLED and never invokes producers.
    globalThis.prompt = () => null;
    const { dom, document } = makeDom("<p>risk</p>");
    try {
      const restoreStorage = installStorage();
      const prevDoc = globalThis.document, prevWin = globalThis.window;
      globalThis.document = document; globalThis.window = dom.window;
      try {
        let producerCalls = 0;
        const wf = new Workflow(document.createElement("button"), {
          preparePage: async () => ({ mutations: 0, scrollRounds: 0, truncated: false }),
          detectRisks: () => assessment,
          chooseMode: (a, m) => defaultPromptModeChoice(a, m),
          captureStructuredDocument: async () => { producerCalls++; throw new Error("SHOULD_NOT_RUN"); },
          transport: { jsonRequest: async () => ({ status: 200, body: {} }) },
        });
        await assert.rejects(wf.loadContract(), /CANCELLED/);
        assert.equal(producerCalls, 0);
      } finally {
        if (prevDoc !== undefined) globalThis.document = prevDoc; else delete globalThis.document;
        if (prevWin !== undefined) globalThis.window = prevWin; else delete globalThis.window;
        restoreStorage();
      }
    } finally { dom.window.close(); }
  } finally {
    if (prevPrompt === undefined) delete globalThis.prompt; else globalThis.prompt = prevPrompt;
  }
});

// ---------------------------------------------------------------------------
// raster-capture.ts items
// ---------------------------------------------------------------------------

test("#2 raster-capture hides own UI during capture (fixed loop skips it) and restores visibility in finally", async () => {
  const { dom, document, view } = makeDom(`<button id="pdf-blitzkrieg-generate" style="position:fixed;display:block;top:4px">生成 PDF</button><p>content text</p>`, { width: 400, height: 800, vpHeight: 300 });
  const btn = document.getElementById("pdf-blitzkrieg-generate");
  const origStyleEl = document.createElement("style");
  origStyleEl.id = "pdf-blitzkrieg-style";
  document.head.appendChild(origStyleEl);
  document.body.getBoundingClientRect = () => rect(0, -view.scrollY, 400, 800);
  const restoreCanvas = installCanvasMock(view);
  const hiddenSeen = [];
  const provider = simpleRasterProvider({
    width: 400, vpH: 300,
    onCall: () => {
      hiddenSeen.push({
        btnDisplay: view.getComputedStyle(btn).display,
        btnPosition: view.getComputedStyle(btn).position,
        styleDisplay: view.getComputedStyle(origStyleEl).display,
      });
    },
  });
  try {
    assert.equal(view.getComputedStyle(btn).display, "block");
    await captureVisualCompleteDocument(document, {
      trustedRasterProvider: provider, contentWidth: 400, contentHeightPt: 300,
      sleepMs: async () => {}, decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 300 }),
    });
    assert.ok(hiddenSeen.length > 0);
    assert.ok(hiddenSeen.every(s => s.btnDisplay === "none" && s.styleDisplay === "none"), `own UI must be hidden during every screenshot: ${JSON.stringify(hiddenSeen)}`);
    assert.ok(hiddenSeen.every(s => s.btnPosition === "fixed"), `fixed loop must not convert own UI button to absolute: ${JSON.stringify(hiddenSeen)}`);
    assert.equal(view.getComputedStyle(btn).display, "block", "button display restored after capture");
    assert.equal(btn.style.position, "fixed");
    assert.equal(document.querySelector("[data-pdf-blitzkrieg-hide-ui]"), null, "ui hide style removed");
  } finally {
    restoreCanvas();
    dom.window.close();
  }
});

test("#2b raster-capture hides own UI even against inline display:block !important and restores inline priority", async () => {
  const { dom, document, view } = makeDom(`<div id="pdf-blitzkrieg-generate" style="position:fixed;display:block!important">go</div><p>body text</p>`, { width: 400, height: 600, vpHeight: 300 });
  const btn = document.getElementById("pdf-blitzkrieg-generate");
  const restoreCanvas = installCanvasMock(view);
  let checked = 0;
  const provider = simpleRasterProvider({
    width: 400, vpH: 300,
    onCall: () => { checked++; assert.equal(view.getComputedStyle(btn).display, "none"); },
  });
  try {
    await captureVisualCompleteDocument(document, {
      trustedRasterProvider: provider, contentWidth: 400, contentHeightPt: 300,
      sleepMs: async () => {}, decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 300 }),
    });
    assert.ok(checked > 0);
    assert.equal(view.getComputedStyle(btn).display, "block");
    assert.equal(btn.style.getPropertyPriority("display"), "important");
  } finally {
    restoreCanvas();
    dom.window.close();
  }
});

test("#1 raster-capture expand-all restores original <details> open state on success AND on exception", async () => {
  const html = `<details id="d1"><summary>one</summary><p>inner</p></details><details id="d2" open><summary>two</summary></details><p>text</p>`;
  for (const shouldThrow of [false, true]) {
    const { dom, document, view } = makeDom(html, { width: 400, height: 900, vpHeight: 300 });
    const d1 = document.getElementById("d1"), d2 = document.getElementById("d2");
    const restoreCanvas = installCanvasMock(view);
    let sawBothOpen = false;
    const provider = simpleRasterProvider({
      width: 400, vpH: 300,
      onCall: () => {
        if (d1.open && d2.open) sawBothOpen = true;
        if (shouldThrow && provider.calls.length >= 2) throw new Error("SIMULATED_PROVIDER_BOOM");
      },
    });
    try {
      const p = captureVisualCompleteDocument(document, {
        trustedRasterProvider: provider, interactionState: "expand-all", contentWidth: 400, contentHeightPt: 300,
        sleepMs: async () => {}, decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 300 }),
      });
      if (shouldThrow) await assert.rejects(p, /SIMULATED_PROVIDER_BOOM/);
      else {
        const out = await p;
        assert.equal(out.contract.meta.envelope.interactionState, "expand-all");
      }
      assert.equal(sawBothOpen, true, "details were open during capture");
      assert.equal(d1.open, false, "originally closed details restored to closed after capture (throw=" + shouldThrow + ")");
      assert.equal(d2.open, true, "originally open details kept open");
      assert.equal(document.querySelector("[data-pdf-blitzkrieg-freeze]"), null);
    } finally {
      restoreCanvas();
      dom.window.close();
    }
  }
});

test("#38 document strategy converts sticky to in-flow relative top:auto, restores it, and ledgers fixed+sticky counts", async () => {
  const { dom, document, view } = makeDom(`
    <style>#st{position:sticky;top:0px}</style>
    <div id="st">sticky nav</div><div id="fx" style="position:fixed;top:0px">fixed bar</div><p>paragraph text</p>
  `, { width: 400, height: 1500, vpHeight: 300 });
  const st = document.getElementById("st"), fx = document.getElementById("fx");
  document.body.getBoundingClientRect = () => rect(0, -view.scrollY, 400, 1500);
  const restoreCanvas = installCanvasMock(view);
  const seen = [];
  const provider = simpleRasterProvider({
    width: 400, vpH: 300,
    onCall: () => {
      seen.push({
        stPos: view.getComputedStyle(st).position,
        stTop: view.getComputedStyle(st).top,
        fxPos: view.getComputedStyle(fx).position,
      });
    },
  });
  try {
    assert.equal(view.getComputedStyle(st).position, "sticky");
    const out = await captureVisualCompleteDocument(document, {
      trustedRasterProvider: provider, contentWidth: 400, contentHeightPt: 300,
      sleepMs: async () => {}, decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 300 }),
    });
    assert.ok(seen.length > 0);
    assert.ok(seen.every(s => s.stPos !== "sticky" && s.stPos === "relative" && s.stTop === "auto" && s.fxPos === "absolute"), `during capture sticky must be in-flow: ${JSON.stringify(seen)}`);
    assert.equal(view.getComputedStyle(st).position, "sticky", "stylesheet sticky restored after capture");
    assert.equal(st.style.position, "", "no leftover inline position on sticky element");
    assert.equal(view.getComputedStyle(fx).position, "fixed", "fixed restored");
    assert.equal(out.contract.meta.envelope.stickyMode, "in-flow");
    const envLoss = out.contract.losses.find(l => l.code === "ENVELOPE_POLICY_APPLIED");
    assert.ok(envLoss, "ENVELOPE_POLICY_APPLIED ledger present");
    assert.equal(envLoss.count, 2, "fixed (1) + sticky (1) count = 2");
    assert.equal(envLoss.mechanism, "M7");
    assert.ok(envLoss.reason.includes("fixed") && envLoss.reason.includes("sticky"));
  } finally {
    restoreCanvas();
    dom.window.close();
  }
});

test("#39 last frame with effHeight < original viewportHeight is cropped by original pixel ratio, never vertically compressed", async () => {
  const { dom, document, view } = makeDom("<p>ratio fixture</p>", { width: 400, height: 1000, vpHeight: 400 });
  document.body.getBoundingClientRect = () => rect(0, -view.scrollY, 400, 1000);
  const drawRecords = [];
  const restoreCanvas = installCanvasMock(view, {
    pixelsFor: (w, h) => {
      const data = new Uint8Array(w * h * 4);
      for (let i = 0; i < w * h; i++) { data[i * 4] = 40 + (i % 50); data[i * 4 + 1] = 80; data[i * 4 + 2] = 120; data[i * 4 + 3] = 255; }
      return data;
    },
  });
  const proto = view.HTMLCanvasElement.prototype;
  const origGetContext = proto.getContext;
  proto.getContext = function () {
    const cv = this;
    const ctx = origGetContext.call(this);
    const origDraw = ctx.drawImage.bind(ctx);
    ctx.drawImage = (...args) => {
      if (cv.width === 400 && cv.height !== 32 && args.length >= 9) {
        drawRecords.push({ frameIdx: args[0].__idx, sx: args[1], sy: args[2], sw: args[3], sh: args[4], dx: args[5], dy: args[6], dw: args[7], dh: args[8] });
      }
      return origDraw(...args);
    };
    return ctx;
  };

  // Custom frame positions: f3 is requested near bottom, starts at scrollY=700 and only covers 300 CSS px of the 1000px doc
  // while its full screenshot is 400x400 px (viewportHeight=400, height=400). Overlap [700,1000) must map 1:1 (sh=300, sy=0).
  const scrollPositions = [0, 400, 700, 700];
  let callIdx = 0;
  const provider = {
    surfaceKind: "chrome-cdp",
    async captureViewport() {
      const sy = scrollPositions[Math.min(callIdx, scrollPositions.length - 1)];
      const idx = callIdx++;
      return { dataUrl: `data:image/png;frame-${idx}`, width: 400, height: 400, scrollX: 0, scrollY: sy, viewportWidth: 400, viewportHeight: 400 };
    },
  };
  try {
    const res = await captureVisualCompleteDocument(document, {
      trustedRasterProvider: provider, contentWidth: 400, contentHeightPt: 500,
      sleepMs: async () => {},
      decodeFrame: async (url) => ({ __idx: Number(String(url).split("frame-")[1]), naturalWidth: 400, naturalHeight: 400 }),
    });
    const totalSourceH = res.contract.pages.reduce((s, p) => s + p.blocks[0].sourceHeight, 0);
    assert.ok(Math.abs(totalSourceH - 1000) < 1, `covered height 1000 captured, got ${totalSourceH}`);
    assert.ok(drawRecords.length > 0);
    const f3Draws = drawRecords.filter(d => d.frameIdx === 2);
    assert.ok(f3Draws.length >= 1, "third frame drawn");
    // Correct ratio: srcYRatio = f.height/f.viewportHeight = 400/400 = 1 (NOT 400/300 = 1.333), so sh === dh and source rows stay within [0,300).
    for (const d of drawRecords) {
      assert.ok(Math.abs(d.sh - d.dh) <= 1, `source and dest crop must scale equally (no vertical compression): sh=${d.sh}, dh=${d.dh}`);
    }
    assert.ok(f3Draws.some(d => d.sy === 0 && d.sh === 300 && d.dh === 300 && d.dy === 200), `expected 1:1 crop of [700,1000) at dy=200: ${JSON.stringify(f3Draws)}`);
  } finally {
    proto.getContext = origGetContext;
    restoreCanvas();
    dom.window.close();
  }
});

test("#40 stalled provider (non-advancing frame loop) fails closed with TRUSTED_FRAME_STALLED", async () => {
  const { dom, document, view } = makeDom("<p>stalled fixture</p>", { width: 400, height: 2000, vpHeight: 300 });
  document.body.getBoundingClientRect = () => rect(0, -view.scrollY, 400, 2000);
  const restoreCanvas = installCanvasMock(view);
  let calls = 0;
  const provider = {
    surfaceKind: "chrome-cdp",
    async captureViewport() {
      calls++;
      // Always reports scrollY=0 even after view.scrollTo(0, 300): stuck scroll position.
      return { dataUrl: "data:image/png;base64,cG5ncmFzdGVy", width: 400, height: 300, scrollX: 0, scrollY: 0, viewportWidth: 400, viewportHeight: 300 };
    },
  };
  try {
    await assert.rejects(captureVisualCompleteDocument(document, {
      trustedRasterProvider: provider, contentWidth: 400, contentHeightPt: 300,
      sleepMs: async () => {}, decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 300 }),
    }), /TRUSTED_FRAME_STALLED/);
    assert.equal(calls, 2, "second frame already proves non-advancement and fails fast");
  } finally {
    restoreCanvas();
    dom.window.close();
  }
});

test("#40 400-frame budget cap plans slices only over actual continuous covered height with stopReason=budget and coverageRatio<1", async () => {
  const docH = 50_000;
  const { dom, document, view } = makeDom("<p>long feed</p>", { width: 400, height: docH, vpHeight: 64 });
  document.body.getBoundingClientRect = () => rect(0, -view.scrollY, 400, docH);
  Object.defineProperty(view, "scrollY", { configurable: true, get: () => view.__curY || 0 });
  view.scrollTo = (_x, y) => { view.__curY = y; };
  const restoreCanvas = installCanvasMock(view, {
    pixelsFor: (w, h) => {
      const data = new Uint8Array(w * h * 4);
      for (let i = 0; i < w * h; i++) { data[i * 4] = 30; data[i * 4 + 1] = 60; data[i * 4 + 2] = 90; data[i * 4 + 3] = 255; }
      return data;
    },
  });
  let calls = 0;
  const provider = {
    surfaceKind: "chrome-cdp",
    async captureViewport(req) {
      calls++;
      return { dataUrl: "data:image/png;base64,cG5ncmFzdGVy", width: 400, height: 64, scrollX: 0, scrollY: req.scrollY, viewportWidth: 400, viewportHeight: 64 };
    },
  };
  try {
    const res = await captureVisualCompleteDocument(document, {
      trustedRasterProvider: provider, contentWidth: 400, contentHeightPt: 400, hCap: 50_000,
      sleepMs: async () => {}, decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 64 }),
    });
    assert.equal(calls, 400, "hard 400-frame cap reached");
    const c = res.contract;
    const totalSourceH = c.pages.reduce((s, p) => s + p.blocks[0].sourceHeight, 0);
    // 400 frames * 64 CSS px = 25,600 CSS px actually covered; must NOT emit pages for [25600, 50000).
    assert.ok(Math.abs(totalSourceH - 25_600) < 1, `slices cover only actual continuous coverage 25600px, got ${totalSourceH}`);
    assert.ok(c.pages.every(p => p.blocks[0].elements.some(e => e.role === "raster")));
    assert.equal(c.meta.envelope.stopReason, "budget");
    assert.ok(c.meta.envelope.coverageRatio < 1);
    assert.ok(Math.abs(c.meta.envelope.coverageRatio - 0.512) < 0.001);
    assert.ok(c.meta.envelope.finalHeightPx <= 25_600.5);
    assert.ok(c.losses.some(l => l.code === "CONTENT_TRUNCATED"));
    assert.ok(res.warnings.some(w => w.includes("CONTENT_TRUNCATED")));
    assert.notEqual(c.attestation.status, "PASS");
  } finally {
    restoreCanvas();
    dom.window.close();
  }
});

test("#42 viewport-sequence page i draws ONLY frames[i] even when adjacent frames overlap", async () => {
  const { dom, document, view } = makeDom("<p>viewport sequence overlap</p>", { width: 400, height: 2000, vpHeight: 300 });
  const opsLog = [];
  const proto = view.HTMLCanvasElement.prototype;
  const origGetContext = proto.getContext;
  const origToDataURL = proto.toDataURL;
  proto.getContext = function () {
    const cv = this;
    return {
      fillStyle: "",
      fillRect() {},
      clearRect() {},
      drawImage(img, ...args) {
        if (cv.width === 400 && cv.height !== 32 && args.length >= 8) opsLog.push({ kind: "draw", frameIdx: img.__frame });
      },
      getImageData(x, y, w, h) {
        const ww = w || 1, hh = h || 1;
        const data = new Uint8Array(ww * hh * 4);
        for (let i = 0; i < ww * hh; i++) { data[i * 4] = 50; data[i * 4 + 1] = 50; data[i * 4 + 2] = 50; data[i * 4 + 3] = 255; }
        return { data };
      },
    };
  };
  proto.toDataURL = function () {
    if (this.width === 400 && this.height !== 32) opsLog.push({ kind: "encode" });
    return "data:image/png;base64,cG5ncmFzdGVy";
  };
  let frameCounter = 0;
  // Frame positions: 0, 260 (overlaps page 0's [0,300) slice in [260,300)!), 520...
  const positions = [0, 260, 520];
  const provider = {
    surfaceKind: "chrome-cdp",
    async captureViewport() {
      const i = frameCounter++;
      return { dataUrl: `data:image/png;f${i}`, width: 400, height: 300, scrollX: 0, scrollY: positions[i] ?? i * 260, viewportWidth: 400, viewportHeight: 300 };
    },
  };
  try {
    const res = await captureVisualCompleteDocument(document, {
      envelopeStrategy: "viewport-sequence", maxPages: 3,
      trustedRasterProvider: provider, contentWidth: 400, contentHeightPt: 300,
      sleepMs: async () => {}, decodeFrame: async (url) => ({ __frame: Number(String(url).split("f").pop()), naturalWidth: 400, naturalHeight: 300 }),
    });
    const pageDraws = [[]];
    for (const op of opsLog) {
      if (op.kind === "encode") pageDraws.push([]);
      else pageDraws[pageDraws.length - 1].push(op.frameIdx);
    }
    // Drop trailing chunk after last encode.
    pageDraws.pop();
    assert.equal(res.contract.pages.length, 3);
    assert.equal(pageDraws.length, 3, `one raster page encode per page: ${JSON.stringify(pageDraws)}`);
    for (let i = 0; i < 3; i++) {
      assert.ok(pageDraws[i].length > 0, `page ${i} draws its frame`);
      assert.ok(pageDraws[i].every(fi => fi === i), `viewport-sequence page ${i} must draw ONLY frame ${i}, got ${JSON.stringify(pageDraws[i])}`);
    }
    assert.equal(res.contract.meta.envelope.strategy, "viewport-sequence");
    assert.equal(res.contract.meta.envelope.stickyMode, "viewport");
    assert.equal(res.contract.meta.envelope.fixedMode, "per-viewport");
  } finally {
    proto.getContext = origGetContext;
    proto.toDataURL = origToDataURL;
    dom.window.close();
  }
});

test("#41 viewport-sequence stopped by pCap (maxPages: 2) reports stopReason='p-cap', CONTENT_TRUNCATED and coverageRatio<1", async () => {
  const { dom, document, view } = makeDom("<p>pcap fixture</p>", { width: 400, height: 3000, vpHeight: 300 });
  document.body.getBoundingClientRect = () => rect(0, -view.scrollY, 400, 3000);
  const restoreCanvas = installCanvasMock(view);
  const provider = simpleRasterProvider({ width: 400, vpH: 300 });
  try {
    const res = await captureVisualCompleteDocument(document, {
      envelopeStrategy: "viewport-sequence", maxPages: 2,
      trustedRasterProvider: provider, contentWidth: 400, contentHeightPt: 300,
      sleepMs: async () => {}, decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 300 }),
    });
    const c = res.contract;
    assert.equal(provider.calls.length, 2, "provider only called pCap=2 times");
    assert.equal(c.pages.length, 2);
    assert.equal(c.meta.envelope.pCap, 2);
    assert.equal(c.meta.envelope.stopReason, "p-cap");
    assert.ok(c.meta.envelope.coverageRatio < 1, `coverageRatio must be <1, got ${c.meta.envelope.coverageRatio}`);
    assert.ok(c.losses.some(l => l.code === "CONTENT_TRUNCATED"));
  } finally {
    restoreCanvas();
    dom.window.close();
  }
});

test("#43 FORCED_SPLIT bbox.y is actual cut position (slice top + slice height), not slice start", async () => {
  const { dom, document, view } = makeDom("<p>forced split fixture</p>", { width: 400, height: 1500, vpHeight: 300 });
  document.body.getBoundingClientRect = () => rect(0, -view.scrollY, 400, 1500);
  // Every strip row non-uniform (high variance) so no blank row exists -> all interior cuts forced.
  const restoreCanvas = installCanvasMock(view, {
    pixelsFor: (w, h) => {
      const data = new Uint8Array(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          const v = ((x * 97 + y * 53) % 2) ? 10 : 250;
          data[i] = v; data[i + 1] = v; data[i + 2] = v; data[i + 3] = 255;
        }
      }
      return data;
    },
  });
  const provider = simpleRasterProvider({ width: 400, vpH: 300 });
  try {
    const res = await captureVisualCompleteDocument(document, {
      trustedRasterProvider: provider, contentWidth: 400, contentHeightPt: 200, maxPages: 10, hCap: 20000,
      sleepMs: async () => {}, decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 300 }),
    });
    const forced = res.contract.losses.filter(l => l.code === "FORCED_SPLIT");
    assert.ok(forced.length >= 1, "expected forced split losses");
    for (const l of forced) {
      const idx = l.sliceIndex;
      assert.ok(Number.isInteger(idx) && idx >= 0 && idx < res.contract.pages.length);
      assert.equal(l.mechanism, "M6");
      assert.ok(l.bbox && l.bbox.width > 0 && l.bbox.height > 0);
      const sliceTop = res.contract.pages.slice(0, idx).reduce((sum, p) => sum + p.blocks[0].sourceHeight, 0);
      const sliceH = res.contract.pages[idx].blocks[0].sourceHeight;
      const expectedCutY = Math.round(Math.min(sliceTop + sliceH, Math.max(0, res.contract.meta.envelope.finalHeightPx - 1)) * 1000) / 1000;
      assert.ok(Math.abs(l.bbox.y - expectedCutY) < 0.01, `FORCED_SPLIT bbox.y=${l.bbox.y} must be cut point ${expectedCutY}, not slice start ${sliceTop}`);
      assert.ok(l.bbox.y > sliceTop + 1, "bbox.y is cut position rather than slice start");
    }
  } finally {
    restoreCanvas();
    dom.window.close();
  }
});

test("#65 Shadow DOM host position/z-index anchors enter text paint chain and control overlap order", async () => {
  const { dom, document } = makeDom(
    `<div id="host" style="position:relative;z-index:5;width:200px;height:80px"></div>` +
    `<div id="cover" style="position:relative;z-index:1;width:200px;height:80px;background-color:#ff0000"></div>`,
    { width: 390, height: 600 },
  );
  const host = document.getElementById("host");
  const cover = document.getElementById("cover");
  host.getBoundingClientRect = () => rect(10, 20, 200, 80);
  cover.getBoundingClientRect = () => rect(10, 20, 200, 80);
  const sr = host.attachShadow({ mode: "open" });
  const span = document.createElement("span");
  span.style.fontSize = "16px";
  span.style.color = "#111111";
  span.style.display = "block";
  span.textContent = "Shadow anchor text";
  span.getBoundingClientRect = () => rect(20, 30, 120, 24);
  sr.appendChild(span);
  try {
    const r = await captureStructuredDocument(document, {});
    const els = allElements(r.contract);
    const stIdx = els.findIndex(e => e.type === "text" && e.text.includes("Shadow anchor text"));
    const coverIdx = els.findIndex(e => e.type === "rect" && e.fill && String(e.fill).toUpperCase().includes("FF0000"));
    assert.ok(stIdx >= 0, `shadow text present: ${JSON.stringify(els.map(e => e.type))}`);
    assert.ok(coverIdx >= 0, `overlapping red cover rect emitted: ${JSON.stringify(els.map(e => [e.type, e.fill]))}`);
    assert.ok(
      stIdx > coverIdx,
      `host z-index:5 must hoist shadow text above later light-DOM z-index:1 cover rect; stIdx=${stIdx}, coverIdx=${coverIdx}`,
    );

    // Reverse z-index: host anchor must also keep shadow text below a higher z-index cover.
    host.style.zIndex = "1";
    cover.style.zIndex = "5";
    const r2 = await captureStructuredDocument(document, {});
    const els2 = allElements(r2.contract);
    const st2 = els2.findIndex(e => e.type === "text" && e.text.includes("Shadow anchor text"));
    const cover2 = els2.findIndex(e => e.type === "rect" && e.fill && String(e.fill).toUpperCase().includes("FF0000"));
    assert.ok(st2 >= 0 && cover2 >= 0);
    assert.ok(st2 < cover2, `host z-index:1 < cover z-index:5 must keep cover above shadow text (st=${st2}, cover=${cover2})`);
  } finally {
    dom.window.close();
  }
});

test("#64 visual-complete cumulative raster budget bounds base64 and serialized JSON < 50 MiB and truncates consistently", async () => {
  const { dom, document, view } = makeDom("<p>cumulative budget body text</p>", { width: 400, height: 4800, vpHeight: 300 });
  document.body.getBoundingClientRect = () => rect(0, -view.scrollY, 400, 4800);
  // 4.5 MiB decoded -> exactly 6 MiB base64 chars; each slice is <= 5 MiB so per-image budget passes.
  const sliceB64 = "A".repeat(6 * 1024 * 1024);
  assert.equal(base64DecodedByteLength(sliceB64), Math.floor(4.5 * 1024 * 1024));
  const restoreCanvas = installCanvasMock(view, {
    toDataURL: () => "data:image/png;base64," + sliceB64,
  });
  const provider = simpleRasterProvider({ width: 400, vpH: 300 });
  try {
    const res = await captureVisualCompleteDocument(document, {
      trustedRasterProvider: provider, contentWidth: 400, contentHeightPt: 400,
      sleepMs: async () => {}, decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 300 }),
    });
    const c = res.contract;
    const resourceValues = Object.values(c.resources);
    const totalBase64Chars = resourceValues.reduce((sum, r) => sum + r.data.length, 0);
    const jsonBytes = new TextEncoder().encode(JSON.stringify(c)).length;
    assert.ok(totalBase64Chars > 0, "at least one raster slice retained");
    assert.ok(totalBase64Chars <= 44 * 1024 * 1024, `base64 chars ${totalBase64Chars} must stay within 44 MiB budget`);
    assert.ok(totalBase64Chars < 50 * 1024 * 1024, "total base64 well below Bridge 50 MiB limit");
    assert.ok(jsonBytes < 50 * 1024 * 1024, `serialized request ${jsonBytes} must be < Bridge Limits.REQUEST_BYTES (50 MiB) so no 413`);
    assert.ok(jsonBytes <= 46 * 1024 * 1024, `serialized request ${jsonBytes} within safe 46 MiB budget ceiling`);

    assert.equal(c.meta.envelope.stopReason, "budget", "budget truncation sets stopReason=budget");
    assert.ok(c.meta.envelope.coverageRatio < 1, `coverageRatio must be < 1 on budget truncation, got ${c.meta.envelope.coverageRatio}`);
    assert.ok(c.pages.length >= 1 && c.pages.length < 12, `expected partial pages out of 12 planned, got ${c.pages.length}`);
    assert.equal(Object.keys(c.resources).length, c.pages.length, "only slices retained in pages have resources");
    const pageHeightSum = c.pages.reduce((s, p) => s + p.blocks[0].sourceHeight, 0);
    assert.ok(Math.abs(c.meta.envelope.finalHeightPx - pageHeightSum) < 1, `finalHeightPx ${c.meta.envelope.finalHeightPx} matches pages height sum ${pageHeightSum}`);
    assert.ok(Math.abs(c.meta.envelope.coverageRatio - pageHeightSum / 4800) < 0.01, "coverageRatio reflects retained page coverage");

    for (const p of c.pages) {
      const imgs = p.blocks[0].elements.filter(e => e.type === "image" && e.role === "raster");
      assert.equal(imgs.length, 1, "each retained slice has exactly one raster element");
      assert.ok(c.resources[imgs[0].ref], "raster element ref resolves to an admitted resource");
    }
    assert.ok(c.losses.some(l => l.code === "CONTENT_TRUNCATED"), "CONTENT_TRUNCATED recorded");
    assert.ok(c.losses.some(l => l.code === "BUDGET_IMAGE_BYTES"), "BUDGET_IMAGE_BYTES recorded for omitted rasters");
    for (const l of c.losses) {
      if (l.code === "FORCED_SPLIT") {
        assert.ok(typeof l.sliceIndex === "number" && l.sliceIndex >= 0 && l.sliceIndex < c.pages.length, "no FORCED_SPLIT loss for unemitted slices");
      }
    }
    assert.equal(c.attestation.status, "PARTIAL", "budget truncation cannot claim PASS attestation");
    assert.ok(res.warnings.some(w => w.includes("budget") || w.includes("截断")), "budget truncation surfaced in warnings");
  } finally {
    restoreCanvas();
    dom.window.close();
  }
});

test("#68 planStructuredSlices keeps forced flag for forced cut through protected span", () => {
  const p = planStructuredSlices(1000, 500, [], 200, [{ top: 0, bottom: 900 }]);
  assert.ok(p.forcedCuts.some(f => Math.abs(f.y - 500) < 0.01), `forcedCuts must include cut at 500: ${JSON.stringify(p.forcedCuts)}`);
  assert.equal(p.linesCut, 1, "linesCut still counts crossed protected span for PROTECTED_SPAN_CUT");
  // Safe boundary cut is not reported as FORCED_SPLIT.
  const safe = planStructuredSlices(1000, 500, [500], 200, []);
  assert.equal(safe.forcedCuts.length, 0, `clean boundary cut at 500 must not be FORCED_SPLIT: ${JSON.stringify(safe.forcedCuts)}`);
});

test("#72 elastic planner keeps soft span whole via elastic final slice instead of forced split", () => {
  const p = planStructuredSlices(1292, 616, [], 200, [], { softSpans: [{ top: 600, bottom: 1292 }] });
  assert.equal(p.truncated, false);
  assert.equal(p.forcedCuts.length, 0, `no forced split needed when elastic page keeps card whole: ${JSON.stringify(p)}`);
  for (const s of p.slices.slice(0, -1)) {
    const cut = s.top + s.height;
    assert.ok(!(cut > 600.5 && cut < 1291.5), `soft span [600,1292] kept whole, cut=${cut}`);
    assert.ok(s.height <= 616 * structured.MAX_ELASTIC_SLICE_RATIO);
  }
  assert.equal(p.slices.reduce((sum, s) => sum + s.height, 0), 1292);
});

test("#74 planVisualSlices reports truncated=true when hCap cuts exactly 1px and no false positive when height<=hCap", () => {
  const cutOne = planVisualSlices(400, 1001, [], 200, undefined, 1000);
  assert.equal(cutOne.truncated, true, "cutting exactly 1px by hCap must report truncated=true");
  assert.ok(cutOne.slices.reduce((s, x) => s + x.height, 0) <= 1000.001);
  const exact = planVisualSlices(400, 1000, [], 200, undefined, 1000);
  assert.equal(exact.truncated, false, "height == hCap must not report truncated");
  const under = planVisualSlices(400, 800, [], 200, undefined, 1000);
  assert.equal(under.truncated, false, "height < hCap must not report truncated");
});

test("#71 visual-complete budget cut removes goto links to omitted slices, keeps retained gotos and records LINK_SKIPPED", async () => {
  const { dom, document, view } = makeDom(`
    <a id="toKept" href="#kept">go kept</a>
    <a id="toDrop" href="#drop">go drop</a>
    <h2 id="kept">Kept heading target</h2>
    <h2 id="drop">Dropped heading target</h2>
    <p>body</p>
  `, { width: 400, height: 4800, vpHeight: 300 });
  const setBox = (el, r) => {
    el.getBoundingClientRect = () => r;
    el.getClientRects = () => [r];
  };
  setBox(document.getElementById("toKept"), rect(10, 60, 120, 20));
  setBox(document.getElementById("toDrop"), rect(10, 90, 120, 20));
  setBox(document.getElementById("kept"), rect(10, 500, 200, 24)); // slice 1 (retained)
  setBox(document.getElementById("drop"), rect(10, 3400, 200, 24)); // slice 8 (omitted by budget)
  document.body.getBoundingClientRect = () => rect(0, -view.scrollY, 400, 4800);
  const sliceB64 = "A".repeat(6 * 1024 * 1024); // 4.5 MiB decoded -> 6 MiB base64 per slice
  const restoreCanvas = installCanvasMock(view, { toDataURL: () => "data:image/png;base64," + sliceB64 });
  const provider = simpleRasterProvider({ width: 400, vpH: 300 });
  try {
    const res = await captureVisualCompleteDocument(document, {
      trustedRasterProvider: provider, contentWidth: 400, contentHeightPt: 400,
      sleepMs: async () => {}, decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 300 }),
    });
    const c = res.contract;
    assert.equal(c.meta.envelope.stopReason, "budget");
    assert.ok(c.meta.envelope.coverageRatio < 1);
    assert.ok(c.pages.length >= 2 && c.pages.length < 12, `expected partial pages, got ${c.pages.length}`);

    const destIds = new Set();
    const gotos = [];
    for (const p of c.pages) {
      for (const b of p.blocks) {
        if (b.type !== "layout") continue;
        for (const d of b.destinations || []) destIds.add(d.id);
        for (const l of b.links || []) {
          if (l.action && l.action.type === "goto") gotos.push(l);
        }
      }
    }
    assert.ok(destIds.size > 0, "retained page still has destinations (e.g. #kept on slice 1)");
    assert.ok(remainingTargetsValid(gotos, destIds), "every retained goto resolves to a destination in retained pages (Android validateLinksAndDestinations closure)");
    assert.equal(gotos.length, 1, `goto to retained target preserved, dangling goto removed: got ${gotos.length}`);
    const linkSkipped = c.losses.filter(l => l.code === "LINK_SKIPPED");
    assert.ok(linkSkipped.length >= 1, "LINK_SKIPPED loss emitted for removed dangling goto");
    assert.ok(linkSkipped.every(l => l.bbox && l.bbox.width > 0 && l.bbox.height > 0 && l.mechanism === "M12"), "LINK_SKIPPED entries carry M12 and positive bbox (region loss rule)");
    assert.ok(linkSkipped.reduce((s, l) => s + l.count, 0) >= 1);
    assert.equal(c.attestation.status, "PARTIAL");
  } finally {
    restoreCanvas();
    dom.window.close();
  }
});

function remainingTargetsValid(gotos, destIds) {
  return gotos.every(l => destIds.has(l.action.destination));
}

test("#73 large dropdown formFields JSON is metered into 6 MiB/request budget with exact PAGE_BUDGET_REACHED count", async () => {
  const { dom, document } = makeDom("<p>form budget host</p>", { width: 400, height: 800, vpHeight: 400 });
  const totalSelects = 70;
  for (let i = 0; i < totalSelects; i++) {
    const sel = document.createElement("select");
    sel.setAttribute("name", "dd_" + i);
    sel.style.display = "block";
    sel.style.fontSize = "16px";
    let firstVal = "";
    for (let j = 0; j < 200; j++) {
      const v = ("s" + i + "_o" + j + "_").padEnd(498, "v");
      if (j === 0) firstVal = v;
      const opt = document.createElement("option");
      opt.setAttribute("value", v);
      sel.appendChild(opt);
    }
    sel.value = firstVal;
    // so native-popup options are read by collectLayoutFormFields via o.value without element overhead.
    sel.getBoundingClientRect = () => rect(10, 20 + (i % 30), 200, 18);
    document.body.appendChild(sel);
  }
  const collectedBefore = collectLayoutFormFields(document, {});
  assert.equal(collectedBefore.items.length, totalSelects, `all ${totalSelects} dropdowns collected as valid fields, got ${collectedBefore.items.length}`);
  const oneFieldBytes = new TextEncoder().encode(JSON.stringify(collectedBefore.items[0].field)).length;
  assert.ok(oneFieldBytes * totalSelects > 6 * 1024 * 1024, `fixture form JSON ${oneFieldBytes * totalSelects} must exceed 6 MiB budget`);

  try {
    const r = await captureStructuredDocument(document, { contentWidth: 400, contentHeightPt: 400 });
    const c = r.contract;
    const retainedForms = [];
    let pageJsonTotal = 0;
    const enc = new TextEncoder();
    for (const p of c.pages) {
      for (const b of p.blocks) {
        if (b.type !== "layout") continue;
        for (const f of b.formFields || []) retainedForms.push(f);
        pageJsonTotal += enc.encode(JSON.stringify(b.elements || [])).length
          + enc.encode(JSON.stringify(b.headings || [])).length
          + enc.encode(JSON.stringify(b.formFields || [])).length;
      }
      const names = p.blocks.flatMap(b => b.formFields || []).map(f => f.name);
      assert.equal(new Set(names).size, names.length, "retained form field names unique per page");
    }
    const droppedForms = totalSelects - retainedForms.length;
    assert.ok(droppedForms > 0, `expected some fields dropped by JSON budget, kept ${retainedForms.length}/${totalSelects}`);
    assert.ok(retainedForms.length >= 10, "budget keeps a non-empty deterministic prefix of fields");
    assert.ok(pageJsonTotal <= 6 * 1024 * 1024 + 64, `elements+headings+formFields JSON ${pageJsonTotal} within MAX_STRUCTURED_JSON_BYTES`);
    const budgetLossCount = c.losses.filter(l => l.code === "PAGE_BUDGET_REACHED").reduce((s, l) => s + l.count, 0);
    assert.equal(budgetLossCount, droppedForms, "PAGE_BUDGET_REACHED total count equals actual omitted fields count");
    for (const f of retainedForms) {
      assert.equal(f.fieldType, "dropdown");
      assert.ok(Array.isArray(f.options) && f.options.length > 0 && f.options.includes(f.value), "kept dropdown value still in options");
      assert.ok(f.rect.width > 0 && f.rect.height > 0);
    }
    assert.notEqual(c.attestation.status, "PASS");
    assert.equal(c.attestation.status, "PARTIAL");
    assert.ok(r.warnings.some(w => w.includes("PAGE_BUDGET_REACHED")), "budget trimming surfaced in warnings");
    const serializedBytes = new TextEncoder().encode(JSON.stringify(c)).length;
    assert.ok(serializedBytes < 50 * 1024 * 1024, `serialized contract ${serializedBytes} < Bridge 50 MiB limit`);
  } finally {
    dom.window.close();
  }
});

test("S1226 extractDocument sourceUrl default resolves only on undefined without parameter reassignment", () => {
  const { dom, document } = makeDom("<article><p>Hello world body text for article</p></article>", { width: 400, height: 600 });
  try {
    const fromLocation = extractor.extractDocument(document);
    assert.equal(fromLocation.contract.meta.sourceUrl, "https://example.test/page");
    const fromUndefined = extractor.extractDocument(document, undefined);
    assert.equal(fromUndefined.contract.meta.sourceUrl, "https://example.test/page");
    const explicitEmpty = extractor.extractDocument(document, "");
    assert.equal(explicitEmpty.contract.meta.sourceUrl, "");
    const explicitUrl = extractor.extractDocument(document, "https://example.test/other");
    assert.equal(explicitUrl.contract.meta.sourceUrl, "https://example.test/other");
  } finally {
    dom.window.close();
  }
});

test("#20 base64DecodedByteLength matches exact Kotlin padding formula and MAX_RASTER_IMAGE_BYTES is 5 MiB", () => {
  assert.equal(MAX_RASTER_IMAGE_BYTES, 5 * 1024 * 1024);
  assert.equal(base64DecodedByteLength("AAAA"), 3);
  assert.equal(base64DecodedByteLength("AAA="), 2);
  assert.equal(base64DecodedByteLength("AA=="), 1);
  assert.equal(base64DecodedByteLength(" AAAA\nAA==\r\n"), 4);
  const bigB64 = "A".repeat(8 * 1024 * 1024); // 8 MiB chars = 6 MiB decoded
  assert.equal(base64DecodedByteLength(bigB64), 6 * 1024 * 1024);
  assert.ok(base64DecodedByteLength(bigB64) > MAX_RASTER_IMAGE_BYTES);
});

test("#20 failure branch: unshrinkable >5MiB slices are never placed in resources/raster elements, emit BUDGET_IMAGE_BYTES loss and non-PASS attestation", async () => {
  const { dom, document, view } = makeDom("<p>oversized slice text</p>", { width: 400, height: 700, vpHeight: 300 });
  document.body.getBoundingClientRect = () => rect(0, -view.scrollY, 400, 700);
  const bigB64 = "A".repeat(8 * 1024 * 1024); // 6 MiB decoded > 5 MiB
  const restoreCanvas = installCanvasMock(view, {
    toDataURL: () => "data:image/png;base64," + bigB64,
  });
  const provider = simpleRasterProvider({ width: 400, vpH: 300 });
  try {
    const res = await captureVisualCompleteDocument(document, {
      trustedRasterProvider: provider, contentWidth: 400, contentHeightPt: 400,
      sleepMs: async () => {}, decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 300 }),
    });
    const c = res.contract;
    assert.equal(Object.keys(c.resources).length, 0, "no >5MiB image resource admitted into contract.resources");
    for (const p of c.pages) {
      for (const e of p.blocks[0].elements) assert.ok(!(e.type === "image" && e.role === "raster"), "oversized raster image element omitted");
    }
    const loss = c.losses.find(l => l.code === "BUDGET_IMAGE_BYTES");
    assert.ok(loss, "BUDGET_IMAGE_BYTES ledger present");
    assert.equal(loss.mechanism, "M5");
    assert.ok(loss.bbox && loss.bbox.width > 0 && loss.bbox.height > 0, "BUDGET_IMAGE_BYTES carries non-null region bbox");
    assert.ok(res.warnings.some(w => w.includes("5 MiB") || w.includes("BUDGET_IMAGE_BYTES")));
    assert.notEqual(c.attestation.status, "PASS");
  } finally {
    restoreCanvas();
    dom.window.close();
  }
});

test("#20 success branch A: JPEG slice >5MiB re-encodes at lower quality (q85->q70->q50) keeping CSS geometry and logging LOSSY_ENCODING", async () => {
  const { dom, document, view } = makeDom("<p>jpeg reencode text</p>", { width: 400, height: 500, vpHeight: 300 });
  document.body.getBoundingClientRect = () => rect(0, -view.scrollY, 400, 500);
  const bigB64 = "A".repeat(8 * 1024 * 1024);
  const smallB64 = "A".repeat(1024);
  const attempts = [];
  const restoreCanvas = installCanvasMock(view, {
    toDataURL: function (mime, quality) {
      if (this.width !== 400 || this.height === 32) return "data:image/png;base64," + smallB64;
      attempts.push({ w: this.width, h: this.height, mime, quality });
      // q85 (0.85) and q70 (0.7) exceed 5 MiB; q50 (0.5) fits.
      const q = typeof quality === "number" ? quality : 1;
      const b64 = q >= 0.6 ? bigB64 : smallB64;
      return `data:${mime};base64,` + b64;
    },
  });
  const provider = simpleRasterProvider({ width: 400, vpH: 300 });
  try {
    const res = await captureVisualCompleteDocument(document, {
      trustedRasterProvider: provider, imageFormat: "jpeg", jpegQuality: 0.85, contentWidth: 400, contentHeightPt: 500,
      sleepMs: async () => {}, decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 300 }),
    });
    const c = res.contract;
    assert.ok(attempts.some(a => a.quality >= 0.6), "high-quality JPEG attempts recorded");
    assert.ok(attempts.some(a => a.quality === 0.5), "quality ladder reached q50");
    const rasterEls = allElements(c).filter(e => e.type === "image" && e.role === "raster");
    assert.ok(rasterEls.length >= 1 && rasterEls.length === Object.keys(c.resources).length, "raster elements kept and match resources");
    for (const r of Object.values(c.resources)) assert.ok(base64DecodedByteLength(r.data) <= 5 * 1024 * 1024);
    for (const p of c.pages) {
      const b = p.blocks[0];
      for (const e of b.elements.filter(x => x.type === "image" && x.role === "raster")) {
        assert.equal(e.width, b.sourceWidth);
        assert.equal(e.height, b.sourceHeight);
        assert.equal(e.fit, "fill");
        assert.ok(c.resources[e.ref], "every raster ref exists in resources");
      }
    }
    const sliceLoss = c.losses.find(l => l.code === "LOSSY_ENCODING" && typeof l.sliceIndex === "number");
    assert.ok(sliceLoss, "slice-level LOSSY_ENCODING ledger present for budget re-encode");
    assert.equal(sliceLoss.mechanism, "M10");
    assert.ok(sliceLoss.bbox && sliceLoss.bbox.width > 0 && sliceLoss.bbox.height > 0);
    assert.ok(/5 MiB|quality|downsampl/i.test(sliceLoss.reason));
  } finally {
    restoreCanvas();
    dom.window.close();
  }
});

test("#20 success branch B: PNG slice >5MiB downsamples slice bitmap pixels on separate canvas while sourceWidth/Height and box unchanged", async () => {
  const { dom, document, view } = makeDom("<p>png downsample text</p>", { width: 400, height: 500, vpHeight: 300 });
  document.body.getBoundingClientRect = () => rect(0, -view.scrollY, 400, 500);
  const bigB64 = "A".repeat(8 * 1024 * 1024);
  const smallB64 = "A".repeat(1024);
  const encodedWidths = [];
  const scaledDraws = [];
  const restoreCanvas = installCanvasMock(view, {
    toDataURL: function (mime) {
      if (this.height === 32 || this.width === 1) return "data:image/png;base64," + smallB64;
      encodedWidths.push(this.width);
      return "data:image/png;base64," + (this.width >= 380 ? bigB64 : smallB64);
    },
  });
  const proto = view.HTMLCanvasElement.prototype;
  const origGetContext = proto.getContext;
  proto.getContext = function (...args) {
    const cv = this;
    const ctx = origGetContext.apply(this, args);
    const origDraw = ctx.drawImage;
    ctx.drawImage = (...dargs) => {
      if (cv.width > 1 && cv.width < 400 && dargs.length >= 9 && dargs[0] && dargs[0].width === 400) {
        scaledDraws.push({ srcW: dargs[0].width, dstW: dargs[7], canvasW: cv.width });
      }
      return origDraw(...dargs);
    };
    return ctx;
  };
  const provider = simpleRasterProvider({ width: 400, vpH: 300 });
  try {
    const res = await captureVisualCompleteDocument(document, {
      trustedRasterProvider: provider, imageFormat: "png", contentWidth: 400, contentHeightPt: 500,
      sleepMs: async () => {}, decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 300 }),
    });
    const c = res.contract;
    assert.ok(encodedWidths.some(w => w >= 380), "full-res PNG attempted first");
    assert.ok(encodedWidths.some(w => w > 0 && w < 380), "downscaled pixel width re-encoded");
    assert.ok(scaledDraws.length > 0, "downscale drew original slice canvas into smaller pixel canvas");
    assert.ok(scaledDraws.every(d => d.dstW === d.canvasW && d.srcW === 400));
    const rasterEls = allElements(c).filter(e => e.type === "image" && e.role === "raster");
    assert.ok(rasterEls.length >= 1 && rasterEls.length === Object.keys(c.resources).length);
    for (const p of c.pages) {
      const b = p.blocks[0];
      for (const e of b.elements.filter(x => x.type === "image" && x.role === "raster")) {
        assert.equal(e.width, b.sourceWidth, "CSS element width unchanged (fit=fill stretches back)");
        assert.equal(e.height, b.sourceHeight, "CSS element height unchanged");
      }
    }
    for (const r of Object.values(c.resources)) assert.ok(base64DecodedByteLength(r.data) <= 5 * 1024 * 1024);
    const sliceLoss = c.losses.find(l => l.code === "LOSSY_ENCODING" && typeof l.sliceIndex === "number");
    assert.ok(sliceLoss && sliceLoss.mechanism === "M10" && sliceLoss.bbox, "downsampling logged as LOSSY_ENCODING with M10 and bbox");
  } finally {
    proto.getContext = origGetContext;
    restoreCanvas();
    dom.window.close();
  }
});

test("#21 visual-complete emits WIDE_GAMUT_L2 (M9, F5, warn) when page uses display-p3 and not on sRGB pages", async () => {
  const { dom, document, view } = makeDom(`<div style="color: color(display-p3 1 0 0);font-size:16px">广色域文字</div><p>body text</p>`, { width: 400, height: 800, vpHeight: 300 });
  const restoreCanvas = installCanvasMock(view);
  const provider = simpleRasterProvider({ width: 400, vpH: 300 });
  try {
    const res = await captureVisualCompleteDocument(document, {
      trustedRasterProvider: provider, contentWidth: 400, contentHeightPt: 300,
      sleepMs: async () => {}, decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 300 }),
    });
    const l = res.contract.losses.find(x => x.code === "WIDE_GAMUT_L2");
    assert.ok(l, "WIDE_GAMUT_L2 loss present in visual-complete");
    assert.equal(l.count, 1);
    assert.equal(l.bbox, null);
    assert.equal(l.mechanism, "M9");
    assert.equal(l.severity, "warn");
    assert.equal(l.category, "F5");
    assert.equal(res.contract.meta.envelope.colorSpace, "srgb");
  } finally {
    restoreCanvas();
    dom.window.close();
  }
  const clean = makeDom("<p>sRGB only text</p>", { width: 400, height: 800, vpHeight: 300 });
  const restore2 = installCanvasMock(clean.view);
  const provider2 = simpleRasterProvider({ width: 400, vpH: 300 });
  try {
    const res2 = await captureVisualCompleteDocument(clean.document, {
      trustedRasterProvider: provider2, contentWidth: 400, contentHeightPt: 300,
      sleepMs: async () => {}, decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 300 }),
    });
    assert.equal(res2.contract.losses.some(l => l.code === "WIDE_GAMUT_L2"), false, "sRGB page must not emit WIDE_GAMUT_L2");
  } finally {
    restore2();
    clean.dom.window.close();
  }
});

// ---------------------------------------------------------------------------
// structured.ts items
// ---------------------------------------------------------------------------

test("#12 captureStructuredDocument measures width AFTER <details> expand-all (wide content not clipped to old width)", async () => {
  const { dom, document, view } = makeDom(`<details id="d"><summary>S</summary><p id="inner">wide table content inside details</p></details><p>outside text</p>`, { width: 390, height: 600 });
  const d = document.getElementById("d");
  document.getElementById("inner").getBoundingClientRect = () => rect(10, 40, 1150, 24);
  Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => (d.open ? 1170 : 390) });
  Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => (d.open ? 1170 : 390) });
  try {
    const r = await captureStructuredDocument(document, { interactionState: "expand-all", contentRatio: 746 / 499 });
    const sw = r.contract.pages[0].blocks[0].sourceWidth;
    assert.equal(sw, 1170, `sourceWidth must be post-expansion width 1170, got ${sw}`);
    assert.equal(d.open, false, "details restored closed after capture");
    assert.equal(document.body.scrollWidth, 390, "live width restored after capture");
    assert.equal(r.contract.pages[0].blocks[0].sourceWidth, 1170, "contract sourceWidth not retroactively altered by restore");

    const rVisible = await captureStructuredDocument(document, { interactionState: "visible", contentRatio: 746 / 499 });
    assert.equal(rVisible.contract.pages[0].blocks[0].sourceWidth, 390, "visible mode keeps natural width");
    assert.equal(d.open, false);
  } finally { dom.window.close(); }
});

test("#13 record() returns stored object so opacity<1 text join mutates records copy (Hello + world -> Hello world)", async () => {
  const { dom, document } = makeDom(`<p id="p" style="opacity:0.5;font-size:16px">Hello world</p>`, { width: 390, height: 600 });
  const p = document.getElementById("p");
  p.textContent = "";
  p.appendChild(document.createTextNode("Hello "));
  p.appendChild(document.createTextNode("world"));
  p.getBoundingClientRect = () => rect(10, 20, 200, 24);
  try {
    const r = await captureStructuredDocument(document, {});
    const texts = allTexts(r.contract);
    const merged = texts.filter(t => t.text.includes("world"));
    assert.equal(merged.length, 1, `expected single joined text element, got ${JSON.stringify(texts.map(t => t.text))}`);
    assert.equal(merged[0].text, "Hello world", "joined text retains both halves in the stored record");
    assert.ok(Math.abs((merged[0].opacity ?? 1) - 0.5) < 1e-6, `joined record keeps opacity 0.5, got ${merged[0].opacity}`);
  } finally { dom.window.close(); }
});

test("#14 Shadow DOM effectiveOpacity composes host and ancestor opacity via composed tree (0.5 * 0.8 = 0.4)", async () => {
  const { dom, document, view } = makeDom(`<div id="host" style="opacity:0.5;width:200px;height:60px">host anchor</div>`, { width: 390, height: 600 });
  const host = document.getElementById("host");
  host.getBoundingClientRect = () => rect(10, 20, 200, 60);
  const sr = host.attachShadow({ mode: "open" });
  const span = document.createElement("span");
  span.style.opacity = "0.8";
  span.style.fontSize = "16px";
  span.style.display = "block";
  span.textContent = "shadow inner text";
  span.getBoundingClientRect = () => rect(20, 30, 140, 24);
  sr.appendChild(span);
  // Make sure computed style lookup on shadow span works (jsdom does compute inline opacity on detached/shadow nodes).
  assert.equal(view.getComputedStyle(span).opacity, "0.8");
  try {
    const r = await captureStructuredDocument(document, {});
    const texts = allTexts(r.contract);
    const st = texts.find(t => t.text.includes("shadow inner text"));
    assert.ok(st, `shadow text collected: ${JSON.stringify(texts.map(t => t.text))}`);
    assert.ok(Math.abs((st.opacity ?? 1) - 0.4) < 1e-6, `expected composed opacity ~0.4 (host 0.5 * span 0.8), got ${st.opacity}`);
  } finally { dom.window.close(); }
});

test("#45 <video> without poster emits bbox OPAQUE_REGION (M4, opaque, F2) loss and cannot PASS; poster control differs", async () => {
  const { dom, document } = makeDom(`<p>surrounding paragraph text</p><video id="v" style="width:200px;height:120px"></video>`, { width: 390, height: 600 });
  document.getElementById("v").getBoundingClientRect = () => rect(10, 60, 200, 120);
  try {
    const r = await captureStructuredDocument(document, {});
    assert.notEqual(r.contract.attestation.status, "PASS", "video without poster must not yield PASS");
    assert.equal(r.contract.attestation.status, "PARTIAL");
    const loss = r.contract.losses.find(l => l.code === "OPAQUE_REGION" && l.mechanism === "M4");
    assert.ok(loss, "OPAQUE_REGION M4 loss ledgered for no-poster video");
    assert.equal(loss.count, 1);
    assert.equal(loss.severity, "opaque");
    assert.equal(loss.category, "F2");
    assert.ok(loss.bbox && loss.bbox.width > 0 && loss.bbox.height > 0);
    assert.ok(loss.reason.length > 0 && loss.reason.length <= 500 && !/[\r\n\u0000-\u001f\u007f]/.test(loss.reason));
    assert.ok(r.warnings.some(w => w.includes("losses")), "warning accurately points to ledgered items");
  } finally { dom.window.close(); }
});

test("#6 select with empty options and non-empty value is never emitted as dropdown (UNSUPPORTED_INTERACTION instead); option controls stripped", async () => {
  const { dom, document } = makeDom(`
    <select id="s1" name="noOpt"><option value="\u0001">only-control</option></select>
    <select id="s2" name="cleanSel"><option value="a\u007Fb\u0001c" selected>cleaned</option></select>
    <p>form context text</p>
  `);
  const s1 = document.getElementById("s1"), s2 = document.getElementById("s2");
  Object.defineProperty(s1, "value", { configurable: true, get: () => "orphan-value" });
  s1.getBoundingClientRect = () => rect(10, 30, 160, 24);
  s2.getBoundingClientRect = () => rect(10, 70, 160, 24);
  try {
    const direct = collectLayoutFormFields(document, {});
    assert.equal(direct.items.some(i => i.field.name === "noOpt"), false, "empty-options non-empty-value select not emitted");
    assert.ok(direct.unsupported.some(u => u.bbox && u.bbox.width > 0 && u.reason.length > 0), "recorded in unsupported with bbox");
    const cleanField = direct.items.find(i => i.field.name === "cleanSel");
    assert.ok(cleanField);
    for (const opt of cleanField.field.options || []) {
      for (const ch of opt) assert.ok(ch.charCodeAt(0) >= 0x20 && ch.charCodeAt(0) !== 0x7f, "options contain no C0 control or DEL");
    }

    const r = await captureStructuredDocument(document, {});
    const fields = r.contract.pages.flatMap(p => p.blocks).flatMap(b => b.formFields || []);
    assert.equal(fields.some(f => f.name === "noOpt" || f.fieldType === "dropdown" && !f.options.length), false, "contract contains no invalid dropdown");
    assert.ok(r.contract.losses.some(l => l.code === "UNSUPPORTED_INTERACTION" && l.bbox && l.bbox.width > 0), "UNSUPPORTED_INTERACTION loss with bbox present");
  } finally { dom.window.close(); }
});

test("#11 link-skip detail cap (default 2000) emits summary LINK_SKIPPED with exact overflow count and linkCoverage counts overflow once", async () => {
  const badLinks = Array.from({ length: 12 }, (_, i) => `<a id="bad${i}" href="javascript:alert(${i})">bad ${i}</a>`).join("");
  const { dom, document, view } = makeDom(`${badLinks}<a id="ok1" href="https://example.test/one">ok1</a><a id="ok2" href="https://example.test/two">ok2</a><p>link page body</p>`, { width: 390, height: 1200 });
  document.querySelectorAll("a[href]").forEach((a, i) => {
    a.getBoundingClientRect = () => rect(10, 20 + i * 40, 120, 20);
    a.getClientRects = () => [rect(10, 20 + i * 40, 120, 20)];
  });
  try {
    // Direct call with small detail cap: default remains 2000 in production.
    const defRes = collectStructuredLinks(document, view, 390, 1200, {});
    assert.equal(defRes.skipped, 12);
    assert.equal(defRes.skippedItems.length, 12);
    assert.equal(defRes.overflowSkippedCount, 0);

    const small = collectStructuredLinks(document, view, 390, 1200, { maxSkippedLinkDetails: 5 });
    assert.equal(small.skippedItems.length, 5);
    assert.equal(small.overflowSkippedCount, 7);
    assert.equal(small.skipped, 12, "skipped already includes overflow once (not 19)");

    const r = await captureStructuredDocument(document, { maxSkippedLinkDetails: 5 });
    const linkLosses = r.contract.losses.filter(l => l.code === "LINK_SKIPPED");
    assert.ok(linkLosses.length >= 6);
    const summary = linkLosses.filter(l => l.count > 1);
    assert.equal(summary.length, 1, "exactly one summary LINK_SKIPPED entry for overflow");
    assert.equal(summary[0].count, 7);
    assert.equal(summary[0].mechanism, "M12");
    assert.ok(summary[0].bbox && summary[0].bbox.width > 0 && summary[0].bbox.height > 0, "summary bbox non-null");
    assert.ok(summary[0].reason.includes("Summary"), "summary reason identifies aggregate entry");
    const totalLinkSkipCount = linkLosses.reduce((s, l) => s + l.count, 0);
    assert.equal(totalLinkSkipCount, 12, "sum of LINK_SKIPPED counts equals total skipped links (conservation, no double count)");
    // 2 safe links exported + 12 skipped -> linkCoverage = 2/14 (not 2/7 ignoring overflow).
    assert.ok(Math.abs(r.contract.attestation.linkCoverage - (2 / 14)) < 1e-9, `linkCoverage expected ~${2 / 14}, got ${r.contract.attestation.linkCoverage}`);
  } finally { dom.window.close(); }
});

test("#16 internal goto targets beyond finalHeight (hCap) are filtered from destinations, goto links omitted with ledger and closure holds", async () => {
  const { dom, document, view } = makeDom(`
    <p id="top">top content</p>
    <a id="gIn" href="#inside">to inside</a><div id="inside">inside target block</div>
    <a id="gOut" href="#beyond">to beyond</a><div id="beyond">beyond target block</div>
    <p>filler content</p>
  `, { width: 390, height: 4000 });
  document.getElementById("inside").getBoundingClientRect = () => rect(10, 150, 320, 30);
  document.getElementById("beyond").getBoundingClientRect = () => rect(10, 900, 320, 30);
  document.getElementById("gIn").getBoundingClientRect = () => rect(10, 50, 120, 20);
  document.getElementById("gIn").getClientRects = () => [rect(10, 50, 120, 20)];
  document.getElementById("gOut").getBoundingClientRect = () => rect(10, 80, 120, 20);
  document.getElementById("gOut").getClientRects = () => [rect(10, 80, 120, 20)];
  try {
    const hCap = 400;
    const r = await captureStructuredDocument(document, { hCap, contentRatio: 746 / 499 });
    const blocks = r.contract.pages.flatMap(p => p.blocks);
    const allDests = blocks.flatMap(b => b.destinations || []);
    const allLinks = blocks.flatMap(b => b.links || []);
    assert.ok(r.contract.meta.envelope.coverageRatio < 1);
    // No destination points past captured height, and every goto resolves to an emitted destination id.
    const destIds = new Set(allDests.map(d => d.id));
    assert.equal(allDests.length, 1, "only inside target emitted as destination");
    assert.equal(destIds.has(allDests[0].id), true);
    assert.ok(allLinks.filter(l => l.action.type === "goto").every(l => destIds.has(l.action.destination)), "goto closure preserved");
    assert.ok(!allLinks.some(l => l.action.type === "goto" && !destIds.has(l.action.destination)));
    // Out-of-range goto was explicitly skipped in ledger (LINK_SKIPPED with bbox).
    assert.ok(r.contract.losses.some(l => l.code === "LINK_SKIPPED" && l.bbox && l.reason.includes("outside the final captured height")), "dropped out-of-range goto ledgered");
    // #18 linkCoverage uses actually emitted unique links (1 kept out of 2 eligible), not pre-layout counts.
    assert.ok(Math.abs(r.contract.attestation.linkCoverage - 0.5) < 1e-9);
    const spanning = structured.layoutStructuredLinks(
      [{ action: { type: "uri", uri: "https://example.test/" }, fragments: [{ x: 10, y: 20, width: 100, height: 500 }], description: "span" }],
      [], [{ top: 0, height: 300 }, { top: 300, height: 300 }], 390,
    );
    assert.equal(spanning.links.flat().length, 2, "one spanning link emits one entry per page");
    assert.equal(spanning.placedCount, 1, "linkCoverage numerator counts the spanning link once, not per page");
  } finally { dom.window.close(); }
});

test("#15 static structured capture reports envelope.strategy=document and ledgers requested viewport-sequence", async () => {
  const { dom, document } = makeDom("<p>semantic strategy truth</p>", { width: 390, height: 600 });
  try {
    const r = await captureStructuredDocument(document, { envelopeStrategy: "viewport-sequence" });
    const env = r.contract.meta.envelope;
    assert.equal(env.strategy, "document");
    assert.equal(env.stickyMode, "in-flow");
    assert.equal(env.fixedMode, "once-ledger");
    assert.ok(r.contract.losses.some(l => l.code === "ENVELOPE_POLICY_APPLIED" && l.bbox === null), "document-level ENVELOPE_POLICY_APPLIED loss");
    assert.ok(r.warnings.some(w => w.includes("viewport-sequence")));

    const rDefault = await captureStructuredDocument(document, {});
    assert.equal(rDefault.contract.meta.envelope.strategy, "document");
    assert.equal(rDefault.contract.losses.some(l => l.code === "ENVELOPE_POLICY_APPLIED"), false, "no spurious loss when strategy not overridden");
  } finally { dom.window.close(); }
});

test("#36 production slices satisfy slice.height * scale <= contentHeight, textBboxCrossings=0 and no silent bottom clipping", async () => {
  // Direct planner stress including tall atomic cards and sparse boundaries that used to trigger +14% elastic stretch.
  const cases = [
    { sh: 5000, ih: 583, bounds: [610, 1220, 1800], spans: [{ top: 540, bottom: 1180, atomic: true }] },
    { sh: 1040, ih: 998, bounds: [], spans: [] },
    { sh: 3092, ih: 616, bounds: [547, 1128, 1601, 2040, 2900, 2985], spans: [{ top: 2004, bottom: 2430, atomic: true }, { top: 2430, bottom: 2871, atomic: true }] },
    { sh: 777, ih: 616, bounds: [750], spans: [{ top: 590, bottom: 700, atomic: true }] },
  ];
  for (const c of cases) {
    const p = planStructuredSlices(c.sh, c.ih, c.bounds, 50, [], { softSpans: c.spans });
    assert.ok(p.slices.length > 0);
    for (const s of p.slices) assert.ok(s.height <= c.ih * structured.MAX_ELASTIC_SLICE_RATIO, `planner slice height ${s.height} must be <= elastic cap of ${c.ih}`);
  }

  // Full capture integration: paragraphs + tall cards.
  const paras = Array.from({ length: 90 }, (_, i) => `<p id="p${i}" style="margin:0;font-size:16px;line-height:22px">第 ${i} 段测试文本内容用于验证分页高度不越界</p>`).join("");
  const { dom, document } = makeDom(paras, { width: 390, height: 3200 });
  document.querySelectorAll("p").forEach((el, i) => { el.getBoundingClientRect = () => rect(0, i * 34, 390, 24); });
  try {
    const contentRatio = 746 / 499;
    const contentWidth = 499;
    const r = await captureStructuredDocument(document, { contentRatio, contentWidth });
    const blocks = r.contract.pages.flatMap(p => p.blocks);
    assert.ok(blocks.length >= 3, "multi-page capture");
    for (const b of blocks) {
      const scale = Math.min(contentWidth / b.sourceWidth, (contentRatio * contentWidth) / b.sourceHeight); // native minOf transform
      assert.ok(b.sourceHeight * scale <= contentRatio * contentWidth + 1e-6, `sourceHeight*scale=${b.sourceHeight * scale} exceeds contentHeight=${contentRatio * contentWidth}`);
      assert.ok(b.headings.length <= 200 && b.formFields.length <= 200);
      for (const e of b.elements) {
        if (e.type === "text") assert.ok(e.y >= -0.5 && e.y + e.height <= b.sourceHeight + 0.5, "placed text stays inside slice bbox");
      }
    }
    assert.equal(r.contract.attestation.textBboxCrossings, 0, "no text bbox crossings");
    assert.ok(r.contract.attestation.scope === "contract-geometry" && (r.contract.attestation.status !== "PASS" || r.contract.attestation.textBboxCrossings === 0));
  } finally { dom.window.close(); }
});

test("#36 per-page layout headings and formFields stay within 200 (and global <=2000) even when DOM has more", async () => {
  const heads = Array.from({ length: 260 }, (_, i) => `<h3 style="margin:0">Heading ${i}</h3>`).join("");
  const inputs = Array.from({ length: 260 }, (_, i) => `<input type="text" name="f${i}" value="v${i}">`).join("");
  const { dom, document } = makeDom(heads + inputs + "<p>anchor text</p>", { width: 390, height: 20000 });
  document.querySelectorAll("h3, input").forEach((el, i) => { el.getBoundingClientRect = () => rect(10, 10 + i * 2, 200, 12); });
  document.querySelector("p").getBoundingClientRect = () => rect(10, 100, 200, 20);
  try {
    const r = await captureStructuredDocument(document, { hCap: 20000 });
    for (const page of r.contract.pages) {
      const hc = page.blocks.reduce((s, b) => s + (b.headings || []).length, 0);
      const fc = page.blocks.reduce((s, b) => s + (b.formFields || []).length, 0);
      assert.ok(hc <= 200 && fc <= 200, `per-page headings/forms caps respected: h=${hc}, f=${fc}`);
    }
    const totalH = r.contract.pages.reduce((s, p) => s + p.blocks.reduce((x, b) => x + (b.headings || []).length, 0), 0);
    const totalF = r.contract.pages.reduce((s, p) => s + p.blocks.reduce((x, b) => x + (b.formFields || []).length, 0), 0);
    assert.ok(totalH <= 2000 && totalF <= 2000);
    assert.ok(r.contract.losses.some(l => l.code === "PAGE_BUDGET_REACHED"), "omitted headings/forms budgeted in ledger");
  } finally { dom.window.close(); }
});

test("#44 concurrent 4-worker fallback budget check runs AFTER await and commits atomically (total <= MAX_TOTAL_IMAGE_CHARS)", async () => {
  const chunkChars = 6 * 1024 * 1024; // 6 Mi chars = 4.5 MiB decoded (passes per-image 5 MiB pngWithinLimit)
  const MAX_CHARS = 44 * 1024 * 1024; // 46,137,344 chars
  const N = 10;
  const boxes = Array.from({ length: N }, (_, i) =>
    `<div id="fx${i}" style="background-image:radial-gradient(circle,#f00,#00f);width:40px;height:40px">fx${i}</div>`).join("");
  const { dom, document, view } = makeDom(`<p>fallback host text</p>${boxes}`, { width: 390, height: 800 });
  document.querySelectorAll("[id^='fx']").forEach((el, i) => { el.getBoundingClientRect = () => rect(10 + (i % 2) * 50, 60 + i * 45, 40, 40); });
  const restoreCanvas = installCanvasMock(view, {
    pixelsFor: (w, h) => {
      const data = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < w * h; i++) {
        const on = (i % 2) === 0 ? 255 : 0;
        data[i * 4] = on; data[i * 4 + 1] = on; data[i * 4 + 2] = on; data[i * 4 + 3] = 255;
      }
      return data;
    },
    toDataURL: function (mime) {
      if (mime === "image/jpeg") return "data:image/jpeg;base64," + "A".repeat(1000);
      return "data:image/png;base64," + "A".repeat(chunkChars);
    },
  });
  const restoreImage = installFakeImage(view, { pngDelayMs: 12, svgDelayMs: 3 });
  const prevXMLSerializer = globalThis.XMLSerializer, prevDOMParser = globalThis.DOMParser;
  globalThis.XMLSerializer = view.XMLSerializer;
  globalThis.DOMParser = view.DOMParser;
  try {
    const r = await captureStructuredDocument(document, {});
    const resources = r.contract.resources;
    const refs = Object.keys(resources);
    const committedChars = Object.values(resources).reduce((s, x) => s + x.data.length, 0);
    // With 6 Mi chars per fallback, 7 fit (42 Mi chars) and 8th would reach 48 Mi chars > 44 Mi chars.
    assert.equal(refs.length, 7, `exactly 7 bounded fallbacks committed, got ${refs.length}`);
    assert.equal(committedChars, 7 * chunkChars);
    assert.ok(committedChars <= MAX_CHARS, `committed base64 chars ${committedChars} must be <= MAX_TOTAL_IMAGE_CHARS ${MAX_CHARS}`);
    assert.ok(committedChars + chunkChars > MAX_CHARS, "budget is genuinely full so overshoot would have occurred without atomic post-await check");

    // Every surviving image element references an existing resource (failed/skipped refs removed from layout).
    for (const e of allElements(r.contract)) {
      if (e.type === "image") assert.ok(e.ref in resources, `image element ref ${e.ref} must exist in resources`);
    }
    // Ledger conservation: 7 committed + 3 budget-skipped = 10 fallback tasks (no double counting).
    const budgetLoss = r.contract.losses.find(l => l.code === "PAGE_BUDGET_REACHED" && l.reason.includes("local fallback images skipped"));
    assert.ok(budgetLoss, "budget skip PAGE_BUDGET_REACHED ledger entry present");
    assert.equal(budgetLoss.count, N - refs.length, `budget-skipped loss count ${budgetLoss.count} must equal ${N - refs.length}`);
  } finally {
    if (prevXMLSerializer) globalThis.XMLSerializer = prevXMLSerializer; else delete globalThis.XMLSerializer;
    if (prevDOMParser) globalThis.DOMParser = prevDOMParser; else delete globalThis.DOMParser;
    restoreImage();
    restoreCanvas();
    dom.window.close();
  }
});

// ---------------------------------------------------------------------------
// extractor.ts (#9), visual.ts (#17), main.ts (#37)
// ---------------------------------------------------------------------------

test("#9 article CONTENT_TRUNCATED accounting separates budget drops from page-cap drops without double counting", () => {
  // 1 block dropped at 20,000 block budget: old formula produced 1 + (20001-20000) = 2 (double count).
  const budgetOnly = extractor.computeArticleTruncationCounts(20_001, 20_000, 20_000, 1);
  assert.deepEqual(budgetOnly, { droppedByBudget: 1, droppedByPageLimit: 0, droppedTotal: 1 });
  // 500 dropped by block budget + 100 buffered blocks dropped by page cap -> 600 total, not 1000 or 500.
  const mixed = extractor.computeArticleTruncationCounts(20_500, 20_000, 19_900, 500);
  assert.deepEqual(mixed, { droppedByBudget: 500, droppedByPageLimit: 100, droppedTotal: 600 });
  assert.equal(mixed.droppedTotal, 20_500 - 19_900, "conservation: droppedTotal === emitted - retained");
  assert.equal(extractor.computeArticleTruncationCounts(50, 50, 50, 0).droppedTotal, 0);

  // Small untruncated article emits no CONTENT_TRUNCATED and coverageRatio=1.
  const { dom, document } = makeDom("<article><h1>Title</h1><p>first paragraph text</p><p>second paragraph text</p></article>");
  try {
    const out = extractor.extractDocument(document, "https://example.test/a");
    assert.equal(out.contract.losses.some(l => l.code === "CONTENT_TRUNCATED"), false);
    assert.equal(out.contract.meta.envelope.coverageRatio, 1);
  } finally { dom.window.close(); }
});

test("#17 planVisualSlices and captureVisualDocument respect hCap (no slices past hCap, coverageRatio<1, CONTENT_TRUNCATED)", async () => {
  const plan = planVisualSlices(400, 5000, [700, 1400, 2100, 2800, 3500, 4200], 50, undefined, 1000);
  assert.ok(plan.slices.length > 0);
  const lastEnd = plan.slices[plan.slices.length - 1].top + plan.slices[plan.slices.length - 1].height;
  assert.ok(lastEnd <= 1000 + 1e-6, `all planned slices must end within hCap=1000, lastEnd=${lastEnd}`);
  assert.equal(plan.truncated, true, "hCap below document height marks plan truncated");

  // Full captureVisualDocument with hCap: mock SVG render canvas so slice canvases are non-blank.
  const { dom, document, view } = makeDom("<h1>Visual hCap title</h1><p>visual clone body paragraph</p>", { width: 400, height: 6000 });
  const restoreCanvas = installCanvasMock(view, {
    pixelsFor: (w, h) => {
      const data = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < w * h; i++) {
        const v = (i * 19) % 220;
        data[i * 4] = v; data[i * 4 + 1] = 80; data[i * 4 + 2] = 160; data[i * 4 + 3] = 255;
      }
      return data;
    },
    toDataURL: (mime) => "data:image/jpeg;base64," + "A".repeat(2000),
  });
  const restoreImage = installFakeImage(view, { pngDelayMs: 2, svgDelayMs: 2 });
  const prevXMLSerializer = globalThis.XMLSerializer, prevDOMParser = globalThis.DOMParser;
  globalThis.XMLSerializer = view.XMLSerializer;
  globalThis.DOMParser = view.DOMParser;
  try {
    await assert.rejects(visual.captureVisualDocument(document, { envelopeStrategy: "viewport-sequence" }), /UNSUPPORTED_ENVELOPE/);
    await assert.rejects(visual.captureVisualDocument(document, { interactionState: "expand-all" }), /UNSUPPORTED_INTERACTION/);
    const hCap = 1000;
    const r = await visual.captureVisualDocument(document, { hCap, maxPages: 50, contentRatio: 746 / 499 });
    assert.equal(r.contract.meta.envelope.strategy, "document", "visual-clone records executed strategy, not requested one");
    assert.equal(r.contract.meta.envelope.interactionState, "visible");
    assert.equal(r.contract.meta.envelope.stickyMode, "in-flow");
    assert.equal(r.contract.meta.envelope.fixedMode, "once-ledger");
    const heights = r.contract.pages.map(p => p.blocks[0].sourceHeight);
    assert.ok(heights.length > 0);
    assert.ok(heights.reduce((a, b) => a + b, 0) <= hCap + 1, `visual pages total height must not exceed hCap ${hCap}, got ${heights.join(",")}`);
    assert.ok(r.contract.meta.envelope.coverageRatio < 1);
    assert.equal(r.contract.meta.envelope.stopReason, "h-cap");
    assert.ok(r.contract.losses.some(l => l.code === "CONTENT_TRUNCATED"));
    assert.ok(r.warnings.some(w => w.includes("截断") || w.includes("H_cap") || w.includes("hCap")));
  } finally {
    if (prevXMLSerializer) globalThis.XMLSerializer = prevXMLSerializer; else delete globalThis.XMLSerializer;
    if (prevDOMParser) globalThis.DOMParser = prevDOMParser; else delete globalThis.DOMParser;
    restoreImage();
    restoreCanvas();
    dom.window.close();
  }
});

test("#37 main.ts preserves producer envelope (never overwrites strategy/sticky/interactionState inconsistently)", async () => {
  // (a) Mock producer returns document/visible while storage asks viewport-sequence/expand-all: must stay producer's envelope.
  {
    const { dom, document, view } = makeDom("<p>main envelope test</p><details id='d'><summary>s</summary></details>");
    const restoreStorage = installStorage({ envelopeStrategy: "viewport-sequence", interactionState: "expand-all", layoutMode: "structured" });
    const prevDoc = globalThis.document, prevWin = globalThis.window;
    globalThis.document = document; globalThis.window = view;
    try {
      const producerEnv = cv4.buildDefaultEnvelope({ strategy: "document", stickyMode: "in-flow", fixedMode: "once-ledger", interactionState: "visible" });
      let receivedOpts = null;
      const wf = new Workflow(document.createElement("button"), {
        preparePage: async () => ({ mutations: 0, scrollRounds: 0, truncated: false }),
        detectRisks: () => ({ features: [], risky: false, reasons: {}, promptText: "", semanticLimitations: [], wideGamutDetected: false }),
        captureStructuredDocument: async (_doc, opts) => {
          receivedOpts = opts;
          return {
            contract: {
              contract: "pdf-blitzkrieg/page-content", version: 4,
              meta: { title: "T", sourceUrl: "https://example.test/", createdAt: new Date().toISOString(), layout: "structured", captureMode: "semantic", coverageClass: "U_sem", envelope: { ...producerEnv } },
              pages: [{ blocks: [{ type: "paragraph", runs: [{ text: "x", size: 16, color: "#111111" }] }] }],
              resources: {}, losses: [],
              attestation: { status: "PASS", scope: "contract-geometry", mad: null, deltaGt8Ratio: null, textBboxCrossings: 0 },
            },
            images: [], warnings: [],
          };
        },
        transport: { jsonRequest: async () => ({ status: 200, body: {} }) },
      });
      const out = await wf.loadContract();
      assert.deepEqual(receivedOpts.envelopeStrategy, "viewport-sequence", "user options are passed through to producer");
      assert.deepEqual(receivedOpts.interactionState, "expand-all");
      const env = out.contract.meta.envelope;
      assert.equal(env.strategy, "document", "main.ts must NOT overwrite producer strategy with storage strategy");
      assert.equal(env.interactionState, "visible", "main.ts must NOT overwrite producer visible with expand-all");
      assert.equal(env.stickyMode, "in-flow");
      assert.equal(env.fixedMode, "once-ledger");
    } finally {
      if (prevDoc !== undefined) globalThis.document = prevDoc; else delete globalThis.document;
      if (prevWin !== undefined) globalThis.window = prevWin; else delete globalThis.window;
      restoreStorage();
      dom.window.close();
    }
  }

  // (b) Real producers via main.ts: structured stays document when viewport-sequence requested; article expand-all really expands and restores.
  {
    const { dom, document, view } = makeDom(`<article><h1>Article Title</h1><details id="d"><summary>sum</summary><p>folded content inside details</p></details><p>article body paragraph</p></article>`, { width: 390, height: 1200 });
    const d = document.getElementById("d");
    document.querySelector("h1").getBoundingClientRect = () => rect(10, 10, 300, 28);
    document.querySelector("article p:last-of-type").getBoundingClientRect = () => rect(10, 120, 300, 24);
    const restoreStorage = installStorage({ envelopeStrategy: "viewport-sequence", interactionState: "expand-all", layoutMode: "structured" });
    const prevDoc = globalThis.document, prevWin = globalThis.window;
    globalThis.document = document; globalThis.window = view;
    const restoreCanvas = installCanvasMock(view);
    try {
      let detailsOpenDuringStructuredExtract = false;
      const wfSem = new Workflow(document.createElement("button"), {
        preparePage: async () => ({ mutations: 0, scrollRounds: 0, truncated: false }),
        detectRisks: () => ({ features: [], risky: false, reasons: {}, promptText: "", semanticLimitations: [], wideGamutDetected: false }),
        captureStructuredDocument: async (doc, opts) => {
          const innerProgress = opts?.onProgress;
          return structured.captureStructuredDocument(doc, {
            ...(opts || {}),
            onProgress: (done, total) => {
              detailsOpenDuringStructuredExtract = detailsOpenDuringStructuredExtract || d.open;
              innerProgress?.(done, total);
            },
            shouldCancel: () => {
              detailsOpenDuringStructuredExtract = detailsOpenDuringStructuredExtract || d.open;
              return opts?.shouldCancel?.() || false;
            },
          });
        },
        transport: { jsonRequest: async () => ({ status: 200, body: {} }) },
      });
      const semOut = await wfSem.loadContract();
      assert.equal(semOut.contract.meta.captureMode, "semantic", "layoutMode=structured runs semantic producer, not article");
      assert.equal(semOut.contract.meta.layout, "structured");
      assert.equal(detailsOpenDuringStructuredExtract, true, "structured expand-all opened details on DOM during capture");
      assert.equal(semOut.contract.meta.envelope.strategy, "document");
      assert.equal(semOut.contract.meta.envelope.stickyMode, "in-flow");
      assert.equal(semOut.contract.meta.envelope.fixedMode, "once-ledger");
      assert.equal(semOut.contract.meta.envelope.interactionState, "expand-all", "structured really expanded details, so expand-all is truthful");
      assert.equal(d.open, false, "details restored after semantic capture");

      globalThis.GM_setValue("layoutMode", "article");
      let detailsOpenDuringArticleExtract = null;
      const wfArticle = new Workflow(document.createElement("button"), {
        preparePage: async () => ({ mutations: 0, scrollRounds: 0, truncated: false }),
        detectRisks: () => ({ features: [], risky: false, reasons: {}, promptText: "", semanticLimitations: [], wideGamutDetected: false }),
        extractDocument: (doc, src, opts) => {
          detailsOpenDuringArticleExtract = d.open;
          return extractor.extractDocument(doc, src, opts);
        },
        transport: { jsonRequest: async () => ({ status: 200, body: {} }) },
      });
      const artOut = await wfArticle.loadContract();
      assert.equal(artOut.contract.meta.captureMode, "article", "layoutMode=article runs article producer");
      assert.equal(detailsOpenDuringArticleExtract, true, "main.ts opened <details> on DOM before invoking article producer");
      assert.equal(d.open, false, "main.ts restored <details> closed after article producer");
      const aenv = artOut.contract.meta.envelope;
      assert.equal(aenv.interactionState, "expand-all");
      assert.equal(aenv.strategy, "document");
      assert.equal(aenv.stickyMode, "in-flow");
      assert.equal(aenv.fixedMode, "once-ledger");
    } finally {
      restoreCanvas();
      if (prevDoc !== undefined) globalThis.document = prevDoc; else delete globalThis.document;
      if (prevWin !== undefined) globalThis.window = prevWin; else delete globalThis.window;
      restoreStorage();
      dom.window.close();
    }
  }
});

test("#37 visual-complete producer envelope preserved by main.ts (strategy viewport-sequence + matching viewport/per-viewport)", async () => {
  const { dom, document, view } = makeDom("<p>vc envelope</p>", { width: 400, height: 800, vpHeight: 300 });
  const restoreStorage = installStorage({ envelopeStrategy: "viewport-sequence", interactionState: "visible", layoutMode: "visual-complete" });
  const prevDoc = globalThis.document, prevWin = globalThis.window;
  globalThis.document = document; globalThis.window = view;
  try {
    const wf = new Workflow(document.createElement("button"), {
      preparePage: async () => ({ mutations: 0, scrollRounds: 0, truncated: false }),
      detectRisks: () => ({ features: [], risky: false, reasons: {}, promptText: "", semanticLimitations: [], wideGamutDetected: false }),
      captureTrustedRaster: async () => ({
        contract: {
          contract: "pdf-blitzkrieg/page-content", version: 4,
          meta: { title: "T", sourceUrl: "https://example.test/", createdAt: new Date().toISOString(), layout: "visual-complete", captureMode: "visual-complete", coverageClass: "U_ref", trustedSurface: "chrome-cdp", envelope: cv4.buildDefaultEnvelope({ strategy: "viewport-sequence", interactionState: "visible", stickyMode: "viewport", fixedMode: "per-viewport" }) },
          pages: [{ blocks: [{ type: "paragraph", runs: [{ text: "x", size: 16, color: "#111111" }] }] }],
          resources: {}, losses: [],
          attestation: { status: "NOT_RUN", scope: "reference-raster", mad: null, deltaGt8Ratio: null },
        },
        images: [], warnings: [],
      }),
      transport: { jsonRequest: async () => ({ status: 200, body: {} }) },
    });
    const out = await wf.loadContract();
    assert.equal(out.contract.meta.envelope.strategy, "viewport-sequence");
    assert.equal(out.contract.meta.envelope.stickyMode, "viewport");
    assert.equal(out.contract.meta.envelope.fixedMode, "per-viewport");
  } finally {
    if (prevDoc !== undefined) globalThis.document = prevDoc; else delete globalThis.document;
    if (prevWin !== undefined) globalThis.window = prevWin; else delete globalThis.window;
    restoreStorage();
    dom.window.close();
  }
});

// Cross-agent producer invariants guard on real representative raster + structured outputs.
test("Cross-agent contract guard on real captures: per-page caps, dropdown closure, 5MiB raster, goto closure, PASS geometry consistency", async () => {
  const { dom, document, view } = makeDom(`
    <h1>Main title</h1>
    <a id="a1" href="https://example.test/safe">safe link</a>
    <a id="a2" href="#sec">anchor link</a>
    <h2 id="sec">Section target</h2>
    <select name="sel"><option value="x">X</option><option value="y">Y</option></select>
    <p>paragraph for cross-agent validation</p>
  `, { width: 400, height: 800, vpHeight: 300 });
  document.getElementById("a1").getBoundingClientRect = () => rect(10, 60, 120, 20);
  document.getElementById("a1").getClientRects = () => [rect(10, 60, 120, 20)];
  document.getElementById("a2").getBoundingClientRect = () => rect(10, 90, 120, 20);
  document.getElementById("a2").getClientRects = () => [rect(10, 90, 120, 20)];
  document.getElementById("sec").getBoundingClientRect = () => rect(10, 200, 200, 24);
  const restoreCanvas = installCanvasMock(view);
  try {
    const sem = await captureStructuredDocument(document, {});
    const rasterProvider = simpleRasterProvider({ width: 400, vpH: 300 });
    const vis = await captureVisualCompleteDocument(document, {
      trustedRasterProvider: rasterProvider, contentWidth: 400, contentHeightPt: 400,
      sleepMs: async () => {}, decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 300 }),
    });
    for (const c of [sem.contract, vis.contract]) {
      const destIds = new Set();
      for (const page of c.pages) {
        for (const b of page.blocks) {
          if (b.type !== "layout") continue;
          assert.ok((b.headings || []).length <= 200);
          assert.ok((b.formFields || []).length <= 200);
          for (const f of b.formFields || []) {
            for (const opt of f.options || []) {
              for (const ch of opt) assert.ok(ch.charCodeAt(0) >= 0x20 && ch.charCodeAt(0) !== 0x7f);
            }
            if (f.fieldType === "dropdown" && (!f.options || f.options.length === 0)) assert.equal(f.value, "");
          }
          for (const el of b.elements || []) {
            if (el.type === "image" && el.role === "raster") {
              assert.ok(c.resources[el.ref], "raster ref in resources");
              assert.ok(base64DecodedByteLength(c.resources[el.ref].data) <= 5 * 1024 * 1024, "raster resource <= 5 MiB");
            }
          }
          for (const d of b.destinations || []) destIds.add(d.id);
        }
      }
      for (const page of c.pages) {
        for (const b of page.blocks) {
          for (const l of b.links || []) {
            if (l.action && l.action.type === "goto") assert.ok(destIds.has(l.action.destination), "goto target must exist in destinations");
          }
        }
      }
      if (c.attestation.scope === "contract-geometry" && c.attestation.status === "PASS") {
        assert.ok(!c.attestation.textBboxCrossings || c.attestation.textBboxCrossings === 0);
      }
    }
  } finally {
    restoreCanvas();
    dom.window.close();
  }
});

test("#16/details expand-all clears same-name group attributes during capture and restores names + open states", () => {
  const { dom, document } = makeDom(
    `<details id="a" name="grp" open><summary>A</summary><p>alpha</p></details>` +
    `<details id="b" name="grp"><summary>B</summary><p>beta</p></details>` +
    `<details id="c" name="other"><summary>C</summary><p>gamma</p></details>`,
    { width: 390, height: 600 },
  );
  const a = document.getElementById("a"), b = document.getElementById("b"), c = document.getElementById("c");
  try {
    const handle = visual.expandClosedDetailsForCapture(document, 500);
    assert.equal(handle.count, 2);
    assert.equal(a.getAttribute("name"), null, "same-name open member also has name suspended");
    assert.equal(b.getAttribute("name"), null);
    assert.equal(b.open, true, "selected closed member opened");
    assert.equal(a.open, true, "previously open member stays open while name is suspended");
    assert.equal(c.getAttribute("name"), null, "unrelated group member opened by selection also suspended");
    handle.restore();
    handle.restore();
    assert.equal(a.open, true);
    assert.equal(b.open, false);
    assert.equal(c.open, false);
    assert.equal(a.getAttribute("name"), "grp");
    assert.equal(b.getAttribute("name"), "grp");
    assert.equal(c.getAttribute("name"), "other");
  } finally { dom.window.close(); }
});
