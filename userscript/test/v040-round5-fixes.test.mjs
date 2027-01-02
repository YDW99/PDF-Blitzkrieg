// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
// PR #7 第五轮审查修复 TS 回归集（#108/#107/#93/#94/#101/#102/#109/#110/#111，以及 #103 复核辅助）。
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import structured from "./.build/structured.cjs";
import raster from "./.build/raster-capture.cjs";
import visualMod from "./.build/visual.cjs";

globalThis.__PDF_BLITZKRIEG_NO_AUTOINSTALL = true;
const mainMod = await import("./.build/main.cjs");
const main = mainMod.default ?? mainMod;
const { captureStructuredDocument, collectLayoutFormFields, ownerSliceIndexInSlices, shadowTextBudgetLedgerEntries } = structured;
const { captureVisualCompleteDocument, applyRasterUnderlayBudget } = raster;
const { enforceFinalRequestBudget, Workflow } = main;

void visualMod;

function rect(left, top, width, height) {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top };
}

function installRangeMock(document, charW = 8, specialNode = null) {
  document.createRange = () => {
    let node = null, start = 0, end = 0, whole = true;
    const computeRects = () => {
      if (!node) return [];
      if (node.nodeType === 3) {
        if (node === specialNode) return [rect(20, 20, 0.6, 12)];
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

function makeDom(bodyHtml, { width = 400, height = 800, vpHeight, url = "https://example.test/page" } = {}) {
  const dom = new JSDOM(`<!doctype html><html><head></head><body style="margin:0">${bodyHtml}</body></html>`, {
    url, pretendToBeVisual: true,
  });
  const { document, window: view } = dom.window;
  const vh = vpHeight ?? Math.min(height, 300);
  Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => width });
  Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => width });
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

function installCanvasMock(view) {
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
  proto.toDataURL = function () { return "data:image/png;base64," + "A".repeat(1024); };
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
        scrollX: 0, scrollY: req.scrollY, viewportWidth: width, viewportHeight: vpH,
      };
    },
  };
}

function allElements(contract) {
  return contract.pages.flatMap(p => p.blocks).flatMap(b => b.elements || []);
}
function allFormFields(contract) {
  return contract.pages.flatMap(p => p.blocks).flatMap(b => b.formFields || []);
}
function allHeadings(contract) {
  return contract.pages.flatMap(p => p.blocks).flatMap(b => b.headings || []);
}

// ---------------------------------------------------------------------------

