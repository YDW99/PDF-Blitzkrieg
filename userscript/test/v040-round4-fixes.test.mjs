// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
// PR #7 第四轮审查修复 TS 回归集（#77/#79/#80/#81/#82/#83/#84/#91/#92、Sonar S-2）。
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import structured from "./.build/structured.cjs";
import raster from "./.build/raster-capture.cjs";
import visualMod from "./.build/visual.cjs";

globalThis.__PDF_BLITZKRIEG_NO_AUTOINSTALL = true;
const mainMod = await import("./.build/main.cjs");
const main = mainMod.default ?? mainMod.main ?? mainMod;
const { captureStructuredDocument, collectLayoutFormFields, planStructuredSlices, ownerSliceIndexInSlices } = structured;
const { captureVisualCompleteDocument, base64DecodedByteLength, applyRasterUnderlayBudget, MAX_RASTER_IMAGE_BYTES } = raster;
const { Workflow, defaultNotifyLimitations, enforceFinalRequestBudget, FINAL_REQUEST_SAFE_BYTES } = main;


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

function makeDom(bodyHtml, { width = 400, height = 800, vpHeight, scrollWidth = null, url = "https://example.test/page" } = {}) {
  const dom = new JSDOM(`<!doctype html><html><head></head><body style="margin:0">${bodyHtml}</body></html>`, {
    url, pretendToBeVisual: true,
  });
  const { document, window: view } = dom.window;
  const vh = vpHeight ?? Math.min(height, 300);
  const sw = scrollWidth ?? width;
  Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => sw });
  Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => sw });
  Object.defineProperty(document.documentElement, "scrollHeight", { configurable: true, get: () => height });
  Object.defineProperty(document.body, "scrollHeight", { configurable: true, get: () => height });
  Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, get: () => width });
  Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, get: () => vh });
  Object.defineProperty(view, "innerWidth", { configurable: true, get: () => width });
  Object.defineProperty(view, "innerHeight", { configurable: true, get: () => vh });
  view.scrollTo = () => {};
  document.documentElement.getBoundingClientRect = () => rect(0, 0, width, height);
  document.body.getBoundingClientRect = () => rect(0, -view.scrollY, width, height);
  for (const el of document.querySelectorAll("body *")) {
    if (el.tagName === "STYLE" || el.tagName === "SCRIPT") continue;
    if (!el.style.fontSize) el.style.fontSize = "16px";
    if (!el.style.color) el.style.color = "#111111";
    el.getBoundingClientRect = () => rect(10, 20, Math.min(width - 20, 200), 24);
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
          data[i * 4] = 200; data[i * 4 + 1] = 120; data[i * 4 + 2] = 40; data[i * 4 + 3] = 255;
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
      // Keep this timer referenced: the awaited image load is the only pending work in Node tests
      // and an unref'd timer lets the event loop exit before onload fires (6 cancelled tests).
      setTimeout(() => { if (this.onload) this.onload(); }, delay);
    }
    get src() { return this._src; }
  }
  view.Image = FakeImage;
  return () => { view.Image = OrigImage; };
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

function allElements(contract) {
  return contract.pages.flatMap(p => p.blocks).flatMap(b => b.elements || []);
}

// ---------------------------------------------------------------------------

test("S-2: base64DecodedByteLength uses codePointAt with identical ASCII/whitespace/padding results", () => {
  assert.equal(base64DecodedByteLength(" AAAA\nAA==\r\n"), 4);
  assert.equal(base64DecodedByteLength("QUJD"), 3);
  assert.equal(base64DecodedByteLength(""), 0);
  assert.equal(base64DecodedByteLength("AAA="), 2);
  // Surrogate pairs do not affect byte count (each UTF-16 position counted once, matching charCodeAt loop).
  assert.equal(base64DecodedByteLength("A😀A=="), base64DecodedByteLength("A\uD83D\uDE00A=="));
  const reference = (s) => {
    let eff = 0, pad = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s[i].charCodeAt(0);
      if (c === 32 || c === 9 || c === 10 || c === 13) continue;
      eff++;
      if (c === 61) pad++;
    }
    return Math.max(0, Math.floor((eff * 3) / 4) - pad);
  };
  for (const sample of ["\tQUJD\n", "AA==😀", "😀\r\nAAAA==", "  \n\t"]) {
    assert.equal(base64DecodedByteLength(sample), reference(sample), sample);
  }
});

