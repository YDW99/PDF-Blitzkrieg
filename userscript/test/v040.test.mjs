// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import structured from "./.build/structured.cjs";
import bridge from "./.build/bridge.cjs";
import policy from "./.build/mode-policy.cjs";
import raster from "./.build/raster-capture.cjs";
import cv4 from "./.build/contract-v4.cjs";

globalThis.__PDF_BLITZKRIEG_NO_AUTOINSTALL = true;
const main = (await import("./.build/main.cjs")).default ?? await import("./.build/main.cjs");
const { Workflow, defaultPromptModeChoice } = main;
const { captureStructuredDocument } = structured;

function rect(left, top, width, height) {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top };
}

function installStorage() {
  const values = new Map();
  const prevGet = globalThis.GM_getValue, prevSet = globalThis.GM_setValue;
  globalThis.GM_getValue = (k, d) => values.has(k) ? values.get(k) : d;
  globalThis.GM_setValue = (k, v) => { values.set(k, v); };
  return () => {
    if (prevGet) globalThis.GM_getValue = prevGet; else delete globalThis.GM_getValue;
    if (prevSet) globalThis.GM_setValue = prevSet; else delete globalThis.GM_setValue;
  };
}

function makeDoc(html, height = 600, width = 390) {
  const dom = new JSDOM(`<!doctype html><html><body style="margin:0">${html}</body></html>`, {
    url: "https://example.test/page", pretendToBeVisual: true,
  });
  const { document } = dom.window;
  document.body.style.fontSize = "16px";
  document.body.style.color = "#111111";
  Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => width });
  Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => width });
  Object.defineProperty(document.documentElement, "scrollHeight", { configurable: true, get: () => height });
  Object.defineProperty(document.body, "scrollHeight", { configurable: true, get: () => height });
  Object.defineProperty(dom.window, "innerWidth", { configurable: true, get: () => width });
  Object.defineProperty(dom.window, "innerHeight", { configurable: true, get: () => Math.min(height, 300) });
  document.documentElement.getBoundingClientRect = () => rect(0, 0, width, height);
  document.body.getBoundingClientRect = () => rect(0, 0, width, height);
  for (const el of document.querySelectorAll("*")) {
    if (!el.getBoundingClientRect || el.tagName === "HTML" || el.tagName === "BODY") continue;
    const tag = el.tagName;
    const isTextTag = /^(P|DIV|H1|H2|SPAN|IFRAME|CANVAS|INPUT|SELECT|TEXTAREA|DETAILS|SUMMARY)$/.test(tag);
    if (!el.style.fontSize) el.style.fontSize = "16px";
    if (!el.style.color) el.style.color = "#111111";
    if (isTextTag && !el.__customRect) {
      const top = tag === "DETAILS" ? 60 : tag === "SUMMARY" ? 62 : 40;
      el.getBoundingClientRect = () => rect(10, top, Math.min(width - 20, 320), tag === "INPUT" || tag === "SELECT" ? 24 : 28);
    }
  }
  document.createRange = () => {
    let node = null;
    return {
      selectNodeContents(n) { node = n; },
      setStart(n) { node = n; }, setEnd() {},
      getClientRects() { return node && node.parentElement ? [node.parentElement.getBoundingClientRect()] : []; },
      getBoundingClientRect() { return node && node.parentElement ? node.parentElement.getBoundingClientRect() : rect(0, 0, 0, 0); },
    };
  };
  return dom;
}

function fakeCapture(layout = "structured", captureMode = "semantic") {
  return {
    contract: {
      contract: "pdf-blitzkrieg/page-content", version: 4,
      meta: { title: "T", sourceUrl: "https://example.test/page", createdAt: "2026-01-01T00:00:00.000Z", layout, captureMode, coverageClass: "U_sem", envelope: cv4.buildDefaultEnvelope(), risk: { riskFeatures: [], promptShown: false, selectedMode: "semantic", choiceSource: "default-no-risk", limitationsPresented: false, semanticLimitCodes: [] } },
      pages: [{ blocks: [{ type: "paragraph", runs: [{ text: "body", size: 16, color: "#111111" }] }] }],
      resources: {}, losses: [],
      attestation: { status: "NOT_RUN", scope: "contract-geometry", mad: null, deltaGt8Ratio: null },
    },
    images: [], warnings: [],
  };
}

const nonRisky = () => ({ features: [], risky: false, reasons: {}, promptText: "no risk", semanticLimitations: [], wideGamutDetected: false });
const riskyCanvas = () => ({
  features: ["canvas-present", "cross-origin-iframe"], risky: true,
  reasons: { "canvas-present": "Canvas 画布", "cross-origin-iframe": "跨域 iframe" },
  promptText: "两种模式效果与代价：语义模式体积小 vs 视觉完备模式外观保真但体积更大",
  semanticLimitations: ["OPAQUE_REGION"], wideGamutDetected: false,
});

