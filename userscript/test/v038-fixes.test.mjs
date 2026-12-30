// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import structured from "./.build/structured.cjs";

const { planStructuredSlices, verticalFadeMask } = structured;

test("v0.3.8: verticalFadeMask parses calc() stop from real site markup", () => {
  const dom = new JSDOM(`<body><div id="mask"><div id="img"></div></div></body>`, { pretendToBeVisual: true });
  const win = dom.window;
  const maskEl = win.document.getElementById("mask");
  const imgEl = win.document.getElementById("img");
  maskEl.getBoundingClientRect = () => ({ left: 0, top: 0, width: 668, height: 1460, right: 668, bottom: 1460 });
  imgEl.getBoundingClientRect = () => ({ left: 0, top: 0, width: 668, height: 2442, right: 668, bottom: 2442 });
  const raw = "linear-gradient(rgb(0, 0, 0) 0px, rgb(0, 0, 0) calc(100% - 140px), rgba(0, 0, 0, 0))";
  win.getComputedStyle = (node) => ({
    maskImage: node === maskEl ? raw : "none",
    webkitMaskImage: "",
    maskSize: "100% 100%",
    maskRepeat: "no-repeat",
    maskPosition: "0% 0%",
    maskMode: "match-source",
  });
  const mask = verticalFadeMask(imgEl, win);
  assert.deepEqual(mask, { top: 0, bottom: 1460, fadeStart: 1320, fadeEnd: 1460 });
});

test("v0.3.8: verticalFadeMask bails out on stacked mask layers", () => {
  const dom = new JSDOM(`<body><div id="mask"><div id="img"></div></div></body>`, { pretendToBeVisual: true });
  const win = dom.window;
  const maskEl = win.document.getElementById("mask");
  const imgEl = win.document.getElementById("img");
  maskEl.getBoundingClientRect = () => ({ left: 0, top: 0, width: 668, height: 1460, right: 668, bottom: 1460 });
  imgEl.getBoundingClientRect = () => ({ left: 0, top: 0, width: 668, height: 2442, right: 668, bottom: 2442 });
  win.getComputedStyle = (node) => ({
    maskImage: node === maskEl ? "linear-gradient(rgb(0,0,0), transparent), linear-gradient(red, blue)" : "none",
    webkitMaskImage: "",
    maskSize: "100% 100%",
    maskRepeat: "no-repeat",
    maskPosition: "0% 0%",
    maskMode: "match-source",
  });
  assert.equal(verticalFadeMask(imgEl, win), null);
});

test("v0.3.8: verticalFadeMask treats 180deg/-180deg as to-bottom and rejects 0deg upward fades", () => {
  const dom = new JSDOM(`<body><div id="mask"><div id="img"></div></div></body>`, { pretendToBeVisual: true });
  const win = dom.window;
  const maskEl = win.document.getElementById("mask");
  const imgEl = win.document.getElementById("img");
  maskEl.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 300, right: 400, bottom: 300 });
  imgEl.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 300, right: 400, bottom: 300 });
  const stops = "rgb(0, 0, 0) 0%, rgb(0, 0, 0) 60%, rgba(0, 0, 0, 0) 100%";
  const maskFor = (direction) => {
    win.getComputedStyle = (node) => ({
      maskImage: node === maskEl ? `linear-gradient(${direction}, ${stops})` : "none",
      webkitMaskImage: "",
      maskSize: "100% 100%",
      maskRepeat: "no-repeat",
      maskPosition: "0% 0%",
      maskMode: "match-source",
    });
    return verticalFadeMask(imgEl, win);
  };
  const expected = { top: 0, bottom: 300, fadeStart: 180, fadeEnd: 300 };
  assert.deepEqual(maskFor("to bottom"), expected);
  assert.deepEqual(maskFor("180deg"), expected);
  assert.deepEqual(maskFor("-180deg"), expected);
  assert.equal(maskFor("0deg"), null);
  assert.equal(maskFor("90deg"), null);
});

test("v0.3.8 (elastic): footer exceeding idealHeight merges into elastic slice(s) with uniform scale fit (no bottom clip)", () => {
  const plan = planStructuredSlices(1040, 998, []);
  assert.equal(plan.slices.length, 1);
  assert.equal(plan.slices[0].height, 1040);
  assert.ok(plan.slices.every(s => s.height <= 998 * structured.MAX_ELASTIC_SLICE_RATIO));
  assert.equal(plan.slices.reduce((n, s) => n + s.height, 0), 1040);
  const over = planStructuredSlices(998 * 1.2, 998, []);
  assert.equal(over.slices.length, 1);
  assert.ok(over.slices.every(s => s.height <= 998 * structured.MAX_ELASTIC_SLICE_RATIO));
  assert.ok(Math.abs(over.slices.reduce((n, s) => n + s.height, 0) - 998 * 1.2) < 1e-6);
});