test("#77 applyRasterUnderlayBudget enforces per-page 4000 (incl. raster), 30000 total and 600000 chars", () => {
  const mk = (n, len = 10) => Array.from({ length: n }, (_, i) => ({
    type: "text", text: "a".repeat(len), x: 1, y: i, width: 20, height: 10, fontSize: 12,
  }));
  // 4,000 texts + 1 raster image -> at most 3,999 underlay texts (total page elements = 4,000).
  const r4000 = applyRasterUnderlayBudget(mk(4000), true, 0, 0);
  assert.equal(r4000.kept.length, 3999);
  assert.equal(r4000.omitted, 1);
  assert.equal(r4000.kept.length + 1, 4000);
  assert.equal(r4000.omitted + r4000.kept.length, 4000);
  // Without raster image full 4,000 texts allowed.
  const noImg = applyRasterUnderlayBudget(mk(4000), false, 0, 0);
  assert.equal(noImg.kept.length, 4000);
  assert.equal(noImg.omitted, 0);
  // Cross-page 30,000 elements budget (laidOutElements includes previously emitted raster image elements).
  const nearTotal = applyRasterUnderlayBudget(mk(100), true, 29_995, 0);
  assert.equal(nearTotal.kept.length, 4);
  assert.equal(29_995 + nearTotal.kept.length + 1, 30_000);
  assert.equal(nearTotal.omitted, 96);
  const fullTotal = applyRasterUnderlayBudget(mk(5), true, 30_000, 0);
  assert.equal(fullTotal.kept.length, 0);
  assert.equal(fullTotal.omitted, 5);
  // 600,000 UTF-16 char budget.
  const nearChars = applyRasterUnderlayBudget(mk(3, 1000), true, 0, 598_500);
  assert.equal(nearChars.kept.length, 1);
  assert.equal(nearChars.omitted, 2);
  assert.equal(598_500 + nearChars.textChars <= 600_000, true);
  assert.equal(nearChars.omitted + nearChars.kept.length, 3);
});

test("#77 raster capture omits underlay overflow beyond 4,000 page elements, ledgers exact count and PARTIAL attestation", async () => {
  const count = 4000;
  const spans = Array.from({ length: count }, (_, i) => `<span id="t${i}" style="font-size:16px;color:#111111">t${i % 10}</span>`).join("");
  const { dom, document } = makeDom(spans, { width: 400, height: 600, vpHeight: 300 });
  const allSpans = Array.from(document.querySelectorAll("span"));
  allSpans.forEach((el, i) => { el.getBoundingClientRect = () => rect(10, 20 + (i % 50), 60, 14); });
  const restoreCanvas = installCanvasMock(viewOf(document));
  try {
    const res = await captureVisualCompleteDocument(document, {
      trustedRasterProvider: simpleRasterProvider({ width: 400, vpH: 300 }),
      contentWidth: 400, contentHeightPt: 600, sleepMs: async () => {},
      decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 300 }),
    });
    const pages = res.contract.pages;
    assert.ok(pages.length >= 1);
    let totalElements = 0, totalChars = 0, totalUnderlayOnSlice0 = 0;
    for (const pg of pages) {
      for (const blk of pg.blocks) {
        assert.ok(blk.elements.length <= 4000, `per-page elements ${blk.elements.length} <= 4000`);
        totalElements += blk.elements.length;
        for (const el of blk.elements) {
          if (el.type === "text") totalChars += el.text.length;
        }
      }
    }
    totalUnderlayOnSlice0 = pages[0].blocks[0].elements.filter(e => e.type === "text").length;
    assert.ok(pages[0].blocks[0].elements.some(e => e.type === "image" && e.role === "raster"), "raster image kept");
    assert.equal(pages[0].blocks[0].elements.length, 4000, "slice 0 has exactly 4,000 elements (3999 text + 1 raster)");
    assert.equal(totalUnderlayOnSlice0, 3999);
    const expectedOmittedOnPage0 = count - 3999;
    const budgetLoss = res.contract.losses.find(l => l.code === "PAGE_BUDGET_REACHED" && l.reason.includes("raster underlay text"));
    assert.ok(budgetLoss, "underlay omission recorded as PAGE_BUDGET_REACHED");
    assert.equal(budgetLoss.count, expectedOmittedOnPage0, "loss count equals actual omitted underlay text items");
    const allBudgetSum = res.contract.losses.filter(l => l.code === "PAGE_BUDGET_REACHED").reduce((s, l) => s + l.count, 0);
    assert.equal(allBudgetSum, expectedOmittedOnPage0);
    assert.ok(totalChars <= 600_000);
    assert.equal(res.contract.attestation.status, "PARTIAL", "underlay budget omission forbids PASS/NOT_RUN-clean status");
    assert.ok(res.warnings.some(w => w.includes("PAGE_BUDGET_REACHED")));
  } finally {
    restoreCanvas();
    dom.window.close();
  }
});

