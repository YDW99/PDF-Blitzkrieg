// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import structured from "./.build/structured.cjs";

const { captureStructuredDocument, cleanLinkDescription } = structured;
const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });

test("v0.3.33 P1: link descriptions strip CR and every control char the Android contract rejects", () => {
  const cleaned = cleanLinkDescription("新闻\r标题\u0000\u0008\u000B\u000C\u000E\u001F\u007F\n第二行\t尾");
  assert.equal(cleaned, "新闻标题\n第二行\t尾");
  for (const ch of cleaned) {
    const code = ch.charCodeAt(0);
    assert.equal(code < 0x09 || (code >= 11 && code <= 31) || code === 0x7f, false, `disallowed control U+${code.toString(16)}`);
  }
  assert.ok(cleanLinkDescription("长".repeat(600)).length <= 500);
});

test("v0.3.33 P2: an anchor whose aria-label contains CR yields a contract-safe link description", async () => {
  const dom = new JSDOM(`<body style="margin:0;background:#fff"><div style="font-size:16px"><a id="link" href="https://m.sohu.com/a/1" aria-label="新闻&#13;标题">新闻标题</a></div></body>`, {
    url: "https://m.sohu.com/", pretendToBeVisual: true,
  });
  const { document, window: view } = dom.window;
  for (const [node, key, val] of [
    [document.documentElement, "scrollWidth", 390], [document.body, "scrollWidth", 390],
    [document.body, "scrollHeight", 400], [view, "innerWidth", 390], [view, "innerHeight", 700],
  ]) Object.defineProperty(node, key, { configurable: true, get: () => val });
  document.body.getBoundingClientRect = () => rect(0, 0, 390, 400);
  const link = document.getElementById("link");
  link.getBoundingClientRect = () => rect(20, 20, 120, 24);
  link.getClientRects = () => [rect(20, 20, 120, 24)];
  document.createRange = () => ({
    selectNodeContents() {}, setStart() {}, setEnd() {},
    getClientRects() { return [rect(20, 20, 120, 24)]; },
    getBoundingClientRect() { return rect(20, 20, 120, 24); },
  });
  const result = await captureStructuredDocument(document, {});
  const links = result.contract.pages.flatMap(p => p.blocks.flatMap(b => b.links || []));
  assert.equal(links.length, 1);
  assert.equal(links[0].description, "新闻标题");
  assert.equal(links[0].description.includes("\r"), false);
  dom.window.close();
});
