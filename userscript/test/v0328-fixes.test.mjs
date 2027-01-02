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

test("v0.3.28 P1: link-only footer grid (div.lobby__about style) is kept whole", () => {
  const dom = new JSDOM(`<body style="margin:0">
    <div id="about">
      <a href="/about">关于 Lichess</a><a href="/faq">常见问题</a><a href="/contact">联系我们</a><a href="/app">移动应用</a>
      <a href="/tos">服务条款</a><a href="/privacy">隐私政策</a><a href="/source">源代码</a><a href="/ads">屏蔽广告</a>
      <div id="connect"><a>Mastodon</a><a>GitHub</a><a>Discord</a><a>Bluesky</a><a>YouTube</a><a>Twitch</a></div>
    </div>
  </body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  setRect(document.getElementById("about"), [0, 3000, 412, 86]);
  setRect(document.getElementById("connect"), [0, 3040, 412, 40]);
  const spans = collectCardKeepSpans(document, view, 412, 3200, 616, {});
  const footer = spans.find(s => Math.abs(s.top - 3000) <= 1 && Math.abs(s.bottom - 3086) <= 1);
  assert.ok(footer, `link footer kept whole: ${JSON.stringify(spans)}`);
  dom.window.close();
});

test("v0.3.28 P2 (elastic): 677px tail merges into one elastic page instead of two half-empty pages (uniform scale fit)", () => {
  const result = planStructuredSlices(677, 616, [], 20, [], {});
  assert.equal(result.slices.length, 1, JSON.stringify(result.slices));
  assert.deepEqual(result.slices.map(s => s.height), [677]);
  assert.ok(result.slices.every(s => s.height <= 616 * structured.MAX_ELASTIC_SLICE_RATIO));
  assert.equal(result.slices.reduce((sum, s) => sum + s.height, 0), 677);
});