function viewOf(document) { return document.defaultView; }

test("#79 fixed/sticky scan processes elements beyond 3000 and supports cancellation", async () => {
  const fillers = Array.from({ length: 3200 }, (_, i) => `<i data-i="${i}"></i>`).join("");
  const html = `${fillers}<div id="late-fixed" style="position:fixed;top:0;left:0">fixed late</div><div id="late-sticky" style="position:sticky;top:0">sticky late</div>`;
  const { dom, document, view } = makeDom(html, { width: 400, height: 800, vpHeight: 300 });
  document.body.getBoundingClientRect = () => rect(0, -view.scrollY, 400, 800);
  const lateFixed = document.getElementById("late-fixed");
  const lateSticky = document.getElementById("late-sticky");
  const restoreCanvas = installCanvasMock(view);
  const positionsSeen = [];
  const provider = simpleRasterProvider({
    width: 400, vpH: 300,
    onCall: () => {
      positionsSeen.push({ f: view.getComputedStyle(lateFixed).position, s: view.getComputedStyle(lateSticky).position });
    },
  });
  try {
    await captureVisualCompleteDocument(document, {
      trustedRasterProvider: provider, contentWidth: 400, contentHeightPt: 400,
      sleepMs: async () => {}, decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 300 }),
    });
    assert.ok(positionsSeen.length > 0);
    assert.ok(positionsSeen.every(p => p.f === "absolute" && p.s === "relative"), `late fixed/sticky converted during capture: ${JSON.stringify(positionsSeen.slice(0, 2))}`);
    assert.equal(view.getComputedStyle(lateFixed).position, "fixed", "fixed restored after capture");
    assert.equal(view.getComputedStyle(lateSticky).position, "sticky", "sticky restored after capture");

    // Cancellation flag tripped after scan starts -> CANCELLED rather than silent 3000-item skip.
    let checks = 0;
    await assert.rejects(captureVisualCompleteDocument(document, {
      trustedRasterProvider: simpleRasterProvider({ width: 400, vpH: 300 }),
      contentWidth: 400, contentHeightPt: 400, sleepMs: async () => {},
      decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 300 }),
      shouldCancel: () => { checks++; return true; },
    }), /CANCELLED/);
    assert.equal(checks, 1, "cancellation checked before any expensive capture work");
  } finally {
    restoreCanvas();
    dom.window.close();
  }
});

test("#80 raster form fields use horizontal intersection with [0, cssWidth), omit empty intersections with exact loss count", async () => {
  // scrollWidth=1200 > clientWidth=400 so collectLayoutFormFields emits x up to 1200 while raster page cssWidth=400.
  const html = `
    <input type="text" name="normal_f" value="ok1" style="position:absolute">
    <input type="text" name="part_right" value="ok2" style="position:absolute">
    <input type="text" name="out_right" value="bad1" style="position:absolute">
    <input type="text" name="out_right2" value="bad2" style="position:absolute">
  `;
  const { dom, document, view } = makeDom(html, { width: 400, height: 500, vpHeight: 300, scrollWidth: 1200 });
  const setRect = (name, x, y, w, h) => {
    const el = document.querySelector(`input[name="${name}"]`);
    el.getBoundingClientRect = () => rect(x, y - view.scrollY, w, h);
  };
  setRect("normal_f", 100, 40, 80, 20);
  setRect("part_right", 380, 80, 50, 20); // [380,430) ∩ [0,400) = [380,400) width 20
  setRect("out_right", 800, 120, 100, 20); // [800,900) -> empty
  setRect("out_right2", 500, 160, 30, 20); // [500,530) -> empty
  const restoreCanvas = installCanvasMock(view);
  try {
    const res = await captureVisualCompleteDocument(document, {
      trustedRasterProvider: simpleRasterProvider({ width: 400, vpH: 300 }),
      contentWidth: 400, contentHeightPt: 500, sleepMs: async () => {},
      decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 300 }),
    });
    const fields = res.contract.pages.flatMap(p => p.blocks).flatMap(b => b.formFields || []);
    const byName = new Map(fields.map(f => [f.name, f]));
    assert.ok(byName.has("normal_f") && byName.has("part_right"));
    assert.ok(!byName.has("out_right") && !byName.has("out_right2"), "fully out-of-bounds fields omitted");
    assert.equal(byName.get("normal_f").rect.x, 100);
    assert.equal(byName.get("normal_f").rect.width, 80);
    assert.equal(byName.get("part_right").rect.x, 380);
    assert.equal(byName.get("part_right").rect.width, 20, "partial right intersection width is 20, not clamped 1px");
    for (const f of fields) {
      assert.ok(f.rect.width >= 0.5 && f.rect.height >= 0.5);
      assert.ok(f.rect.x >= 0 && f.rect.x < 400);
    }
    const outLoss = res.contract.losses.find(l => l.code === "PAGE_BUDGET_REACHED" && l.reason.includes("outside page horizontal bounds"));
    assert.ok(outLoss, "out-of-bounds omission loss emitted");
    assert.equal(outLoss.count, 2, "loss count equals number of omitted out-of-bounds fields (2)");
  } finally {
    restoreCanvas();
    dom.window.close();
  }
});

