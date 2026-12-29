# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 YDW99
"""Page-side JS runner bodies executed via CDP Runtime.evaluate (awaitPromise=true)."""

MATERIALIZE_JS = r"""
async function materializeImages(ex, api) {
  ex.contract.resources = ex.contract.resources || {};
  ex.contract.losses = ex.contract.losses || [];
  const failedRefs = new Set();
  for (const img of (ex.images || [])) {
    try {
      let res = await api.imageResource(img, { allowBrowserFormats: true });
      if (ex.contract.version === 4) res = await api.normalizeImageResource(document, res, {});
      if (!["image/png", "image/jpeg", "image/webp"].includes(res.mime)) throw new Error("BAD_MIME");
      ex.contract.resources[img.ref] = { mime: res.mime, data: res.data };
    } catch (error) {
      failedRefs.add(img.ref);
      ex.contract.losses.push({
        code: "IMAGE_RESOURCE_SKIPPED", count: 1, bbox: null, mechanism: "M4", severity: "warn",
        reason: "Image resource failed to load/normalize during harness materialization; omitted instead of blank box",
      });
    }
  }
  if (failedRefs.size) {
    for (const page of ex.contract.pages) {
      page.blocks = page.blocks.map(b => {
        if (b.type === "layout" && Array.isArray(b.elements)) {
          return { ...b, elements: b.elements.filter(el => !(el.ref && failedRefs.has(el.ref))) };
        }
        return b;
      }).filter(b => !(b.ref && failedRefs.has(b.ref)));
    }
    if (ex.contract.attestation) ex.contract.attestation.status = "PARTIAL";
  }
  return ex;
}
"""

CAPTURE_SEMANTIC_BODY = r"""
const api = window.__bk;
""" + MATERIALIZE_JS + r"""
try {
  if (arg.envelopeStrategy !== "viewport-sequence" && typeof api.preparePage === "function") {
    await api.preparePage(document, {
      shouldCancel: () => false, maxRounds: 60, budgetMs: 4000,
      stepDelayMs: 20, mutationQuietMs: 25, stableRounds: 2, hydrationBudgetMs: 300,
    });
  }
  const assess = api.detectCaptureRisks(document);
  const riskRecord = api.buildModeRiskRecord(assess, "semantic", true, "benchmark-explicit", true);
  const ex = await api.captureStructuredDocument(document, {
    contentRatio: 746 / 499,
    contentWidth: 499,
    hCap: arg.hCap || 20000,
    maxPages: arg.maxPages || 200,
    interactionState: arg.interactionState || "visible",
    envelopeStrategy: arg.envelopeStrategy || "document",
    riskRecord,
  });
  await materializeImages(ex, api);
  return {
    ok: true,
    contract: ex.contract,
    warnings: ex.warnings,
    riskAssessment: {
      features: assess.features, risky: assess.risky, reasons: assess.reasons,
      wideGamutDetected: assess.wideGamutDetected, promptText: assess.promptText,
      limitationsPresented: true, choiceSimulatedByBenchmark: true,
    },
    docScrollHeight: Math.max(document.documentElement.scrollHeight, document.body.scrollHeight),
  };
} catch (e) {
  return { ok: false, error: String(e && e.message ? e.message : e) };
}
"""

CAPTURE_VISUAL_BODY = r"""
const api = window.__bk;
try {
  const shotBase = arg.shotBase;
  const provider = {
    surfaceKind: "chrome-cdp",
    async captureViewport(req) {
      const r = await fetch(shotBase + "/__cdp_shot__?nocache=" + Math.random());
      if (!r.ok) throw new Error("TRUSTED_FRAME_HTTP_" + r.status);
      const j = await r.json();
      return j;
    },
  };
  const cssWidth = Math.max(64, Math.min(8192, Math.floor(document.documentElement.clientWidth || window.innerWidth || 375)));
  const assess = api.detectCaptureRisks(document);
  const riskRecord = api.buildModeRiskRecord(assess, "visual-complete", true, "benchmark-explicit", false);
  const ex = await api.captureVisualCompleteDocument(document, {
    trustedRasterProvider: provider,
    contentWidth: cssWidth,
    contentRatio: 746 / 499,
    contentHeightPt: arg.contentHeightPt || (cssWidth * (746 / 499)),
    maxPageHeightPt: arg.maxPageHeightPt || 13999.5,
    hCap: arg.hCap || 20000,
    maxPages: arg.maxPages || 200,
    imageFormat: arg.imageFormat || "png",
    jpegQuality: 0.85,
    envelopeStrategy: arg.envelopeStrategy || "document",
    interactionState: arg.interactionState || "visible",
    sleepMs: (ms) => new Promise(resolve => setTimeout(resolve, Math.max(1, Math.min(60, ms || 0)))),
    riskRecord,
  });
  return {
    ok: true,
    contract: ex.contract,
    warnings: ex.warnings,
    riskAssessment: {
      features: assess.features, risky: assess.risky, wideGamutDetected: assess.wideGamutDetected,
      promptText: assess.promptText, choiceSimulatedByBenchmark: true,
    },
    docScrollHeight: Math.max(document.documentElement.scrollHeight, document.body.scrollHeight),
  };
} catch (e) {
  return { ok: false, error: String(e && e.message ? e.message : e) };
}
"""