function baseWfDeps(overrides = {}) {
  return {
    preparePage: async () => ({ mutations: 0, scrollRounds: 0, truncated: false }),
    transport: { jsonRequest: async () => ({ status: 200, body: {} }) },
    ...overrides,
  };
}

test("Q1 risk detector is read-only (never calls canvas.getContext on page canvases) and prompt explains both modes and costs", () => {
  const dom = makeDoc(`<canvas id="c" style="width:200px;height:100px"></canvas><iframe src="https://other.example/embed" style="width:200px;height:100px"></iframe>`);
  const { document, window: view } = dom.window;
  const pageCanvas = document.getElementById("c");
  let pageGetContextCalls = 0;
  let taintProbeThrows = false;
  const origGetContext = view.HTMLCanvasElement.prototype.getContext;
  const origToDataURL = view.HTMLCanvasElement.prototype.toDataURL;
  view.HTMLCanvasElement.prototype.getContext = function (...args) {
    if (this === pageCanvas) { pageGetContextCalls++; return origGetContext.apply(this, args); }
    return { drawImage() {} };
  };
  view.HTMLCanvasElement.prototype.toDataURL = function () {
    if (this !== pageCanvas && taintProbeThrows) throw new Error("SecurityError: tainted");
    return "data:image/png;base64,";
  };
  try {
    const a = policy.detectCaptureRisks(document);
    assert.equal(pageGetContextCalls, 0, "risk detector must never call getContext on page canvases");
    assert.equal(a.risky, true);
    assert.ok(a.features.includes("canvas-present"));
    assert.ok(!a.features.includes("tainted-canvas"), "clean canvas probe must not be flagged tainted");
    assert.ok(a.features.includes("cross-origin-iframe"));
    for (const f of a.features) assert.match(f, /^[a-z0-9-]{1,64}$/);
    assert.ok(a.promptText.includes("语义模式") && a.promptText.includes("视觉完备") && a.promptText.includes("代价"));
    taintProbeThrows = true;
    const tainted = policy.detectCaptureRisks(document);
    assert.ok(tainted.features.includes("tainted-canvas"), "1x1 probe encoding failure marks tainted canvas");
    assert.equal(pageGetContextCalls, 0, "tainted probe still never reads page canvas context");
  } finally {
    view.HTMLCanvasElement.prototype.getContext = origGetContext;
    view.HTMLCanvasElement.prototype.toDataURL = origToDataURL;
    dom.window.close();
  }
  const clean = makeDoc(`<p>Plain text</p>`);
  try {
    assert.equal(policy.detectCaptureRisks(clean.window.document).risky, false);
  } finally { clean.window.close(); }
});

async function withEnv(dom, fn) {
  const prevDoc = globalThis.document, prevWin = globalThis.window;
  globalThis.document = dom.window.document;
  globalThis.window = dom.window;
  try { return await fn(dom); } finally {
    if (prevDoc !== undefined) globalThis.document = prevDoc; else delete globalThis.document;
    if (prevWin !== undefined) globalThis.window = prevWin; else delete globalThis.window;
  }
}

test("Q1 risky page without prompt API fails closed MODE_PROMPT_REQUIRED and never silently captures", async () => {
  await withEnv(makeDoc("<p>content</p>"), async (dom) => {
  const restoreStorage = installStorage();
  const prevPrompt = globalThis.prompt;
  globalThis.prompt = undefined;
  try {
    const button = dom.window.document.createElement("button");
    let structuredCalls = 0;
    const wf = new Workflow(button, baseWfDeps({
      detectRisks: riskyCanvas,
      chooseMode: (a, m) => defaultPromptModeChoice(a, m),
      captureStructuredDocument: async () => { structuredCalls++; return fakeCapture(); },
    }));
    await assert.rejects(wf.loadContract(), /MODE_PROMPT_REQUIRED/);
    assert.equal(structuredCalls, 0);
  } finally {
    if (prevPrompt === undefined) delete globalThis.prompt; else globalThis.prompt = prevPrompt;
    restoreStorage();
    dom.window.close();
  }
  });
});