test("#81 retreat into overlapping soft span recomputes forced via softCut(retreat).cuts", () => {
  const forcedRetreat = planStructuredSlices(2000, 616, [], 200, [], {
    softSpans: [{ top: 0, bottom: 1500 }, { top: 400, bottom: 650 }],
  });
  // Any cut inside the outer soft span [0, 1500] is a forced cut on that cut position only.
  assert.ok(forcedRetreat.forcedCuts.some(c => c.y > 0.5 && c.y < 1499.5), `forcedCuts should contain a cut inside [0,1500]: ${JSON.stringify(forcedRetreat.forcedCuts)}`);
  assert.ok(!forcedRetreat.forcedCuts.some(c => c.sliceIndex === forcedRetreat.slices.length - 1), "final slice ending at sourceHeight is never forced");

  // Safe retreat at 430 where no other soft span is cut -> forced must stay false.
  const safeRetreat = planStructuredSlices(2000, 616, [], 200, [], {
    softSpans: [{ top: 430, bottom: 660 }],
  });
  const safeEnd0 = safeRetreat.slices[0].top + safeRetreat.slices[0].height;
  assert.ok(!safeRetreat.forcedCuts.some(c => c.sliceIndex === 0 || c.y === safeEnd0), `slice 0 bottom ${safeEnd0} is a clean soft-span boundary, not forced: ${JSON.stringify(safeRetreat.forcedCuts)}`);
});

test("#82 fallback 44 MiB budget stop never leaves dangling image refs (including unstarted fallback tasks)", async () => {
  const chunkChars = 6 * 1024 * 1024; // 7 commit (42 Mi chars), 8th trips 44 Mi budget.
  const N = 16; // With 4 workers, at budget stop cursor <= 11 < 16 => at least 5 unstarted tasks.
  const boxes = Array.from({ length: N }, (_, i) =>
    `<div id="fx${i}" style="background-image:radial-gradient(circle,#f00,#00f);width:40px;height:40px">fx${i}</div>`).join("");
  const { dom, document, view } = makeDom(`<p>fallback host text</p>${boxes}`, { width: 390, height: 900 });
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
  const restoreImage = installFakeImage(view, { pngDelayMs: 15, svgDelayMs: 5 });
  const prevXMLSerializer = globalThis.XMLSerializer, prevDOMParser = globalThis.DOMParser;
  globalThis.XMLSerializer = view.XMLSerializer;
  globalThis.DOMParser = view.DOMParser;
  try {
    const r = await captureStructuredDocument(document, {});
    const resources = r.contract.resources;
    const refs = Object.keys(resources);
    assert.equal(refs.length, 7, `7 fallback images committed, got ${refs.length}`);
    for (const e of allElements(r.contract)) {
      if (e.type === "image") {
        assert.ok(e.ref in resources, `image ref ${e.ref} must exist in resources (no dangling fallback ref)`);
      }
    }
    const budgetLoss = r.contract.losses.find(l => l.code === "PAGE_BUDGET_REACHED" && l.reason.includes("local fallback images skipped"));
    assert.ok(budgetLoss, "PAGE_BUDGET_REACHED budget skip entry present");
    assert.equal(budgetLoss.count, N - refs.length, `PAGE_BUDGET_REACHED count ${budgetLoss.count} equals omitted fallback images ${N - refs.length}`);
    assert.equal(r.contract.attestation.status, "PARTIAL");
  } finally {
    if (prevXMLSerializer) globalThis.XMLSerializer = prevXMLSerializer; else delete globalThis.XMLSerializer;
    if (prevDOMParser) globalThis.DOMParser = prevDOMParser; else delete globalThis.DOMParser;
    restoreImage();
    restoreCanvas();
    dom.window.close();
  }
});

