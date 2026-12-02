import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { JSDOM } from "jsdom";
import extractor from "../dist/extractor.cjs";
const { extractDocument, selectArticle } = extractor;

async function load(name) {
  const html = await readFile(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
  return new JSDOM(html, { url: "https://example.test/story" });
}
function validShell(result) {
  assert.equal(result.contract.contract, "pdf-blitzkrieg/page-content");
  assert.equal(result.contract.version, 1);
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
