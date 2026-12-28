// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import structured from "./.build/structured.cjs";

const { captureStructuredDocument, collectCardKeepSpans, layoutStructuredElements, planStructuredSlices } = structured;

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

// jsdom throws "Not implemented" when getComputedStyle receives a pseudo argument.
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

function installCanvasSpy(view, ops, toDataUrl = () => pixel) {
  view.HTMLCanvasElement.prototype.getContext = function () {
    const ctx = {
      fillStyle: "", strokeStyle: "", lineWidth: 0, font: "", textAlign: "", textBaseline: "",
      scale() {}, clearRect() {},
      beginPath() { ctx._hasPath = true; },
      rect(x, y, w, h) { ctx._rect = [x, y, w, h]; },
      roundRect(x, y, w, h, r) { ctx._roundRect = [x, y, w, h, r]; },
      fill() { ops.push({ op: "fill", fill: ctx.fillStyle, rect: ctx._rect || null, round: ctx._roundRect || null }); },
      stroke() { ops.push({ op: "stroke", stroke: ctx.strokeStyle, width: ctx.lineWidth }); },
      fillText(text) { ops.push({ op: "text", fill: ctx.fillStyle, text, font: ctx.font }); },
      measureText(text) { return { width: text.length * 10 }; },
    };
    return ctx;
  };
  view.HTMLCanvasElement.prototype.toDataURL = toDataUrl;
}