test("#108 applyRasterUnderlayBudget reserves future raster slots and can never exceed 30,000 elements", () => {
  const mk = (n) => Array.from({ length: n }, (_, i) => ({
    type: "text", text: `t${i}`.repeat(4), x: 1, y: i, width: 20, height: 10, fontSize: 12,
  }));

  // Direct boundary: prior slices already used 29,991 elements (including raster images) and 9 slices remain after current.
  // Reserving 9 future slots leaves at most 1 slot total for current slice -> its raster fits ONLY if budget >= 1; here
  // budgetAfterPrior=9 and futureReserve=9 -> only 9 slots left, so current raster (plus 9 future) would need 10: emitRaster=false!
  const tight = applyRasterUnderlayBudget(mk(100), true, 29_991, 0, 9);
  assert.equal(tight.emitRaster, false, "cannot emit current raster when doing so would leave fewer slots than future reserve");
  assert.equal(tight.kept.length, 0);
  assert.equal(tight.omitted, 100);
  // Even without text kept, emitting current raster would take 29,991 + 1 = 29,992, and 9 future rasters -> 29,992 + 9 = 30,001.
  // With emitRaster=false current slice adds 0 elements, leaving 9 slots for 9 future rasters -> total <= 30,000.

  // Exactly fitting case: laidOut=29,990, futureReserve=9 -> budgetAfterPrior=10 >= futureReserve+1 -> emitRaster=true, text limit 0.
  const exactFit = applyRasterUnderlayBudget(mk(50), true, 29_990, 0, 9);
  assert.equal(exactFit.emitRaster, true);
  assert.equal(exactFit.kept.length, 0, "all current underlay omitted to keep slots for current+9 future rasters");
  assert.equal(exactFit.omitted, 50);
  assert.equal(29_990 + exactFit.kept.length + (exactFit.emitRaster ? 1 : 0), 29_991);

  // Full prior budget (30,000): emitRaster must be false and 0 text kept -> page adds 0 elements (never 30,001).
  const fullPrior = applyRasterUnderlayBudget(mk(10), true, 30_000, 0, 0);
  assert.equal(fullPrior.emitRaster, false);
  assert.equal(fullPrior.kept.length, 0);
  assert.equal(fullPrior.omitted, 10);

  // Multi-slice simulation across 12 slices of 4,000 candidates each with futureRasterReserve = slices.length - 1 - i.
  let laidElements = 0;
  let laidChars = 0;
  let totalOmitted = 0;
  let totalKept = 0;
  let totalRasterEmitted = 0;
  const SLICES = 12;
  for (let i = 0; i < SLICES; i++) {
    const cands = mk(4_000);
    const r = applyRasterUnderlayBudget(cands, true, laidElements, laidChars, SLICES - 1 - i);
    const sliceElements = r.kept.length + (r.emitRaster ? 1 : 0);
    assert.ok(sliceElements <= 4_000, `slice ${i} elements ${sliceElements} <= 4000`);
    laidElements += sliceElements;
    laidChars += r.textChars;
    totalOmitted += r.omitted;
    totalKept += r.kept.length;
    totalRasterEmitted += r.emitRaster ? 1 : 0;
    assert.ok(laidElements <= 30_000, `after slice ${i} cumulative elements ${laidElements} must be <= 30,000`);
    assert.equal(r.kept.length + r.omitted, cands.length);
  }
  assert.equal(totalKept + totalOmitted, SLICES * 4_000, "underlay omission + kept conservation");
  assert.ok(totalOmitted > 0, "crossing 30,000 actually omitted underlay texts");
  assert.equal(totalRasterEmitted, SLICES, "#124 all 12 slice rasters fit the 30,000 budget without a tautological || true assertion");
});

test("#107 enforceFinalRequestBudget measures AFTER loss ledger growth and refuses impossible budgets without POST", async () => {
  // Ledger growth scenario: budget sits between (contract size before adding loss) and (contract size after adding loss).
  const base = () => ({
    contract: {
      contract: "pdf-blitzkrieg/page-content", version: 4,
      meta: { title: "107", sourceUrl: "https://example.test/", createdAt: "2026-12-30T00:00:00.000Z", layout: "structured" },
      pages: [{ blocks: [{ type: "layout", sourceWidth: 400, sourceHeight: 500, elements: [], headings: [], formFields: Array.from({ length: 10 }, (_, i) => ({
        name: `f_${i}`, fieldType: "text", value: "x".repeat(120), options: [], rect: { x: 10, y: 10, width: 100, height: 20 },
      })) }] }],
      resources: {}, losses: [],
      attestation: { status: "PASS", scope: "contract-geometry", referenceRasterizer: "", dpi: 0, mad: null, deltaGt8Ratio: null },
    },
    images: [], warnings: [],
  });
  const probe = base();
  try { enforceFinalRequestBudget(probe, 1); } catch { /* expected */ }
  const minWithLedger = Buffer.byteLength(JSON.stringify(probe.contract), "utf8");
  const pre = base();
  const budget = minWithLedger + 25; // tight above minimal-with-ledger -> requires trimming + ledger bytes fit inside budget
  const res = enforceFinalRequestBudget(pre, budget);
  const actualBytes = Buffer.byteLength(JSON.stringify(pre.contract), "utf8");
  assert.ok(actualBytes < budget, `actual post-ledger bytes ${actualBytes} < budget ${budget}`);
  assert.equal(res.bytesAfter, actualBytes, "bytesAfter is computed from final contract including loss ledger");
  assert.ok(res.removedForms > 0);

  // Impossible budget throws instead of returning stale bytesAfter.
  const tooSmall = base();
  assert.throws(() => enforceFinalRequestBudget(tooSmall, 150), /REQUEST_BUDGET_EXCEEDED/);

  // Non-trimmable giant resource (>48 MiB) with default maxBytes: generate() must reject WITHOUT issuing POST.
  const dom = new JSDOM("<!doctype html><body><button id='b'>生成</button></body>", { url: "https://example.test/" });
  let posts = 0;
  const hugeExtracted = base();
  hugeExtracted.contract.resources = { "img://huge": { mime: "image/png", data: "A".repeat(49 * 1024 * 1024) } };
  hugeExtracted.contract.pages[0].blocks[0].formFields = [];
  const wf = new Workflow(dom.window.document.getElementById("b"), {
    transport: {
      findBridge: async () => 47500,
      jsonRequest: async () => { posts++; return { status: 202, body: { jobId: "nope", state: "COMPLETE" } }; },
    },
  });
  wf.port = 47500;
  await assert.rejects(wf.generate(hugeExtracted), /REQUEST_BUDGET_EXCEEDED/);
  assert.equal(posts, 0, "must not POST when budget cannot be satisfied without breaking contract");
  assert.equal(hugeExtracted.contract.attestation.status, "PARTIAL");
  dom.window.close();
});

