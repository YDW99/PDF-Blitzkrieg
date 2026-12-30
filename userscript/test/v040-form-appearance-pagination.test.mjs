// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
// 用户实测 rc.3 反馈 ④（分页碎/卡片切断/空白多/页数多）与 ⑤（表单文字/下拉框外观与位置怪）修复回归。
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import structured from "./.build/structured.cjs";

const { collectLayoutFormFields, planStructuredSlices, MAX_ELASTIC_SLICE_RATIO, captureStructuredDocument } = structured;

function rect(left, top, width, height) {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top };
}

function makeLayoutDom(bodyHtml, boxes, { width = 400, height = 2400, vpHeight = 700 } = {}) {
  const dom = new JSDOM(`<!doctype html><html><head></head><body style="margin:0">${bodyHtml}</body></html>`, {
    url: "https://example.test/form-page", pretendToBeVisual: true,
  });
  const { document, window: view } = dom.window;
  let curX = 0, curY = 0;
  for (const [prop, val] of [["scrollWidth", width], ["scrollHeight", height]]) {
    Object.defineProperty(document.documentElement, prop, { configurable: true, get: () => val });
    Object.defineProperty(document.body, prop, { configurable: true, get: () => val });
  }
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
    const b = boxes.get(el) || [10, 0, 200, 30];
    el.getBoundingClientRect = () => rect(b[0], b[1] - view.scrollY, b[2], b[3]);
    if (!el.style.fontSize) el.style.fontSize = "15px";
    if (!el.style.color) el.style.color = "#111111";
  }
  document.createRange = () => {
    let node = null;
    return {
      selectNodeContents(n) { node = n; },
      getClientRects() {
        const p = node && node.parentElement;
        const b = p ? boxes.get(p) || [10, 0, 160, 22] : [10, 0, 160, 22];
        return [rect(b[0], b[1] - view.scrollY, Math.min(b[2], 120), Math.min(b[3], 22))];
      },
      getBoundingClientRect() {
        const p = node && node.parentElement;
        const b = p ? boxes.get(p) || [10, 0, 160, 22] : [10, 0, 160, 22];
        return rect(b[0], b[1] - view.scrollY, Math.min(b[2], 120), Math.min(b[3], 22));
      },
    };
  };
  return { dom, document, view };
}

