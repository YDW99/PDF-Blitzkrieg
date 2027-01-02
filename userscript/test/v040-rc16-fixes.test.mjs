// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
// rc.16: line-band text splitting, hard-capped structured slices, opaque black backdrop fallback and link actions.
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import visual from "./.build/visual.cjs";
import structured from "./.build/structured.cjs";
import contract from "./.build/contract-v4.cjs";

const { textNodeLines } = visual;
const { planStructuredSlices, captureStructuredDocument } = structured;
const { normalizeLinkActionUri } = contract;

function rect(left, top, width, height) {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top };
}

test("rc.16 textNodeLines keeps every wrapped line when space single-char ranges return zero rects", () => {
  const dom = new JSDOM("<p></p>", { pretendToBeVisual: true });
  const text = dom.window.document.querySelector("p").appendChild(dom.window.document.createTextNode("foo bar baz"));
  const bands = [rect(0, 0, 120, 16), rect(0, 16, 100, 16), rect(0, 32, 80, 16)];
  const lineOf = (i) => i < 4 ? 0 : i < 8 ? 1 : 2;
  dom.window.document.createRange = () => {
    let s = 0, e = 0;
    return {
      selectNodeContents() { s = 0; e = 11; },
      setStart(_n, x) { s = x; },
      setEnd(_n, x) { e = x; },
      getBoundingClientRect() {
        if (s >= e || /\s/.test("foo bar baz"[s])) return rect(0, 0, 0, 0);
        const line = lineOf(s);
        return rect((s % 4) * 10, line * 16, 8, 16);
      },
      getClientRects() {
        if (s === 3 || s === 7) return [rect(0, 0, 0, 0)];
        const seen = new Set();
        const out = [];
        for (let i = s; i < e; i++) {
          if (/\s/.test("foo bar baz"[i])) continue;
          const line = lineOf(i);
          if (!seen.has(line)) { seen.add(line); out.push(bands[line]); }
        }
        return out;
      },
    };
  };
  const out = textNodeLines(dom.window.document, text, {});
  assert.equal(out.complete, true);
  assert.deepEqual(out.lines.map(l => l.text), ["foo", "bar", "baz"]);
  assert.deepEqual(out.lines.map(l => l.rect.top), [0, 16, 32]);
  dom.window.close();
});

test("rc.16 textNodeLines excludes a tall ::first-letter drop cap from band geometry", () => {
  const dom = new JSDOM("<p></p>", { pretendToBeVisual: true });
  const value = "Wrapped text";
  const text = dom.window.document.querySelector("p").appendChild(dom.window.document.createTextNode(value));
  const normalLine0 = rect(0, 0, 100, 16);
  const normalLine1 = rect(0, 16, 70, 16);
  const dropcap = rect(0, 0, 24, 56);
  dom.window.document.createRange = () => {
    let s = 0, e = 0;
    return {
      selectNodeContents() { s = 0; e = value.length; },
      setStart(_n, x) { s = x; },
      setEnd(_n, x) { e = x; },
      getBoundingClientRect() {
        if (s === 0) return dropcap;
        if (/\s/.test(value[s] || "")) return rect(0, 0, 0, 0);
        return s < 7 ? rect(24 + s * 8, 0, 8, 16) : rect((s - 8) * 8, 16, 8, 16);
      },
      getClientRects() {
        if (s === 7) return [rect(0, 0, 0, 0)];
        const out = [];
        if (s === 0) out.push(dropcap);
        if (s < 7 && e > 1) out.push(normalLine0);
        if (e > 8) out.push(normalLine1);
        return out;
      },
    };
  };
  const out = textNodeLines(dom.window.document, text, {});
  assert.deepEqual(out.lines.map(l => l.text), ["Wrapped", "text"]);
  assert.ok(out.lines[0].rect.width <= 110, `drop-cap width must not inflate the line: ${out.lines[0].rect.width}`);
  assert.deepEqual(out.lines.map(l => l.rect.top), [0, 16]);
  dom.window.close();
});

test("rc.16 structured slice planner honors hardCapHeight and preserves the pCap truncation contract", () => {
  const plan = planStructuredSlices(1000, 300, [], 20, [], { hardCapHeight: 300 });
  assert.equal(plan.truncated, false);
  assert.ok(plan.slices.length >= 4, `expected >=4 capped pages, got ${JSON.stringify(plan.slices)}`);
  assert.ok(plan.slices.every(s => s.height <= 300 + 1e-6), `over hard cap: ${JSON.stringify(plan.slices)}`);
  assert.ok(Math.abs(plan.slices.reduce((sum, s) => sum + s.height, 0) - 1000) < 0.01);

  const capped = planStructuredSlices(1000, 300, [], 2, [], { hardCapHeight: 300 });
  assert.equal(capped.slices.length, 2);
  assert.equal(capped.truncated, true);
  assert.ok(capped.slices.every(s => s.height <= 300 + 1e-6));
});

