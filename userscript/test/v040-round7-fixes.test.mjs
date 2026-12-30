// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
// PR #7 第七轮审查修复 TS 回归集（#S-1、#139、#140、#141、#142、#143、#144、#145、#146、#147）。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { JSDOM } from "jsdom";
import structured from "./.build/structured.cjs";
import raster from "./.build/raster-capture.cjs";

const { captureStructuredDocument } = structured;
const { captureVisualCompleteDocument, appendShadowOrNodeText } = raster;

function rect(left, top, width, height) {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top };
}

function installRangeMock(document, charW = 8, bareNodeRects = new Map(), customWidth = null) {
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
        const w = customWidth !== null ? customWidth : Math.max(0.5, (to - from) * charW);
        const left = customWidth !== null ? base.left : base.left + (prevChars + from) * charW;
        return [rect(left, base.top, w, Math.max(1, base.height))];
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
      fillText(t, ...rest) { if (onFillText) onFillText(String(t), cv, ...rest); },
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

function simpleRasterProvider({ width = 400, vpH = 300, onCall, sySeq } = {}) {
  const calls = [];
  return {
    calls, surfaceKind: "chrome-cdp",
    async captureViewport(req) {
      const idx = calls.length;
      calls.push(req);
      if (onCall) await onCall(req, calls.length);
      const sy = sySeq ? sySeq[Math.min(idx, sySeq.length - 1)] : req.scrollY;
      return { dataUrl: `data:image/png;frame-${calls.length}`, width, height: vpH, scrollX: 0, scrollY: sy, viewportWidth: width, viewportHeight: vpH };
    },
  };
}

function allTextElements(contract) {
  return contract.pages.flatMap(p => p.blocks).flatMap(b => (b.elements || []).filter(e => e.type === "text"));
}

function allFormFields(contract) {
  return contract.pages.flatMap(p => p.blocks).flatMap(b => (b.formFields || []));
}

// ---------------------------------------------------------------------------

test("#S-1 source has no unreachable fi === undefined check (Sonar Reliability C fix)", () => {
  const src = fs.readFileSync(new URL("../src/raster-capture.ts", import.meta.url), "utf8");
  assert.ok(!src.includes("fi === undefined"), "raster-capture.ts must not contain fi === undefined");
  assert.ok(!src.includes("fi === void 0"), "raster-capture.ts must not contain fi === void 0");
});

test("#139 raster path emits ShadowRoot direct bare text via host context", async () => {
  const { dom, document, view } = makeDom(`<p>light body text</p><box-el id="bh" style="display:block;font-size:16px;color:#111111"></box-el>`, { width: 400, height: 600, vpHeight: 300 });
  const host = document.getElementById("bh");
  host.getBoundingClientRect = () => rect(30, 80 - view.scrollY, 300, 24);
  const sr = host.attachShadow({ mode: "open" });
  const bare = document.createTextNode("RASTER_BARE_SHADOW_DIRECT");
  sr.appendChild(bare);
  const bareRects = new Map([[bare, rect(30, 80 - view.scrollY, 220, 20)]]);

  // Direct appendShadowOrNodeText check.
  const directTexts = [];
  appendShadowOrNodeText(document, document.body, view, {}, directTexts, { n: 0 }, 0);
  void bareRects;

  // Full capture check with range mock resolving bare text node via host rect.
  document.createRange = () => {
    let node = null;
    const mk = () => {
      if (!node) return [];
      if (node.nodeType === 3) {
        const base = node.parentElement ? node.parentElement.getBoundingClientRect() : host.getBoundingClientRect();
        const len = (node.textContent || "").length;
        return [rect(base.left, base.top, Math.min(300, Math.max(10, len * 7)), Math.max(10, base.height))];
      }
      const r = node.getBoundingClientRect();
      return r.width > 0 ? [r] : [];
    };
    return {
      selectNodeContents(n) { node = n; }, setStart(n) { node = n; }, setEnd(n) { node = n; },
      getClientRects() { return mk(); }, getBoundingClientRect() { return mk()[0] || rect(0, 0, 0, 0); },
    };
  };

  const restoreCanvas = installCanvasMock(view);
  try {
    const res = await captureVisualCompleteDocument(document, {
      trustedRasterProvider: simpleRasterProvider({ width: 400, vpH: 300 }),
      contentWidth: 400, contentHeightPt: 300, sleepMs: async () => {},
      decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 300 }),
    });
    const texts = allTextElements(res.contract).map(t => t.text);
    assert.ok(texts.some(t => t.includes("RASTER_BARE_SHADOW_DIRECT")), `raster underlay text must contain bare shadow text, got ${JSON.stringify(texts.slice(0, 12))}`);
  } finally { restoreCanvas(); dom.window.close(); }
});