// ---------------------------------------------------------------------------------------------
// R1a — ::before/::after boxes paint their own rounded background (FAQ +/- toggles)
// ---------------------------------------------------------------------------------------------
test("v0.3.20 R1a: icon-font pseudo box paints its rounded background before the glyph", async () => {
  const dom = new JSDOM(`<html><body style="margin:0;font-size:16px">
    <button id="q1" style="display:flex;justify-content:center;align-items:center;width:40px;height:40px;padding:0;border:0;background:none"></button>
  </body></html>`, { url: "https://example.test/outlook/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  setViewport(dom, 680, 768);
  const btn = document.getElementById("q1");
  btn.getBoundingClientRect = () => rect(64, 300, 40, 40);
  installEmptyRange(document);
  document.fonts = { check: () => true };
  const ops = [];
  installCanvasSpy(view, ops);
  installComputedStyle(view, (node, pseudo, base) => {
    if (node === btn && !pseudo) {
      return proxyStyle(base, { display: "flex", justifyContent: "center", alignItems: "center", flexDirection: "row", opacity: "1" });
    }
    if (node === btn && pseudo === "::after") {
      return proxyStyle(base, {
        content: '"' + String.fromCodePoint(0xe710) + '"', fontFamily: "MWF-FLUENT-ICONS", fontSize: "20px",
        color: "rgb(255, 255, 255)", backgroundColor: "rgb(9, 31, 44)", borderTopLeftRadius: "8px", borderRadius: "8px",
        display: "flex", visibility: "visible", width: "40px", height: "40px", position: "static", left: "auto", top: "auto",
        opacity: "1", borderTopWidth: "0px", borderRightWidth: "0px", borderBottomWidth: "0px", borderLeftWidth: "0px",
      });
    }
    return null;
  });
  const result = await captureStructuredDocument(document, {});
  const elements = allElements(result);
  const icon = elements.find(e => e.type === "image" && String(e.ref).startsWith("img://pseudo-icon-"));
  assert.ok(icon, `pseudo icon rasterized: ${JSON.stringify(result.warnings)}`);
  assert.equal(icon.x, 64);
  assert.equal(icon.y, 300);
  assert.equal(icon.width, 40);
  assert.equal(icon.height, 40);
  assert.equal(icon.radius, 8, "the 40px box keeps the pseudo element's 8px corner radius");
  const bg = ops.find(o => o.op === "fill");
  assert.ok(bg, `the rounded background is filled: ${JSON.stringify(ops)}`);
  assert.equal(bg.fill, "rgba(9, 31, 44, 1)", "background uses the pseudo element's own #091F2C fill");
  assert.equal(bg.rect, null, "background is a rounded path, not a square rect");
  assert.deepEqual(bg.round, [0, 0, 40, 40, 8], "background fills the pseudo box with its 8px rounded corner");
  const text = ops.find(o => o.op === "text");
  assert.ok(text && text.fill === "rgb(255, 255, 255)", `glyph paints on top of the box: ${JSON.stringify(ops)}`);
  assert.ok(ops.indexOf(bg) < ops.indexOf(text), "background paints before the glyph");
  dom.window.close();
});

// ---------------------------------------------------------------------------------------------
// R3 — host/ancestor opacity fades the pseudo glyph (disabled carousel arrows)
// ---------------------------------------------------------------------------------------------
test("v0.3.20 R3: pseudo glyph alpha follows host and ancestor opacity", async () => {
  const dom = new JSDOM(`<html><body style="margin:0;font-size:16px">
    <button id="a" style="display:flex;justify-content:center;align-items:center;width:40px;height:40px;padding:0;border:0"></button>
    <div id="wrap"><button id="b" style="display:flex;justify-content:center;align-items:center;width:40px;height:40px;padding:0;border:0"></button></div>
  </body></html>`, { url: "https://example.test/outlook/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  setViewport(dom, 680, 768);
  const a = document.getElementById("a");
  const b = document.getElementById("b");
  const wrap = document.getElementById("wrap");
  a.getBoundingClientRect = () => rect(64, 300, 40, 40);
  wrap.getBoundingClientRect = () => rect(0, 380, 680, 100);
  b.getBoundingClientRect = () => rect(64, 400, 40, 40);
  installEmptyRange(document);
  document.fonts = { check: () => true };
  const ops = [];
  installCanvasSpy(view, ops);
  const pseudo = (base) => proxyStyle(base, {
    content: '"' + String.fromCodePoint(0xe72b) + '"', fontFamily: "MWF-FLUENT-ICONS", fontSize: "18px",
    color: "rgb(5, 17, 24)", backgroundColor: "rgba(0, 0, 0, 0)", borderTopLeftRadius: "0px",
    display: "block", visibility: "visible", width: "18px", height: "24px", position: "static", left: "auto", top: "auto",
    opacity: "1", borderTopWidth: "0px", borderRightWidth: "0px", borderBottomWidth: "0px", borderLeftWidth: "0px",
  });
  installComputedStyle(view, (node, ps, base) => {
    if (ps === "::after" && (node === a || node === b)) return pseudo(base);
    if (!ps && node === a) return proxyStyle(base, { opacity: "0.2" });
    if (!ps && node === b) return proxyStyle(base, { opacity: "0.4" });
    if (!ps && node === wrap) return proxyStyle(base, { opacity: "0.5" });
    return null;
  });
  const result = await captureStructuredDocument(document, {});
  const glyphs = allElements(result).filter(e => e.type === "image" && String(e.ref).startsWith("img://pseudo-icon-"));
  assert.equal(glyphs.length, 2, `both buttons keep a faded glyph: ${JSON.stringify(result.warnings)}`);
  const texts = ops.filter(o => o.op === "text");
  assert.equal(texts.length, 2);
  const fills = texts.map(t => t.fill).sort();
  assert.deepEqual(fills, ["rgba(5, 17, 24, 0.2)", "rgba(5, 17, 24, 0.2)"], `own 0.2 and 0.4*0.5 both composite to 0.2: ${JSON.stringify(texts)}`);
  dom.window.close();
});

// ---------------------------------------------------------------------------------------------
// R1b — pseudo icon cap raised from 64 to 256 and overflow is reported
// ---------------------------------------------------------------------------------------------
function capDom(count) {
  const buttons = Array.from({ length: count }, (_, i) => `<button id="b${i}" style="display:flex;width:20px;height:20px;padding:0;border:0"></button>`).join("");
  const dom = new JSDOM(`<html><body style="margin:0;font-size:16px">${buttons}</body></html>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  setViewport(dom, 680, count * 30 + 60);
  const buttons_ = Array.from({ length: count }, (_, i) => document.getElementById(`b${i}`));
  buttons_.forEach((el, i) => { el.getBoundingClientRect = () => rect(40, 20 + i * 30, 20, 20); });
  installEmptyRange(document);
  document.fonts = { check: () => true };
  view.HTMLCanvasElement.prototype.getContext = function () {
    return { scale() {}, clearRect() {}, fillText() {}, measureText(t) { return { width: t.length * 10 }; } };
  };
  view.HTMLCanvasElement.prototype.toDataURL = () => pixel;
  installComputedStyle(view, (node, pseudo, base) => {
    if (buttons_.includes(node) && pseudo === "::after") {
      return proxyStyle(base, {
        content: '"' + String.fromCodePoint(0xe710) + '"', fontFamily: "MWF-FLUENT-ICONS", fontSize: "14px",
        color: "rgb(9, 31, 44)", backgroundColor: "rgba(0, 0, 0, 0)", borderTopLeftRadius: "0px",
        display: "flex", visibility: "visible", width: "20px", height: "20px", position: "static", left: "auto", top: "auto",
        opacity: "1", borderTopWidth: "0px", borderRightWidth: "0px", borderBottomWidth: "0px", borderLeftWidth: "0px",
      });
    }
    return null;
  });
  return dom;
}

test("v0.3.20 R1b: long pages keep every icon-font pseudo element (cap 64 -> 256)", async () => {
  const dom = capDom(77);
  const result = await captureStructuredDocument(dom.window.document, {});
  const icons = allElements(result).filter(e => e.type === "image" && String(e.ref).startsWith("img://pseudo-icon-"));
  const unique = new Set(icons.map(i => i.ref));
  assert.equal(unique.size, 77, `all 77 pseudo icons survive (v0.3.19 dropped 13): ${JSON.stringify(result.warnings)}`);
  assert.ok(!result.warnings.some(w => w.includes("超出数量上限")), "no overflow warning below the cap");
  dom.window.close();
});

test("v0.3.20 R1b: pseudo icons beyond the 256 cap are reported instead of silently dropped", async () => {
  const dom = capDom(262);
  const result = await captureStructuredDocument(dom.window.document, {});
  const icons = allElements(result).filter(e => e.type === "image" && String(e.ref).startsWith("img://pseudo-icon-"));
  assert.equal(new Set(icons.map(i => i.ref)).size, 256, "exactly the 256 cap is rasterized");
  assert.ok(result.warnings.some(w => w.includes("图标字体伪元素") && w.includes("超出数量上限")), JSON.stringify(result.warnings));
  dom.window.close();
});

// ---------------------------------------------------------------------------------------------
// R2 — SSR split phrase is one run, width = browser extent (no +fontSize*0.3 padding)
// ---------------------------------------------------------------------------------------------
test("v0.3.20 R2: merged run spans the browser extent; a lone trimmed-space run keeps rect.width", async () => {
  const dom = new JSDOM(`<html><body style="margin:0;font-size:16px">
    <p id="cp" style="margin:0;width:400px;font-size:16px">© Microsoft <!--?lit$1$-->2026</p>
    <p id="solo" style="margin:0;width:400px;font-size:16px">版权所有 </p>
  </body></html>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  setViewport(dom, 680, 300);
  const cp = document.getElementById("cp");
  const solo = document.getElementById("solo");
  cp.getBoundingClientRect = () => rect(24, 100, 400, 24);
  solo.getBoundingClientRect = () => rect(24, 160, 100, 24);
  const first = cp.firstChild;
  const second = cp.lastChild;
  const soloText = solo.firstChild;
  document.createRange = () => {
    let node = null, s = 0, e = 0;
    return {
      selectNodeContents(n) { node = n; e = (n.textContent || "").replace(/\s+$/, "").length || (n.textContent || "").length; },
      setStart(n, x) { node = n; s = x; }, setEnd(n, x) { node = n; e = x; },
      getBoundingClientRect() {
        if (!node || s >= e) return rect(0, 0, 0, 0);
        if (node === first) return rect(24, 100, 88, 20);
        if (node === second) return rect(110, 100, 32, 20);
        return rect(24, 160, 72, 20);
      },
      getClientRects() {
        if (!node || e <= s) return [];
        if (node === first) return [rect(24, 100, 88, 20)];
        if (node === second) return [rect(110 + s * 8, 100, Math.max(2, (e - s) * 8), 20)];
        return [rect(24, 160, 72, 20)];
      },
    };
  };
  const result = await captureStructuredDocument(document, {});
  const texts = allElements(result).filter(e => e.type === "text");
  const merged = texts.find(t => t.text === "© Microsoft 2026");
  assert.ok(merged, `split phrase merges into one run: ${JSON.stringify(texts.map(t => t.text))}`);
  assert.equal(merged.width, 118, "merged run width = next.run right (142) - first.run left (24)");
  const soloRun = texts.find(t => t.text.startsWith("版权所有"));
  assert.ok(soloRun, `solo run present: ${JSON.stringify(texts.map(t => t.text))}`);
  assert.equal(soloRun.width, 72, "no +fontSize*0.3 padding is added to the browser line box");
  assert.ok(!soloRun.text.endsWith(" "), "trailing trimmed whitespace is not re-added when no sibling joins");
  assert.ok(soloText);
  dom.window.close();
});

// ---------------------------------------------------------------------------------------------
// R4a — hair-thin cross-page fragments of shapes are dropped; page backdrops & big images stay
// ---------------------------------------------------------------------------------------------
test("v0.3.20 R4a: cross-page shape slivers are dropped, page backdrops and page-spanning images remain", () => {
  const slices = [{ top: 0, height: 753 }, { top: 753, height: 753 }, { top: 1506, height: 753 }];
  const elements = [
    // FAQ toggle button: 52px tall box that overhangs the slice by 0.125px (v0.3.19 painted its arc at the top of the next page)
    { type: "rect", x: 64, y: 701.125, width: 86.813, height: 52, stroke: "#091F2C", strokeWidth: 2, radius: 8 },
    // 24.4px square straddling the boundary by 3px
    { type: "rect", x: 199.4, y: 731.6, width: 17.9, height: 24.4, fill: "#0B2B3B", radius: 0 },
    // full-page backdrop painted on every slice (far taller than a page)
    { type: "rect", x: 0, y: -10299, width: 680, height: 14060, fill: "#FFFDFB", radius: 0 },
    // large image legitimately spanning the boundary
    { type: "image", ref: "img://hero", x: 48, y: 600, width: 499, height: 400, role: "image", fit: "contain", radius: 0 },
    // 700px section background continuing onto slice 1 (696px visible) — must be drawn on both
    { type: "rect", x: 0, y: 810, width: 680, height: 700, fill: "#EFEFEF", radius: 0 },
    // 700px section background crossing the slice 1/2 boundary with only a 4px hairline on slice 2 — dropped there
    { type: "rect", x: 0, y: 746, width: 680, height: 700, fill: "#E0E0E0", radius: 0 },
  ];
  const { pages } = layoutStructuredElements(elements, slices, 680);
  const page1 = pages[1];
  assert.ok(!page1.some(e => e.type === "rect" && e.height === 52), `the overhanging button must not reappear at y=-51.875: ${JSON.stringify(page1)}`);
  assert.ok(pages[0].some(e => e.type === "rect" && e.y === 701.125), "the button still paints on its own page");
  assert.ok(!page1.some(e => e.type === "rect" && e.width === 17.9), `a 3px sliver of the 24px square is dropped: ${JSON.stringify(page1)}`);
  assert.ok(pages[0].some(e => e.type === "rect" && e.width === 17.9), "the square stays whole on page 0");
  assert.ok(pages[0].some(e => e.type === "rect" && e.fill === "#FFFDFB") && page1.some(e => e.type === "rect" && e.fill === "#FFFDFB"),
    "the 14060px page backdrop is still painted on every page");
  assert.ok(pages[0].some(e => e.type === "image" && e.ref === "img://hero") && page1.some(e => e.type === "image" && e.ref === "img://hero"),
    "a real page-spanning image is kept on both pages");
  assert.ok(page1.some(e => e.type === "image" && e.ref === "img://hero" && e.y === -153), "and is positioned relative to its slice");
  // A real section background that continues onto the next page is NOT dropped (only hairlines are).
  assert.ok(pages[1].some(e => e.type === "rect" && e.fill === "#EFEFEF" && e.y === 57), "a 700px section bg cut at 696/696 keeps its continuation on slice 1");
  assert.ok(!pages[2].some(e => e.type === "rect" && e.fill === "#EFEFEF"), "the 4px hairline of that bg on slice 2 is dropped");
  assert.ok(pages[0].some(e => e.type === "rect" && e.fill === "#E0E0E0" && e.y === 746), "a bg straddling the cut by 7px still paints on its starting slice");
  assert.ok(pages[1].some(e => e.type === "rect" && e.fill === "#E0E0E0" && e.y === -7), "and continues on the next slice where 693px is visible");
});

// ---------------------------------------------------------------------------------------------
// R4b/R4c — heading blocks and narrow footer link columns stay atomic
// ---------------------------------------------------------------------------------------------
test("v0.3.20 R4b/R4c: heading wrapper and footer link column become keep spans; wide FAQ list may still break", () => {
  const eduItems = Array.from({ length: 8 }, (_, i) => `<li>教育链接 ${i + 1}</li>`).join("");
  const faqItems = Array.from({ length: 7 }, (_, i) => `<li>问题 ${i + 1} 的解答文本</li>`).join("");
  const dom = new JSDOM(`<html><body style="margin:0;font-size:16px">
    <section id="sec">
      <div id="block" class="block-heading block-heading--a">
        <div id="eyebrow" class="block-heading__eyebrow">开始导览</div>
        <div id="title" class="block-heading__title"><h2 id="h">查看 Outlook 的实际操作</h2></div>
        <div id="para" class="block-heading__paragraph">使用 Outlook 管理重要事项。</div>
      </div>
    </section>
    <div id="faq" class="ocr-faq">
      <div id="faqHead" class="ocr-faq__header"><div id="faqTitle" class="ocr-faq__title"><h2 id="faqH">常见问题解答</h2></div><div>全部展开</div></div>
      <ul id="faqList">${faqItems}</ul>
    </div>
    <div id="group" class="uhf-footer-nav-group">
      <h2 id="edu">教育</h2>
      <ul id="eduList">${eduItems}</ul>
    </div>
  </body></html>`, { url: "https://example.test/outlook/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  setViewport(dom, 680, 14500);
  const place = (id, left, top, width, height) => {
    const el = document.getElementById(id);
    el.getBoundingClientRect = () => rect(left, top, width, height);
    return el;
  };
  const sec = place("sec", 0, 2000, 680, 1800);
  const block = place("block", 64, 2028, 548, 204);
  place("eyebrow", 64, 2075, 548, 16);
  place("title", 64, 2103, 548, 40);
  place("h", 64, 2104, 548, 40);
  place("para", 64, 2160, 548, 72);
  place("faq", 64, 10238, 548, 699);
  place("faqHead", 64, 10239, 548, 116);
  place("faqTitle", 64, 10239, 187, 40);
  place("faqH", 64, 10239, 187, 40);
  const faqList = place("faqList", 64, 10386, 548, 551);
  Array.from(faqList.children).forEach((li, i) => { li.getBoundingClientRect = () => rect(64, 10386 + i * 78, 548, 78); });
  place("group", 449, 13162, 219, 380);
  place("edu", 461, 13162, 195, 56);
  const eduList = place("eduList", 461, 13230, 195, 248);
  Array.from(eduList.children).forEach((li, i) => { li.getBoundingClientRect = () => rect(461, 13230 + i * 31, 195, 31); });
  assert.ok(sec && block);

  const spans = collectCardKeepSpans(document, view, 680, 14500, 1012, {});
  const covers = (from, to) => spans.some(s => s.top <= from + 0.5 && s.bottom >= to - 0.5);
  assert.ok(covers(2028, 2232), `eyebrow + heading + paragraph form one keep span: ${JSON.stringify(spans)}`);
  assert.ok(covers(10239, 10355), `FAQ title stays with its 全部展开/全部折叠 buttons: ${JSON.stringify(spans)}`);
  assert.ok(covers(13162, 13542), `教育 heading + its 8-link column stay together: ${JSON.stringify(spans)}`);
  assert.ok(!covers(10386, 10937), "the tall FAQ question list is NOT forced into one page");

  // Planner honours the spans: no page cut lands inside the heading block or the footer column.
  const plan = planStructuredSlices(14500, 1012, [], 80, spans, {});
  const cuts = plan.slices.slice(1).map(s => s.top);
  assert.ok(cuts.length >= 5, `cuts: ${JSON.stringify(cuts)}`);
  for (const cut of cuts) {
    assert.ok(cut <= 2028.5 || cut >= 2231.5, `cut ${cut} splits the heading block 2028-2232`);
    assert.ok(cut <= 10239.5 || cut >= 10354.5, `cut ${cut} splits the FAQ title header 10239-10355`);
    assert.ok(cut <= 13162.5 || cut >= 13541.5, `cut ${cut} splits the 教育 column 13162-13542`);
  }
  dom.window.close();
});