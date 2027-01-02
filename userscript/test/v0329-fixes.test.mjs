// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import test from "node:test";
import assert from "node:assert/strict";
import structured from "./.build/structured.cjs";

const { planStructuredSlices } = structured;

test("v0.3.29 P1 (#36): non-overflow planner keeps atomic boards uncut while capping every slice at idealHeight", () => {
  const ideal = 616;
  const source = 3092;
  // Mirrors the v0.3.28 lichess sample: page 3 ends at the 44h feed card (1601) because the next
  // feed card (1601..1765, short/atomic) misses the page; greedy then slices the TV board
  // (2004..2430, atomic) on page 4 and leaves a near-empty page 6.
  const softSpans = [
    { top: 547, bottom: 630 }, { top: 630, bottom: 710 }, { top: 710, bottom: 790 },
    { top: 1128, bottom: 1220 },
    { top: 1220, bottom: 1335 }, { top: 1335, bottom: 1420 },
    { top: 1420, bottom: 1510 }, { top: 1510, bottom: 1601 },
    { top: 1601, bottom: 1765 },
    { top: 1765, bottom: 1880 }, { top: 1880, bottom: 1975 }, { top: 1975, bottom: 2040 },
    { top: 2004, bottom: 2430, atomic: true },
    { top: 2430, bottom: 2871, atomic: true },
    { top: 2871, bottom: 2985 }, { top: 2985, bottom: 3092 },
  ];
  const plan = planStructuredSlices(source, ideal, [547, 1128, 1601, 2040, 2900, 2985, 3092], 100, [], { softSpans });
  assert.ok(plan.slices.length >= 2 && plan.slices.length <= 7, JSON.stringify(plan.slices));
  assert.equal(plan.slices.reduce((sum, s) => sum + s.height, 0), source);
  assert.equal(plan.linesCut, 0);
  for (let i = 0; i < plan.slices.length; i++) {
    const slice = plan.slices[i];
    assert.ok(slice.height <= ideal * structured.MAX_ELASTIC_SLICE_RATIO, `slice height within elastic cap: ${JSON.stringify(slice)}`);
    if (i > 0) assert.equal(slice.top, plan.slices[i - 1].top + plan.slices[i - 1].height, "contiguous slices");
    const cut = slice.top + slice.height;
    for (const span of softSpans.filter(s => s.atomic)) {
      assert.ok(!(cut > span.top + 0.5 && cut < span.bottom - 0.5), `slice cut ${cut} splits atomic span ${JSON.stringify(span)}`);
    }
  }
});

test("v0.3.29 P2: if an atomic card starts before the fill minimum and misses the elastic limit, retreat to its top instead of slicing it", () => {
  // Card 100..700 fits a page of its own (600) but from the top of the document it ends 700,
  // just past 600*1.14 = 684, and its top is below the 0.72 fill minimum (432).
  const plan = planStructuredSlices(1300, 600, [], 20, [], {
    softSpans: [{ top: 100, bottom: 700, atomic: true }],
  });
  assert.equal(plan.slices[0].top, 0);
  // Elastic policy avoids tiny retreat page by placing the atomic card whole inside one elastic page [0, 700].
  assert.ok(plan.slices[0].height >= 699.5, `atomic card kept whole in first page without tiny retreat: ${JSON.stringify(plan.slices)}`);
  for (const slice of plan.slices.slice(0, -1)) {
    const cut = slice.top + slice.height;
    assert.ok(cut <= 100.5 || cut >= 699.5, `never cuts inside atomic span: ${JSON.stringify(plan.slices)}`);
  }
});