test("rc.16 link action normalization accepts safe mailto/tel and rejects header injection or other schemes", () => {
  const ok = (raw, expected) => assert.equal(normalizeLinkActionUri(new URL(raw)), expected);
  ok("mailto:hello@example.com", "mailto:hello@example.com");
  ok("mailto:hello@example.com?subject=Hello%20World", "mailto:hello@example.com?subject=Hello%20World");
  ok("tel:+1-800-555-0100", "tel:+1-800-555-0100");
  ok("https://example.test/a b", "https://example.test/a%20b");
  for (const bad of [
    "javascript:alert(1)", "data:text/html,hi", "file:///etc/passwd", "intent://x",
    "mailto:hello@example.com?subject=a%0d%0aBcc:x@y.com", "mailto:not-an-email",
    "tel:1800%201234", "mailto:hello@example.com#frag", "tel:+123456789012345678901234567890123456789012345",
  ]) {
    assert.equal(normalizeLinkActionUri(new URL(bad)), null, bad);
  }
});

test("rc.16 opaque solid-black backdrop fallback is kept instead of being rejected as a blank frame", async () => {
  const dom = new JSDOM(`<div id="fxbg" style="background-color:rgb(0,0,0);background-image:radial-gradient(circle,#f00,#00f);width:64px;height:64px">装饰块</div>`, { pretendToBeVisual: true });
  const view = dom.window;
  const document = view.document;
  Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => 600 });
  Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => 600 });
  Object.defineProperty(document.body, "scrollHeight", { configurable: true, get: () => 390 });
  Object.defineProperty(view, "innerWidth", { configurable: true, get: () => 600 });
  Object.defineProperty(view, "innerHeight", { configurable: true, get: () => 390 });
  document.body.getBoundingClientRect = () => rect(0, 0, 600, 390);
  document.getElementById("fxbg").getBoundingClientRect = () => rect(10, 10, 64, 64);
  document.createRange = () => ({ selectNodeContents() {}, setStart() {}, setEnd() {}, getClientRects() { return []; }, getBoundingClientRect() { return rect(0, 0, 0, 0); } });
  let pixelMode = "solidBlack";
  const pixelsFor = () => {
    const data = new Uint8ClampedArray(64 * 64 * 4);
    for (let i = 0; i < 64 * 64; i++) {
      if (pixelMode === "solidBlack") { data[i * 4] = 1; data[i * 4 + 1] = 1; data[i * 4 + 2] = 1; data[i * 4 + 3] = 255; }
      else data[i * 4 + 3] = 0;
    }
    return { data };
  };
  const origGetContext = view.HTMLCanvasElement.prototype.getContext;
  const origToDataURL = view.HTMLCanvasElement.prototype.toDataURL;
  const OrigImage = view.Image;
  view.HTMLCanvasElement.prototype.getContext = function () {
    return {
      fillStyle: "", fillRect() {}, clearRect() {}, drawImage() {}, beginPath() {}, fill() {}, stroke() {},
      getImageData: () => pixelsFor(),
    };
  };
  view.HTMLCanvasElement.prototype.toDataURL = () => "data:image/png;base64," + "A".repeat(200);
  class FakeImage {
    constructor() { this.naturalWidth = 64; this.naturalHeight = 64; this.onload = null; this.onerror = null; }
    set src(v) { this._src = v; queueMicrotask(() => { if (this.onload) this.onload(); }); }
    get src() { return this._src; }
  }
  view.Image = FakeImage;
  const prevXMLSerializer = globalThis.XMLSerializer, prevDOMParser = globalThis.DOMParser;
  globalThis.XMLSerializer = view.XMLSerializer;
  globalThis.DOMParser = view.DOMParser;
  try {
    const solid = await captureStructuredDocument(document, { contentWidth: 375, contentRatio: 746 / 499 });
    assert.ok(!solid.contract.losses.some(l => l.code === "FALLBACK_BLANK_REJECTED"), "opaque solid-black backdrop must not be rejected as a blank frame");
    const solidFallbacks = solid.contract.pages.flatMap(p => p.blocks.flatMap(b => b.elements || [])).filter(e => e.type === "image" && e.role === "fallback");
    assert.ok(solidFallbacks.length >= 1, "fallback bitmap for the solid backdrop is retained");

  } finally {
    view.HTMLCanvasElement.prototype.getContext = origGetContext;
    view.HTMLCanvasElement.prototype.toDataURL = origToDataURL;
    view.Image = OrigImage;
    if (prevXMLSerializer) globalThis.XMLSerializer = prevXMLSerializer; else delete globalThis.XMLSerializer;
    if (prevDOMParser) globalThis.DOMParser = prevDOMParser; else delete globalThis.DOMParser;
    view.close();
  }
});