test("#93 own UI hidden only during captureViewport and restored between screenshots (cancel button visible)", async () => {
  const { dom, document, view } = makeDom(
    `<button id="pdf-blitzkrieg-generate" style="position:fixed;display:block;top:4px;left:4px">取消</button><p>page body content here</p>`,
    { width: 400, height: 1200, vpHeight: 300 },
  );
  const btn = document.getElementById("pdf-blitzkrieg-generate");
  document.body.getBoundingClientRect = () => rect(0, -view.scrollY, 400, 1200);
  const restoreCanvas = installCanvasMock(view);
  const duringShot = [];
  const betweenShots = [];
  const provider = simpleRasterProvider({
    width: 400, vpH: 300,
    onCall: () => {
      duringShot.push({
        display: view.getComputedStyle(btn).display,
        hideStylePresent: Boolean(document.querySelector("[data-pdf-blitzkrieg-hide-ui]")),
      });
    },
  });
  try {
    const res = await captureVisualCompleteDocument(document, {
      trustedRasterProvider: provider, contentWidth: 400, contentHeightPt: 300,
      sleepMs: async () => {
        betweenShots.push({
          display: view.getComputedStyle(btn).display,
          hideStylePresent: Boolean(document.querySelector("[data-pdf-blitzkrieg-hide-ui]")),
        });
      },
      decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 300 }),
    });
    assert.ok(duringShot.length >= 2, "captured multiple screenshots");
    assert.ok(duringShot.every(s => s.display === "none" && s.hideStylePresent), "own UI hidden during every screenshot");
    assert.ok(betweenShots.length > 0, "sleepMs called between screenshots");
    assert.ok(betweenShots.every(s => s.display === "block" && !s.hideStylePresent), `cancel button visible between screenshots: ${JSON.stringify(betweenShots.slice(0, 3))}`);
    assert.equal(document.querySelector("[data-pdf-blitzkrieg-hide-ui]"), null);
    assert.equal(view.getComputedStyle(btn).display, "block");
    assert.ok(res.contract.pages.length > 0);

    // Cancellation triggered between frames cleans everything up and leaves UI restored.
    let cancelNow = false;
    await assert.rejects(captureVisualCompleteDocument(document, {
      trustedRasterProvider: simpleRasterProvider({ width: 400, vpH: 300 }),
      contentWidth: 400, contentHeightPt: 300,
      sleepMs: async () => { cancelNow = true; },
      decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 300 }),
      shouldCancel: () => cancelNow,
    }), /CANCELLED/);
    assert.equal(document.querySelector("[data-pdf-blitzkrieg-hide-ui]"), null);
    assert.equal(document.querySelector("[data-pdf-blitzkrieg-freeze]"), null);
    assert.equal(view.getComputedStyle(btn).display, "block");
  } finally {
    restoreCanvas();
    dom.window.close();
  }
});

