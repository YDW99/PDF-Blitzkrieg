// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import structured from "./.build/structured.cjs";
import visual from "./.build/visual.cjs";

const { captureStructuredDocument } = structured;
const { textNodeLines, STYLE_PROPERTIES } = visual;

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

function elementImageRefs(result) {
  const elements = result.contract.pages.flatMap(p => p.blocks.flatMap(b => b.elements || []));
  return elements;
}


// jsdom throws "Not implemented" when getComputedStyle receives a pseudo argument. Route every
// pseudo query through the element's own computed style (or a test-supplied proxy) instead.
function installComputedStyle(view, extra) {
  const original = view.getComputedStyle.bind(view);
  view.getComputedStyle = (node, pseudo) => {
    const base = original(node);
    if (extra) {
      const supplied = extra(node, pseudo, base);
      if (supplied) return supplied;
    }
    if (!pseudo) return base;
    return new Proxy(base, { get(target, prop) { const value = target[prop]; return typeof value === "function" ? value.bind(target) : value; } });
  };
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

function installEmptyRange(document) {
  document.createRange = () => ({ selectNodeContents() {}, setStart() {}, setEnd() {}, getClientRects: () => [], getBoundingClientRect: () => rect(0, 0, 0, 0) });
}

// Ranges resolve against their parent element's own box (like a single-line inline run).
function installGenericRangeMock(document) {
  document.createRange = () => {
    let node = null, s = 0, e = 0;
    return {
      selectNodeContents(n) { node = n; e = (n.textContent || "").length; },
      setStart(n, x) { node = n; s = x; },
      setEnd(n, x) { node = n; e = x; },
      getClientRects() {
        if (!node || e <= s) return [];
        const r = node.parentElement ? node.parentElement.getBoundingClientRect() : rect(0, 0, 0, 0);
        return r.width > 0 && r.height > 0 ? [r] : [];
      },
      getBoundingClientRect() {
        if (!node || s >= e) return rect(0, 0, 0, 0);
        const r = node.parentElement ? node.parentElement.getBoundingClientRect() : rect(0, 0, 0, 0);
        const len = Math.max(1, (node.textContent || "").length);
        const w = r.width * (e - s) / len;
        return rect(r.left + r.width * s / len, r.top, Math.max(2, w), r.height);
      },
    };
  };
}

test("v0.3.19 D1: media player shadow DOM poster is captured and its black host backdrop is dropped", async () => {
  const dom = new JSDOM(`<html><body style="margin:0;font-size:16px">
    <universal-media-player id="player" style="display:block;width:514px;height:289px;background:#000000"></universal-media-player>
  </body></html>`, { url: "https://example.test/outlook/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  setViewport(dom, 680, 900);
  installComputedStyle(view);
  const host = document.getElementById("player");
  host.getBoundingClientRect = () => rect(81, 300, 514, 289);
  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = `<video class="fill-parent" poster="/assets/outlook-hero.jpg" muted playsinline></video>`;
  const video = shadow.querySelector("video");
  video.getBoundingClientRect = () => rect(81, 300, 514, 289);
  installEmptyRange(document);

  const result = await captureStructuredDocument(document, {});
  const elements = elementImageRefs(result);
  const images = elements.filter(e => e.type === "image" && e.width === 514 && e.height === 289);
  assert.equal(images.length, 1, `shadow poster must be one image: ${JSON.stringify(images)}`);
  const resource = (result.images || []).find(i => i.ref === images[0].ref);
  assert.equal(resource?.url, "https://example.test/assets/outlook-hero.jpg");
  const blackRects = elements.filter(e => e.type === "rect" && e.fill === "#000000" && e.width >= 300 && e.height >= 150);
  assert.deepEqual(blackRects, [], "the player's black backdrop must not be painted");
  dom.window.close();
});

test("v0.3.19 D1: poster-less video snapshots a frame; an unstarted video paints nothing (never a black block)", async () => {
  const make = (withFrame) => {
    const dom = new JSDOM(`<html><body style="margin:0"><universal-media-player id="player" style="display:block;width:400px;height:225px;background:#000000"></universal-media-player></body></html>`,
      { url: "https://example.test/", pretendToBeVisual: true });
    const { document, window: view } = dom.window;
    setViewport(dom, 680, 500);
    installComputedStyle(view);
    const host = document.getElementById("player");
    host.getBoundingClientRect = () => rect(40, 60, 400, 225);
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `<video class="fill-parent" muted playsinline></video>`;
    const video = shadow.querySelector("video");
    video.getBoundingClientRect = () => rect(40, 60, 400, 225);
    Object.defineProperties(video, {
      readyState: { configurable: true, get: () => (withFrame ? 4 : 0) },
      videoWidth: { configurable: true, get: () => (withFrame ? 1280 : 0) },
      videoHeight: { configurable: true, get: () => (withFrame ? 720 : 0) },
    });
    const drawn = [];
    view.HTMLCanvasElement.prototype.getContext = function () { return { drawImage() { drawn.push(true); } }; };
    view.HTMLCanvasElement.prototype.toDataURL = () => pixel;
    installEmptyRange(document);
    return { dom, drawn };
  };
  {
    const { dom, drawn } = make(true);
    const result = await captureStructuredDocument(dom.window.document, {});
    const elements = elementImageRefs(result);
    assert.ok(elements.some(e => e.type === "image" && e.ref.startsWith("img://structured-")), "snapshotted frame is emitted");
    assert.equal(drawn.length >= 1, true);
    assert.ok(!elements.some(e => e.type === "rect" && e.fill === "#000000" && e.height >= 150), "no black block");
    dom.window.close();
  }
  {
    const { dom } = make(false);
    const doc = dom.window.document;
    const note = doc.createElement("p");
    note.id = "note";
    note.setAttribute("style", "margin:0;font-size:16px");
    note.textContent = "页面其余正文";
    doc.body.appendChild(note);
    note.getBoundingClientRect = () => rect(40, 320, 200, 20);
    installGenericRangeMock(doc);
    const result = await captureStructuredDocument(doc, {});
    const elements = elementImageRefs(result);
    assert.ok(elements.some(e => e.type === "text" && e.text.includes("页面其余正文")), "rest of the page still captured");
    assert.ok(!elements.some(e => e.type === "rect" && e.fill === "#000000" && e.height >= 150), "unstarted video leaves no black block");
    assert.ok(!elements.some(e => e.type === "image" && e.height === 225), "no fabricated frame");
    dom.window.close();
  }
});

test("v0.3.19 D3: raster clone copies computed SVG `d` and clip-rule", () => {
  assert.ok(STYLE_PROPERTIES.includes("d"), "SVG geometry from CSS `d: path(...)` must be cloned");
  assert.ok(STYLE_PROPERTIES.includes("clip-rule"));
});

test("v0.3.19 D4: carousel arrow button (::after glyph, flex centered 40x40) keeps glyph centered", async () => {
  const dom = new JSDOM(`<html><body style="margin:0">
    <button id="next" style="display:flex;justify-content:center;align-items:center;width:40px;height:40px;padding:0;border-radius:200px;background-image:linear-gradient(90deg,#eef2f5,#ffffff);color:#051118;position:relative">
      <span class="sr-only" style="font-size:12px">下一张幻灯片</span>
    </button>
  </body></html>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  setViewport(dom, 680, 768);
  const btn = document.getElementById("next");
  btn.getBoundingClientRect = () => rect(60, 480, 40, 40);
  const label = btn.querySelector("span");
  label.getBoundingClientRect = () => rect(74, 494, 1, 1);
  installGenericRangeMock(document);
  document.fonts = { check: () => true };
  view.HTMLCanvasElement.prototype.getContext = function () { return { scale() {}, clearRect() {}, fillText() {}, measureText(t) { return { width: t.length * 10 }; } }; };
  view.HTMLCanvasElement.prototype.toDataURL = () => pixel;
  installComputedStyle(view, (node, pseudo, base) => {
    if (node === btn && pseudo === "::after") {
      return proxyStyle(base, {
        content: '"' + String.fromCodePoint(0xe72b) + '"', fontFamily: "MWF-FLUENT-ICONS", fontSize: "18px", color: "rgb(5, 17, 24)",
        display: "block", visibility: "visible", width: "18px", height: "24px", position: "static", left: "auto", top: "auto",
      });
    }
    return null;
  });
  const result = await captureStructuredDocument(document, {});
  const elements = elementImageRefs(result);
  const glyph = elements.find(e => e.type === "image" && String(e.ref).startsWith("img://pseudo-icon-"));
  assert.ok(glyph, "arrow glyph rasterized");
  assert.equal(glyph.x, 71, `horizontally centered inside the 40px button ${JSON.stringify(glyph)}`);
  assert.equal(glyph.y, 488, "vertically centered inside the 40px button");
  assert.equal(glyph.width, 18);
  assert.equal(glyph.height, 24);
  dom.window.close();
});

test("v0.3.19 D5: accordion row-reverse flex puts the ::before chevron right after the title", async () => {
  const dom = new JSDOM(`<html><body style="margin:0">
    <button id="acc" style="display:flex;flex-direction:row-reverse;justify-content:flex-end;align-items:center;gap:8px;padding:0 0 24px 0;width:548px;height:49px">
      <h3 id="t" style="margin:0;font-size:20px">Outlook 免费版</h3>
    </button>
  </body></html>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  setViewport(dom, 680, 1500);
  const acc = document.getElementById("acc");
  acc.getBoundingClientRect = () => rect(64, 300, 548, 49);
  const title = document.getElementById("t");
  title.getBoundingClientRect = () => rect(64, 300, 126, 24);
  installGenericRangeMock(document);
  document.fonts = { check: () => true };
  view.HTMLCanvasElement.prototype.getContext = function () { return { scale() {}, clearRect() {}, fillText() {}, measureText(t) { return { width: t.length * 10 }; } }; };
  view.HTMLCanvasElement.prototype.toDataURL = () => pixel;
  installComputedStyle(view, (node, pseudo, base) => {
    if (node === acc && pseudo === "::before") {
      return proxyStyle(base, {
        content: '"' + String.fromCodePoint(0xe70d) + '"', fontFamily: "MWF-FLUENT-ICONS", fontSize: "16px", color: "rgb(14, 23, 38)",
        display: "block", visibility: "visible", width: "16px", height: "25px", position: "static", left: "auto", top: "auto",
      });
    }
    if (node === acc && !pseudo) {
      return proxyStyle(base, { flexDirection: "row-reverse", justifyContent: "flex-end", alignItems: "center", columnGap: "8px", rowGap: "8px", gap: "8px" });
    }
    return null;
  });
  const result = await captureStructuredDocument(document, {});
  const elements = elementImageRefs(result);
  const glyph = elements.find(e => e.type === "image" && String(e.ref).startsWith("img://pseudo-icon-"));
  assert.ok(glyph, `accordion chevron rasterized: ${JSON.stringify(result.warnings)}`);
  assert.equal(glyph.x, 198, "chevron sits after the title (64 + 126 + 8 gap)");
  assert.equal(glyph.y, 299.5, `vertically centered on the title line ${JSON.stringify(glyph)}`);
  assert.equal(glyph.width, 16, "glyph keeps the pseudo-element's own 16x25 box, not the 548px host");
  assert.equal(glyph.height, 25);
  dom.window.close();
});

test("v0.3.19 D7: CSS hard-clip (text-overflow: clip) never synthesizes an ellipsis", () => {
  // clip → hard cut, no "…"
  {
    const dom = new JSDOM(`<body><div id="tab" style="overflow:hidden;white-space:nowrap;text-overflow:clip;font-size:14px"></div></body>`, { pretendToBeVisual: true });
    const { document } = dom.window;
    const tab = document.getElementById("tab");
    const label = "免费使用 Microsoft 365 应用";
    const node = tab.appendChild(document.createTextNode(label));
    tab.getBoundingClientRect = () => rect(16, 100, 82, 22);
    Object.defineProperties(tab, { clientLeft: { get: () => 0 }, clientWidth: { get: () => 82 } });
    document.createRange = () => {
      let s = 0, e = 0;
      return {
        selectNodeContents(n) { e = (n.textContent || "").length; },
        setStart(_n, x) { s = x; }, setEnd(_n, x) { e = x; },
        getBoundingClientRect() { return s >= e ? rect(0, 0, 0, 0) : rect(16 + s * 7, 100, Math.max(2, (e - s) * 7), 20); },
        getClientRects() { return e > s ? [rect(16 + s * 7, 100, Math.max(2, (e - s) * 7), 20)] : []; },
      };
    };
    const out = textNodeLines(document, node, {});
    assert.equal(out.lines.length, 1);
    assert.ok(!out.lines[0].text.endsWith("…"), `clip must not append an ellipsis: ${JSON.stringify(out.lines[0].text)}`);
    assert.equal(out.lines[0].clipX, true);
    assert.ok(out.lines[0].text.length > 0 && label.startsWith(out.lines[0].text.replace(/\s+$/, "")) || out.lines[0].text === label.slice(0, out.lines[0].text.length));
  }
  // ellipsis → keeps the marker
  {
    const dom = new JSDOM(`<body><div id="e" style="overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:16px"></div></body>`, { pretendToBeVisual: true });
    const { document } = dom.window;
    const el = document.getElementById("e");
    const label = "chore: sync very long commit message that would overprint the sha column";
    const node = el.appendChild(document.createTextNode(label));
    el.getBoundingClientRect = () => rect(16, 100, 110, 22);
    Object.defineProperties(el, { clientLeft: { get: () => 0 }, clientWidth: { get: () => 110 } });
    document.createRange = () => {
      let s = 0, e = 0;
      return {
        selectNodeContents(n) { e = (n.textContent || "").length; },
        setStart(_n, x) { s = x; }, setEnd(_n, x) { e = x; },
        getBoundingClientRect() { return s >= e ? rect(0, 0, 0, 0) : rect(16 + s * 8, 100, Math.max(2, (e - s) * 8), 20); },
        getClientRects() { return e > s ? [rect(16 + s * 8, 100, Math.max(2, (e - s) * 8), 20)] : []; },
      };
    };
    const out = textNodeLines(document, node, {});
    assert.equal(out.lines.length, 1);
    assert.ok(out.lines[0].text.endsWith("…"), "explicit text-overflow: ellipsis still shows the marker");
    assert.equal(out.lines[0].clipX, true);
  }
});

test("v0.3.19 D8: SSR comment-split footer text keeps its space (© Microsoft 2026)", async () => {
  const dom = new JSDOM(`<html><body style="margin:0;font-size:16px">
    <p id="cp" style="margin:0;width:400px;font-size:16px">© Microsoft <!--?lit$013753045$-->2026</p>
  </body></html>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  installComputedStyle(view);
  setViewport(dom, 680, 200);
  const p = document.getElementById("cp");
  p.getBoundingClientRect = () => rect(24, 100, 400, 24);
  const first = p.firstChild;
  const second = p.lastChild;
  document.createRange = () => {
    let node = null, s = 0, e = 0;
    return {
      selectNodeContents(n) { node = n; e = (n.textContent || "").length; },
      setStart(n, x) { node = n; s = x; }, setEnd(n, x) { node = n; e = x; },
      getBoundingClientRect() {
        if (!node || s >= e) return rect(0, 0, 0, 0);
        if (node === first) return rect(24 + s * 8, 100, Math.max(2, (e - s) * 8), 20);
        return rect(110 + s * 8, 100, Math.max(2, (e - s) * 8), 20);
      },
      getClientRects() {
        if (!node || e <= s) return [];
        if (node === first) return [rect(24, 100, 11 * 8, 20)];
        return [rect(110 + s * 8, 100, Math.max(2, (e - s) * 8), 20)];
      },
    };
  };
  const result = await captureStructuredDocument(document, {});
  // v0.3.20 supersedes the v0.3.19 stopgap (separate runs + `+ fontSize*0.3` padding, which the
  // native glyph spreader stretched into the gap → "© Microsoft2026"): the split phrase is now
  // merged into ONE run that spans the browser's own start→end extent.
  const texts = elementImageRefs(result).filter(e => e.type === "text").map(e => e.text);
  const ms = texts.find(t => t.startsWith("© Microsoft"));
  assert.ok(ms && ms.includes("© Microsoft 2026"), `SSR split phrase keeps its space in one run: ${JSON.stringify(texts)}`);
  const run = elementImageRefs(result).find(e => e.type === "text" && e.text.startsWith("© Microsoft"));
  assert.ok(run.width >= 116 && run.width <= 120, `merged run spans start→end without padding: ${JSON.stringify(run)}`);
  assert.ok(!texts.some(t => t === "2026"), `second fragment is no longer a separate run: ${JSON.stringify(texts)}`);
  dom.window.close();
});

test("v0.3.19 D6: paragraph orphan/widow rows and bordered cards stay whole across slice cuts", async () => {
  const dom = new JSDOM(`<html><body style="margin:0;font-size:16px">
    <div id="top"><span id="topTxt">顶部文案</span></div>
    <p id="para" style="margin:0"></p>
    <div id="card" style="background-color:#ffffff;border:1px solid #dddddd;border-top-left-radius:16px"><span id="cardTxt">卡片说明</span></div>
    <div id="bot"><span id="botTxt">底部文案</span></div>
  </body></html>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  installComputedStyle(view);
  setViewport(dom, 400, 1200);
  document.getElementById("top").getBoundingClientRect = () => rect(0, 0, 400, 300);
  const topTxt = document.getElementById("topTxt");
  topTxt.getBoundingClientRect = () => rect(16, 286, 80, 14);
  const para = document.getElementById("para");
  para.getBoundingClientRect = () => rect(0, 350, 400, 80);
  const text = para.appendChild(document.createTextNode("行一 行二 行三 行四"));
  const card = document.getElementById("card");
  card.getBoundingClientRect = () => rect(0, 760, 400, 100);
  document.getElementById("cardTxt").getBoundingClientRect = () => rect(16, 800, 200, 20);
  document.getElementById("bot").getBoundingClientRect = () => rect(0, 900, 400, 300);
  const botTxt = document.getElementById("botTxt");
  botTxt.getBoundingClientRect = () => rect(16, 1100, 80, 14);
  // Paragraph lines: 350-370, 370-390, 390-410, 410-430.
  document.createRange = () => {
    let node = null, s = 0, e = 0;
    const lineOf = (idx) => Math.min(3, Math.floor(idx / 3));
    return {
      selectNodeContents(n) { node = n; e = (n.textContent || "").length; },
      setStart(n, x) { node = n; s = x; }, setEnd(n, x) { node = n; e = x; },
      getBoundingClientRect() {
        if (!node || s >= e) return rect(0, 0, 0, 0);
        if (node === text) { const l = lineOf(s); return rect(16 + (s % 3) * 60, 350 + l * 20, Math.max(2, (e - s) * 20), 20); }
        return node.parentElement.getBoundingClientRect();
      },
      getClientRects() {
        if (!node || e <= s) return [];
        if (node === text) {
          const out = [];
          for (let l = lineOf(s); l <= lineOf(e - 1); l++) out.push(rect(16, 350 + l * 20, 300, 20));
          return out;
        }
        const r = node.parentElement.getBoundingClientRect();
        return [r];
      },
    };
  };
  const result = await captureStructuredDocument(document, { contentRatio: 1 });
  const slices = result.contract.pages.map(p => [p.top ?? 0, (p.top ?? 0) + p.height]);
  const edges = slices.slice(1).map(([top]) => top);
  assert.ok(edges.length >= 1, `at least one cut: ${JSON.stringify(slices)}`);
  for (const cut of edges) {
    assert.ok(cut <= 350.5 || cut >= 389.5, `cut ${cut} must not isolate a single paragraph line (protected rows 350-390)`);
    assert.ok(cut <= 760.5 || cut >= 859.5, `cut ${cut} must not split the bordered card 760-860`);
  }
  dom.window.close();
});