test("#140 underlay long-line 2000 truncation and 20,000 node budget produce exact counters/loss and PARTIAL", async () => {
  // Unit: 20,000 node budget exact omitted count via counter initialized near cap.
  {
    const { dom, document, view } = makeDom(`<div id="c">${Array.from({ length: 10 }, () => "<span>s</span>").join("")}</div>`);
    const counter = { n: 19_998, nodeBudgetOmitted: 0 };
    const texts = [];
    appendShadowOrNodeText(document, document.getElementById("c"), view, {}, texts, counter, 0);
    assert.equal(texts.length, 2, "only 2 nodes fit before 20,000 cap from n=19,998");
    assert.equal(counter.nodeBudgetOmitted, 8, "remaining 8 non-empty text nodes counted as omitted");
    dom.window.close();
  }

  // End-to-end: >2,000 char line -> UNSUPPORTED_TEXT ledger + PARTIAL attestation (not silent clean).
  {
    const { dom, document, view } = makeDom(`<p id="longp">${"a".repeat(2050)}</p>`, { width: 400, height: 600, vpHeight: 300 });
    document.getElementById("longp").getBoundingClientRect = () => rect(10, 20 - view.scrollY, 370, 20);
    installRangeMock(document, 8, new Map(), 370); // modest width inside page box so chars are not horizontally pre-clipped
    const restoreCanvas = installCanvasMock(view);
    try {
      const res = await captureVisualCompleteDocument(document, {
        trustedRasterProvider: simpleRasterProvider({ width: 400, vpH: 300 }),
        contentWidth: 400, contentHeightPt: 300, sleepMs: async () => {},
        decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 300 }),
      });
      const l = res.contract.losses.find(x => x.code === "UNSUPPORTED_TEXT" && x.reason.includes("truncated to 2,000 characters"));
      assert.ok(l, `UNSUPPORTED_TEXT char truncation loss required: ${JSON.stringify(res.contract.losses.map(x => x.code + ":" + x.reason))}`);
      assert.equal(l.count, 1, "exactly one line exceeded 2,000 chars");
      assert.ok(l.reason.includes("50 UTF-16"), `reason reports omitted code units: ${l.reason}`);
      assert.equal(res.contract.attestation.status, "PARTIAL");
      assert.ok(allTextElements(res.contract).some(t => t.text.length === 2_000), "emitted line truncated to 2,000 chars");
    } finally { restoreCanvas(); dom.window.close(); }
  }
});