test("Q1 default prompt user cancel aborts; user choosing 2 runs visual-complete with recorded audit", async () => {
  await withEnv(makeDoc("<p>content</p>"), async (dom) => {
  const restoreStorage = installStorage();
  const prevPrompt = globalThis.prompt;
  try {
    const button = dom.window.document.createElement("button");
    let structuredCalls = 0, trustedCalls = 0;
    globalThis.prompt = () => null;
    const wfCancel = new Workflow(button, baseWfDeps({
      detectRisks: riskyCanvas,
      chooseMode: (a, m) => defaultPromptModeChoice(a, m),
      captureStructuredDocument: async () => { structuredCalls++; return fakeCapture(); },
      captureTrustedRaster: async () => { trustedCalls++; return fakeCapture("visual-complete", "visual-complete"); },
    }));
    await assert.rejects(wfCancel.loadContract(), /CANCELLED/);
    assert.equal(structuredCalls + trustedCalls, 0);

    globalThis.prompt = () => "2";
    const wfTwo = new Workflow(button, baseWfDeps({
      detectRisks: riskyCanvas,
      chooseMode: (a, m) => defaultPromptModeChoice(a, m),
      captureStructuredDocument: async () => { structuredCalls++; return fakeCapture(); },
      captureTrustedRaster: async (_doc, opts) => { trustedCalls++; const out = fakeCapture("visual-complete", "visual-complete"); out.contract.meta.trustedSurface = "chrome-cdp"; out.contract.meta.coverageClass = "U_ref"; assert.equal(opts.riskRecord.selectedMode, "visual-complete"); return out; },
    }));
    const out = await wfTwo.loadContract();
    assert.equal(trustedCalls, 1);
    assert.equal(structuredCalls, 0, "user chose visual-complete: semantic must not run silently");
    assert.equal(out.contract.meta.risk.promptShown, true);
    assert.equal(out.contract.meta.risk.selectedMode, "visual-complete");
    assert.equal(out.contract.meta.risk.choiceSource, "user");
  } finally {
    if (prevPrompt === undefined) delete globalThis.prompt; else globalThis.prompt = prevPrompt;
    restoreStorage();
    dom.window.close();
  }
  });
});

test("Q1 semantic chosen on risky page requires limitations presented and writes MODE_SEMANTIC_LIMIT ledger", async () => {
  await withEnv(makeDoc("<p>content</p>"), async (dom) => {
  const restoreStorage = installStorage();
  try {
    const button = dom.window.document.createElement("button");
    let limitNotified = 0;
    const wf = new Workflow(button, baseWfDeps({
      detectRisks: riskyCanvas,
      chooseMode: () => ({ mode: "semantic" }),
      notifyLimitations: () => { limitNotified++; return true; },
      captureStructuredDocument: async () => fakeCapture(),
    }));
    const out = await wf.loadContract();
    assert.equal(limitNotified, 1);
    assert.equal(out.contract.meta.risk.limitationsPresented, true);
    // #18: independent literal expectation (not derived from output itself) + negative exclusions.
    assert.deepEqual(out.contract.meta.risk.semanticLimitCodes, ["OPAQUE_REGION", "FALLBACK_BLANK_REJECTED"]);
    assert.ok(!out.contract.meta.risk.semanticLimitCodes.includes("BLEND_RASTERIZED"), "blend code must not appear for canvas+cross-origin-iframe risks");
    assert.ok(!out.contract.meta.risk.semanticLimitCodes.includes("WIDE_GAMUT_L2"), "wide-gamut code must not appear without wide-gamut risk");
    assert.ok(!out.contract.meta.risk.semanticLimitCodes.includes("FORCED_SPLIT"), "forced-split code must not appear in semantic limit codes");
    assert.ok(out.contract.meta.risk.semanticLimitCodes.includes("OPAQUE_REGION"));
    assert.ok(out.contract.losses.some(l => l.code === "MODE_SEMANTIC_LIMIT"));
    assert.equal(out.contract.attestation.status, "PARTIAL");

    const wfBlocked = new Workflow(button, baseWfDeps({
      detectRisks: riskyCanvas,
      chooseMode: () => ({ mode: "semantic" }),
      notifyLimitations: () => false,
      captureStructuredDocument: async () => fakeCapture(),
    }));
    await assert.rejects(wfBlocked.loadContract(), /MODE_LIMITATIONS_NOT_SHOWN/);
  } finally {
    restoreStorage();
    dom.window.close();
  }
  });
});

test("Q8 article explicit choice and benchmark explicit choice record choiceSource accurately", async () => {
  await withEnv(makeDoc("<p>content</p>"), async (dom) => {
  const restoreStorage = installStorage();
  try {
    const button = dom.window.document.createElement("button");
    const wfArticle = new Workflow(button, baseWfDeps({
      detectRisks: riskyCanvas,
      chooseMode: () => ({ mode: "article" }),
      extractDocument: () => fakeCapture("article", "article"),
    }));
    const a = await wfArticle.loadContract();
    assert.equal(a.contract.meta.risk.selectedMode, "article");
    assert.equal(a.contract.meta.risk.choiceSource, "user");

    const wfBench = new Workflow(button, baseWfDeps({
      detectRisks: riskyCanvas,
      explicitModeChoice: { mode: "visual-complete" },
      captureTrustedRaster: async () => fakeCapture("visual-complete", "visual-complete"),
    }));
    const b = await wfBench.loadContract();
    assert.equal(b.contract.meta.risk.choiceSource, "benchmark-explicit");
    assert.equal(b.contract.meta.risk.promptShown, true);
  } finally {
    restoreStorage();
    dom.window.close();
  }
  });
});

