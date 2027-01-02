// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { JSDOM } from "jsdom";
import bridge from "./.build/bridge.cjs";
import extractor from "./.build/extractor.cjs";
import readiness from "./.build/readiness.cjs";
import visual from "./.build/visual.cjs";
import structured from "./.build/structured.cjs";
import po from "./.build/print-options.cjs";

const { rawRequest, jsonRequest } = bridge;
const { imageResource, imageSource, extractDocument } = extractor;
const { promoteLazyImages, preparePage } = readiness;
const { textNodeLines, visibleTextParent } = visual;
const {
  androidColor, cleanLinkDescription, toNativeUri, layoutStructuredElements,
  layoutStructuredLinks, collectStructuredLinks, planStructuredSlices, captureStructuredDocument,
} = structured;

const rect = (l, t, w, h) => ({ left: l, top: t, width: w, height: h, right: l + w, bottom: t + h, x: l, y: t });

function cleanupBridgeGlobals() {
  delete globalThis.GM_xmlhttpRequest;
  delete globalThis.GM;
}

test("BUG-11: timeout settles as TIMEOUT even when abort() fires onabort synchronously", async () => {
  cleanupBridgeGlobals();
  let abortCalls = 0;
  globalThis.GM_xmlhttpRequest = (opts) => ({
    abort() {
      abortCalls++;
      opts.onabort?.();
    },
  });
  try {
    await assert.rejects(rawRequest({ url: "http://127.0.0.1:47500/slow", timeout: 15 }), /TIMEOUT/);
    assert.equal(abortCalls, 1);
    // External cancellation still rejects as CANCELLED and aborts the handle.
    const controller = new AbortController();
    globalThis.GM_xmlhttpRequest = () => ({ abort() {} });
    const pending = rawRequest({ url: "http://127.0.0.1:47500/slow2", timeout: 5000, signal: controller.signal });
    controller.abort();
    await assert.rejects(pending, /CANCELLED/);
  } finally { cleanupBridgeGlobals(); }
});

test("ROB-01 / ROB-39: Promise-only modern GM.xmlHttpRequest and non-object JSON bodies are handled", async () => {
  cleanupBridgeGlobals();
  globalThis.GM = {
    xmlHttpRequest(opts) {
      return Promise.resolve({ status: 200, responseText: opts.url.endsWith("null") ? "null" : '{"ok":true,"contractVersions":[1,2,3]}', response: null });
    },
  };
  try {
    const ok = await bridge.jsonRequest(47500, "GET", "/ok");
    assert.equal(ok.body.ok, true);
    const nullBody = await bridge.jsonRequest(47500, "GET", "/null");
    assert.deepEqual(nullBody.body, {});
    // Also settle purely from Promise without callbacks firing and handle rejections.
    globalThis.GM.xmlHttpRequest = () => new Promise(() => {});
    await assert.rejects(rawRequest({ url: "http://127.0.0.1:1/x", timeout: 10 }), /TIMEOUT/);
    globalThis.GM.xmlHttpRequest = () => Promise.reject(new Error("connection refused"));
    await assert.rejects(rawRequest({ url: "http://127.0.0.1:1/y", timeout: 100 }), /NETWORK/);
  } finally { cleanupBridgeGlobals(); }
});

test("ROB-38 / BUG-16: image requests omit cookies and reject HTML bodies with image/png header", async () => {
  cleanupBridgeGlobals();
  const seen = [];
  globalThis.GM_xmlhttpRequest = (opts) => {
    seen.push(opts);
    const html = Buffer.from("<html>rate limit</html>", "utf8");
    opts.onload({
      status: 200,
      response: html.buffer.slice(html.byteOffset, html.byteOffset + html.byteLength),
      responseText: "<html>rate limit</html>",
      responseHeaders: "Content-Type: image/png; charset=utf-8",
    });
  };
  try {
    await assert.rejects(imageResource({ ref: "img://bad", url: "https://cdn.example.test/a.png", widthHint: 100 }), /UNSUPPORTED_IMAGE/);
    assert.equal(seen.length, 1, "unsupported image is not retried");
    assert.equal(seen[0].anonymous, true);
  } finally { cleanupBridgeGlobals(); }
});