test("#141 disabled controls are never color-masked; dropped per-page 200th+ fields statically restored in raster", async () => {
  const inputs = Array.from({ length: 201 }, (_, i) =>
    `<input id="f${i}" name="fld_${i}" type="text" value="CAPVAL_${i}" style="font-size:16px;color:#123456">`,
  ).join("");
  const { dom, document, view } = makeDom(`
    <input id="dis" type="text" value="DISABLED_VAL" disabled style="font-size:16px;color:#654321">
    ${inputs}
  `, { width: 400, height: 600, vpHeight: 300 });
  // All 201 text inputs inside slice 0 so per-page 200 cap drops index 200 ("CAPVAL_200").
  document.querySelectorAll("input").forEach((el, i) => {
    el.getBoundingClientRect = () => rect(10, 30 + (i === 0 ? 40 : 0) - view.scrollY, 120, 20);
  });
  // Give distinct y positions within slice 0 while keeping all inside [0, ~600).
  document.querySelectorAll("input").forEach((el, i) => {
    el.getBoundingClientRect = () => rect(10, 20 + (i % 40) * 5 - view.scrollY, 120, 18);
  });
  const dis = document.getElementById("dis");
  const f0 = document.getElementById("f0");
  const fillTexts = [];
  const disColorsDuring = [];
  const disInlineFillsDuring = [];
  const f0FillsDuring = [];
  const f0ColorsDuring = [];
  const restoreCanvas = installCanvasMock(view, { onFillText: (t) => fillTexts.push(t) });
  try {
    const res = await captureVisualCompleteDocument(document, {
      trustedRasterProvider: simpleRasterProvider({
        width: 400, vpH: 300,
        onCall: () => {
          disColorsDuring.push(view.getComputedStyle(dis).color);
          disInlineFillsDuring.push(dis.style.getPropertyValue("-webkit-text-fill-color"));
          f0FillsDuring.push(view.getComputedStyle(f0).getPropertyValue("-webkit-text-fill-color"));
          f0ColorsDuring.push(view.getComputedStyle(f0).color);
        },
      }),
      contentWidth: 400, contentHeightPt: 500, sleepMs: async () => {},
      decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 300 }),
    });
    assert.ok(disColorsDuring.length > 0 && disColorsDuring.every(c => c !== "transparent" && c !== "rgba(0, 0, 0, 0)"), `disabled input color untouched during capture: ${disColorsDuring}`);
    assert.ok(disInlineFillsDuring.every(f => f === ""), `disabled input text-fill inline untouched during capture: ${disInlineFillsDuring}`);
    assert.ok(f0FillsDuring.length > 0 && f0FillsDuring.every(c => c === "transparent" || c === "rgba(0, 0, 0, 0)"), `eligible text input glyph fill masked during capture: ${f0FillsDuring}`);
    assert.ok(f0ColorsDuring.every(c => c === "rgb(18, 52, 86)"), `#159: eligible text input color kept intact for currentColor while glyphs masked: ${f0ColorsDuring}`);

    const fields = allFormFields(res.contract);
    assert.ok(fields.length <= 200, `per-page form cap respected, got ${fields.length}`);
    assert.ok(!fields.some(f => f.value === "CAPVAL_200"), "201st field (CAPVAL_200) was dropped by 200 cap");
    assert.ok(fields.some(f => f.value === "CAPVAL_0"), "first field CAPVAL_0 emitted as AcroForm field");
    assert.ok(!fillTexts.includes("CAPVAL_0"), "emitted field's value NOT redundantly drawn back statically on its page");
    assert.ok(fillTexts.includes("CAPVAL_200"), `#141 fallback must draw dropped field CAPVAL_200 statically into raster: sample fillTexts=${JSON.stringify(fillTexts.slice(0, 10))}`);
    assert.notEqual(res.contract.attestation.status, "PASS", "capped fields keep non-PASS attestation (visual raster uses NOT_RUN scope)");
    assert.ok(res.contract.losses.some(l => l.code === "PAGE_BUDGET_REACHED"), "200-per-page cap loss ledgered");
  } finally { restoreCanvas(); dom.window.close(); }
});

test("#142 viewport-sequence forward jump leaving coverage hole throws TRUSTED_FRAME_STALLED", async () => {
  const { dom, document, view } = makeDom(`<p>body</p>`, { width: 400, height: 1200, vpHeight: 400 });
  const restoreCanvas = installCanvasMock(view);
  try {
    await assert.rejects(captureVisualCompleteDocument(document, {
      envelopeStrategy: "viewport-sequence",
      trustedRasterProvider: simpleRasterProvider({ width: 400, vpH: 400, sySeq: [0, 800, 800] }),
      contentWidth: 400, contentHeightPt: 400, sleepMs: async () => {},
      decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 400 }),
    }), /TRUSTED_FRAME_STALLED/);
    assert.equal(document.querySelector("[data-pdf-blitzkrieg-freeze]"), null);
    assert.equal(document.querySelector("[data-pdf-blitzkrieg-hide-ui]"), null);
  } finally { restoreCanvas(); dom.window.close(); }
});

