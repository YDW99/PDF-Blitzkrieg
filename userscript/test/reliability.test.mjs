// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import extractor from "./.build/extractor.cjs";
import readiness from "./.build/readiness.cjs";

const { extractDocument } = extractor;
const { preparePage, promoteLazyImages } = readiness;

test("bounded page preparation activates lazy content and restores scroll", async () => {
  const dom = new JSDOM(`<main><h1>Long article</h1><p>Intro</p><img data-original="https://example.com/full.png"><div id="lazy"></div></main>`, {
    url: "https://example.com/article", pretendToBeVisual: true,
  });
  const { document } = dom.window;
  const view = document.defaultView;
  let scrollCount = 0;
  let scrollPosition = 37;
  Object.defineProperty(view, "scrollY", { configurable: true, get: () => scrollPosition });
  Object.defineProperty(document.documentElement, "scrollHeight", { configurable: true, get: () => 400 });
  view.innerHeight = 100;
  view.scrollTo = (_x, y) => {
    scrollPosition = y;
    scrollCount++;
    if (scrollCount === 1) document.querySelector("img").src = "https://example.com/full.png";
    if (scrollCount === 2) document.querySelector("#lazy").textContent = "Dynamically loaded body copy";
  };
  const result = await preparePage(document, { maxRounds: 6, stableRounds: 1, budgetMs: 500, stepDelayMs: 1, mutationQuietMs: 1, imageQuietMs: 1 });
  assert.equal(result.scrollRounds > 0, true);
  assert.equal(result.mutations > 0, true);
  assert.equal(scrollPosition, 37);
  assert.equal(document.querySelector("img").src, "https://example.com/full.png");
  assert.equal(document.querySelector("#lazy").textContent, "Dynamically loaded body copy");
  dom.window.close();
});

test("extractor reads common lazy URLs and excludes hidden placeholders", () => {
  const dom = new JSDOM(`<article>
    <h1>Report</h1><div>Body copy outside a paragraph.</div>
    <p hidden>Secret placeholder</p><p aria-hidden="true">Screen reader hidden duplicate</p>
    <img data-original="https://example.com/original.png" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==">
    <img srcset="https://example.com/small.png 1x, https://example.com/large.png 2x" src="https://example.com/fallback.png">
  </article>`, { url: "https://example.com/" });
  const result = extractDocument(dom.window.document);
  const text = JSON.stringify(result.contract.pages[0].blocks);
  assert.match(text, /Body copy outside a paragraph/);
  assert.doesNotMatch(text, /Secret placeholder|Screen reader hidden duplicate/);
  assert.equal(result.images[0].url, "https://example.com/original.png");
  assert.equal(result.images[1].url, "https://example.com/large.png");
  dom.window.close();
});

test("preparation remains bounded when a page grows forever", async () => {
  const dom = new JSDOM(`<main><p>Start</p></main>`, { url: "https://example.com/", pretendToBeVisual: true });
  const { document } = dom.window;
  const view = document.defaultView;
  let height = 100;
  let position = 0;
  Object.defineProperty(view, "scrollY", { configurable: true, get: () => position });
  Object.defineProperty(document.documentElement, "scrollHeight", { configurable: true, get: () => height });
  view.innerHeight = 100;
  view.scrollTo = (_x, y) => {
    position = y;
    height += 100;
    const paragraph = document.createElement("p");
    paragraph.textContent = "More";
    document.querySelector("main").append(paragraph);
  };
  const result = await preparePage(document, { maxRounds: 3, stableRounds: 2, budgetMs: 500, stepDelayMs: 1, mutationQuietMs: 1, imageQuietMs: 1 });
  assert.equal(result.scrollRounds, 3);
  assert.equal(result.truncated, true);
  assert.equal(position, 0);
  dom.window.close();
});


test("page preparation honors cancellation and still restores scroll", async () => {
  const dom = new JSDOM(`<main><p>Body</p></main>`, { url: "https://example.com/", pretendToBeVisual: true });
  const { document } = dom.window;
  const view = document.defaultView;
  let position = 22;
  let scrolls = 0;
  Object.defineProperty(view, "scrollY", { configurable: true, get: () => position });
  Object.defineProperty(document.documentElement, "scrollHeight", { configurable: true, get: () => 500 });
  view.innerHeight = 100;
  view.scrollTo = (_x, y) => { position = y; scrolls++; };
  await assert.rejects(preparePage(document, {
    maxRounds: 4, stableRounds: 1, budgetMs: 500, stepDelayMs: 1, mutationQuietMs: 1, imageQuietMs: 1,
    shouldCancel: () => scrolls > 1,
  }), /CANCELLED/);
  assert.equal(position, 22);
  dom.window.close();
});

test("a completed broken image can still be promoted from data-src", () => {
  const dom = new JSDOM(`<img data-src="https://i0.hdslb.test/bfs/archive/cover.webp" src="https://cdn.example.test/expired.webp">`, { url: "https://www.bilibili.com/" });
  const image = dom.window.document.querySelector("img");
  Object.defineProperties(image, {
    complete: { configurable: true, get: () => true },
    naturalWidth: { configurable: true, get: () => 0 },
    currentSrc: { configurable: true, get: () => image.getAttribute("src") },
  });
  promoteLazyImages(dom.window.document);
  assert.equal(image.getAttribute("src"), "https://i0.hdslb.test/bfs/archive/cover.webp");
  assert.equal(image.loading, "eager");
  dom.window.close();
});