test("BUG-59: srcset parser preserves commas in URLs and never mixes w/x descriptor units", () => {
  const dom = new JSDOM(`<img srcset="https://cdn.test/x?crop=10,20.png 1x, https://cdn.test/big.png 2x" src="https://cdn.test/fallback.png">`, { url: "https://example.test/" });
  const img = dom.window.document.querySelector("img");
  assert.equal(imageSource(img), "https://cdn.test/big.png");
  const mixed = new JSDOM(`<img srcset="https://cdn.test/small.png 2x, https://cdn.test/100w.png 100w">`, { url: "https://example.test/" });
  assert.equal(imageSource(mixed.window.document.querySelector("img")), "https://cdn.test/small.png");
  const dataSrcset = `srcset="data:image/png;base64,AAAA 1x, data:image/png;base64,BBBB 2x"`;
  const dataDom = new JSDOM(`<img ${dataSrcset}>`, { url: "https://example.test/" });
  assert.equal(imageSource(dataDom.window.document.querySelector("img")), "data:image/png;base64,BBBB");
});

test("ROB-43: readiness promotes images whose src is a 1x1 PNG placeholder", () => {
  const png1 = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNgYGBgAAAABQABeqhXUAAAAABJRU5ErkJggg==";
  const dom = new JSDOM(`<img src="${png1}" data-src="https://example.test/real.png">`, { url: "https://example.test/" });
  const img = dom.window.document.querySelector("img");
  Object.defineProperties(img, {
    complete: { configurable: true, get: () => true },
    naturalWidth: { configurable: true, get: () => 1 },
    naturalHeight: { configurable: true, get: () => 1 },
  });
  promoteLazyImages(dom.window.document);
  assert.equal(img.getAttribute("src"), "https://example.test/real.png");
});

test("ROB-41: waitForImages cleans up listeners and timer when budget expires", async () => {
  const dom = new JSDOM(`<img src="https://example.test/pending.png">`, { url: "https://example.test/", pretendToBeVisual: true });
  const view = dom.window;
  Object.defineProperty(view, "innerHeight", { configurable: true, get: () => 100 });
  Object.defineProperty(dom.window.document.documentElement, "scrollHeight", { configurable: true, get: () => 100 });
  const img = dom.window.document.querySelector("img");
  img.getBoundingClientRect = () => rect(0, 0, 50, 50);
  Object.defineProperty(img, "complete", { configurable: true, get: () => false });
  let added = 0, removed = 0;
  const add = img.addEventListener.bind(img), remove = img.removeEventListener.bind(img);
  img.addEventListener = (type, fn, opts) => { if (type === "load" || type === "error") added++; return add(type, fn, opts); };
  img.removeEventListener = (type, fn, opts) => { if (type === "load" || type === "error") removed++; return remove(type, fn, opts); };
  view.scrollTo = () => {};
  await preparePage(dom.window.document, { maxRounds: 0, budgetMs: 40, imageQuietMs: 20, mutationQuietMs: 1 });
  assert.equal(added > 0, true);
  assert.equal(removed, added, "every listener added by image wait was removed after timeout");
  dom.window.close();
});

test("ROB-42: scrolling uses temporary scroll-behavior:auto and restores inline style", async () => {
  const dom = new JSDOM(`<main><p>hello</p></main><style>html{scroll-behavior:smooth}</style>`, { url: "https://example.test/", pretendToBeVisual: true });
  const view = dom.window;
  dom.window.document.documentElement.style.scrollBehavior = "smooth";
  const seen = [];
  view.scrollTo = (x, y) => seen.push([x, y, dom.window.document.documentElement.style.scrollBehavior]);
  Object.defineProperty(view, "scrollY", { configurable: true, get: () => 0 });
  await preparePage(dom.window.document, { maxRounds: 1, stableRounds: 1, budgetMs: 30, stepDelayMs: 1, mutationQuietMs: 1, imageQuietMs: 0 });
  assert.ok(seen.length >= 2);
  assert.ok(seen.every(s => s[2] === "auto"));
  assert.equal(dom.window.document.documentElement.style.scrollBehavior, "smooth");
});

