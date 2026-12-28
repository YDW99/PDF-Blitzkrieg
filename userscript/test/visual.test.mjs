// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import visual from "./.build/visual.cjs";
import extractor from "./.build/extractor.cjs";

const { captureVisualDocument, planVisualSlices, layoutVisualTextRuns } = visual;
const { extractDocument } = extractor;

function assertContinuous(plan) {
  assert.ok(plan.slices.length > 0);
  assert.equal(plan.slices[0].top, 0);
  for (let index = 1; index < plan.slices.length; index++) {
    const previous = plan.slices[index - 1];
    assert.equal(plan.slices[index].top, previous.top + previous.height);
  }
}

test("visual slices prefer element bottoms and remain continuous", () => {
  const plan = planVisualSlices(500, 2000, [700, 1400, 1900]);
  assertContinuous(plan);
  assert.deepEqual(plan.slices, [
    { top: 0, height: 700 },
    { top: 700, height: 700 },
    { top: 1400, height: 600 },
  ]);
  assert.equal(plan.truncated, false);
});

test("visual slices use the A4 content ratio without boundaries", () => {
  const plan = planVisualSlices(400, 1000, []);
  assertContinuous(plan);
  assert.equal(plan.slices.length, 2);
  assert.ok(Math.abs(plan.slices[0].height - 400 * 746 / 499) < 0.0001);
  assert.equal(plan.slices[0].top + plan.slices[0].height + plan.slices[1].height, 1000);
});

test("visual slices do not emit a tiny trailing page", () => {
  const plan = planVisualSlices(500, 748, [741]);
  assertContinuous(plan);
  assert.equal(plan.slices.length, 1);
  assert.equal(plan.slices[0].height, 748);
});

test("visual slices enforce the page cap and report truncation", () => {
  const plan = planVisualSlices(500, 5000, [], 2);
  assertContinuous(plan);
  assert.equal(plan.slices.length, 2);
  assert.equal(plan.truncated, true);
  assert.ok(plan.slices[1].top + plan.slices[1].height < 5000);
});

test("visual slice planning rejects empty dimensions and normalizes an invalid cap", () => {
  assert.throws(() => planVisualSlices(0, 100, []), /EMPTY_PAGE/);
  assert.throws(() => planVisualSlices(500, Number.NaN, []), /EMPTY_PAGE/);
  assert.equal(planVisualSlices(500, 5000, [], Number.NaN).slices.length, 7);
  assert.equal(planVisualSlices(500, 5000, [], 0).slices.length, 1);
});

test("visual text lines are assigned once and clipped into their owning slice", () => {
  const run = (text, y, extra = {}) => ({ text, x: 12, y, width: 120, height: 20, fontSize: 16, bold: false, ...extra });
  const laidOut = layoutVisualTextRuns([
    run("第一行", 20),
    run("第二行", 120),
    run("跨页行", 90),
    run("横向裁切", 30, { x: -5, width: 40 }),
    run("页面之外", 250),
  ], [{ top: 0, height: 100 }, { top: 100, height: 100 }], 390);
  assert.equal(laidOut.slices[0].filter(item => item.text === "第一行").length, 1);
  assert.equal(laidOut.slices[1].filter(item => item.text === "第二行").length, 1);
  assert.equal(laidOut.slices.flat().filter(item => item.text === "跨页行").length, 1);
  const straddler = laidOut.slices[1].find(item => item.text === "跨页行");
  assert.equal(straddler.y, 0);
  assert.equal(straddler.height, 10);
  assert.deepEqual(laidOut.slices[0].find(item => item.text === "横向裁切"), {
    text: "横向裁切", x: 0, y: 30, width: 35, height: 20, fontSize: 16, bold: false,
  });
  assert.equal(laidOut.truncated, true, "text beyond the captured pages must be reported");
});

test("visual text layout enforces per-slice and per-run budgets with a warning signal", () => {
  const runs = Array.from({ length: 2001 }, (_, index) => ({
    text: `行${index}`, x: 0, y: index * 2, width: 50, height: 2, fontSize: 10, bold: false,
  }));
  runs[0].text = "字".repeat(2001);
  const laidOut = layoutVisualTextRuns(runs, [{ top: 0, height: 5000 }], 390);
  assert.equal(laidOut.slices[0].length, 2000);
  assert.equal(laidOut.slices[0][0].text.length, 2000);
  assert.equal(laidOut.truncated, true);
});