NO_PROVIDER_REFUSAL_BODY = r"""
try {
  delete globalThis.__PDF_BLITZKRIEG_TRUSTED_RASTER__;
  await window.__bk.captureVisualCompleteDocument(document, { sleepMs: async () => {} });
  return { refused: false, error: "UNEXPECTED_SUCCESS_WITHOUT_TRUSTED_SURFACE" };
} catch (e) {
  return { refused: true, code: String(e && e.message ? e.message : e) };
}
"""

DOM_AUDIT_BODY = r"""
const view = window;
const isVisibleTextParent = (el) => {
  if (!el) return false;
  if (el.closest("script,style,noscript,svg,canvas,iframe,object,embed")) return false;
  if (el.closest('[aria-hidden="true"]')) return false;
  let node = el;
  for (let d = 0; node && d < 12; d++, node = node.parentElement || node.getRootNode()?.host) {
    const cs = view.getComputedStyle(node);
    if (cs.display === "none" || cs.visibility === "hidden" || Number.parseFloat(cs.opacity || "1") < 0.05) return false;
  }
  return true;
};
const linesOfNode = (tn) => {
  const r = document.createRange();
  r.selectNodeContents(tn);
  const rects = Array.from(r.getClientRects()).filter(x => x.width > 0.5 && x.height > 0.5);
  if (!rects.length) return [];
  return rects;
};
const collectTextInRoot = (root, out) => {
  const w = document.createTreeWalker(root, 4);
  let n = w.nextNode();
  while (n) {
    const txt = (n.textContent || "").trim();
    const p = n.parentElement;
    if (txt && isVisibleTextParent(p) && linesOfNode(n).length) {
      out.push(txt.replace(/\s+/g, " ").trim());
    }
    if (p && p.shadowRoot) { /* handled via host loop below */ }
    n = w.nextNode();
  }
};
const domTexts = [];
collectTextInRoot(document.body, domTexts);
for (const host of Array.from(document.querySelectorAll("*"))) {
  const sr = host.shadowRoot;
  if (sr) collectTextInRoot(sr, domTexts);
}

const contractPages = (arg && arg.contract && arg.contract.pages) || [];
const cTexts = [];
const cLinks = [];
for (const pg of contractPages) {
  for (const b of (pg.blocks || [])) {
    for (const e of (b.elements || [])) {
      if (e.type === "text" && e.text) cTexts.push(e.text);
    }
    for (const l of (b.links || [])) cLinks.push(l);
  }
}
const compact = (s) => String(s || "").replace(/\s+/g, "");
const cConcat = compact(cTexts.join(""));
let hit = 0;
const missedDomTexts = [];
for (const t of domTexts) {
  const nt = compact(t);
  if (!nt) continue;
  if (cConcat.includes(nt)) hit++;
  else if (missedDomTexts.length < 20) missedDomTexts.push(t.slice(0, 80));
}
const nodeRecall = domTexts.length ? hit / domTexts.length : 1.0;

// Link audit on DOM side: visible anchors and whether safe
const anchors = Array.from(document.querySelectorAll("a[href]"));
let safeVisible = 0, unsafeVisible = 0;
for (const a of anchors) {
  const r = a.getBoundingClientRect();
  const cs = view.getComputedStyle(a);
  const vis = r.width > 0 && r.height > 0 && cs.display !== "none" && cs.visibility !== "hidden";
  if (!vis) continue;
  try {
    const u = new URL(a.getAttribute("href"), document.baseURI);
    const okScheme = (u.protocol === "http:" || u.protocol === "https:") && !u.username && !u.password && u.href.length <= 8192;
    if (okScheme) safeVisible++; else unsafeVisible++;
  } catch { unsafeVisible++; }
}

// Canvas color expectations for probe-color
const canvas = document.createElement("canvas");
canvas.width = 1; canvas.height = 1;
const ctx = canvas.getContext("2d");
const toHex = (cssColor) => {
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = "#000000";
  ctx.fillStyle = cssColor;
  ctx.fillRect(0, 0, 1, 1);
  const d = ctx.getImageData(0, 0, 1, 1).data;
  const h2 = (n) => n.toString(16).toUpperCase().padStart(2, "0");
  return d[3] < 255 ? `#${h2(d[3])}${h2(d[0])}${h2(d[1])}${h2(d[2])}` : `#${h2(d[0])}${h2(d[1])}${h2(d[2])}`;
};
const probeColors = {};
for (const id of ["c1", "c2", "c3", "c4", "c6"]) {
  const el = document.getElementById(id);
  if (el) probeColors[id] = { computed: view.getComputedStyle(el).color, canvasExpectedHex: toHex(view.getComputedStyle(el).color) };
}

return {
  domVisibleTextNodeCount: domTexts.length,
  contractTextElementCount: cTexts.length,
  domTextNodeExactRecallInContract: nodeRecall,
  missedDomTextExamples: missedDomTexts,
  domSafeVisibleLinks: safeVisible,
  domUnsafeVisibleLinks: unsafeVisible,
  contractLinksCount: cLinks.length,
  probeCanvasColors: probeColors,
};
"""