test("#144 viewport-sequence fixed goto link binds real document target (not current page bottom)", async () => {
  const { dom, document, view } = makeDom(`
    <a id="fxNav" href="#sec1650" style="position:fixed;top:20px;left:10px;display:block;width:120px;height:24px;font-size:16px;color:#111111">Go Sec</a>
    <div id="sec1650" style="font-size:16px;color:#111111">Target Section Body</div>
    <p>body filler</p>
  `, { width: 400, height: 2000, vpHeight: 500 });
  const fx = document.getElementById("fxNav");
  const target = document.getElementById("sec1650");
  fx.getBoundingClientRect = () => rect(10, 20, 120, 24);
  fx.getClientRects = () => [rect(10, 20, 120, 24)];
  target.getBoundingClientRect = () => rect(10, 1650 - view.scrollY, 360, 30);
  const restoreCanvas = installCanvasMock(view);
  try {
    const res = await captureVisualCompleteDocument(document, {
      envelopeStrategy: "viewport-sequence", maxPages: 4,
      trustedRasterProvider: simpleRasterProvider({ width: 400, vpH: 500 }),
      contentWidth: 400, contentHeightPt: 500, sleepMs: async () => {},
      decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 500 }),
    });
    assert.equal(res.contract.pages.length, 4);
    // Gather all destinations on each page in document coordinates.
    let pageTop = 0;
    const docDests = [];
    for (let i = 0; i < res.contract.pages.length; i++) {
      const blk = res.contract.pages[i].blocks[0];
      for (const d of blk.destinations || []) docDests.push({ id: d.id, docY: pageTop + d.y, pageIdx: i, localY: d.y });
      pageTop += blk.sourceHeight;
    }
    const assertPerPageFixedGoto = (pages) => {
      for (let pageIdx = 0; pageIdx < pages.length; pageIdx++) {
        let pageFixedGoto = 0;
        for (const l of (pages[pageIdx].blocks[0].links || [])) {
          if (l.action && l.action.type === "goto") {
            const dest = docDests.find(d => d.id === l.action.destination);
            assert.ok(dest, `goto destination ${l.action.destination} must exist in retained pages`);
            if (l.fragments && l.fragments[0] && l.fragments[0].y === 20) {
              pageFixedGoto++;
              assert.ok(Math.abs(dest.docY - 1650) <= 2, `fixed goto must land at real target docY≈1650, got ${JSON.stringify(dest)}`);
              assert.notEqual(dest.pageIdx, 0, "target must NOT be substituted onto page 0 bottom");
            }
          }
        }
        // #162: each of the 4 pages must have exactly one fixed goto (total >= 3 could hide a missing page).
        assert.equal(pageFixedGoto, 1, `page ${pageIdx} must contain exactly one fixed goto at y=20, got ${pageFixedGoto}`);
      }
    };
    assertPerPageFixedGoto(res.contract.pages);
    // Counterexample: removing fixed goto on page 1 alone must make the assertion fail.
    const brokenPages = res.contract.pages.map((pg) => JSON.parse(JSON.stringify(pg)));
    brokenPages[1].blocks[0].links = (brokenPages[1].blocks[0].links || []).filter(
      l => !(l.action && l.action.type === "goto" && l.fragments && l.fragments[0] && l.fragments[0].y === 20),
    );
    assert.throws(() => assertPerPageFixedGoto(brokenPages), /page 1 must contain exactly one fixed goto/);
  } finally { restoreCanvas(); dom.window.close(); }
});