test("visual text per-slice budget does not drop text from later slices", () => {
  const runs = Array.from({ length: 2002 }, (_, index) => ({
    text: `行${index}`, x: 0, y: index === 2001 ? 150 : 0, width: 50, height: 10, fontSize: 10, bold: false,
  }));
  const laidOut = layoutVisualTextRuns(runs, [{ top: 0, height: 100 }, { top: 100, height: 100 }], 390);
  assert.equal(laidOut.slices[0].length, 2000);
  assert.equal(laidOut.slices[1].length, 1);
  assert.equal(laidOut.slices[1][0].text, "行2001");
  assert.equal(laidOut.truncated, true);
});

test("visual text layout rejects non-finite geometry instead of emitting invalid PDF operations", () => {
  const laidOut = layoutVisualTextRuns([
    { text: "bad", x: Number.NaN, y: 1, width: 20, height: 10, fontSize: 10, bold: false },
    { text: "   ", x: 1, y: 1, width: 20, height: 10, fontSize: 10, bold: false },
  ], [{ top: 0, height: 100 }], 390);
  assert.deepEqual(laidOut.slices, [[]]);
  assert.equal(laidOut.truncated, true);
});

test("visual capture propagates cancellation before cloning or rasterization", async () => {
  const dom = new JSDOM("<main>Visible portal content</main>", { url: "https://example.test/", pretendToBeVisual: true });
  const { document } = dom.window;
  Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => 390 });
  Object.defineProperty(document.documentElement, "scrollHeight", { configurable: true, get: () => 900 });
  Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => 390 });
  Object.defineProperty(document.body, "scrollHeight", { configurable: true, get: () => 900 });
  await assert.rejects(captureVisualDocument(document, { shouldCancel: () => true }), /CANCELLED/);
  dom.window.close();
});

test("article extraction explicitly identifies its non-visual layout", () => {
  const dom = new JSDOM("<article><h1>Article</h1><p>Readable body text that remains available in article mode.</p></article>", { url: "https://example.test/" });
  const result = extractDocument(dom.window.document);
  assert.equal(result.contract.meta.layout, "article");
  assert.equal(result.contract.pages.length, 1);
  dom.window.close();
});


test("textNodeLines splits by vertical line position rather than non-monotonic client rect count", () => {
  const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top,  });
  const dom = new JSDOM("<p>仓库abc.def ghij</p>", { pretendToBeVisual: true });
  const text = dom.window.document.querySelector("p").firstChild;
  // Simulate a visual line producing multiple client rects (mixed CJK/Latin fonts), two lines total.
  const segments = [
    { start: 0, end: 4, rects: [rect(10, 20, 30, 18), rect(40, 20, 25, 18)] },
    { start: 4, end: 11, rects: [rect(10, 44, 40, 18), rect(50, 44, 35, 18)] },
  ];
  let start = 0, end = text.textContent.length;
  dom.window.document.createRange = () => ({
    selectNodeContents() { start = 0; end = text.textContent.length; },
    setStart(_n, s) { start = s; },
    setEnd(_n, e) { end = e; },
    getClientRects() {
      const out = [];
      for (const seg of segments) {
        const a = Math.max(start, seg.start), b = Math.min(end, seg.end);
        if (b <= a) continue;
        // Return both font-run rects for a line once any non-trivial part is inside.
        out.push(...seg.rects);
      }
      return out;
    },
  });
  const { textNodeLines } = visual;
  const result = textNodeLines(dom.window.document, text, {});
  assert.equal(result.lines.length, 2, JSON.stringify(result.lines.map(l => l.text)));
  assert.ok(result.lines[0].rect.width >= 55, `line width must union all font runs, got ${result.lines[0].rect.width}`);
  assert.equal(result.lines.map(l => l.text).join("").replace(/\s+/g, ""), "仓库abc.defghij");
  assert.ok(result.lines[0].rect.top < result.lines[1].rect.top);
  dom.window.close();
});
