// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import structured from "./.build/structured.cjs";

const { planStructuredSlices, collectCardKeepSpans, restoreParkedStickyHeaders } = structured;

const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });

test("v0.3.24 P1: tall soft cards may split to fill the page, short cards stay atomic", () => {
  // Tall board-like card: page can cut inside it instead of retreating to its top (leaving blank).
  const tall = planStructuredSlices(1600, 600, [560], 200, [], { softSpans: [{ top: 120, bottom: 900 }] });
  assert.equal(tall.slices[0].top, 0);
  assert.ok(tall.slices[0].height >= 540 && tall.slices[0].height <= 600 * structured.MAX_ELASTIC_SLICE_RATIO, `first slice fills page within elastic cap: ${JSON.stringify(tall.slices)}`);
  assert.equal(tall.linesCut, 0);

  // Tall card with no interior boundary may use elastic page stretch to balance two slices (still cuts tall span, linesCut=0).
  const fill = planStructuredSlices(1400, 600, [], 200, [], { softSpans: [{ top: 200, bottom: 1100 }] });
  assert.ok(fill.slices.length >= 2);
  assert.ok(fill.slices[0].height >= 600 && fill.slices[0].height <= 600 * structured.MAX_ELASTIC_SLICE_RATIO, `elastic balanced tall-card page: ${JSON.stringify(fill.slices)}`);
  assert.equal(fill.slices.reduce((s, x) => s + x.height, 0), 1400);

  // Short card (< 42% of page): its interior boundary must not be chosen.
  const short = planStructuredSlices(1600, 600, [350], 200, [], { softSpans: [{ top: 300, bottom: 440 }] });
  const cut = short.slices[0].height;
  assert.ok(cut <= 300 || cut >= 440, `short card 300-440 kept whole, got cut ${cut}`);
  assert.ok(cut >= 430, `slice still respects 0.72 fill minimum, got ${cut}`);
});

test("v0.3.24 P2: repeated feed update rows with marker + text become keep-together spans", () => {
  const dom = new JSDOM(`<body style="margin:0">
    <div id="feed">
      <div class="daily-feed__update" id="u1"><img id="m1"><div><a>6 小时前</a><div>第一条更新正文</div></div></div>
      <div class="daily-feed__update" id="u2"><img id="m2"><div><a>7 小时前</a><div>第二条更新正文</div></div></div>
    </div>
  </body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  document.body.getBoundingClientRect = () => rect(0, 0, 400, 800);
  document.getElementById("feed").getBoundingClientRect = () => rect(0, 0, 400, 600);
  document.getElementById("u1").getBoundingClientRect = () => rect(0, 100, 400, 160);
  document.getElementById("u2").getBoundingClientRect = () => rect(0, 280, 400, 160);
  for (const id of ["m1", "m2"]) document.getElementById(id).getBoundingClientRect = () => rect(12, 0, 16, 16);
  const spans = collectCardKeepSpans(document, view, 400, 1200, 600, {});
  const row = spans.find(s => Math.abs(s.top - 100) <= 1 && Math.abs(s.bottom - 260) <= 1);
  assert.ok(row, `feed row kept whole: ${JSON.stringify(spans)}`);
  dom.window.close();
});

test("v0.3.24 P3: sticky header parked above viewport by transform is restored during capture and reverted after", () => {
  const dom = new JSDOM(`<body style="margin:0">
    <header id="top" style="position:sticky;top:0;transform:translateY(-100%)"><span id="logo">站点标志</span></header>
    <main><p>正文</p></main>
  </body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  const original = view.getComputedStyle.bind(view);
  view.getComputedStyle = (node, pseudo) => {
    const base = original(node, pseudo);
    if (pseudo || node.id !== "top") return base;
    return new Proxy(base, {
      get(target, prop) {
        if (prop === "position") return "sticky";
        if (prop === "transform") return target.getPropertyValue("transform") || "matrix(1, 0, 0, 1, 0, -54)";
        const value = target[prop];
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  };
  const header = document.getElementById("top");
  header.getBoundingClientRect = () => rect(0, -54, 400, 54);
  const restore = restoreParkedStickyHeaders(document, view);
  assert.equal(header.style.getPropertyValue("transform"), "none");
  assert.equal(header.style.getPropertyValue("position"), "relative");
  assert.equal(header.style.getPropertyValue("transition"), "none");
  restore();
  assert.equal(header.style.getPropertyValue("transform"), "translateY(-100%)");
  assert.equal(header.style.getPropertyValue("position"), "sticky");
  assert.equal(header.style.getPropertyValue("transition"), "");

  // A header still on screen is left untouched.
  const visibleDom = new JSDOM(`<body><header id="top" style="position:sticky;transform:translateY(-10px)"></header></body>`);
  const vh = visibleDom.window.document.getElementById("top");
  vh.getBoundingClientRect = () => rect(0, 0, 400, 54);
  const vOriginal = visibleDom.window.getComputedStyle.bind(visibleDom.window);
  visibleDom.window.getComputedStyle = (node, pseudo) => {
    const base = vOriginal(node, pseudo);
    if (pseudo || node !== vh) return base;
    return new Proxy(base, {
      get(target, prop) {
        if (prop === "position") return "sticky";
        if (prop === "transform") return "matrix(1, 0, 0, 1, 0, -10)";
        const value = target[prop];
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  };
  const noop = restoreParkedStickyHeaders(visibleDom.window.document, visibleDom.window);
  noop();
  assert.equal(vh.style.getPropertyValue("transform"), "translateY(-10px)");
  dom.window.close();
  visibleDom.window.close();
});