test("#83 loadImages + generate enforces final POST body < 48 MiB by deterministic formField/heading trim", async () => {
  const dom = new JSDOM("<!doctype html><body><button id='b'>生成</button></body>", { url: "https://example.test/" });
  const button = dom.window.document.getElementById("b");
  const bigBase64 = "A".repeat(44 * 1024 * 1024 - 1024); // Under loadImages 44 MiB char cap, near 44 MiB.
  const optVal = "x".repeat(450);
  const options = Array.from({ length: 20 }, (_, i) => `${i}-${optVal}`); // each <= 500 chars
  const current = options[0];
  const pages = [];
  for (let pi = 0; pi < 6; pi++) {
    const formFields = [];
    for (let fi = 0; fi < 200; fi++) {
      formFields.push({
        name: `f_${pi}_${fi}`, fieldType: "dropdown", value: current, options,
        label: "L".repeat(480), rect: { x: 10, y: 10 + fi * 2, width: 100, height: 1.5 },
      });
    }
    const headings = Array.from({ length: 150 }, (_, hi) => ({ level: 2, text: `h${pi}-${hi}-` + "h".repeat(280), y: hi }));
    pages.push({
      blocks: [{
        type: "layout", sourceWidth: 400, sourceHeight: 600,
        elements: [{ type: "image", ref: "img://big0", x: 0, y: 0, width: 400, height: 600, role: "image", fit: "fill", radius: 0 }],
        links: [], destinations: [], headings, formFields,
      }],
    });
  }
  const extracted = {
    contract: {
      contract: "pdf-blitzkrieg/page-content", version: 4,
      meta: { title: "Budget83", sourceUrl: "https://example.test/", createdAt: "2026-12-30T00:00:00.000Z", layout: "structured", captureMode: "semantic", coverageClass: "U_sem" },
      pages, resources: {}, losses: [],
      attestation: { status: "PASS", scope: "contract-geometry", referenceRasterizer: "", dpi: 0, mad: null, deltaGt8Ratio: null },
    },
    images: [{ ref: "img://big0", url: "https://example.test/big.png", widthHint: 800 }],
    warnings: [],
  };
  let postedBody = null, postedPath = null;
  const transport = {
    findBridge: async () => 47500,
    jsonRequest: async (_port, method, path, _token, body) => {
      if (method === "POST") {
        postedPath = path;
        postedBody = body;
        return { status: 202, body: { jobId: "job-b83", state: "COMPLETE", outputUri: "content://done", pages: 6 } };
      }
      return { status: 200, body: {} };
    },
  };
  const wf = new Workflow(button, {
    transport,
    imageResource: async () => ({ mime: "image/png", data: bigBase64 }),
    normalizeImageResource: async (_d, r) => r,
  });
  wf.port = 47500;

  const prevGlobalDoc = globalThis.document;
  globalThis.document = dom.window.document;
  try {
    await wf.loadImages(extracted);
  } finally {
    if (prevGlobalDoc) globalThis.document = prevGlobalDoc; else delete globalThis.document;
  }
  assert.ok("img://big0" in extracted.contract.resources, "loadImages added normal image into contract.resources: " + JSON.stringify(extracted.warnings));
  const bytesAfterImagesBeforeTrim = Buffer.byteLength(JSON.stringify(extracted.contract), "utf8");
  assert.ok(bytesAfterImagesBeforeTrim > FINAL_REQUEST_SAFE_BYTES, `precondition: combined body ${bytesAfterImagesBeforeTrim} exceeds safe budget`);
  const countBefore = (() => {
    let f = 0, h = 0;
    for (const p of extracted.contract.pages) for (const b of p.blocks) { f += b.formFields.length; h += b.headings.length; }
    return { f, h };
  })();

  const job = await wf.generate(extracted);
  assert.equal(job.jobId, "job-b83");
  assert.equal(postedPath, "/v1/generate");
  assert.ok(postedBody, "POST body sent");
  const sentBytes = Buffer.byteLength(postedBody, "utf8");
  assert.ok(sentBytes < FINAL_REQUEST_SAFE_BYTES, `POST UTF-8 bytes ${sentBytes} must be < 48 MiB (${FINAL_REQUEST_SAFE_BYTES})`);
  assert.ok(sentBytes < 50 * 1024 * 1024, "well under Bridge 50 MiB REQUEST_BYTES");

  const parsed = JSON.parse(postedBody);
  assert.equal(JSON.stringify(parsed), JSON.stringify(extracted.contract), "POST body serialized from latest trimmed contract");
  let afterF = 0, afterH = 0;
  for (const p of parsed.pages) {
    for (const b of p.blocks) {
      assert.ok(b.formFields.length <= 200 && b.headings.length <= 200);
      afterF += b.formFields.length;
      afterH += b.headings.length;
      for (const f of b.formFields) {
        assert.equal(f.fieldType, "dropdown");
        assert.ok(f.value.length <= 2000 && f.label.length <= 500 && f.options.includes(f.value));
      }
      for (const h of b.headings) assert.ok(h.text.length <= 300);
    }
  }
  const droppedTotal = (countBefore.f - afterF) + (countBefore.h - afterH);
  assert.ok(droppedTotal > 0, `some fields were trimmed: dropped ${droppedTotal}`);
  const trimLosses = parsed.losses.filter(l => l.code === "PAGE_BUDGET_REACHED" && l.reason.includes("Final request budget"));
  assert.ok(trimLosses.length >= 1, "trim loss appended before POST");
  assert.equal(trimLosses.reduce((s, l) => s + l.count, 0), droppedTotal, "loss count equals actual trimmed field count");
  assert.equal(parsed.attestation.status, "PARTIAL", "attestation set to non-PASS PARTIAL");
  assert.ok(extracted.warnings.some(w => w.includes("PAGE_BUDGET_REACHED")));

  // Pure helper unit checks: small budget + no-op below threshold + determinism.
  const makeSmall = () => ({
    contract: {
      pages: [{ blocks: [{ type: "layout", headings: [0, 1, 2].map(i => ({ level: 2, text: `h${i}-` + "h".repeat(200), y: i })), formFields: Array.from({ length: 10 }, (_, i) => (
        { name: `f_${i}`, fieldType: "text", value: "x".repeat(300), options: [] }
      )) }] }],
      resources: {}, losses: [], attestation: { status: "PASS", scope: "contract-geometry" },
    },
    warnings: [],
  });
  // #103: measure minimum achievable post-ledger size on an independent clone, then set a budget slightly above
  // it (tight enough that trimming is mandatory), and assert bytes via independent Buffer.byteLength AFTER losses.
  const probe = makeSmall();
  let minProbeErr = null;
  try { enforceFinalRequestBudget(probe, 1); } catch (e) { minProbeErr = e; }
  assert.ok(minProbeErr && /REQUEST_BUDGET_EXCEEDED/.test(minProbeErr.message), "impossible budget throws REQUEST_BUDGET_EXCEEDED");
  const minAchievableBytes = Buffer.byteLength(JSON.stringify(probe.contract), "utf8");
  const smallBudget = minAchievableBytes + 40;
  const small = makeSmall();
  const smallRes = enforceFinalRequestBudget(small, smallBudget);
  const actualFinalBytes = Buffer.byteLength(JSON.stringify(small.contract), "utf8");
  assert.ok(smallRes.removedForms + smallRes.removedHeadings >= 1, "tight budget actually trimmed fields");
  assert.ok(actualFinalBytes < smallBudget, `independent serialized bytes ${actualFinalBytes} < budget ${smallBudget} after losses`);
  assert.equal(smallRes.bytesAfter, actualFinalBytes, "returned bytesAfter equals final serialized contract bytes");
  assert.equal(small.contract.attestation.status, "PARTIAL");
  const smallLossCount = small.contract.losses.filter(l => l.code === "PAGE_BUDGET_REACHED").reduce((s, l) => s + l.count, 0);
  assert.equal(smallLossCount, smallRes.removedForms + smallRes.removedHeadings);
  dom.window.close();
});