test("#143 internal target beyond hCap produces LINK_SKIPPED and no clamped substitute destination/goto", async () => {
  const { dom, document, view } = makeDom(`
    <a id="flowFar" href="#farSec" style="display:block;width:120px;height:24px;font-size:16px;color:#111111">Jump far</a>
    <div id="farSec" style="font-size:16px;color:#111111">Far section</div>
    <p>body text</p>
  `, { width: 400, height: 2000, vpHeight: 400 });
  const flow = document.getElementById("flowFar");
  flow.getBoundingClientRect = () => rect(10, 30 - view.scrollY, 120, 24);
  flow.getClientRects = () => [rect(10, 30 - view.scrollY, 120, 24)];
  document.getElementById("farSec").getBoundingClientRect = () => rect(10, 1500 - view.scrollY, 300, 30);
  const restoreCanvas = installCanvasMock(view);
  try {
    const res = await captureVisualCompleteDocument(document, {
      envelopeStrategy: "document", hCap: 400,
      trustedRasterProvider: simpleRasterProvider({ width: 400, vpH: 400 }),
      contentWidth: 400, contentHeightPt: 400, sleepMs: async () => {},
      decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 400 }),
    });
    const links = res.contract.pages.flatMap(p => p.blocks).flatMap(b => b.links || []);
    const dests = res.contract.pages.flatMap(p => p.blocks).flatMap(b => b.destinations || []);
    assert.equal(links.filter(l => l.action && l.action.type === "goto").length, 0, "goto to target beyond hCap must be omitted, not clamped to bottom");
    assert.equal(dests.length, 0, "no substitute destination at capture boundary may be created for out-of-range target");
    const ls = res.contract.losses.find(l => l.code === "LINK_SKIPPED");
    assert.ok(ls && ls.count >= 1 && ls.bbox && ls.reason.includes("outside final captured height"), `LINK_SKIPPED with bbox required: ${JSON.stringify(res.contract.losses)}`);
  } finally { restoreCanvas(); dom.window.close(); }
});

test("#145 merging fixed links enforces Android per-page 1,000 link cap and ledgers exact LINK_SKIPPED", async () => {
  const flowLinks = Array.from({ length: 998 }, (_, i) => `<a class="fl" href="https://flow.test/${i}" style="font-size:16px;color:#111111">F${i}</a>`).join("");
  const fixedLinks = Array.from({ length: 10 }, (_, j) => `<a class="xl" href="https://fixed.test/${j}" style="position:fixed;font-size:16px;color:#111111">X${j}</a>`).join("");
  const { dom, document, view } = makeDom(`${flowLinks}${fixedLinks}<p>txt</p>`, { width: 400, height: 200, vpHeight: 200 });
  document.querySelectorAll("a.fl").forEach((el) => {
    el.getBoundingClientRect = () => rect(10, 20 - view.scrollY, 50, 20);
    el.getClientRects = () => [rect(10, 20 - view.scrollY, 50, 20)];
  });
  document.querySelectorAll("a.xl").forEach((el, j) => {
    const top = 40 + j * 5;
    el.getBoundingClientRect = () => rect(100, top, 50, 20);
    el.getClientRects = () => [rect(100, top, 50, 20)];
  });
  const restoreCanvas = installCanvasMock(view);
  try {
    const res = await captureVisualCompleteDocument(document, {
      envelopeStrategy: "viewport-sequence", maxPages: 2,
      trustedRasterProvider: simpleRasterProvider({ width: 400, vpH: 200 }),
      contentWidth: 400, contentHeightPt: 200, sleepMs: async () => {},
      decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 200 }),
    });
    const page0Links = res.contract.pages[0].blocks[0].links || [];
    assert.equal(page0Links.length, 1000, `merged page links must be capped at exactly 1,000, got ${page0Links.length}`);
    const skippedTotal = res.contract.losses.filter(l => l.code === "LINK_SKIPPED").reduce((s, l) => s + l.count, 0);
    assert.equal(skippedTotal, 8, `998 flow + 10 fixed -> 8 fixed links skipped by 1,000 cap, got ${skippedTotal}`);
  } finally { restoreCanvas(); dom.window.close(); }
});

