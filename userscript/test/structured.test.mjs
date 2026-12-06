import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import structured from "../dist/structured.cjs";

const { androidColor, captureStructuredDocument, layoutStructuredElements } = structured;
const pixel = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNgYGBgAAAABQABeqhXUAAAAABJRU5ErkJggg==";

function rect(left, top, width, height) {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() { return this; } };
}

function mockLayout(document) {
  Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => 390 });
  Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => 390 });
  Object.defineProperty(document.body, "scrollHeight", { configurable: true, get: () => 200 });
  Object.defineProperty(document.defaultView, "innerWidth", { configurable: true, get: () => 390 });
  document.body.getBoundingClientRect = () => rect(0, 0, 390, 200);
  const paragraph = document.querySelector("p");
  const image = document.querySelector("img");
  paragraph.getBoundingClientRect = () => rect(0, 20, 390, 30);
  image.getBoundingClientRect = () => rect(12, 60, 50, 40);
  document.createRange = () => ({
    selectNodeContents() {},
    getClientRects() { return [rect(12, 25, 160, 20)]; },
  });
}

test("CSS colors retain alpha in Android color order", () => {
  assert.equal(androidColor("rgb(18, 52, 86)"), "#123456");
  assert.equal(androidColor("rgba(18, 52, 86, 0.5)"), "#80123456");
  assert.equal(androidColor("#1234"), "#44112233");
  assert.equal(androidColor("transparent"), null);
});

test("structured pagination keeps DOM order and assigns each text line once", () => {
  const elements = [
    { type: "rect", x: 0, y: 0, width: 390, height: 200, fill: "#FFFFFF", radius: 0 },
    { type: "text", text: "左栏先行", x: 10, y: 20, width: 100, height: 20, fontSize: 14, bold: false, italic: false, color: "#111111" },
    { type: "text", text: "右栏随后", x: 200, y: 20, width: 100, height: 20, fontSize: 14, bold: false, italic: false, color: "#111111" },
    { type: "image", ref: "img://cover", x: 10, y: 90, width: 100, height: 30, role: "image", fit: "cover", radius: 0 },
  ];
  const output = layoutStructuredElements(elements, [{ top: 0, height: 100 }, { top: 100, height: 100 }], 390);
  assert.equal(output.pages[0][1].text, "左栏先行");
  assert.equal(output.pages[0][2].text, "右栏随后");
  assert.equal(output.pages.flat().filter(element => element.type === "text").length, 2);
  const continued = output.pages.flat().filter(element => element.type === "image");
  assert.equal(continued.length, 2, "an image crossing a boundary remains one source image on each clipped page");
  assert.equal(continued[0].height, 30);
  assert.equal(continued[0].width, 100);
  assert.equal(continued[1].y, -10);
});

test("structured capture emits independent text, image and decoration rather than a page image", async () => {
  const dom = new JSDOM(`<body><p style="background:#fff;writing-mode:horizontal-tb;font-size:16px;color:#111">独立文本</p><img alt="cover" src="${pixel}"></body>`, {
    url: "https://example.test/", pretendToBeVisual: true,
  });
  const { document } = dom.window;
  mockLayout(document);
  const result = await captureStructuredDocument(document);
  assert.equal(result.contract.version, 2);
  assert.equal(result.contract.meta.layout, "structured");
  assert.equal(result.images.length, 1);
  const block = result.contract.pages[0].blocks[0];
  assert.equal(block.type, "layout");
  assert.deepEqual(block.elements.map(element => element.type), ["rect", "text", "image"]);
  assert.equal(block.elements[1].text, "独立文本");
  assert.equal(block.elements[2].role, "image");
  assert.equal(block.elements[2].width, 50, "the source image keeps its own element geometry");
  assert.ok(!(block.elements[2].width === block.sourceWidth && block.elements[2].height === block.sourceHeight));
  dom.window.close();
});

test("structured capture propagates cancellation before DOM traversal", async () => {
  const dom = new JSDOM("<main>Visible</main>", { url: "https://example.test/", pretendToBeVisual: true });
  await assert.rejects(captureStructuredDocument(dom.window.document, { shouldCancel: () => true }), /CANCELLED/);
  dom.window.close();
});