test("BUG-15 / BUG-58: article preserves bare text + heading order and collapses non-PRE whitespace", () => {
  const html = `<main><article><div id="c">Before ${"导语文字 ".repeat(12)}<h2>Title</h2>After ${"后文 ".repeat(12)}<p>第一段\n  <strong>重点</strong>\n  后续</p>尾注<p><strong>另一段足够长的正文内容用来确保文章容器被选中</strong></p></div></article></main>`;
  const dom = new JSDOM(html, { url: "https://example.test/story" });
  const result = extractDocument(dom.window.document);
  const blocks = result.contract.pages.flatMap(p => p.blocks);
  const flat = blocks.map(b => b.type === "heading" ? `H:${b.text}` : b.type === "paragraph" ? `P:${b.runs.map(r => r.text).join("")}` : b.type).join("|");
  const iBefore = flat.indexOf("Before");
  const iTitle = flat.indexOf("H:Title");
  const iAfter = flat.indexOf("After");
  const iTail = flat.indexOf("尾注");
  assert.ok(iBefore >= 0 && iBefore < iTitle && iTitle < iAfter && iAfter < iTail, flat);
  const prePara = blocks.find(b => b.type === "paragraph" && JSON.stringify(b.runs).includes("第一段"));
  assert.ok(prePara.runs.every(r => !r.text.includes("\n")));
  assert.ok(prePara.runs.some(r => r.bold && r.text === "重点"));
});

test("BUG-14: article chunks oversized tables, paragraphs and total blocks within native Limits", () => {
  let html = "<article><h1>Big</h1><table><tr><th>H1</th><th>H2</th></tr>";
  for (let i = 0; i < 2300; i++) html += `<tr><td>r${i}a</td><td>r${i}b</td></tr>`;
  html += "</table>";
  for (let i = 0; i < 2050; i++) html += `<p>paragraph-${i}</p>`;
  html += `<p>${"x".repeat(1_000_100)}</p></article>`;
  const dom = new JSDOM(html, { url: "https://example.test/big" });
  const result = extractDocument(dom.window.document);
  const allBlocks = result.contract.pages.flatMap(p => p.blocks);
  assert.ok(result.contract.pages.length >= 2, "article blocks split across multiple contract pages");
  assert.ok(result.contract.pages.length <= 500);
  assert.ok(allBlocks.length <= 20_000);
  assert.ok(result.contract.pages.every(p => p.blocks.length <= 2_000));
  const tables = allBlocks.filter(b => b.type === "table");
  assert.ok(tables.length >= 2);
  assert.ok(tables.every(t => t.rows.length >= 1 && t.rows.length <= 2_000 && t.rows[0].length === 2));
  assert.ok(tables.every(t => t.headerRow && t.rows[0][0] === "H1"), "header row repeated on chunks");
  const paras = allBlocks.filter(b => b.type === "paragraph");
  assert.ok(paras.every(p => p.runs.reduce((s, r) => s + r.text.length, 0) <= 1_000_000));
  assert.ok(result.warnings.length >= 0);
});

test("PERF-09: selectArticle completes quickly on deep nested divs", () => {
  let inner = "deep content ".repeat(20);
  for (let i = 0; i < 120; i++) inner = `<div class="layer${i}">${inner}</div>`;
  const dom = new JSDOM(`<body>${inner}</body>`, { url: "https://example.test/" });
  const start = performance.now();
  const selected = extractor.selectArticle(dom.window.document);
  assert.ok(performance.now() - start < 1500);
  assert.ok(selected);
  dom.window.close();
});