test("Q4 default keeps <details> collapsed (INTERACTION_LIMIT_DOC); expand-all opens statically and restores DOM", async () => {
  const dom = makeDoc(`<p>visible intro paragraph</p><details id="d"><summary>More</summary><p>folded body text</p></details>`);
  try {
    const doc = dom.window.document, view = dom.window;
    doc.querySelectorAll("p")[0].getBoundingClientRect = () => rect(10, 20, 320, 28);
    doc.getElementById("d").getBoundingClientRect = () => rect(10, 60, 320, 80);
    doc.querySelector("summary").getBoundingClientRect = () => rect(10, 65, 320, 24);
    doc.querySelectorAll("p")[1].getBoundingClientRect = () => rect(10, 100, 320, 24);
    const origGetContext = view.HTMLCanvasElement.prototype.getContext;
    view.HTMLCanvasElement.prototype.getContext = () => ({ fillStyle: "#000", font: "", fillRect() {}, clearRect() {}, drawImage() {}, measureText(t) { return { width: t.length * 8 }; }, getImageData(x, y, w, h) { return { data: new Uint8ClampedArray(Math.max(4, (w || 1) * (h || 1) * 4)) }; } });
    try {
    const r = await captureStructuredDocument(doc, {});
    assert.equal(doc.getElementById("d").open, false, "default natural visible state must not leave details opened");
    assert.ok((r.contract.losses || []).some(l => l.code === "INTERACTION_LIMIT_DOC"));

    const r2 = await captureStructuredDocument(doc, { interactionState: "expand-all" });
    assert.equal(doc.getElementById("d").open, false, "expand-all must restore original DOM state after capture");
    assert.ok((r2.contract.meta.envelope.interactionState === "expand-all"));
    assert.ok((r2.contract.losses || []).some(l => l.code === "INTERACTION_LIMIT_DOC"));
    } finally { view.HTMLCanvasElement.prototype.getContext = origGetContext; }
  } finally { dom.window.close(); }
});

test("Q5 form subset extracts text/checkbox/dropdown and marks password, radio group, buttons UNSUPPORTED_INTERACTION", () => {
  const dom = makeDoc(`
    <input type="text" name="user" value="alice" style="position:static">
    <input type="checkbox" name="agree" checked>
    <select name="color"><option value="red">Red</option><option value="blue" selected>Blue</option></select>
    <input type="password" name="secretPw" value="TOP_SECRET_VALUE">
    <input type="radio" name="grp" value="A" checked><input type="radio" name="grp" value="B">
    <input type="submit" value="Go">
  `);
  try {
    const doc = dom.window.document;
    doc.querySelectorAll("input,select").forEach((el, i) => { el.getBoundingClientRect = () => rect(10, 20 + i * 30, 180, 24); });
    const res = structured.collectLayoutFormFields(doc, {});
    const byName = Object.fromEntries(res.items.map(i => [i.field.name, i.field]));
    assert.equal(byName.user.value, "alice");
    assert.equal(byName.agree.value, "true");
    assert.equal(byName.color.value, "blue");
    assert.ok(byName.color.options.includes("blue"));
    assert.ok(!("secretPw" in byName));
    assert.ok(res.unsupported.length >= 3, JSON.stringify(res.unsupported));
    assert.ok(res.unsupported.every(u => u.bbox && u.bbox.width > 0 && u.bbox.height > 0));
    assert.ok(!JSON.stringify(res).includes("TOP_SECRET_VALUE"), "password value must never appear in form extraction output");
  } finally { dom.window.close(); }
});

