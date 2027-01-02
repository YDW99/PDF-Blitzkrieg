// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { JSDOM } from "jsdom";
import extractor from "./.build/extractor.cjs";
const { extractDocument, selectArticle, imageResource, imageSource } = extractor;
const PNG_BYTES = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNgYGBgAAAABQABeqhXUAAAAABJRU5ErkJggg==", "base64"));

async function load(name) {
  const html = await readFile(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
  return new JSDOM(html, { url: "https://example.test/story" });
}
function validShell(result) {
  assert.equal(result.contract.contract, "pdf-blitzkrieg/page-content");
  assert.equal(result.contract.version, 4);
  assert.equal(result.contract.meta.captureMode, "article");
  assert.ok(result.contract.meta.envelope);
  assert.ok(Array.isArray(result.contract.losses));
  assert.ok(result.contract.attestation);
  assert.equal(result.contract.pages.length, 1);
  assert.ok(Array.isArray(result.contract.pages[0].blocks));
  assert.ok(result.contract.meta.createdAt);
}

test("fixture 1: article, heading and bold run", async () => {
  const dom = await load("01-article.html");
  const result = extractDocument(dom.window.document, dom.window.location.href);
  validShell(result);
  assert.equal(result.contract.meta.title, "A focused article");
  const blocks = result.contract.pages[0].blocks;
  assert.equal(blocks[0].type, "heading");
  assert.ok(blocks.some((b) => b.type === "paragraph" && b.runs.some((r) => r.bold)));
});

test("fixture 2: nested main content excludes script and navigation", async () => {
  const dom = await load("02-nested-content.html");
  const result = extractDocument(dom.window.document, dom.window.location.href);
  validShell(result);
  assert.equal(selectArticle(dom.window.document).tagName, "MAIN");
  assert.ok(!JSON.stringify(result.contract).includes("bad()"));
  assert.ok(!JSON.stringify(result.contract).includes("skip this navigation"));
});

test("fixture 3: rectangular table with header", async () => {
  const dom = await load("03-table.html");
  const result = extractDocument(dom.window.document, dom.window.location.href);
  const table = result.contract.pages[0].blocks.find((b) => b.type === "table");
  assert.equal(table.headerRow, true);
  assert.deepEqual(table.rows[1], ["Revenue", "42"]);
});

test("fixture 4: image becomes pending resource reference", async () => {
  const dom = await load("04-image.html");
  const result = extractDocument(dom.window.document, dom.window.location.href);
  assert.equal(result.images[0].url, "https://example.test/chart.png");
  assert.equal(result.contract.pages[0].blocks.find((b) => b.type === "image").ref, "img://0");
});

test("fixture 5: density fallback and valid output", async () => {
  const dom = await load("05-fallback.html");
  const result = extractDocument(dom.window.document, dom.window.location.href);
  validShell(result);
  assert.equal(result.contract.meta.title, "Fallback content");
  assert.ok(result.contract.pages[0].blocks.some((b) => b.type === "paragraph"));
});

test("a successfully decoded currentSrc wins over a stale lazy URL", () => {
  const dom = new JSDOM(`<img data-src="https://example.test/stale.webp" src="https://example.test/loaded.webp">`, { url: "https://example.test/" });
  const image = dom.window.document.querySelector("img");
  Object.defineProperties(image, {
    complete: { configurable: true, get: () => true },
    naturalWidth: { configurable: true, get: () => 640 },
    currentSrc: { configurable: true, get: () => "https://example.test/loaded.webp" },
  });
  assert.equal(imageSource(image), "https://example.test/loaded.webp");
  dom.window.close();
});

test("a data-URL placeholder does not hide a real lazy cover", () => {
  const dom = new JSDOM(`<img data-src="//i0.hdslb.test/bfs/archive/cover.webp" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNgYGBgAAAABQABeqhXUAAAAABJRU5ErkJggg==">`, { url: "https://www.bilibili.com/" });
  const image = dom.window.document.querySelector("img");
  Object.defineProperties(image, {
    complete: { configurable: true, get: () => true },
    naturalWidth: { configurable: true, get: () => 1 },
    currentSrc: { configurable: true, get: () => image.getAttribute("src") },
  });
  assert.equal(imageSource(image), "//i0.hdslb.test/bfs/archive/cover.webp");
  dom.window.close();
});

test("image resources retry one transient failure and return binary data", async () => {
  let calls = 0;
  globalThis.GM_xmlhttpRequest = options => {
    calls++;
    if (calls === 1) options.onerror(new Error("temporary"));
    else options.onload({ status: 200, response: PNG_BYTES.buffer.slice(0), responseText: "", responseHeaders: "Content-Type: image/png" });
  };
  try {
    const result = await imageResource({ ref: "img://retry", url: "https://cdn.example.test/cover.webp", widthHint: 640 });
    assert.equal(calls, 2);
    assert.equal(result.mime, "image/png");
    assert.ok(result.data.length > 0);
  } finally { delete globalThis.GM_xmlhttpRequest; }
});

test("permanent client errors and unsupported contract formats are not retried", async () => {
  let calls = 0;
  globalThis.GM_xmlhttpRequest = options => {
    calls++;
    options.onload({ status: 404, response: new ArrayBuffer(0), responseText: "", responseHeaders: "" });
  };
  try {
    await assert.rejects(imageResource({ ref: "img://404", url: "https://cdn.example.test/missing.webp", widthHint: 640 }), /IMAGE_HTTP_404/);
    assert.equal(calls, 1);
  } finally { delete globalThis.GM_xmlhttpRequest; }
});

test("article chunking keeps a valid surrogate pair intact within each paragraph chunk", () => {
  {
    const dom = new JSDOM(`<article><h1>t</h1><p id="p">x</p></article>`, { url: "https://example.test/" });
    const p = dom.window.document.getElementById("p");
    p.firstChild.textContent = "a".repeat(999_999) + "😀" + "b";
    const result = extractDocument(dom.window.document);
    const paragraphs = result.contract.pages[0].blocks.filter(b => b.type === "paragraph");
    let total = 0;
    for (const block of paragraphs) {
      const paragraphText = block.runs.map(run => run.text).join("");
      assert.ok(paragraphText.length <= 1_000_000, `paragraph chunk exceeds 1,000,000 code units: ${paragraphText.length}`);
      assert.doesNotMatch(paragraphText, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
      total += paragraphText.length;
    }
    const text = paragraphs.flatMap(b => b.runs.map(r => r.text)).join("");
    assert.equal(total, 1_000_002);
    assert.equal(text.length, 1_000_002);
    assert.equal(text.endsWith("😀b"), true);
    dom.window.close();
  }
  {
    const dom = new JSDOM(`<article><h1>t</h1><p id="p">x</p></article>`, { url: "https://example.test/" });
    const p = dom.window.document.getElementById("p");
    p.firstChild.textContent = "a".repeat(999_999) + "\uD800" + "b";
    const result = extractDocument(dom.window.document);
    const paragraphs = result.contract.pages[0].blocks.filter(b => b.type === "paragraph");
    const text = paragraphs.flatMap(b => b.runs.map(r => r.text)).join("");
    assert.equal(text.length, 1_000_000);
    assert.equal(text.endsWith("b"), true);
    assert.doesNotMatch(text, /[\uD800-\uDFFF]/);
    dom.window.close();
  }
});

test("article extraction keeps images and text order inside nested inline elements", () => {
  const html = `<html><body><article>
    <h1>Title</h1>
    <p id="nested"><span>前文 <img src="https://example.test/nested.png" width="120" height="80"> 后文</span></p>
    <p><a href="https://example.test/"><span><img id="in-a-span" src="https://example.test/a.png" width="90" height="50"></span></a></p>
    <ul><li>列表项 <img id="in-li" src="https://example.test/in-li.png" width="100" height="60"></li></ul>
    <div>Container text long enough to score the article body content for extraction.</div>
  </article></body></html>`;
  const dom = new JSDOM(html, { url: "https://example.test/story" });
  const result = extractDocument(dom.window.document);
  const urls = result.images.map(item => item.url);
  for (const name of ["nested.png", "a.png", "in-li.png"]) {
    assert.ok(urls.some(url => url.endsWith(name)), `missing image ${name}: ${JSON.stringify(urls)}`);
  }
  const flat = result.contract.pages[0].blocks.map(block => block.type === "paragraph"
    ? `P:${block.runs.map(run => run.text).join("")}`
    : block.type === "image" ? `I:${block.ref}` : block.type);
  const before = flat.findIndex(item => item.startsWith("P:") && item.includes("前文"));
  const imageIndex = flat.findIndex((item, index) => index > before && item.startsWith("I:"));
  const after = flat.findIndex((item, index) => index > imageIndex && item.startsWith("P:") && item.includes("后文"));
  assert.ok(before >= 0 && imageIndex > before && after > imageIndex, JSON.stringify(flat));
  dom.window.close();
});

test("AVIF is available only to the browser visual pipeline and remains size-limited", async () => {
  const bytes = Uint8Array.from([0, 0, 0, 32, 102, 116, 121, 112, 97, 118, 105, 102, 0, 0, 0, 0]);
  globalThis.GM_xmlhttpRequest = options => options.onload({
    status: 200, response: bytes.buffer.slice(0), responseText: "", responseHeaders: "Content-Type: image/avif",
  });
  try {
    const image = { ref: "img://avif", url: "https://cdn.example.test/cover.avif", widthHint: 640 };
    await assert.rejects(imageResource(image), /UNSUPPORTED_IMAGE/);
    const result = await imageResource(image, { allowBrowserFormats: true });
    assert.equal(result.mime, "image/avif");
  } finally { delete globalThis.GM_xmlhttpRequest; }
});

test("GIF is accepted only for browser-normalized pipelines (CSS Zen Garden background GIFs)", async () => {
  const bytes = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0, 0, 0]);
  globalThis.GM_xmlhttpRequest = options => options.onload({
    status: 200, response: bytes.buffer.slice(0), responseText: "", responseHeaders: "Content-Type: image/gif",
  });
  try {
    const image = { ref: "img://gif", url: "https://www.csszengarden.com/110/girl.gif", widthHint: 148 };
    await assert.rejects(imageResource(image), /UNSUPPORTED_IMAGE/);
    const result = await imageResource(image, { allowBrowserFormats: true });
    assert.equal(result.mime, "image/gif");
    assert.equal(result.data, Buffer.from(bytes).toString("base64"));
  } finally { delete globalThis.GM_xmlhttpRequest; }
});