test("#84 headings and form fields use unique half-open slice ownership (no 0.5px double page assignment)", async () => {
  const baseHtml = Array.from({ length: 40 }, (_, i) => `<p>paragraph ${i}</p>`).join("");
  const base = makeDom(baseHtml, { width: 400, height: 1400, vpHeight: 300 });
  let approxB = 500;
  try {
    const pre = await captureStructuredDocument(base.document, { contentRatio: 500 / 400 });
    approxB = pre.contract.pages[0].blocks[0].sourceHeight;
  } finally { base.dom.window.close(); }

  // Dense 0.4px lattice around approxB guarantees points inside [actualB - 0.5, actualB).
  const offsets = Array.from({ length: 75 }, (_, i) => approxB - 15 + i * 0.4);
  const headingsHtml = offsets.map((y, i) => `<h2 id="eh${i}" style="font-size:16px">${"EH-" + i + "-marker"}</h2>`).join("");
  const formsHtml = offsets.map((y, i) => `<input id="ef${i}" type="text" name="ef_${i}" value="v${i}">`).join("");
  const { dom, document, view } = makeDom(`<p>intro text</p>${headingsHtml}${formsHtml}<p>tail text</p>`, { width: 400, height: 1400, vpHeight: 300 });
  document.querySelectorAll("h2").forEach((el, i) => {
    const docY = offsets[i];
    el.getBoundingClientRect = () => rect(10, docY - view.scrollY, 120, 0.4);
  });
  document.querySelectorAll("input").forEach((el, i) => {
    const docY = offsets[i];
    el.getBoundingClientRect = () => rect(10, docY - view.scrollY, 40, 8);
  });
  try {
    const r = await captureStructuredDocument(document, { contentRatio: 500 / 400 });
    const slices = [];
    let topAcc = 0;
    for (const pg of r.contract.pages) {
      const blk = pg.blocks[0];
      slices.push({ top: topAcc, height: blk.sourceHeight });
      topAcc += blk.sourceHeight;
    }
    const ownerIndex = (docY) => {
      for (let i = slices.length - 1; i >= 0; i--) {
        if (docY >= slices[i].top) return i;
      }
      return 0;
    };
    const pageIdxOfHeading = (text) => {
      const idxs = [];
      r.contract.pages.forEach((pg, pi) => {
        for (const b of pg.blocks) for (const h of b.headings || []) if (h.text === text) idxs.push(pi);
      });
      return idxs;
    };
    const pageIdxOfForm = (name) => {
      const idxs = [];
      r.contract.pages.forEach((pg, pi) => {
        for (const b of pg.blocks) for (const f of b.formFields || []) if (f.name === name) idxs.push(pi);
      });
      return idxs;
    };
    offsets.forEach((docY, i) => {
      const hPages = pageIdxOfHeading(`EH-${i}-marker`);
      assert.deepEqual(hPages, [ownerIndex(docY)], `heading ${i} at y=${docY} must appear only on owner page ${ownerIndex(docY)}, got ${JSON.stringify(hPages)}`);
      const fPages = pageIdxOfForm(`ef_${i}`);
      assert.deepEqual(fPages, [ownerIndex(docY)], `form ef_${i} at y=${docY} must appear only on owner page ${ownerIndex(docY)}, got ${JSON.stringify(fPages)}`);
    });
  } finally { dom.window.close(); }
});