test("Q3 visual-complete fails closed without trusted surface; with provider slices, overlays text and respects H_cap", async () => {
  const dom = makeDoc(`<h1>Main Heading</h1><p>Overlay searchable sentence</p><input type="text" name="q" value="abc">`, 60_000, 400);
  delete globalThis.__PDF_BLITZKRIEG_TRUSTED_RASTER__;
  const view = dom.window;
  const scrollCalls = [];
  let curY = 0;
  view.scrollTo = (x, y) => { scrollCalls.push([x, y]); curY = y; };
  Object.defineProperty(view, "scrollY", { configurable: true, get: () => curY });
  const origGetContext = view.HTMLCanvasElement.prototype.getContext;
  const origToDataURL = view.HTMLCanvasElement.prototype.toDataURL;
  let uniformBlankStrips = true;

  view.HTMLCanvasElement.prototype.getContext = function () {
    const cv = this;
    return {
      fillStyle: "",
      fillRect() {}, clearRect() {}, drawImage() {}, beginPath() {}, fill() {}, stroke() {},
      getImageData() {
        const w = cv.width || 1, h = cv.height || 1;
        const data = new Uint8Array(w * h * 4);
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4;
            if (w <= 32 && uniformBlankStrips) {
              // Non-blank strip only at specific rows; mostly white uniform rows so cuts find blanks or force by config
              data[i] = 245; data[i + 1] = 245; data[i + 2] = 245;
            } else {
              const v = 20 + ((x * 17 + y * 31) % 200);
              data[i] = v; data[i + 1] = 120; data[i + 2] = 255 - v;
            }
            data[i + 3] = 255;
          }
        }
        return { data };
      },
    };
  };
  view.HTMLCanvasElement.prototype.toDataURL = () => "data:image/png;base64,cG5ncmFzdGVy";
  const fakeImg = { naturalWidth: 400, naturalHeight: 300 };

  const provider = {
    surfaceKind: "chrome-cdp",
    calls: [],
    async captureViewport(req) {
      this.calls.push(req);
      return { dataUrl: "data:image/png;base64,cG5ncmFzdGVy", width: 400, height: 300, scrollX: 0, scrollY: req.scrollY, viewportWidth: 400, viewportHeight: 300 };
    },
  };

  try {
    await assert.rejects(raster.captureVisualCompleteDocument(dom.window.document, {}), /TRUSTED_SURFACE_UNAVAILABLE/);

    const hCap = 12_000;
    const res = await raster.captureVisualCompleteDocument(dom.window.document, {
      trustedRasterProvider: provider,
      hCap,
      contentWidth: 499,
      contentHeightPt: 300,
      sleepMs: async () => {},
      decodeFrame: async () => fakeImg,
      riskRecord: policy.buildModeRiskRecord({ features: ["canvas-present"], risky: true }, "visual-complete", true, "user", false),
    });
    const c = res.contract;
    assert.equal(c.version, 4);
    assert.equal(c.meta.captureMode, "visual-complete");
    assert.equal(c.meta.coverageClass, "U_ref");
    assert.equal(c.meta.trustedSurface, "chrome-cdp");
    assert.equal(c.meta.risk.selectedMode, "visual-complete");
    assert.ok(c.meta.envelope.coverageRatio < 1);
    assert.equal(c.meta.envelope.stopReason, "h-cap");
    assert.ok(c.losses.some(l => l.code === "CONTENT_TRUNCATED"));
    assert.ok(res.warnings.some(w => w.includes("CONTENT_TRUNCATED")));
    assert.equal(c.attestation.status, "NOT_RUN", "pixel MAD must be NOT_RUN before external render-back");

    const totalSourceHeight = c.pages.reduce((s, p) => s + p.blocks[0].sourceHeight, 0);
    assert.ok(totalSourceHeight <= hCap + 1, `captured height ${totalSourceHeight} exceeded H_cap ${hCap}`);
    // #48: explicit known-text presence + paint-order assertions (no `|| true` tautology).
    const allUnderlayTexts = [];
    for (const page of c.pages) {
      const els = page.blocks[0].elements;
      const rasterIdx = els.findIndex(e => e.type === "image" && e.role === "raster");
      assert.ok(rasterIdx >= 0, "every visual-complete page carries a raster image op");
      const underlays = els.map((e, i) => ({ e, i })).filter(x => x.e.type === "text" && x.e.underlayText);
      for (const u of underlays) allUnderlayTexts.push(u.e.text);
      assert.ok(underlays.every(x => x.i < rasterIdx), "all underlay text must precede raster image op");
    }
    assert.ok(allUnderlayTexts.some(t => t.includes("Main Heading")), `known <h1> text missing from underlay text: ${JSON.stringify(allUnderlayTexts)}`);
    assert.ok(allUnderlayTexts.some(t => t.includes("Overlay searchable sentence")), `known <p> text missing from underlay text: ${JSON.stringify(allUnderlayTexts)}`);
    // Page 0 contains both source lines (their docY is 40); verify their on-page order precedes raster image.
    const page0Els = c.pages[0].blocks[0].elements;
    const page0RasterIdx = page0Els.findIndex(e => e.type === "image" && e.role === "raster");
    const h1Idx = page0Els.findIndex(e => e.type === "text" && e.underlayText && e.text.includes("Main Heading"));
    const pIdx = page0Els.findIndex(e => e.type === "text" && e.underlayText && e.text.includes("Overlay searchable sentence"));
    assert.ok(h1Idx >= 0 && pIdx >= 0 && h1Idx < pIdx && pIdx < page0RasterIdx, `underlay text order/indices invalid on page 0: h1=${h1Idx}, p=${pIdx}, raster=${page0RasterIdx}`);
    const allFormNames = c.pages.flatMap(p => p.blocks[0].formFields || []).map(f => f.name);
    assert.ok(allFormNames.includes("q"));

    // Blank-cut mode: every row non-uniform -> forced cuts on long document, 100% FORCED_SPLIT ledger.
    uniformBlankStrips = false;
    const resForced = await raster.captureVisualCompleteDocument(dom.window.document, {
      trustedRasterProvider: provider,
      hCap: 20_000,
      maxPages: 5,
      contentWidth: 499,
      contentHeightPt: 200,
      sleepMs: async () => {},
      decodeFrame: async () => fakeImg,
    });
    const forcedLosses = (resForced.contract.losses || []).filter(l => l.code === "FORCED_SPLIT");
    const forcedSlices = resForced.contract.pages.filter(p => p.blocks[0].sourceHeight > 350 && p.blocks[0].sourceHeight < 450);
    assert.ok(forcedLosses.length >= 1, `expected FORCED_SPLIT entries on non-uniform long page: ${JSON.stringify(resForced.contract.losses.map(l => l.code))}`);
    assert.ok(forcedLosses.every(l => l.bbox && l.mechanism === "M6"), "every FORCED_SPLIT entry must carry mechanism M6 and a bbox");
    void forcedSlices;
  } finally {
    view.HTMLCanvasElement.prototype.getContext = origGetContext;
    view.HTMLCanvasElement.prototype.toDataURL = origToDataURL;
    dom.window.close();
  }
});