test("BUG-03 / PERF-05: layoutStructuredElements clips horizontal geometry, skips offscreen without quota and continues across pages", () => {
  const drawer = { type: "rect", x: -260, y: 10, width: 240, height: 100, fill: "#222222", radius: 0 };
  const onlyOffscreen = layoutStructuredElements([drawer], [{ top: 0, height: 100 }], 390);
  assert.equal(onlyOffscreen.pages[0].length, 0);
  assert.equal(onlyOffscreen.truncated, false, "invisible off-canvas element consumes neither budget nor truncation warning");

  // Fill page 0 to its 4000 cap; a cross-page image must still be placed on page 1.
  const fillers = Array.from({ length: 4000 }, (_, i) => ({
    type: "rect", x: 0, y: (i % 90), width: 20, height: 2, fill: "#eeeeee", radius: 0,
  }));
  const crossImage = { type: "image", ref: "img://cross", x: 10, y: 80, width: 100, height: 40, role: "image", fit: "fill", radius: 0 };
  const out = layoutStructuredElements([...fillers, crossImage], [{ top: 0, height: 100 }, { top: 100, height: 100 }], 390);
  assert.equal(out.pages[0].length, 4000);
  assert.ok(out.pages[1].some(el => el.ref === "img://cross"), "per-page cap continues to later slices");

  const partial = layoutStructuredElements([
    { type: "rect", x: -20, y: 10, width: 30, height: 20, fill: "#000000", radius: 0 },
    { type: "rect", x: 385, y: 10, width: 30, height: 20, fill: "#000000", radius: 0 },
  ], [{ top: 0, height: 100 }], 390);
  assert.deepEqual(partial.pages[0].map(e => [e.x, e.width]), [[0, 10], [385, 5]]);
});

test("BUG-20: structured text lines are capped at 2000 UTF-16 units without orphan surrogates", () => {
  const text = "a".repeat(1999) + "\u{1F600}" + "tail";
  const out = layoutStructuredElements([
    { type: "text", text, x: 0, y: 10, width: 100, height: 20, fontSize: 12, bold: false, italic: false, color: "#111111" },
  ], [{ top: 0, height: 100 }], 500);
  const placed = out.pages[0][0];
  assert.ok(placed.text.length <= 2000);
  assert.doesNotMatch(placed.text, /[\uD800-\uDFFF]$/);
  assert.equal(out.truncated, true);
});

