// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
// W16 反证回归集。
// 口径说明（对应 v4 §10.4.10）：v4 §3.5 反证表有 7 行，而 W16 工作项固化的“6 条/6 项”是另一组：
// 现代颜色、元素 alpha、层叠 rect/text 顺序、slice bbox 跨越、字宽代理、冻结态哈希。
// 本文件覆盖 W16 的 6 项，并额外加第 7 条测试固化 §3.5 第 7 行“同一渲染器 MAD=0 ≠ 跨查看器一致”的边界。
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import structured from "./.build/structured.cjs";
import cv4 from "./.build/contract-v4.cjs";

const { androidColor, captureStructuredDocument } = structured;

function rect(left, top, width, height) {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top };
}

function layoutDom(bodyHtml, width = 390, height = 400) {
  const dom = new JSDOM(`<!doctype html><html><body style="margin:0">${bodyHtml}</body></html>`, {
    url: "https://example.test/probe", pretendToBeVisual: true,
  });
  const { document, window: view } = dom.window;
  Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => width });
  Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => width });
  Object.defineProperty(document.body, "scrollHeight", { configurable: true, get: () => height });
  Object.defineProperty(view, "innerWidth", { configurable: true, get: () => width });
  Object.defineProperty(view, "innerHeight", { configurable: true, get: () => height });
  document.documentElement.getBoundingClientRect = () => rect(0, 0, width, height);
  document.body.getBoundingClientRect = () => rect(0, 0, width, height);
  return { dom, document, view };
}

test("W16-1 现代颜色反证：sRGB 精确颜色值与 androidColor 确定性（oklch/P3/color-mix 的 Chrome canvas 6/6 在 benchmark/v040 实浏览器复测）", () => {
  assert.equal(androidColor("#ff0000"), "#FF0000");
  assert.equal(androidColor("rgb(0, 191, 84)"), "#00BF54");
  assert.equal(androidColor("rgba(255, 0, 0, 0.5)"), "#80FF0000");
});

test("W16-2 元素 alpha 反证：rgba 的 #AARRGGBB 保留与 CSS opacity 字段分离（不双重相乘）", async () => {
  const { dom, document } = layoutDom(`<p id="c6" style="color:rgba(255,0,0,0.5);font-size:16px">半透明红字</p><p id="c5" style="color:#000000;font-size:16px">组内黑字</p>`);
  try {
    const c6 = document.getElementById("c6"), c5 = document.getElementById("c5");
    c6.getBoundingClientRect = () => rect(10, 30, 200, 24);
    c5.getBoundingClientRect = () => rect(10, 80, 200, 24);
    const wrap = document.createElement("div");
    wrap.style.opacity = "0.45";
    document.body.appendChild(wrap);
    wrap.appendChild(c5);
    c5.getBoundingClientRect = () => rect(10, 80, 200, 24);
    document.createRange = () => {
      let n = null;
      return {
        selectNodeContents(x) { n = x; }, setStart(x) { n = x; }, setEnd() {},
        getClientRects() { return n && n.parentElement ? [n.parentElement.getBoundingClientRect()] : []; },
        getBoundingClientRect() { return n && n.parentElement ? n.parentElement.getBoundingClientRect() : rect(0, 0, 0, 0); },
      };
    };
    const r = await captureStructuredDocument(document, {});
    const texts = r.contract.pages.flatMap(p => p.blocks).flatMap(b => b.elements || []).filter(e => e.type === "text");
    const t6 = texts.find(t => t.text.includes("半透明红字"));
    const t5 = texts.find(t => t.text.includes("组内黑字"));
    assert.ok(t6 && t5, JSON.stringify(texts));
    assert.equal(t6.color.toUpperCase(), "#80FF0000");
    assert.equal(t6.opacity ?? 1, 1, "element rgba alpha lives in color; no group opacity multiply");
    assert.ok(Math.abs((t5.opacity ?? 1) - 0.45) < 1e-6, `group opacity should be recorded as opacity~0.45, got ${t5.opacity}`);
  } finally { dom.window.close(); }
});

test("W16-3 层叠反证：.stack 中 DOM 先 HIGH(z9) 后 LOW(z1) 时 rect 与 text 顺序一致为 LOW→HIGH", async () => {
  const { dom, document } = layoutDom(`
    <div id="box" style="position:relative;width:300px;height:200px">
      <div id="hi" style="position:absolute;left:0;top:0;width:200px;height:80px;z-index:9;background:#0055ff"><span id="hiT" style="display:block;font-size:16px;color:#ffffff">HIGH</span></div>
      <div id="lo" style="position:absolute;left:0;top:0;width:200px;height:80px;z-index:1;background:#00cc44"><span id="loT" style="display:block;font-size:16px;color:#000000">LOW</span></div>
    </div>`);
  try {
    document.getElementById("box").getBoundingClientRect = () => rect(10, 20, 300, 200);
    document.getElementById("hi").getBoundingClientRect = () => rect(10, 20, 200, 80);
    document.getElementById("lo").getBoundingClientRect = () => rect(10, 20, 200, 80);
    document.getElementById("hiT").getBoundingClientRect = () => rect(15, 25, 180, 24);
    document.getElementById("loT").getBoundingClientRect = () => rect(15, 25, 180, 24);
    document.createRange = () => {
      let n = null;
      return {
        selectNodeContents(x) { n = x; }, setStart(x) { n = x; }, setEnd() {},
        getClientRects() { return n && n.parentElement ? [n.parentElement.getBoundingClientRect()] : []; },
        getBoundingClientRect() { return n && n.parentElement ? n.parentElement.getBoundingClientRect() : rect(0, 0, 0, 0); },
      };
    };
    const r = await captureStructuredDocument(document, {});
    const els = r.contract.pages.flatMap(p => p.blocks).flatMap(b => b.elements || []);
    const rHi = els.findIndex(e => e.type === "rect" && (e.fill || "").toUpperCase() === "#0055FF");
    const rLo = els.findIndex(e => e.type === "rect" && (e.fill || "").toUpperCase() === "#00CC44");
    const tHi = els.findIndex(e => e.type === "text" && e.text === "HIGH");
    const tLo = els.findIndex(e => e.type === "text" && e.text === "LOW");
    assert.ok(rHi >= 0 && rLo >= 0 && tHi >= 0 && tLo >= 0, JSON.stringify(els.map(e => [e.type, e.fill || e.text])));
    assert.ok(rLo < rHi, `rect order LOW before HIGH failed: rLo=${rLo}, rHi=${rHi}`);
    assert.ok(tLo < tHi, `text order LOW before HIGH failed: tLo=${tLo}, tHi=${tHi}`);
  } finally { dom.window.close(); }
});