test("visual-complete bottom scroll clamping keeps source pixels aligned to actual window.scrollY", async () => {
  const docHeight = 1000;
  const dom = makeDoc("<p>Bottom alignment fixture</p>", docHeight, 400);
  const view = dom.window;
  Object.defineProperty(view, "innerHeight", { configurable: true, get: () => 300 });
  const maxScroll = docHeight - 300;
  let curY = 0;
  view.scrollTo = (_x, y) => { curY = Math.max(0, Math.min(maxScroll, y)); };
  Object.defineProperty(view, "scrollY", { configurable: true, get: () => curY });

  const origGetContext = view.HTMLCanvasElement.prototype.getContext;
  const origToDataURL = view.HTMLCanvasElement.prototype.toDataURL;
  const drawCalls = [];
  view.HTMLCanvasElement.prototype.getContext = function () {
    const cv = this;
    return {
      fillStyle: "",
      fillRect() {}, clearRect() {},
      drawImage(...args) {
        if (cv.width === 400 && cv.height >= 900 && args.length >= 9) {
          drawCalls.push({ img: args[0], sy: args[2], sh: args[4], dy: args[6], dh: args[8] });
        }
      },
      getImageData() {
        const w = cv.width || 1, h = cv.height || 1;
        const data = new Uint8Array(w * h * 4);
        for (let i = 0; i < data.length; i += 4) {
          data[i] = 30; data[i + 1] = 80; data[i + 2] = 150; data[i + 3] = 255;
        }
        return { data };
      },
    };
  };
  view.HTMLCanvasElement.prototype.toDataURL = () => "data:image/png;base64,cG5ncmFzdGVy";

  const framesMeta = [];
  const provider = {
    surfaceKind: "chrome-cdp",
    async captureViewport() {
      const idx = framesMeta.length;
      framesMeta.push({ actualY: view.scrollY, width: 400, height: 300, viewportWidth: 400, viewportHeight: 300 });
      return { dataUrl: `data:image/png;frame-${idx}`, width: 400, height: 300, scrollY: view.scrollY, viewportWidth: 400, viewportHeight: 300 };
    },
  };
  try {
    const res = await raster.captureVisualCompleteDocument(dom.window.document, {
      trustedRasterProvider: provider,
      contentWidth: 400,
      contentHeightPt: 1000,
      hCap: 20000,
      sleepMs: async () => {},
      decodeFrame: async (dataUrl) => {
        const idx = Number(String(dataUrl).split("frame-")[1]);
        return { __idx: idx, naturalWidth: 400, naturalHeight: 300 };
      },
    });
    const totalSourceHeight = res.contract.pages.reduce((s, p) => s + p.blocks[0].sourceHeight, 0);
    assert.equal(totalSourceHeight, docHeight, "entire 1000px document covered despite non-multiple viewport height");
    assert.equal(view.scrollY, 0, "returns to top after capture");
    assert.ok(drawCalls.length >= 3, `expected multiple stitched frame draws, got ${drawCalls.length}`);
    for (const dc of drawCalls) {
      const actualY = framesMeta[dc.img.__idx].actualY;
      assert.ok(Math.abs(dc.dy - (dc.sy + actualY)) <= 1, `pixel misalignment: dy=${dc.dy} vs sy+actualY=${dc.sy + actualY} (frame actualY=${actualY})`);
    }
    // Explicitly verify bottom-most source rows [700,1000) come from the last frame's lower band (sy around 0..300 at actualY=700),
    // not from stale frame-top rows mislabelled at y=900.
    const bottomDraw = drawCalls.find(dc => dc.dy <= 700 && dc.dy + dc.dh >= 1000 && framesMeta[dc.img.__idx].actualY === 700);
    assert.ok(bottomDraw, `bottom band [700,1000) must be drawn from the frame actually scrolled to scrollY=700; calls=${JSON.stringify(drawCalls.map(dc => ({ ...dc, img: dc.img.__idx })))}`);
    assert.equal(bottomDraw.sy, 0);
  } finally {
    view.HTMLCanvasElement.prototype.getContext = origGetContext;
    view.HTMLCanvasElement.prototype.toDataURL = origToDataURL;
    dom.window.close();
  }
});