test("BUG-04: URI actions percent-encode bare %, pipe and braces and reject userinfo", () => {
  assert.equal(toNativeUri(new URL("https://example.com/?a=100%")), "https://example.com/?a=100%25");
  assert.equal(toNativeUri(new URL("https://example.com/?q=1|2")), "https://example.com/?q=1%7C2");
  const braces = toNativeUri(new URL("https://example.com/?x={a}^b`c"));
  assert.ok(!/[{}^`]/.test(braces));
  assert.equal(toNativeUri(new URL("https://user:pass@example.com/")), null);

  const dom = new JSDOM(`<body>
    <a id="ok" href="https://example.com/?a=100%&amp;q=1|2">bad chars</a>
    <a id="user" href="https://u:p@example.com/">creds</a>
    <a id="fine" href="https://example.com/normal">fine</a>
  </body>`, { url: "https://example.test/page", pretendToBeVisual: true });
  for (const a of dom.window.document.querySelectorAll("a")) a.getBoundingClientRect = () => rect(10, 10, 100, 20);
  const links = collectStructuredLinks(dom.window.document, dom.window, 390, 200);
  const uris = links.links.filter(l => l.action.type === "uri").map(l => l.action.uri);
  assert.ok(uris.some(u => u.includes("a=100%25") && u.includes("q=1%7C2")));
  assert.ok(!uris.some(u => u.includes("u:p@")));
  for (const uri of uris) {
    assert.doesNotMatch(uri, /%(?![0-9A-Fa-f]{2})/);
    assert.ok(uri.length <= 8192);
  }
});

test("BUG-21: link descriptions strip NUL/C0 controls and respect UTF-16 <=500 without orphan surrogates", () => {
  const desc = cleanLinkDescription("ok\0bad\u0001" + "字".repeat(600));
  assert.ok(!desc.includes("\0") && !desc.includes("\u0001"));
  assert.ok(desc.length <= 500 && desc.startsWith("okbad"));
  const emojiDesc = cleanLinkDescription("a".repeat(499) + "😀😀");
  assert.equal(emojiDesc.length, 499, "surrogate pair would exceed 500 UTF-16 units and is not half-split");
  assert.doesNotMatch(emojiDesc, /[\uD800-\uDBFF]$/);

  const dom = new JSDOM(`<body><a href="https://example.test/">label</a></body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const a = dom.window.document.querySelector("a");
  a.setAttribute("aria-label", "ok\0bad");
  a.getBoundingClientRect = () => rect(10, 10, 80, 20);
  const links = collectStructuredLinks(dom.window.document, dom.window, 390, 200);
  assert.equal(links.links[0].description, "okbad");
});

test("BUG-19: link layout enforces per-page 1000 links / 500 destinations and keeps goto closure with O(K) dedup", () => {
  const slices = [{ top: 0, height: 1000 }];
  const links = Array.from({ length: 1050 }, (_, i) => ({
    fragments: [{ x: 10 + (i % 50), y: 10 + Math.floor(i / 50) * 20, width: 20, height: 10 }],
    action: { type: "uri", uri: `https://example.test/${i}` },
    description: "",
  }));
  const out = layoutStructuredLinks(links, [], slices, 390);
  assert.equal(out.links[0].length, 1000);
  assert.equal(out.truncated, true);

  const destinations = Array.from({ length: 510 }, (_, i) => ({ id: `d-${i}`, y: i }));
  const gotos = destinations.map(d => ({
    fragments: [{ x: 5, y: 5, width: 30, height: 10 }],
    action: { type: "goto", destination: d.id },
    description: d.id,
  }));
  // Put gotos on a different fragment/uri shape so all 500 destinations compete on page 0.
  const mixed = layoutStructuredLinks(gotos, destinations, [{ top: 0, height: 600 }], 390);
  assert.equal(mixed.destinations[0].length, 500);
  const kept = new Set(mixed.destinations.flat().map(d => d.id));
  for (const l of mixed.links.flat()) if (l.action.type === "goto") assert.ok(kept.has(l.action.destination));

  // Deduplicate 8000 identical links quickly (was O(K^2) JSON.stringify scans).
  const dup = Array.from({ length: 8000 }, () => links[0]);
  const t0 = performance.now();
  const deduped = layoutStructuredLinks(dup, [], slices, 390);
  assert.equal(deduped.links[0].length, 1);
  assert.ok(performance.now() - t0 < 1500, "dedup should be O(K)");
});

test("BUG-49: tight-line link fragments do not chain-merge into a giant hotspot", () => {
  const fragments = Array.from({ length: 6 }, (_, i) => ({ x: 10, y: i * 10, width: i % 2 ? 25 : 113, height: 20 }));
  const out = layoutStructuredLinks([{ fragments, action: { type: "uri", uri: "https://example.test/multi" }, description: "" }], [], [{ top: 0, height: 500 }], 390);
  assert.ok(out.links[0][0].fragments.length > 1, `expected separate line fragments, got ${JSON.stringify(out.links[0][0].fragments)}`);
});

test("BUG-50 / PERF-04: planStructuredSlices merges overlapping spans, caps slice heights, normalizes maxPages and cancels", () => {
  const absorbedTail = planStructuredSlices(306, 300, [], 10, []);
  // Elastic policy (user directive): small tail overflows merge into one elastic slice instead of half-empty splits;
  // native structuredTransform scales over-tall slices uniformly via min(widthScale, heightScale).
  assert.equal(absorbedTail.slices.length, 1, "306 tail absorbs into one elastic slice");
  assert.equal(absorbedTail.slices[0].height, 306);
  assert.ok(absorbedTail.slices.every(s => s.height <= 300 * structured.MAX_ELASTIC_SLICE_RATIO));
  const tail = planStructuredSlices(400, 300, [], 10, []);
  assert.ok(tail.slices.every(s => s.height <= 300 * structured.MAX_ELASTIC_SLICE_RATIO));
  assert.equal(tail.slices.reduce((sum, s) => sum + s.height, 0), 400);

  const nanCap = planStructuredSlices(1000, 300, [], NaN, []);
  assert.ok(nanCap.slices.length >= 3);
  assert.equal(planStructuredSlices(1000, 300, [], 0, []).slices.length, 1);

  // Overlapping adjacent em-boxes merge into disjoint intervals without blocking cuts.
  const spans = Array.from({ length: 40 }, (_, i) => ({ top: i * 18, bottom: i * 18 + 26 }));
  const overlapPlan = planStructuredSlices(4000, 300, [], 20, spans);
  assert.ok(overlapPlan.slices.length >= 3);
  assert.equal(overlapPlan.truncated, false);
  assert.ok(overlapPlan.slices.every(s => s.height <= 300 * structured.MAX_ELASTIC_SLICE_RATIO));

  assert.throws(() => planStructuredSlices(100000, 300, [], 200, [], { shouldCancel: () => true }), /CANCELLED/);

  // 30,000 protected spans benchmark completes fast using binary search over merged intervals.
  const bigSpans = Array.from({ length: 30000 }, (_, i) => ({ top: i * 100, bottom: i * 100 + 20 }));
  const bigBounds = Array.from({ length: 30000 }, (_, i) => i * 100 + 50);
  const t0 = performance.now();
  const big = planStructuredSlices(3_000_000, 1000, bigBounds, 200, bigSpans);
  assert.ok(performance.now() - t0 < 1000, `slice planner took too long: ${performance.now() - t0}ms`);
  assert.ok(big.slices.length > 0);
});

test("FEA-01: androidColor handles percentage precision and canvas fallback for modern CSS colors", () => {
  assert.equal(androidColor("rgb(50%, 0%, 0%)"), "#800000");
  assert.equal(androidColor("rgba(18, 52, 86, 0.5)"), "#80123456");
  const previousDoc = globalThis.document;
  const ctx = {
    fillStyle: "#000000",
    clearRect() {},
    fillRect() {},
    getImageData() { return { data: Uint8Array.from([200, 40, 10, 128]) }; },
  };
  globalThis.document = { createElement: () => ({ getContext: () => ctx, width: 0, height: 0 }) };
  try {
    assert.equal(androidColor("oklch(0.6 0.2 250)"), "#80C8280A");
  } finally {
    if (previousDoc) globalThis.document = previousDoc;
    else delete globalThis.document;
  }
});

test("BUG-02: textNodeLines splits overlapping em-box lines by character center Y with char rect caching", () => {
  const dom = new JSDOM("<p></p>", { pretendToBeVisual: true });
  const text = dom.window.document.querySelector("p").appendChild(dom.window.document.createTextNode("a".repeat(50)));
  const emH = 20;
  const centers = (i) => Math.floor(i / 10) * 16 + emH / 2;
  dom.window.document.createRange = () => {
    let s = 0, e = 50;
    return {
      selectNodeContents() { s = 0; e = 50; },
      setStart(_n, x) { s = x; },
      setEnd(_n, x) { e = x; },
      getBoundingClientRect() {
        if (s >= e) return rect(0, 0, 0, 0);
        const idx = s;
        const top = centers(idx) - emH / 2;
        return rect(idx % 10 * 8, top, 8, emH);
      },
      getClientRects() {
        const lineSet = new Set();
        for (let i = s; i < e; i++) lineSet.add(Math.floor(i / 10));
        return Array.from(lineSet).map(line => rect(0, line * 16, 80, emH));
      },
    };
  };
  const out = textNodeLines(dom.window.document, text, {});
  assert.equal(out.lines.length, 5, JSON.stringify(out.lines.map(l => l.text)));
  assert.equal(out.lines.map(l => l.text).join(""), "a".repeat(50));
  assert.ok(!("toJSON" in out.lines[0].rect));
});

test("FEA-04 / FEA-05: visibleTextParent clip-path boundaries and padding-box vertical clipping", () => {
  const dom = new JSDOM(`<body><div id="a">text</div></body>`, { pretendToBeVisual: true });
  const view = dom.window;
  const el = dom.window.document.getElementById("a");
  const realGet = view.getComputedStyle.bind(view);
  let overrides = {};
  view.getComputedStyle = (node, pseudo) => {
    const base = realGet(node, pseudo);
    return new Proxy(base, { get(target, key) {
      if (key in overrides) return overrides[key];
      const value = target[key];
      return typeof value === "function" ? value.bind(target) : value;
    } });
  };
  overrides = { clipPath: "inset(50% 0px 0px 0px)", clip: "auto", position: "relative" };
  assert.equal(visibleTextParent(el, view), true, "inset(50% 0 0 0) leaves bottom half visible");
  overrides = { clipPath: "inset(100%)", clip: "auto" };
  assert.equal(visibleTextParent(el, view), false);
  overrides = { clipPath: "circle(0px)", clip: "auto" };
  assert.equal(visibleTextParent(el, view), false);
  overrides = { clipPath: "none", clip: "rect(0px, auto, 20px, 0px)" };
  assert.equal(visibleTextParent(el, view), true, "right:auto does not mean collapsed rectangle");
  overrides = { clipPath: "none", clip: "rect(0px, 0px, 0px, 0px)" };
  assert.equal(visibleTextParent(el, view), false);

  // Vertical overflow clipping to padding box in textNodeLines.
  overrides = {};
  const box = dom.window.document.createElement("div");
  box.style.overflow = "hidden";
  dom.window.document.body.append(box);
  const t = box.appendChild(dom.window.document.createTextNode("clipped line text"));
  box.getBoundingClientRect = () => rect(100, 50, 200, 40); // border box
  Object.defineProperties(box, { clientLeft: { get: () => 20 }, clientTop: { get: () => 5 }, clientWidth: { get: () => 160 }, clientHeight: { get: () => 30 } });
  dom.window.document.createRange = () => ({
    selectNodeContents() {}, setStart() {}, setEnd() {},
    getClientRects() { return [rect(110, 45, 160, 50)]; },
  });
  overrides = { overflowX: "hidden", overflowY: "hidden", overflow: "hidden" };
  const lines = textNodeLines(dom.window.document, t, {});
  assert.equal(lines.lines.length, 1);
  const r = lines.lines[0].rect;
  assert.ok(r.left >= 120 - 0.01, `padding-box left expected >=120, got ${r.left}`);
  assert.ok(r.right <= 120 + 160 + 0.01);
  assert.ok(r.top >= 55 - 0.01 && r.bottom <= 55 + 30 + 0.01, `vertical padding box clip failed: ${JSON.stringify(r)}`);
});

test("ROB-40: non-string printMargins GM storage falls back to defaults", () => {
  for (const bad of [48, true, { a: 1 }, ["1,2,3,4"]]) {
    const options = po.printOptionsFromStorage((key, fallback) => key === "printMargins" ? bad : fallback);
    assert.deepEqual(options.margins, { top: 48, right: 48, bottom: 48, left: 48 });
  }
});

test("RED-08 / ROB-57: metadata and globals drop notification grant, redundant connect and keep required grants", async () => {
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const meta = await readFile(new URL("../src/meta.js", import.meta.url), "utf8");
  const globals = await readFile(new URL("../src/globals.d.ts", import.meta.url), "utf8");
  assert.equal(pkg.version, "0.4.0-rc.18");
  assert.ok(meta.includes(`@version      ${pkg.version}`));
  assert.ok(meta.includes("// @noframes"));
  assert.ok(!meta.includes("GM_notification") && !globals.includes("GM_notification"));
  assert.ok(!meta.includes("@connect      localhost"));
  assert.ok(meta.includes("// @connect      *"));
  assert.ok(meta.includes("// @grant        GM_xmlhttpRequest"));
});

test("BUG-14 / BUG-20 capture regression: long single-line text warns and truncates safely", async () => {
  const long = "z".repeat(2500);
  const dom = new JSDOM(`<body><p style="white-space:nowrap;font-size:16px">${long}</p></body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document } = dom.window;
  Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => 390 });
  Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => 390 });
  Object.defineProperty(document.body, "scrollHeight", { configurable: true, get: () => 200 });
  Object.defineProperty(document.defaultView, "innerWidth", { configurable: true, get: () => 390 });
  document.body.getBoundingClientRect = () => rect(0, 0, 390, 200);
  document.querySelector("p").getBoundingClientRect = () => rect(0, 20, 390, 30);
  document.createRange = () => ({
    selectNodeContents() {}, setStart() {}, setEnd() {},
    getClientRects() { return [rect(0, 20, 390, 20)]; },
  });
  const result = await captureStructuredDocument(document);
  const texts = result.contract.pages.flatMap(p => p.blocks).flatMap(b => b.elements).filter(e => e.type === "text");
  assert.equal(texts.length, 1);
  assert.equal(texts[0].text.length, 2000);
  assert.ok(result.warnings.some(w => w.includes("截断")));
});