test("⑤ form style fields (fontSize/color/align) are collected from DOM computed style for /AP appearance", () => {
  const input = `<input id="f1" name="city" type="text" value="杭州" style="font-size:15px;color:rgb(30,80,200);text-align:center">`;
  const dom = new JSDOM(`<!doctype html><html><body style="margin:0">${input}</body></html>`, {
    url: "https://example.test/", pretendToBeVisual: true,
  });
  const { document, window: view } = dom.window;
  Object.defineProperty(document.documentElement, "scrollWidth", { value: 400 });
  Object.defineProperty(view, "innerWidth", { value: 400 });
  view.scrollX = 0; view.scrollY = 0;
  const el = document.querySelector("input");
  el.getBoundingClientRect = () => rect(10, 20, 160, 30);
  const out = collectLayoutFormFields(document, {});
  assert.equal(out.items.length, 1, JSON.stringify(out));
  const f = out.items[0].field;
  assert.equal(f.fontSize, 15);
  assert.match(f.color, /^#[0-9a-f]{6}$/i);
  assert.equal(f.color.toLowerCase(), "#1e50c8");
  assert.equal(f.align, "center");
  dom.window.close();
});

test("⑤ form controls are protected from slice cuts (full height preserved, unique page) and styled on contract blocks", async () => {
  // Build a ~2.4 page tall document with inputs positioned right across typical ideal page cuts.
  const boxes = new Map();
  const parts = [`<h2 id="h0">订单信息</h2>`];
  const inputSpecs = [];
  let y = 40;
  for (let i = 0; i < 18; i++) {
    // Paragraph text + card + an input spaced so some controls sit near multiples of ~616px.
    const label = `label-${i}`;
    const lbl = `<p id="l${i}">订单标签 ${i} 文本内容</p>`;
    parts.push(lbl);
    const lblEl = null;
    const inp = `<input id="in${i}" name="field_${i}" type="text" value="值${i}" style="font-size:${13 + (i % 4)}px;color:#222222">`;
    parts.push(inp);
    inputSpecs.push({ index: i, name: `field_${i}`, y, height: 32, font: 13 + (i % 4) });
    y += i % 3 === 1 ? 58 : 36;
  }
  const { dom, document, view } = makeLayoutDom(parts.join(""), boxes, { width: 400, height: 2100, vpHeight: 700 });
  // Assign deterministic document Y positions to labels and inputs matching inputSpecs.
  const all = document.querySelectorAll("body > *");
  let cursor = 40;
  const metaById = new Map();
  for (let i = 0; i < inputSpecs.length; i++) {
    const spec = inputSpecs[i];
    const p = document.getElementById(`l${i}`);
    const inp = document.getElementById(`in${i}`);
    metaById.set(p, [20, cursor, 220, 22]);
    metaById.set(inp, [20, spec.y, 200, spec.height]);
    cursor = spec.y + spec.height + 14;
  }
  for (const el of document.querySelectorAll("body *")) {
    const b = metaById.get(el) || [20, 40, 200, 22];
    el.getBoundingClientRect = () => rect(b[0], b[1] - view.scrollY, b[2], b[3]);
  }
  document.documentElement.style.height = "2100px";
  Object.defineProperty(document.documentElement, "scrollHeight", { configurable: true, get: () => 1800 });
  Object.defineProperty(document.body, "scrollHeight", { configurable: true, get: () => 1800 });

  try {
    const res = await captureStructuredDocument(document, {
      contentRatio: 1.54,
      hCap: 20000,
      pCap: 30,
      viewportWidth: 400,
    });
    const contract = res.contract || res;
    const emitted = [];
    contract.pages.forEach((pg) => {
      const blocks = pg.blocks || [pg];
      for (const b of blocks) {
        for (const f of b.formFields || []) emitted.push(f);
      }
    });
    // Verify unique half-open ownership: no duplicated input names across pages.
    const names = emitted.map(f => f.name);
    assert.equal(new Set(names).size, names.length, "each form field emitted on at most one page");
    for (const f of emitted) {
      assert.ok(f.rect.height >= 20, `input widget height not squashed at slice cut: ${JSON.stringify(f.rect)}`);
      if (f.name.startsWith("field_")) {
        const idx = Number(f.name.slice("field_".length));
        const expectedFont = 13 + (idx % 4);
        assert.equal(f.fontSize, expectedFont, `fontSize captured for ${f.name}`);
        assert.equal(typeof f.color, "string");
        assert.ok(["left", "center", "right"].includes(f.align));
      }
    }
    assert.ok(emitted.length >= 10, `visible text inputs exported as form fields (got ${emitted.length})`);
  } finally {
    dom.window.close();
  }
});

test("④ aggressive elastic pagination on card-dense page reduces page count without tiny pages or cut text lines", () => {
  const sourceHeight = 6000, idealHeight = 800;
  const cardSpans = [];
  const lineSpans = [];
  const bounds = [];
  let y = 0;
  const heights = [520, 640, 480, 710, 560, 600, 530, 680, 470, 620, 590, 510];
  for (const h of heights) {
    cardSpans.push({ top: y, bottom: y + h, atomic: h < idealHeight * 0.95 });
    bounds.push(y, y + h);
    for (let ly = y + 10; ly + 20 <= y + h; ly += 30) lineSpans.push({ top: ly, bottom: ly + 20 });
    y += h;
  }
  const sh = y; // sum of heights = 6000? heights sum = 6610 -> use computed sh
  const p = planStructuredSlices(sh, idealHeight, bounds, 20, lineSpans, { softSpans: cardSpans });
  assert.equal(p.truncated, false);
  assert.equal(p.linesCut, 0, `protected text lines never cut: ${p.linesCut}`);
  const total = p.slices.reduce((s, x) => s + x.height, 0);
  assert.ok(Math.abs(total - sh) < 0.01, `full exact coverage of ${sh}: ${total}`);
  const interior = p.slices.slice(0, -1);
  for (const s of interior) assert.ok(s.height >= idealHeight * 0.45 - 1, `no tiny fragment page: ${s.height}`);
  for (const s of p.slices) assert.ok(s.height <= idealHeight * MAX_ELASTIC_SLICE_RATIO + 1e-6, `within elastic ceiling: ${s.height}`);
  const naturalPageBound = Math.ceil(sh / idealHeight); // ~9 pages
  assert.ok(p.slices.length <= naturalPageBound, `card-dense pagination avoids page-count explosion: ${p.slices.length} <= ${naturalPageBound}, heights=${JSON.stringify(p.slices.map(s => Math.round(s.height)))}`);
});