test("#146 form fields intersect vertical bounds with slice; empty intersection omitted and partial clipped", async () => {
  const html = `
    <input id="above" name="above_f" type="text" value="A" style="font-size:16px">
    <input id="partTop" name="part_top_f" type="text" value="B" style="font-size:16px">
  `;
  // Structured path.
  {
    const { dom, document, view } = makeDom(html, { width: 400, height: 600, vpHeight: 300 });
    document.getElementById("above").getBoundingClientRect = () => rect(20, -100 - view.scrollY, 100, 20);
    document.getElementById("partTop").getBoundingClientRect = () => rect(20, -10 - view.scrollY, 100, 30);
    const res = await captureStructuredDocument(document, {});
    const fields = allFormFields(res.contract);
    assert.ok(!fields.some(f => f.name === "above_f"), "above_f (docY=-100,h=20) must be omitted in structured formFields");
    const part = fields.find(f => f.name === "part_top_f");
    assert.ok(part, "partially visible top field retained");
    assert.ok(Math.abs(part.rect.y - 0) < 0.01 && Math.abs(part.rect.height - 20) < 0.01, `partial field rect clipped to [0,20), got ${JSON.stringify(part.rect)}`);
    assert.ok(res.contract.losses.some(l => l.code === "PAGE_BUDGET_REACHED" && l.count >= 1), "out-of-bounds form loss ledgered");
    dom.window.close();
  }
  // Raster path.
  {
    const { dom, document, view } = makeDom(html, { width: 400, height: 600, vpHeight: 300 });
    document.getElementById("above").getBoundingClientRect = () => rect(20, -100 - view.scrollY, 100, 20);
    document.getElementById("partTop").getBoundingClientRect = () => rect(20, -10 - view.scrollY, 100, 30);
    const restoreCanvas = installCanvasMock(view);
    try {
      const res = await captureVisualCompleteDocument(document, {
        trustedRasterProvider: simpleRasterProvider({ width: 400, vpH: 300 }),
        contentWidth: 400, contentHeightPt: 500, sleepMs: async () => {},
        decodeFrame: async () => ({ naturalWidth: 400, naturalHeight: 300 }),
      });
      const fields = allFormFields(res.contract);
      assert.ok(!fields.some(f => f.name === "above_f"), "above_f omitted in raster formFields");
      const part = fields.find(f => f.name === "part_top_f");
      assert.ok(part && Math.abs(part.rect.height - 20) < 0.01 && part.rect.y === 0, `raster partial rect correct: ${JSON.stringify(part && part.rect)}`);
    } finally { restoreCanvas(); dom.window.close(); }
  }
});

test("#147 structured path field value and static text mutually exclusive; dropped/disabled keep static text", async () => {
  const manyInputs = Array.from({ length: 201 }, (_, i) =>
    `<input id="c${i}" name="cf_${i}" type="text" value="CAPTXT_${i}" style="font-size:16px;color:#111111">`,
  ).join("");
  const { dom, document, view } = makeDom(`
    <input id="n1" name="normal_f" type="text" value="NORMAL_FIELD_VAL" style="font-size:16px;color:#111111">
    <input id="dis" name="disabled_f" type="text" value="DISABLED_STATIC_VAL" disabled style="font-size:16px;color:#111111">
    <input id="btn" name="btn_f" type="button" value="BUTTON_STATIC_VAL" style="font-size:16px;color:#111111">
    ${manyInputs}
  `, { width: 400, height: 700, vpHeight: 300 });
  document.querySelectorAll("input").forEach((el, i) => {
    el.getBoundingClientRect = () => rect(10, 20 + (i % 30) * 5 - view.scrollY, 120, 20);
  });
  try {
    const res = await captureStructuredDocument(document, {});
    const textVals = allTextElements(res.contract).map(t => t.text);
    const fields = allFormFields(res.contract);

    assert.ok(fields.some(f => f.value === "NORMAL_FIELD_VAL"), "normal field emitted in formFields");
    assert.ok(!textVals.some(t => t.includes("NORMAL_FIELD_VAL")), `emitted field value must NOT be duplicated in static text elements: ${textVals.filter(t => t.includes("NORMAL"))}`);

    assert.ok(!fields.some(f => f.value === "DISABLED_STATIC_VAL"), "disabled input not exported as field");
    assert.ok(textVals.some(t => t === "DISABLED_STATIC_VAL"), "disabled input static text retained in elements");
    assert.ok(textVals.some(t => t === "BUTTON_STATIC_VAL"), "button value static text retained (not an AcroForm text field)");

    // 201st (CAPTXT_200) dropped by per-page 200 cap -> static text retained; first 200 -> static text omitted.
    assert.ok(!fields.some(f => f.value === "CAPTXT_200"), "CAPTXT_200 dropped by per-page 200 cap");
    assert.ok(textVals.some(t => t === "CAPTXT_200"), "dropped field CAPTXT_200 static text MUST be preserved (fallback)");
    assert.ok(!textVals.some(t => t === "CAPTXT_0"), "emitted field CAPTXT_0 static text omitted");
  } finally { dom.window.close(); }
});
