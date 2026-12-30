// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import structured from "./.build/structured.cjs";

const { collectCardKeepSpans, planStructuredSlices } = structured;
const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });

function setRect(node, box) {
  node.getBoundingClientRect = () => rect(...box);
}

test("v0.3.27 P1: trailing 'more' link cluster stays with neighbouring link rows", () => {
  const dom = new JSDOM(`<body style="margin:0">
    <section id="streams">
      <a id="s1" class="stream" href="#">主播一 当前直播</a>
      <a id="s2" class="stream" href="#">主播二 当前直播</a>
      <a id="s3" class="stream" href="#">主播三 当前直播</a>
      <a id="more" class="more" href="#">主播 »</a>
    </section>
  </body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  setRect(document.getElementById("streams"), [0, 500, 400, 130]);
  setRect(document.getElementById("s1"), [0, 519, 400, 46]);
  setRect(document.getElementById("s2"), [0, 575, 400, 25]);
  setRect(document.getElementById("s3"), [0, 600, 400, 20]);
  setRect(document.getElementById("more"), [0, 624, 400, 18]);
  const spans = collectCardKeepSpans(document, view, 400, 700, 600, {});
  const tail = spans.find(s => s.top <= 576 && s.bottom >= 642);
  assert.ok(tail, `tail cluster should include last rows + 主播 »: ${JSON.stringify(spans)}`);
  assert.ok(tail.bottom - tail.top >= 44);
  dom.window.close();
});

test("v0.3.27 P2: feed row expands to include negative-margin marker and enclosing card top", () => {
  const dom = new JSDOM(`<body style="margin:0">
    <div id="card" style="background-color:#ffffff;border-top-left-radius:12px;width:400px">
      <div id="updates">
        <div id="u1" class="daily-feed__update"><img id="marker" src="x.png"><div>2026 Winter Marathon starts now</div></div>
        <div id="u2" class="daily-feed__update"><img id="marker2" src="x.png"><div>Second update body</div></div>
      </div>
    </div>
  </body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  setRect(document.getElementById("card"), [0, 1138, 400, 300]);
  setRect(document.getElementById("updates"), [0, 1160, 400, 270]);
  setRect(document.getElementById("u1"), [0, 1166, 400, 104]);
  setRect(document.getElementById("marker"), [10, 1152, 32, 32]);
  setRect(document.getElementById("u2"), [0, 1285, 400, 104]);
  setRect(document.getElementById("marker2"), [10, 1271, 32, 32]);
  const spans = collectCardKeepSpans(document, view, 400, 1500, 600, {});
  const row = spans.find(s => s.top <= 1138 && s.bottom >= 1270);
  assert.ok(row, `feed row span should start at card top 1138 and include the row: ${JSON.stringify(spans)}`);
  dom.window.close();
});

test("v0.3.27 P3: large square board card is marked atomic", () => {
  const dom = new JSDOM(`<body style="margin:0">
    <div id="tv" style="width:400px">
      <div>Mariano_Nelson_II 2826 0:30</div>
      <cg-board id="board"></cg-board>
      <div>GM Tintirito 2964 0:26</div>
    </div>
  </body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  setRect(document.getElementById("tv"), [0, 180, 400, 460]);
  setRect(document.getElementById("board"), [0, 210, 410, 410]);
  const spans = collectCardKeepSpans(document, view, 412, 2000, 600, {});
  const atomic = spans.find(s => s.atomic);
  assert.ok(atomic, `board card must be atomic: ${JSON.stringify(spans)}`);
  assert.ok(atomic.top <= 181 && atomic.bottom >= 639, `atomic span covers the whole TV card: ${JSON.stringify(atomic)}`);
  dom.window.close();
});

test("v0.3.27 P4 (#36): planner retreats before an atomic board rather than exceeding idealHeight", () => {
  const result = planStructuredSlices(1100, 600, [100, 210, 700, 1000], 20, [], {
    softSpans: [{ top: 220, bottom: 640, atomic: true }],
  });
  // Elastic policy: [0, 640] completes atomic board on page 1 with mild elastic stretch (no tiny 220px retreat page).
  assert.ok(result.slices.every(s => s.height <= 600 * structured.MAX_ELASTIC_SLICE_RATIO), `within elastic cap: ${JSON.stringify(result.slices)}`);
  assert.equal(result.slices.reduce((s, x) => s + x.height, 0), 1100);
  const cutsAtomic = result.slices.slice(0, -1).some(s => {
    const cut = s.top + s.height;
    return cut > 220.5 && cut < 639.5;
  });
  assert.equal(cutsAtomic, false, `atomic card still stays whole (no cut inside atomic span): ${JSON.stringify(result.slices)}`);
  for (let i = 1; i < result.slices.length; i++) {
    assert.equal(result.slices[i].top, result.slices[i - 1].top + result.slices[i - 1].height);
  }
  assert.equal(result.slices.reduce((sum, s) => sum + s.height, 0), 1100);
});