test("#94 fixed -> absolute converts coordinates into positioned ancestor containing block, preserves size, restores all props", async () => {
  const html = `
    <div id="anc" style="position:relative;left:200px;top:30px;border-left-width:4px;border-left-style:solid">
      <div id="fx" style="position:fixed;left:10px;top:15px;right:5px;bottom:6px">fixed inner</div>
    </div>
    <div id="fx2" style="position:fixed;left:7px;top:8px;right:9px;bottom:10px">fixed root</div>
    <p>normal body text</p>
  `;
  const { dom, document, view } = makeDom(html, { width: 500, height: 900, vpHeight: 300 });
  const anc = document.getElementById("anc");
  const fx = document.getElementById("fx");
  const fx2 = document.getElementById("fx2");
  anc.getBoundingClientRect = () => rect(204, 30, 400, 300);
  fx.getBoundingClientRect = () => rect(244, 80, 120, 40);
  fx2.getBoundingClientRect = () => rect(50, 60, 80, 20);
  document.body.getBoundingClientRect = () => rect(0, -view.scrollY, 500, 900);
  const restoreCanvas = installCanvasMock(view);
  const seen = [];
  const provider = simpleRasterProvider({
    width: 500, vpH: 300,
    onCall: () => {
      seen.push({
        pos: fx.style.position, left: fx.style.left, top: fx.style.top, right: fx.style.right, bottom: fx.style.bottom,
        width: fx.style.width, height: fx.style.height,
        fx2left: fx2.style.left, fx2width: fx2.style.width,
      });
    },
  });
  try {
    await captureVisualCompleteDocument(document, {
      trustedRasterProvider: provider, contentWidth: 500, contentHeightPt: 400,
      sleepMs: async () => {}, decodeFrame: async () => ({ naturalWidth: 500, naturalHeight: 300 }),
    });
    assert.ok(seen.length > 0);
    // Expected absLeft = 244 - (204 + borderLeft 4) = 36; absTop = 80 - 30 = 50.
    for (const s of seen) {
      assert.equal(s.pos, "absolute");
      assert.equal(s.left, "36px", `left relative to containing block padding box, got ${s.left}`);
      assert.equal(s.top, "50px");
      assert.equal(s.right, "auto");
      assert.equal(s.bottom, "auto");
      assert.equal(s.width, "120px");
      assert.equal(s.height, "40px");
      assert.equal(s.fx2left, "50px", "root-level fixed keeps document coordinate");
      assert.equal(s.fx2width, "80px");
    }
    assert.equal(fx.style.position, "fixed");
    assert.equal(fx.style.left, "10px");
    assert.equal(fx.style.top, "15px");
    assert.equal(fx.style.right, "5px");
    assert.equal(fx.style.bottom, "6px");
    assert.equal(fx.style.width, "");
    assert.equal(fx.style.height, "");
  } finally {
    restoreCanvas();
    dom.window.close();
  }
});

test("#101/#102 sticky conversion preserves stacking context (z-index:0 when auto) and clears all insets", async () => {
  const html = `
    <div id="stk" style="position:sticky;top:10px;left:24px;right:8px;bottom:12px"><span style="position:relative;z-index:10">child</span></div>
    <div id="stk-z" style="position:sticky;top:5px;z-index:7">explicit z</div>
    <p>body content for sticky test</p>
  `;
  const { dom, document, view } = makeDom(html, { width: 400, height: 900, vpHeight: 300 });
  const stk = document.getElementById("stk");
  const stkZ = document.getElementById("stk-z");
  document.body.getBoundingClientRect = () => rect(0, -view.scrollY, 400, 900);
  const restoreCanvas = installCanvasMock(view);
  const seen = [];
  const provider = simpleRasterProvider({
    width: 400, vpH: 300,
    onCall: () => {
      seen.push({
        pos: view.getComputedStyle(stk).position,
        top: stk.style.top, left: stk.style.left, right: stk.style.right, bottom: stk.style.bottom,
        z: stk.style.zIndex, zComputed: view.getComputedStyle(stk).zIndex,
        zExplicit: stkZ.style.zIndex,
      });
    },
  });
  try {
    await captureVisualCompleteDocument(document, {
      trustedRasterProvider: provider, contentWidth: 400, contentHeightPt: 400,
      sleepMs: async () => {}, decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 300 }),
    });
    assert.ok(seen.length > 0);
    for (const s of seen) {
      assert.equal(s.pos, "relative");
      assert.equal(s.top, "auto");
      assert.equal(s.left, "auto");
      assert.equal(s.right, "auto");
      assert.equal(s.bottom, "auto");
      assert.equal(s.z, "0", "auto z-index sticky given explicit z-index:0 to keep stacking context");
      assert.equal(s.zComputed, "0");
      assert.equal(s.zExplicit, "7", "explicit z-index preserved");
    }
    assert.equal(stk.style.position, "sticky");
    assert.equal(stk.style.top, "10px");
    assert.equal(stk.style.left, "24px");
    assert.equal(stk.style.right, "8px");
    assert.equal(stk.style.bottom, "12px");
    assert.equal(stk.style.zIndex, "");
  } finally {
    restoreCanvas();
    dom.window.close();
  }
});

