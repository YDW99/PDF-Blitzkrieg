// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import structured from "./.build/structured.cjs";
import readiness from "./.build/readiness.cjs";

const { captureStructuredDocument, planStructuredSlices, preloadIconFonts, collectPseudoIconFamilies } = structured;
const { preparePage, countUnhydratedPlaceholders } = readiness;

globalThis.__PDF_BLITZKRIEG_NO_AUTOINSTALL = true;
const main = (await import("./.build/main.cjs")).default ?? await import("./.build/main.cjs");
const { Workflow } = main;

const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });
const pixel = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNgYGBgAAAABQABeqhXUAAAAABJRU5ErkJggg==";

function setViewport(dom, width, height) {
  const { window: view, document } = dom.window;
  Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => width });
  Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => width });
  Object.defineProperty(document.body, "scrollHeight", { configurable: true, get: () => height });
  Object.defineProperty(view, "innerWidth", { configurable: true, get: () => width });
  Object.defineProperty(view, "innerHeight", { configurable: true, get: () => height });
  document.body.getBoundingClientRect = () => rect(0, 0, width, height);
}

function allElements(result) {
  return result.contract.pages.flatMap(p => p.blocks.flatMap(b => b.elements || []));
}

function proxyStyle(base, values) {
  return new Proxy(base, {
    get(target, prop) {
      if (prop in values) return values[prop];
      const value = target[prop];
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

// jsdom throws on getComputedStyle(node, pseudo); mirror the v0.3.20 test harness.
function installComputedStyle(view, extra) {
  const original = view.getComputedStyle.bind(view);
  view.getComputedStyle = (node, pseudo) => {
    const base = original(node);
    if (!pseudo) {
      const plain = extra ? extra(node, null, base) : null;
      return plain || base;
    }
    const supplied = extra ? extra(node, pseudo, base) : null;
    if (supplied) return supplied;
    return new Proxy(base, { get(target, prop) { const value = target[prop]; return typeof value === "function" ? value.bind(target) : value; } });
  };
}

function installEmptyRange(document) {
  document.createRange = () => ({ selectNodeContents() {}, setStart() {}, setEnd() {}, getClientRects: () => [], getBoundingClientRect: () => rect(0, 0, 0, 0) });
}

function installCanvasSpy(view, ops, options = {}) {
  view.HTMLCanvasElement.prototype.getContext = function () {
    const ctx = {
      fillStyle: "", strokeStyle: "", lineWidth: 0, font: "", textAlign: "", textBaseline: "",
      scale() {}, clearRect() {},
      beginPath() { ctx._hasPath = true; },
      rect(x, y, w, h) { ctx._rect = [x, y, w, h]; },
      roundRect(x, y, w, h, r) { ctx._roundRect = [x, y, w, h, r]; },
      fill() { ops.push({ op: "fill", fill: ctx.fillStyle, rect: ctx._rect || null, round: ctx._roundRect || null }); },
      stroke() { ops.push({ op: "stroke", stroke: ctx.strokeStyle, width: ctx.lineWidth }); },
      fillText(text) { ops.push({ op: "text", fill: ctx.fillStyle, text, font: ctx.font, canvas: this }); },
      measureText(text) { return { width: text.length * 10 }; },
    };
    if (options.getImageData) ctx.getImageData = options.getImageData;
    return ctx;
  };
  view.HTMLCanvasElement.prototype.toDataURL = options.toDataURL || (() => pixel);
}

function pseudoIconHost(dom, { content, families = "MWF-FLUENT-ICONS", fontSize = "20px" } = {}) {
  const { document, window: view } = dom.window;
  const btn = document.getElementById("i1");
  btn.getBoundingClientRect = () => rect(64, 300, 40, 40);
  installEmptyRange(document);
  installComputedStyle(view, (node, pseudo, base) => {
    if (node === btn && !pseudo) {
      return proxyStyle(base, { display: "flex", justifyContent: "center", alignItems: "center", flexDirection: "row", opacity: "1" });
    }
    if (node === btn && pseudo === "::after") {
      return proxyStyle(base, {
        content: '"' + content + '"', fontFamily: families, fontSize,
        color: "rgb(255, 255, 255)", backgroundColor: "rgba(0, 0, 0, 0)", borderTopLeftRadius: "0px", borderRadius: "0px",
        display: "flex", visibility: "visible", width: "40px", height: "40px", position: "static", left: "auto", top: "auto",
        opacity: "1", borderTopWidth: "0px", borderRightWidth: "0px", borderBottomWidth: "0px", borderLeftWidth: "0px",
      });
    }
    return null;
  });
  return btn;
}

// ---------------------------------------------------------------------------------------------
// R1 — phantom-slice guard (v0.3.20 Outlook P3 was a 23px page holding only the backdrop)
// ---------------------------------------------------------------------------------------------
test("v0.3.21 R1: a 23px gap between protected spans is folded into the previous slice", () => {
  const ideal = 615.935871743487;
  // Mirrors the Outlook repro: P1 ends at 1046 (overview tabs), the next keep-span starts at 1069
  // and crosses the ideal cut at ~1662, so the fallback would cut at 1069 and emit a 23px page.
  const spans = [
    { top: 0, bottom: 578 }, { top: 580, bottom: 1046 }, { top: 1069, bottom: 1690 },
    { top: 1690, bottom: 2300 }, { top: 2300, bottom: 2900 }, { top: 2900, bottom: 3000 },
  ];
  const plan = planStructuredSlices(3000, ideal, [579, 1046, 1690, 2300, 2900], 200, spans);
  assert.ok(plan.slices.every(slice => slice.height >= 44), `no phantom slices: ${JSON.stringify(plan.slices)}`);
  // Elastic planner may use exact line-bottom 578 (or boundary 579) — never cut any protected span.
  assert.ok([578, 579].includes(plan.slices[0].height), JSON.stringify(plan.slices[0]));
  assert.equal(plan.slices[1].top, plan.slices[0].height);
  assert.ok(plan.slices[1].top + plan.slices[1].height <= 1070, `page 2 ends before next span gap: ${JSON.stringify(plan.slices[1])}`);
  assert.equal(plan.linesCut, 0, `protected spans not cut: ${JSON.stringify(plan.slices)}`);
  assert.equal(plan.truncated, false);
  let covered = 0;
  for (const slice of plan.slices) covered += slice.height;
  assert.ok(Math.abs(covered - 3000) < 0.01, "slices still cover the whole document exactly once");
});

test("v0.3.21 R1 (#36): tail exceeding idealHeight is rebalanced into bounded slices without silent bottom clipping", () => {
  const ideal = 616;
  const plan = planStructuredSlices(616 * 2 + 60, ideal, [], 200, []);
  // Elastic policy: [616, 676] tail is kept as two full pages (last page elastic 676 <= 1.45*ideal),
  // and native minOf transform scales it uniformly instead of clipping the bottom 60px.
  assert.deepEqual(plan.slices.map(s => s.height), [616, 676]);
  assert.ok(plan.slices.every(s => s.height <= ideal * structured.MAX_ELASTIC_SLICE_RATIO));
  assert.equal(plan.slices.reduce((sum, s) => sum + s.height, 0), 616 * 2 + 60);
});

// ---------------------------------------------------------------------------------------------
// R3 — hydration gate: framework placeholders such as `[popover:]`
// ---------------------------------------------------------------------------------------------
test("v0.3.21 R3: placeholder scan counts visible text and ignores hidden/script/own UI text", () => {
  const dom = new JSDOM(`<body><main>
    <p id="p1">[popover:] 内容</p>
    <p style="display:none">[hidden-thing:]</p>
    <p aria-hidden="true">[aria:]</p>
    <p hidden>[attr:]</p>
    <div id="pdf-blitzkrieg-generate">[own-ui:]</div>
    <script>const x = "[script:]";</script>
    <p>普通[文字] 与 [tabs:] 结束</p>
  </main></body>`, { url: "https://example.test/" });
  const state = countUnhydratedPlaceholders(dom.window.document);
  assert.equal(state.count, 2);
  assert.equal(state.sample, "[popover:]");
  dom.window.close();
});

test("v0.3.21 R3: preparePage waits for placeholders to hydrate before returning", async () => {
  const dom = new JSDOM(`<body><div id="app"><p id="ph">[popover:]</p></div></body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  Object.defineProperty(document.documentElement, "scrollHeight", { configurable: true, get: () => 300 });
  view.innerHeight = 300;
  view.scrollTo = () => {};
  setTimeout(() => { document.getElementById("ph").textContent = "客户端已渲染的正文"; }, 120);
  const started = Date.now();
  const result = await preparePage(document, {
    maxRounds: 0, budgetMs: 200, mutationQuietMs: 1, imageQuietMs: 0, hydrationBudgetMs: 2000,
  });
  const elapsed = Date.now() - started;
  assert.equal(result.pendingPlaceholders, 0);
  assert.equal(countUnhydratedPlaceholders(document).count, 0);
  assert.match(document.getElementById("app").textContent, /客户端已渲染的正文/);
  assert.ok(elapsed >= 100, `waited for hydration instead of returning immediately (${elapsed}ms)`);
  assert.ok(elapsed < 1800, `returned as soon as placeholders vanished (${elapsed}ms)`);
  dom.window.close();
});

test("v0.3.21 R3: preparePage stays bounded and reports placeholders that never hydrate", async () => {
  const dom = new JSDOM(`<body><p>[popover:]</p></body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  Object.defineProperty(document.documentElement, "scrollHeight", { configurable: true, get: () => 300 });
  view.innerHeight = 300;
  view.scrollTo = () => {};
  const started = Date.now();
  const result = await preparePage(document, {
    maxRounds: 2, budgetMs: 60, stepDelayMs: 1, mutationQuietMs: 1, imageQuietMs: 0, hydrationBudgetMs: 150,
  });
  const elapsed = Date.now() - started;
  assert.equal(result.pendingPlaceholders, 1);
  assert.equal(result.placeholderSample, "[popover:]");
  assert.ok(elapsed >= 140, `honoured the hydration budget (${elapsed}ms)`);
  assert.ok(elapsed < 1500, `hydration wait bounded (${elapsed}ms)`);
  dom.window.close();
});

test("v0.3.21 R3: hydrated pages do not pay the hydration budget", async () => {
  const dom = new JSDOM(`<body><p>已渲染正文</p></body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  Object.defineProperty(document.documentElement, "scrollHeight", { configurable: true, get: () => 300 });
  view.innerHeight = 300;
  view.scrollTo = () => {};
  const started = Date.now();
  const result = await preparePage(document, {
    maxRounds: 0, budgetMs: 200, mutationQuietMs: 1, imageQuietMs: 0, hydrationBudgetMs: 8000,
  });
  assert.equal(result.pendingPlaceholders, 0);
  assert.ok(Date.now() - started < 500, "no hydration wait when no placeholders are present");
  dom.window.close();
});

// ---------------------------------------------------------------------------------------------
// R2 — icon font wait / self-fetch / warnings
// ---------------------------------------------------------------------------------------------
test("v0.3.21 R2: collectPseudoIconFamilies only reports families used by private-use pseudo glyphs", () => {
  const dom = new JSDOM(`<body><button id="i1"></button><span id="plain"></span></body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  const btn = document.getElementById("i1");
  const plain = document.getElementById("plain");
  installComputedStyle(view, (node, pseudo, base) => {
    if (node === btn && pseudo === "::after") return proxyStyle(base, { content: '"' + String.fromCodePoint(0xe70f) + '"', fontFamily: '"MWF-FLUENT-ICONS", sans-serif' });
    if (node === plain && pseudo === "::before") return proxyStyle(base, { content: '"A"', fontFamily: "Inter" });
    return null;
  });
  assert.deepEqual(collectPseudoIconFamilies(document), ["MWF-FLUENT-ICONS"]);
  dom.window.close();
});

test("v0.3.21 R2: preloadIconFonts self-fetches a face whose own load failed and installs it", async () => {
  const dom = new JSDOM(`<head><style>@font-face{font-family:"IconFont";src:url("resources/fonts/icon.woff2") format("woff2");font-weight:700}</style></head><body></body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  const added = [];
  const face = { family: '"IconFont"', status: "unloaded", load: async () => { face.status = "error"; throw new Error("blocked"); } };
  document.fonts = { forEach: (cb) => cb(face), add: (f) => added.push(f) };
  view.FontFace = class FakeFontFace {
    constructor(family, source, desc) { this.family = family; this.source = source; this.desc = desc; this.status = "loading"; }
    load() { this.status = "loaded"; return Promise.resolve(this); }
  };
  const urls = [];
  const result = await preloadIconFonts(document, {
    families: ["IconFont"], budgetMs: 1500,
    fetchFont: async (url) => { urls.push(url); return new ArrayBuffer(16); },
  });
  assert.deepEqual(result.failedFamilies, []);
  assert.deepEqual(result.readyFamilies, ["IconFont"]);
  assert.equal(result.fetched, 1);
  assert.deepEqual(result.fetchedFamilies, ["IconFont"]);
  assert.deepEqual(urls, ["https://example.test/resources/fonts/icon.woff2"], "relative src resolves against the stylesheet/document base");
  assert.equal(added.length, 1);
  assert.equal(added[0].family, "IconFont");
  assert.equal(added[0].desc.weight, "700");
  dom.window.close();
});

test("v0.3.21 R2: preloadIconFonts reports failed families without throwing", async () => {
  const dom = new JSDOM(`<head><style>@font-face{font-family:"IconFont";src:url("https://cdn.example.test/icon.woff2")}</style></head><body></body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  const face = { family: '"IconFont"', status: "error", load: async () => { throw new Error("blocked"); } };
  document.fonts = { forEach: (cb) => cb(face), add: () => { throw new Error("must not install"); } };
  view.FontFace = class FakeFontFace { load() { throw new Error("bad font"); } };
  const result = await preloadIconFonts(document, {
    families: ["IconFont"], budgetMs: 1000,
    fetchFont: async () => { throw new Error("network down"); },
  });
  assert.equal(result.fetched, 0);
  assert.deepEqual(result.failedFamilies, ["IconFont"]);
  assert.deepEqual(result.readyFamilies, []);
  dom.window.close();
});

test("v0.3.21 R2: preloadIconFonts skips locally installed families with no faces or rules", async () => {
  const dom = new JSDOM(`<body></body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document } = dom.window;
  document.fonts = { forEach: () => {}, add: () => { throw new Error("must not install"); } };
  let fetched = 0;
  const result = await preloadIconFonts(document, {
    families: ["Segoe MDL2 Assets"], budgetMs: 500,
    fetchFont: async () => { fetched++; return new ArrayBuffer(8); },
  });
  assert.equal(fetched, 0);
  assert.deepEqual(result.readyFamilies, ["Segoe MDL2 Assets"]);
  assert.deepEqual(result.failedFamilies, []);
  dom.window.close();
});

test("v0.3.21 R2: capture keeps attempting the glyph and warns when fonts.check is false", async () => {
  const dom = new JSDOM(`<html><body style="margin:0;font-size:16px"><button id="i1"></button></body></html>`, { url: "https://example.test/outlook/", pretendToBeVisual: true });
  setViewport(dom, 680, 768);
  const { document, window: view } = dom.window;
  pseudoIconHost(dom, { content: String.fromCodePoint(0xe710) });
  document.fonts = { check: () => false };
  const ops = [];
  installCanvasSpy(view, ops); // no getImageData → glyph cannot be verified, legacy draw path continues
  const result = await captureStructuredDocument(document, {});
  const icon = allElements(result).find(e => e.type === "image" && String(e.ref).startsWith("img://pseudo-icon-"));
  assert.ok(icon, `pseudo icon still attempted: ${JSON.stringify(result.warnings)}`);
  assert.ok(ops.some(op => op.op === "text" && op.text === String.fromCodePoint(0xe710)), `glyph fillText attempted: ${JSON.stringify(ops)}`);
  assert.ok(result.warnings.some(w => w.includes("图标字体未就绪") && w.includes("MWF-FLUENT-ICONS")), JSON.stringify(result.warnings));
  dom.window.close();
});

test("v0.3.21 R2: a missing icon font that paints nothing is skipped and reported", async () => {
  const dom = new JSDOM(`<html><body style="margin:0;font-size:16px"><div id="blk" style="width:200px;height:40px;background:#eeeeee"></div><button id="i1"></button></body></html>`, { url: "https://example.test/outlook/", pretendToBeVisual: true });
  setViewport(dom, 680, 768);
  const { document, window: view } = dom.window;
  document.getElementById("blk").getBoundingClientRect = () => rect(0, 0, 200, 40);
  pseudoIconHost(dom, { content: String.fromCodePoint(0xe710) });
  document.fonts = { check: () => false };
  const ops = [];
  installCanvasSpy(view, ops, { getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h) * 4) }) });
  const result = await captureStructuredDocument(document, {});
  const icon = allElements(result).find(e => e.type === "image" && String(e.ref).startsWith("img://pseudo-icon-"));
  assert.equal(icon, undefined, "empty glyph image is not emitted");
  assert.ok(result.warnings.some(w => w.includes("无法栅格化")), JSON.stringify(result.warnings));
  assert.ok(result.warnings.some(w => w.includes("图标字体未就绪")), JSON.stringify(result.warnings));
  dom.window.close();
});

test("v0.3.21 R2: capture warns with the family name when icon fonts cannot be loaded at all", async () => {
  const dom = new JSDOM(`<html><head><style>@font-face{font-family:"IconFont";src:url("https://cdn.example.test/icon.woff2")}</style></head>
    <body style="margin:0;font-size:16px"><button id="i1"></button></body></html>`, { url: "https://example.test/outlook/", pretendToBeVisual: true });
  setViewport(dom, 680, 768);
  const { document, window: view } = dom.window;
  pseudoIconHost(dom, { content: String.fromCodePoint(0xe710), families: "IconFont" });
  const face = { family: '"IconFont"', status: "error", load: async () => { throw new Error("blocked"); } };
  document.fonts = { check: () => true, forEach: (cb) => cb(face), add: () => {} };
  const ops = [];
  installCanvasSpy(view, ops);
  const result = await captureStructuredDocument(document, {
    fetchFont: async () => { throw new Error("network down"); },
  });
  assert.ok(result.warnings.some(w => w.includes("图标字体未能加载") && w.includes("IconFont")), JSON.stringify(result.warnings));
  assert.ok(allElements(result).some(e => e.type === "image" && String(e.ref).startsWith("img://pseudo-icon-")), "glyph still drawn with the usable font");
  dom.window.close();
});

test("v0.3.21 R3: Workflow turns pending placeholders into a user-visible warning", async () => {
  const dom = new JSDOM("<!doctype html><body><button id='b'>生成 PDF</button></body>", { url: "https://example.test/" });
  const button = dom.window.document.getElementById("b");
  const prevDoc = globalThis.document, prevWin = globalThis.window;
  globalThis.document = dom.window.document;
  globalThis.window = dom.window;
  const savedStorage = {};
  globalThis.GM_getValue = (key, fallback) => key in savedStorage ? savedStorage[key] : fallback;
  globalThis.GM_setValue = (key, value) => { savedStorage[key] = value; };
  savedStorage.layoutMode = "structured";
  try {
    const wf = new Workflow(button, {
      preparePage: async () => ({ mutations: 0, scrollRounds: 0, truncated: false, pendingPlaceholders: 1, placeholderSample: "[popover:]" }),
      captureStructuredDocument: async () => ({
        contract: {
          contract: "pdf-blitzkrieg/page-content",
          version: 3,
          meta: { title: "T", sourceUrl: "https://example.test/", createdAt: "2026-01-01T00:00:00.000Z", layout: "structured" },
          pages: [{ blocks: [{ type: "layout", sourceWidth: 412, sourceHeight: 100, elements: [] }] }],
          resources: {},
        },
        images: [],
        warnings: [],
      }),
      transport: { jsonRequest: async () => ({ status: 200, body: {} }) },
    });
    const out = await wf.loadContract();
    assert.ok(out.warnings.some(w => w === "检测到 1 处未水合占位符（示例：[popover:]），站点脚本可能未加载完成，建议刷新网页后重新生成"), JSON.stringify(out.warnings));
    assert.equal(out.contract.meta.scriptVersion, "0.4.0-rc.16");
  } finally {
    delete globalThis.GM_getValue;
    delete globalThis.GM_setValue;
    if (prevDoc) globalThis.document = prevDoc; else delete globalThis.document;
    if (prevWin) globalThis.window = prevWin; else delete globalThis.window;
    dom.window.close();
  }
});