test("visual-complete document growing during frame capture is ledgered as truncated, never complete", async () => {
  let docH = 1200;
  const dom = makeDoc("<p>Growing feed</p>", 1200, 400);
  const view = dom.window;
  Object.defineProperty(view, "innerHeight", { configurable: true, get: () => 300 });
  for (const key of ["scrollHeight"]) {
    Object.defineProperty(view.document.documentElement, key, { configurable: true, get: () => docH });
    Object.defineProperty(view.document.body, key, { configurable: true, get: () => docH });
  }
  view.document.body.getBoundingClientRect = () => rect(0, -view.scrollY, 400, docH);
  view.document.documentElement.getBoundingClientRect = () => rect(0, -view.scrollY, 400, docH);
  let curY = 0;
  view.scrollTo = (_x, y) => { curY = Math.max(0, Math.min(Math.max(0, docH - 300), y)); };
  Object.defineProperty(view, "scrollY", { configurable: true, get: () => curY });

  const origGetContext = view.HTMLCanvasElement.prototype.getContext;
  const origToDataURL = view.HTMLCanvasElement.prototype.toDataURL;
  view.HTMLCanvasElement.prototype.getContext = function () {
    const cv = this;
    return {
      fillStyle: "",
      fillRect() {}, clearRect() {}, drawImage() {},
      getImageData() {
        const data = new Uint8Array((cv.width || 1) * (cv.height || 1) * 4);
        for (let i = 0; i < data.length; i += 4) { data[i] = 40; data[i + 1] = 90; data[i + 2] = 140; data[i + 3] = 255; }
        return { data };
      },
    };
  };
  view.HTMLCanvasElement.prototype.toDataURL = () => "data:image/png;base64,cG5ncmFzdGVy";
  const provider = {
    surfaceKind: "chrome-cdp",
    async captureViewport() {
      docH += 300; // every frame-scroll step appends new feed items (infinite feed behavior)
      return { dataUrl: "data:image/png;base64,cG5ncmFzdGVy", width: 400, height: 300, scrollY: curY, viewportWidth: 400, viewportHeight: 300 };
    },
  };
  try {
    const res = await raster.captureVisualCompleteDocument(dom.window.document, {
      trustedRasterProvider: provider,
      contentWidth: 400,
      contentHeightPt: 560,
      hCap: 50_000,
      sleepMs: async () => {},
      decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 300 }),
    });
    assert.ok(docH > 1500, `fixture must have grown during frame capture, docH=${docH}`);
    assert.notEqual(res.contract.meta.envelope.stopReason, "complete");
    assert.ok(res.contract.meta.envelope.coverageRatio < 1, `coverageRatio must be <1 on growing page, got ${res.contract.meta.envelope.coverageRatio}`);
    assert.ok(res.contract.losses.some(l => l.code === "CONTENT_TRUNCATED"), "growing document must emit CONTENT_TRUNCATED ledger");
    assert.ok(res.warnings.some(w => w.includes("CONTENT_TRUNCATED")));
  } finally {
    view.HTMLCanvasElement.prototype.getContext = origGetContext;
    view.HTMLCanvasElement.prototype.toDataURL = origToDataURL;
    dom.window.close();
  }
});