test("#84 ownerSliceIndexInSlices assigns y=499.8 only to [0,500) and y=500 to [500,1000)", () => {
  const slices = [{ top: 0, height: 500 }, { top: 500, height: 500 }];
  assert.equal(ownerSliceIndexInSlices(slices, 499.8), 0);
  assert.equal(ownerSliceIndexInSlices(slices, 499.5), 0);
  assert.equal(ownerSliceIndexInSlices(slices, 500), 1);
  assert.equal(ownerSliceIndexInSlices(slices, 500.2), 1);
  assert.equal(ownerSliceIndexInSlices(slices, -1), 0);
});

test("#91 limitations panel has stable id pdf-blitzkrieg-limitations and is excluded by OWN_UI selectors in visual/structured/raster", async () => {
  const { dom, document, view } = makeDom(`<p>body paragraph text</p>`, { width: 400, height: 600 });
  document.documentElement.style.backgroundImage = "url('https://cdn.example.test/bg.png')";
  view.alert = () => {};
  const prevAlert = globalThis.alert;
  globalThis.alert = undefined;
  const assessment = { risky: true, features: ["canvas"], reasons: { canvas: "页面含画布" } };
  try {
    const ok = defaultNotifyLimitations(assessment, document);
    assert.equal(ok, true);
    const panel = document.getElementById("pdf-blitzkrieg-limitations");
    assert.ok(panel, "panel exists with stable id");
    assert.equal(panel.parentNode, document.documentElement, "panel appended to documentElement");
    assert.equal(panel.getAttribute("data-blitzkrieg-limitations"), "1");
    panel.getBoundingClientRect = () => rect(12, 400, 300, 80);
    panel.style.fontSize = "13px";
    const ownUiSelector = "#pdf-blitzkrieg-generate,#pdf-blitzkrieg-style,#pdf-blitzkrieg-limitations";
    assert.ok(panel.matches(ownUiSelector), "panel matches OWN_UI selector");
    assert.ok(panel.closest(ownUiSelector), "panel closest() matches OWN_UI selector");
    assert.equal(visualVisibleParent(panel, view), false, "visual.ts visibleTextParent excludes limitations panel via OWN_UI");

    // Structured capture must not emit panel text or its image element.
    const res = await captureStructuredDocument(document, {});
    const texts = allElements(res.contract).filter(e => e.type === "text").map(e => e.text).join("\n");
    assert.ok(!texts.includes("语义模式"), "limitations panel text not captured into structured output");

    // Second call replaces prior panel instead of duplicating id.
    defaultNotifyLimitations(assessment, document);
    assert.equal(document.querySelectorAll("#pdf-blitzkrieg-limitations").length, 1);
  } finally {
    if (prevAlert) globalThis.alert = prevAlert; else delete globalThis.alert;
    document.getElementById("pdf-blitzkrieg-limitations")?.remove();
    dom.window.close();
  }
});