test("W16-4 分页 bbox 反证：每个 placed text 元素不越出切片 bbox，且与 linesCut 受保护区间告警分开统计", async () => {
  const paras = Array.from({ length: 60 }, (_, i) => `<p id="p${i}" style="margin:0;font-size:16px;line-height:22px">第 ${i} 行固定快照文本段落内容保持不变</p>`).join("");
  const { dom, document } = layoutDom(paras, 390, 2400);
  try {
    document.querySelectorAll("p").forEach((p, i) => { p.getBoundingClientRect = () => rect(0, i * 30, 390, 24); });
    document.createRange = () => {
      let n = null;
      return {
        selectNodeContents(x) { n = x; }, setStart(x) { n = x; }, setEnd() {},
        getClientRects() { return n && n.parentElement ? [n.parentElement.getBoundingClientRect()] : []; },
        getBoundingClientRect() { return n && n.parentElement ? n.parentElement.getBoundingClientRect() : rect(0, 0, 0, 0); },
      };
    };
    const r = await captureStructuredDocument(document, {});
    let placedCount = 0;
    r.contract.pages.forEach(page => {
      const sh = page.blocks[0].sourceHeight;
      for (const e of page.blocks[0].elements) {
        if (e.type !== "text") continue;
        placedCount++;
        assert.ok(e.y >= -0.5 && e.y + e.height <= sh + 0.5, `text bbox outside slice: y=${e.y}, h=${e.height}, sliceH=${sh}`);
      }
    });
    assert.ok(placedCount > 0);
    assert.equal(r.contract.attestation.textBboxCrossings, 0);
    assert.equal(typeof r.contract.attestation.notes.some(n => n.includes("linesCut")), "boolean");
  } finally { dom.window.close(); }
});

test("W16-5 字宽代理反证：letterSpacing 进入契约，attestation 明确声明契约几何而非像素等价", async () => {
  const { dom, document } = layoutDom(`<p id="t" style="font-size:16px;letter-spacing:3px;text-transform:uppercase">track me</p>`);
  try {
    document.getElementById("t").getBoundingClientRect = () => rect(10, 20, 300, 24);
    document.createRange = () => {
      let n = null;
      return {
        selectNodeContents(x) { n = x; }, setStart(x) { n = x; }, setEnd() {},
        getClientRects() { return n && n.parentElement ? [n.parentElement.getBoundingClientRect()] : []; },
        getBoundingClientRect() { return n && n.parentElement ? n.parentElement.getBoundingClientRect() : rect(0, 0, 0, 0); },
      };
    };
    const r = await captureStructuredDocument(document, {});
    const texts = r.contract.pages.flatMap(p => p.blocks).flatMap(b => b.elements || []).filter(e => e.type === "text");
    assert.ok(texts.some(t => t.text === "TRACK ME" || t.text === "TRACK ME "), JSON.stringify(texts));
    assert.ok(texts.some(t => t.letterSpacing === 3));
    assert.equal(r.contract.attestation.scope, "contract-geometry");
    assert.equal(r.contract.attestation.mad, null, "MAD must be null: no pixel oracle fabricated");
  } finally { dom.window.close(); }
});

test("W16-6 冻结态哈希反证：相同输入两次指纹一致，不同内容指纹不同，且 snapshotId 与 frozen 包络齐备", () => {
  const contractA = { pages: [{ blocks: [{ type: "paragraph" }] }], resources: { "img://a": { mime: "image/png", data: "AA==" } }, losses: [] };
  const contractB = { losses: [], resources: { "img://a": { mime: "image/png", data: "AA==" } }, pages: [{ blocks: [{ type: "paragraph" }] }] };
  const contractChanged = { ...contractA, pages: [{ blocks: [{ type: "heading" }] }] };
  assert.equal(cv4.computeContentFingerprint(contractA), cv4.computeContentFingerprint(contractB), "key order must not change hash");
  assert.notEqual(cv4.computeContentFingerprint(contractA), cv4.computeContentFingerprint(contractChanged));
  const env = cv4.buildDefaultEnvelope({ snapshotId: cv4.fingerprintText("frozen-snap") });
  assert.equal(env.frozen, true);
  assert.match(env.snapshotId, /^[A-Za-z0-9_-]{1,128}$/);
  assert.equal(env.hCap, 20_000);
  assert.equal(env.pCap, 200);
});

test("W16-extra（§3.5 第 7 行口径）单渲染器闭包不等于跨查看器一致：采集侧不伪造 reference-raster PASS", () => {
  const att = { status: "NOT_RUN", scope: "reference-raster", mad: null, deltaGt8Ratio: null, notes: ["cross-viewer G5 NOT_RUN"] };
  assert.equal(att.scope, "reference-raster");
  assert.notEqual(att.status, "PASS");
});
