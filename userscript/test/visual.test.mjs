import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import visual from "../dist/visual.cjs";
import extractor from "../dist/extractor.cjs";

const { captureVisualDocument, planVisualSlices } = visual;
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