function visualVisibleParent(el, view) {
  return visualMod.visibleTextParent(el, view);
}

test("#92 multi-select <select multiple> produces no single-value dropdown field and ledgers UNSUPPORTED_INTERACTION with bbox", async () => {
  const html = `
    <select id="multi" name="tags" multiple aria-label="Tags">
      <option value="a" selected>A</option>
      <option value="b" selected>B</option>
    </select>
    <select id="single" name="color" aria-label="Color">
      <option value="red" selected>Red</option>
      <option value="blue">Blue</option>
    </select>
    <p>nearby text</p>
  `;
  const { dom, document } = makeDom(html, { width: 400, height: 600 });
  const m = document.getElementById("multi");
  m.getBoundingClientRect = () => rect(20, 50, 120, 30);
  const s = document.getElementById("single");
  s.getBoundingClientRect = () => rect(20, 100, 120, 24);
  try {
    const collected = collectLayoutFormFields(document, {});
    assert.ok(!collected.items.some(i => i.field.name === "tags"), "multi-select must not produce form field item");
    const multiUnsup = collected.unsupported.find(u => u.reason.includes("Multi-select"));
    assert.ok(multiUnsup, "multi-select added to unsupported list with reason");
    assert.ok(multiUnsup.bbox && multiUnsup.bbox.width > 0 && multiUnsup.bbox.height > 0, "unsupported entry carries bbox");
    const singleField = collected.items.find(i => i.field.name === "color");
    assert.ok(singleField && singleField.field.fieldType === "dropdown" && singleField.field.value === "red", "single-select dropdown unaffected");

    // End-to-end UNSUPPORTED_INTERACTION loss via structured capture.
    const r = await captureStructuredDocument(document, {});
    const losses = r.contract.losses.filter(l => l.code === "UNSUPPORTED_INTERACTION" && l.reason.includes("Multi-select"));
    assert.ok(losses.length >= 1, "UNSUPPORTED_INTERACTION loss emitted for multi-select");
    assert.ok(losses[0].bbox && losses[0].bbox.width > 0 && losses[0].bbox.height > 0);
    const emittedDropdowns = r.contract.pages.flatMap(p => p.blocks).flatMap(b => b.formFields || []).filter(f => f.name === "tags");
    assert.equal(emittedDropdowns.length, 0);
  } finally {
    dom.window.close();
  }
});