test("blank fallback rejection alpha-composites to white so dark transparent icons are kept while blank/black frames rejected", async () => {
  const dom = makeDoc(`<div id="fxbg" style="background-image:radial-gradient(circle,#f00,#00f);width:64px;height:64px">装饰块</div>`, 600, 390);
  const view = dom.window;
  let pixelMode = "darkIcon";
  const pixelsFor = () => {
    const w = 64, h = 64;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      if (pixelMode === "darkIcon") {
        data[i * 4] = 0; data[i * 4 + 1] = 0; data[i * 4 + 2] = 0;
        data[i * 4 + 3] = (i % 10 < 2) ? 255 : 0;
      } else if (pixelMode === "blankTransparent") {
        data[i * 4 + 3] = 0;
      } else {
        data[i * 4] = 1; data[i * 4 + 1] = 1; data[i * 4 + 2] = 1; data[i * 4 + 3] = 255;
      }
    }
    return { data };
  };
  const origGetContext = view.HTMLCanvasElement.prototype.getContext;
  const origToDataURL = view.HTMLCanvasElement.prototype.toDataURL;
  const OrigImage = view.Image;
  const origGCS = view.getComputedStyle;
  const prevXMLSerializer = globalThis.XMLSerializer, prevDOMParser = globalThis.DOMParser;
  view.getComputedStyle = (el) => origGCS.call(view, el);
  globalThis.XMLSerializer = view.XMLSerializer;
  globalThis.DOMParser = view.DOMParser;
  class FakeImage {
    constructor() { this.naturalWidth = 64; this.naturalHeight = 64; this.onload = null; this.onerror = null; }
    set src(v) { this._src = v; queueMicrotask(() => { if (this.onload) this.onload(); }); }
    get src() { return this._src; }
  }
  view.HTMLCanvasElement.prototype.getContext = function () {
    return {
      fillStyle: "", fillRect() {}, clearRect() {}, drawImage() {}, beginPath() {}, fill() {}, stroke() {},
      getImageData: () => pixelsFor(),
    };
  };
  view.HTMLCanvasElement.prototype.toDataURL = () => "data:image/png;base64," + "A".repeat(200);
  view.Image = FakeImage;

  try {
    const runOnce = async () => structured.captureStructuredDocument(dom.window.document, { contentWidth: 375, contentRatio: 746 / 499 });
    pixelMode = "darkIcon";
    const iconRes = await runOnce();
    const iconEls = iconRes.contract.pages.flatMap(p => p.blocks.flatMap(b => b.elements || [])).filter(e => e.type === "image" && e.role === "fallback");
    assert.ok(iconEls.length >= 1, `dark-on-transparent icon must survive blank rejection, got ${iconEls.length} fallbacks`);
    assert.ok(!iconRes.contract.losses.some(l => l.code === "FALLBACK_BLANK_REJECTED"), "dark-on-transparent icon must not emit FALLBACK_BLANK_REJECTED");

    pixelMode = "blankTransparent";
    const blankRes = await runOnce();
    const remainingBlankFbs = blankRes.contract.pages.flatMap(p => p.blocks.flatMap(b => b.elements || [])).filter(e => e.type === "image" && e.role === "fallback");
    assert.equal(remainingBlankFbs.length, 0, "fully transparent blank fallback must not remain in layout elements");
    assert.ok(blankRes.contract.losses.some(l => (l.code === "FALLBACK_BLANK_REJECTED" || l.code === "PAGE_BUDGET_REACHED")), "rejected blank fallback must be ledgered (via mostlyBlank or checkFallbackBlank)");

    pixelMode = "solidBlack";
    const blackRes = await runOnce();
    assert.ok(blackRes.contract.losses.some(l => l.code === "FALLBACK_BLANK_REJECTED"), "opaque near-black zero-variance fallback must be rejected");
  } finally {
    view.HTMLCanvasElement.prototype.getContext = origGetContext;
    view.HTMLCanvasElement.prototype.toDataURL = origToDataURL;
    view.Image = OrigImage;
    view.getComputedStyle = origGCS;
    if (prevXMLSerializer) globalThis.XMLSerializer = prevXMLSerializer; else delete globalThis.XMLSerializer;
    if (prevDOMParser) globalThis.DOMParser = prevDOMParser; else delete globalThis.DOMParser;
    dom.window.close();
  }
});

test("planRasterSlices prefers blank rows and marks forced cuts explicitly", () => {
  const blanks = new Set([180, 360, 540, 720]);
  const planned = raster.planRasterSlices(900, 200, y => blanks.has(y));
  assert.equal(planned.slices.length, 5);
  assert.ok(planned.slices.every(s => !s.forced), JSON.stringify(planned.slices));
  assert.equal(planned.slices.reduce((s, x) => s + x.height, 0), 900);

  const forced = raster.planRasterSlices(1000, 200);
  assert.equal(forced.slices.length, 5);
  assert.equal(forced.forcedCount, 4, "all 4 interior cuts without blank rows are forced");
  assert.equal(forced.slices.slice(0, 4).filter(s => s.forced).length, 4);
  assert.equal(forced.slices[4].forced, false);
});

test("bridge healthy requires contractVersions including 4", async () => {
  const prev = globalThis.GM_xmlhttpRequest;
  globalThis.GM_xmlhttpRequest = (opts) => {
    queueMicrotask(() => opts.onload({ status: 200, responseText: JSON.stringify({ ok: true, contractVersions: [1, 2, 3, 4] }), response: null }));
  };
  try {
    const prevVal = bridge.readValue("bridgePort", 0);
    bridge.writeValue("bridgePort", 47509);
    assert.equal(await bridge.findBridge(), 47509);
    bridge.writeValue("bridgePort", prevVal);
  } finally {
    if (prev) globalThis.GM_xmlhttpRequest = prev; else delete globalThis.GM_xmlhttpRequest;
  }
});