test("#109 raster headings and form fields use unique half-open ownership around 500 boundary", async () => {
  const ys = [499.5, 499.8, 500.0, 500.2];
  const html = ys.map((y, i) => `<h2 id="rh${i}" style="font-size:16px">RH-${i}</h2>`).join("") +
    ys.map((y, i) => `<input id="rf${i}" type="text" name="rf_${i}" value="v${i}">`).join("");
  const { dom, document, view } = makeDom(html, { width: 400, height: 1000, vpHeight: 500 });
  document.querySelectorAll("h2").forEach((el, i) => {
    el.getBoundingClientRect = () => rect(10, ys[i] - view.scrollY, 100, 1);
  });
  document.querySelectorAll("input").forEach((el, i) => {
    el.getBoundingClientRect = () => rect(10, ys[i] - view.scrollY, 40, 10);
  });
  const restoreCanvas = installCanvasMock(view);
  try {
    const res = await captureVisualCompleteDocument(document, {
      trustedRasterProvider: simpleRasterProvider({ width: 400, vpH: 500 }),
      envelopeStrategy: "viewport-sequence", contentWidth: 400, contentHeightPt: 500,
      sleepMs: async () => {}, decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 500 }),
    });
    assert.ok(res.contract.pages.length >= 2, "at least 2 slices for boundary test");
    const slices = [];
    let acc = 0;
    for (const pg of res.contract.pages) {
      const h = pg.blocks[0].sourceHeight;
      slices.push({ top: acc, height: h });
      acc += h;
    }
    ys.forEach((y, i) => {
      const expectedOwner = ownerSliceIndexInSlices(slices, y);
      const hPages = res.contract.pages.flatMap((pg, pi) => pg.blocks.flatMap(b => (b.headings || []).filter(h => h.text === `RH-${i}`).map(() => pi)));
      const fPages = res.contract.pages.flatMap((pg, pi) => pg.blocks.flatMap(b => (b.formFields || []).filter(f => f.name === `rf_${i}`).map(() => pi)));
      assert.deepEqual(hPages, [expectedOwner], `raster heading RH-${i} at y=${y} appears only on owner page ${expectedOwner}`);
      assert.deepEqual(fPages, [expectedOwner], `raster form rf_${i} at y=${y} appears only on owner page ${expectedOwner}`);
    });
  } finally {
    restoreCanvas();
    dom.window.close();
  }
});

test("#110 form fields respect ignoreAriaHidden and computed ariaTrap policy consistently", async () => {
  // Unit: explicit option vs default.
  const u = makeDom(`<input type="text" name="ah_f" value="v" aria-hidden="true" style="font-size:16px"><p>outside text</p>`, { width: 400, height: 600 });
  try {
    u.document.querySelector("input").getBoundingClientRect = () => rect(10, 40, 100, 20);
    const def = collectLayoutFormFields(u.document, {});
    assert.ok(!def.items.some(i => i.field.name === "ah_f"), "default aria-hidden form input remains excluded");
    const ign = collectLayoutFormFields(u.document, { ignoreAriaHidden: true });
    assert.ok(ign.items.some(i => i.field.name === "ah_f"), "explicit ignoreAriaHidden includes form input");
  } finally { u.dom.window.close(); }

  // End-to-end: document-level aria-hidden trap -> ariaTrap.active=true -> form fields inside shell are NOT dropped.
  const longText = "可 见 正 文 ".repeat(140); // ~700 non-space chars inside aria-hidden shell
  const t = makeDom(`<div id="shell" aria-hidden="true"><p>${longText}</p><input type="text" name="trap_f" value="keep-me" style="font-size:16px"></div><p>a</p>`, { width: 400, height: 800 });
  try {
    const shell = t.document.getElementById("shell");
    shell.getBoundingClientRect = () => rect(0, 0, 360, 500);
    t.document.querySelector("input").getBoundingClientRect = () => rect(10, 420, 120, 24);
    t.document.querySelector("#shell p").getBoundingClientRect = () => rect(10, 20, 340, 380);
    const trapInfo = visualMod.detectAriaHiddenContentTrap(t.document, t.view);
    assert.equal(trapInfo.active, true, `aria trap must be detected for fixture: ${JSON.stringify(trapInfo)}`);
    const res = await captureStructuredDocument(t.document, {});
    const emitted = allFormFields(res.contract).map(f => f.name);
    assert.ok(emitted.includes("trap_f"), `ariaTrap form input included alongside ignored aria-hidden text: got ${JSON.stringify(emitted)}`);
  } finally { t.dom.window.close(); }
});

test("#111 shadow text cap, incomplete layout and long-line truncation produce exact loss ledger and PARTIAL attestation", async () => {
  // Pure ledger builder covers all three counters (including complete=false counter path).
  assert.deepEqual(shadowTextBudgetLedgerEntries(0, 0, 0), []);
  const pure = shadowTextBudgetLedgerEntries(0, 3, 0);
  assert.equal(pure.length, 1);
  assert.equal(pure[0].count, 3);
  assert.equal(pure[0].code, "PAGE_BUDGET_REACHED");
  assert.ok(pure[0].reason.includes("incomplete line layout"));

  // DOM 1: >2000 shadow text nodes -> exact omitted count (2010 - 2000 = 10) and PARTIAL.
  {
    const { dom, document } = makeDom(`<p>light dom paragraph text</p><div id="host1"></div>`, { width: 400, height: 800 });
    const host = document.getElementById("host1");
    const shadow = host.attachShadow({ mode: "open" });
    for (let i = 0; i < 2010; i++) {
      const sp = document.createElement("span");
      sp.style.fontSize = "16px";
      sp.style.color = "#111111";
      sp.textContent = "s";
      sp.getBoundingClientRect = () => rect(10, 10 + (i % 30), 20, 12);
      shadow.appendChild(sp);
    }
    const restoreCanvas = installCanvasMock(dom.window);
    try {
      const r = await captureStructuredDocument(document, {});
      const capLoss = r.contract.losses.find(l => l.code === "PAGE_BUDGET_REACHED" && l.reason.includes("open shadow DOM text nodes omitted after 2000"));
      assert.ok(capLoss, `shadow node cap loss must exist: ${JSON.stringify(r.contract.losses.map(l => l.reason))}`);
      assert.equal(capLoss.count, 10, `loss count equals actual omitted non-empty text nodes (10), got ${capLoss.count}`);
      assert.equal(r.contract.attestation.status, "PARTIAL");
      assert.ok(r.warnings.some(w => w.includes("open shadow")));
    } finally { restoreCanvas(); dom.window.close(); }
  }

  // DOM 2: single shadow text line > 2000 UTF-16 chars -> truncated to 2000 and exact loss + PARTIAL.
  {
    const { dom, document } = makeDom(`<p>host text</p><div id="host2"></div>`, { width: 400, height: 800 });
    const host = document.getElementById("host2");
    const shadow = host.attachShadow({ mode: "open" });
    const sp = document.createElement("span");
    sp.style.fontSize = "16px";
    sp.style.color = "#111111";
    sp.textContent = "a".repeat(2100);
    sp.getBoundingClientRect = () => rect(20, 20, 0.6, 12);
    shadow.appendChild(sp);
    installRangeMock(document, 8, sp.firstChild);
    const restoreCanvas = installCanvasMock(dom.window);
    try {
      const r = await captureStructuredDocument(document, {});
      const truncLoss = r.contract.losses.find(l => l.code === "PAGE_BUDGET_REACHED" && l.reason.includes("open shadow text lines exceeded 2000"));
      assert.ok(truncLoss, `shadow long-line loss must exist: ${JSON.stringify(r.contract.losses.map(l => l.reason))}`);
      assert.equal(truncLoss.count, 1);
      assert.equal(r.contract.attestation.status, "PARTIAL");
      const shadowTexts = allElements(r.contract).filter(e => e.type === "text" && e.text.length === 2000);
      assert.ok(shadowTexts.length >= 1, "emitted shadow text line truncated to exactly 2000 UTF-16 chars");
    } finally { restoreCanvas(); dom.window.close(); }
  }
});
