import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import structured from "../dist/structured.cjs";

const { androidColor, captureStructuredDocument, layoutStructuredElements, collectStructuredLinks, layoutStructuredLinks } = structured;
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
  assert.equal(result.contract.version, 3);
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

test("collectStructuredLinks resolves relative URLs via document.baseURI", () => {
  const dom = new JSDOM(`<body><a href="/path?query=1">link</a></body>`, { url: "https://example.test/page", pretendToBeVisual: true });
  const { document } = dom.window;
  const view = dom.window;
  const anchor = document.querySelector("a");
  anchor.getBoundingClientRect = () => rect(10, 10, 100, 20);
  const result = collectStructuredLinks(document, view, 390, 200);
  assert.equal(result.links.length, 1);
  assert.equal(result.links[0].action.type, "uri");
  assert.equal(result.links[0].action.uri, "https://example.test/path?query=1");
  dom.window.close();
});

test("collectStructuredLinks converts same-document #fragment to goto destination", () => {
  const dom = new JSDOM(`<body><a href="#target">jump</a><div id="target">target</div></body>`, { url: "https://example.test/page", pretendToBeVisual: true });
  const { document } = dom.window;
  const view = dom.window;
  const anchor = document.querySelector("a");
  const target = document.getElementById("target");
  anchor.getBoundingClientRect = () => rect(10, 10, 100, 20);
  target.getBoundingClientRect = () => rect(10, 150, 200, 30);
  const result = collectStructuredLinks(document, view, 390, 200);
  assert.equal(result.links.length, 1);
  assert.equal(result.links[0].action.type, "goto");
  assert.ok(result.links[0].action.destination.startsWith("dest-"));
  assert.equal(result.destinations.length, 1);
  assert.equal(result.destinations[0].id, result.links[0].action.destination);
  dom.window.close();
});

test("collectStructuredLinks uses per-line client rects for multi-line anchors", () => {
  const dom = new JSDOM(`<body><a href="https://example.test/">line one<br>line two</a></body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document } = dom.window;
  const view = dom.window;
  const anchor = document.querySelector("a");
  anchor.getClientRects = () => [rect(10, 10, 80, 18), rect(10, 30, 60, 18)];
  const result = collectStructuredLinks(document, view, 390, 200);
  assert.equal(result.links.length, 1);
  assert.equal(result.links[0].fragments.length, 2);
  assert.equal(result.links[0].fragments[0].y, 10);
  assert.equal(result.links[0].fragments[1].y, 30);
  dom.window.close();
});

test("collectStructuredLinks rejects dangerous URL schemes", () => {
  const dom = new JSDOM(`<body>
    <a href="javascript:alert(1)">js</a>
    <a href="data:text/html,test">data</a>
    <a href="file:///etc/passwd">file</a>
    <a href="content://contacts">content</a>
    <a href="intent://foo">intent</a>
    <a href="mailto:test@example.com">mailto</a>
    <a href="tel:+123">tel</a>
  </body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document } = dom.window;
  const view = dom.window;
  for (const anchor of document.querySelectorAll("a")) {
    anchor.getBoundingClientRect = () => rect(10, 10, 50, 20);
  }
  const result = collectStructuredLinks(document, view, 390, 200);
  assert.equal(result.links.length, 0);
  assert.equal(result.skipped, 7);
  dom.window.close();
});

test("collectStructuredLinks rejects control characters in href", () => {
  const dom = new JSDOM(`<body><a href="https://example.test/path\x1ffile">ctrl</a><a href="https://example.test/path file">space</a></body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document } = dom.window;
  const view = dom.window;
  for (const anchor of document.querySelectorAll("a")) {
    anchor.getBoundingClientRect = () => rect(10, 10, 50, 20);
  }
  const result = collectStructuredLinks(document, view, 390, 200);
  assert.equal(result.links.length, 0);
  assert.ok(result.skipped >= 2);
  dom.window.close();
});

test("collectStructuredLinks rejects hidden and zero-area anchors", () => {
  const dom = new JSDOM(`<body>
    <a href="https://example.test/" style="display:none">hidden</a>
    <a href="https://example.test/">zero</a>
    <a href="https://example.test/">negative</a>
  </body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document } = dom.window;
  const view = dom.window;
  const anchors = document.querySelectorAll("a");
  anchors[1].getBoundingClientRect = () => rect(10, 10, 0, 20);
  anchors[2].getBoundingClientRect = () => rect(10, 10, -5, 20);
  const result = collectStructuredLinks(document, view, 390, 200);
  assert.equal(result.links.length, 0);
  assert.ok(result.skipped >= 2);
  dom.window.close();
});

test("layoutStructuredLinks clips cross-page fragments per slice without giant bounding boxes", () => {
  const captured = [{
    fragments: [{ x: 10, y: 90, width: 100, height: 30 }],
    action: { type: "uri", uri: "https://example.test/" },
    description: "cross-page",
  }];
  const slices = [{ top: 0, height: 100 }, { top: 100, height: 100 }];
  const result = layoutStructuredLinks(captured, [], slices, 390);
  assert.equal(result.links[0].length, 1);
  assert.equal(result.links[1].length, 1);
  assert.equal(result.links[0][0].fragments[0].height, 10);
  assert.equal(result.links[1][0].fragments[0].height, 20);
  assert.equal(result.links[1][0].fragments[0].y, 0);
});

test("layoutStructuredLinks maps destinations to correct slices", () => {
  const captured = [];
  const destinations = [{ id: "dest-0", y: 150 }];
  const slices = [{ top: 0, height: 100 }, { top: 100, height: 100 }];
  const result = layoutStructuredLinks(captured, destinations, slices, 390);
  assert.equal(result.destinations[0].length, 0);
  assert.equal(result.destinations[1].length, 1);
  assert.equal(result.destinations[1][0].id, "dest-0");
  assert.equal(result.destinations[1][0].y, 50);
});

test("collectStructuredLinks deduplicates destinations for duplicate targets", () => {
  const dom = new JSDOM(`<body>
    <a href="#target">first</a>
    <a href="#target">second</a>
    <div id="target">target</div>
  </body>`, { url: "https://example.test/page", pretendToBeVisual: true });
  const { document } = dom.window;
  const view = dom.window;
  const anchors = document.querySelectorAll("a");
  const target = document.getElementById("target");
  anchors[0].getBoundingClientRect = () => rect(10, 10, 50, 20);
  anchors[1].getBoundingClientRect = () => rect(10, 40, 50, 20);
  target.getBoundingClientRect = () => rect(10, 150, 200, 30);
  const result = collectStructuredLinks(document, view, 390, 200);
  assert.equal(result.links.length, 2);
  assert.equal(result.destinations.length, 1);
  assert.equal(result.links[0].action.destination, result.links[1].action.destination);
  dom.window.close();
});

test("collectStructuredLinks skips missing internal targets", () => {
  const dom = new JSDOM(`<body><a href="#missing">jump</a></body>`, { url: "https://example.test/page", pretendToBeVisual: true });
  const { document } = dom.window;
  const view = dom.window;
  const anchor = document.querySelector("a");
  anchor.getBoundingClientRect = () => rect(10, 10, 50, 20);
  const result = collectStructuredLinks(document, view, 390, 200);
  assert.equal(result.links.length, 0);
  assert.equal(result.skipped, 1);
  dom.window.close();
});

test("collectStructuredLinks reports truncated when link budget exceeded", () => {
  const anchors = Array.from({ length: 10010 }, (_, i) => `<a href="https://example.test/${i}">link${i}</a>`).join("");
  const dom = new JSDOM(`<body>${anchors}</body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document } = dom.window;
  const view = dom.window;
  for (const anchor of document.querySelectorAll("a")) {
    anchor.getBoundingClientRect = () => rect(10, 10, 50, 20);
  }
  const result = collectStructuredLinks(document, view, 390, 200);
  assert.equal(result.links.length, 10000);
  assert.ok(result.truncated);
  dom.window.close();
});

test("collectStructuredLinks reports truncated when fragment budget exceeded", () => {
  const anchors = Array.from({ length: 500 }, (_, i) => `<a href="https://example.test/${i}">link${i}</a>`).join("");
  const dom = new JSDOM(`<body>${anchors}</body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document } = dom.window;
  const view = dom.window;
  for (const anchor of document.querySelectorAll("a")) {
    anchor.getClientRects = () => Array.from({ length: 64 }, () => rect(10, 10, 50, 20));
  }
  const result = collectStructuredLinks(document, view, 390, 200);
  assert.ok(result.truncated);
  dom.window.close();
});

test("collectStructuredLinks reports truncated when destination budget exceeded", () => {
  const anchors = Array.from({ length: 5010 }, (_, i) => `<a href="#target${i}">link${i}</a><div id="target${i}"></div>`).join("");
  const dom = new JSDOM(`<body>${anchors}</body>`, { url: "https://example.test/page", pretendToBeVisual: true });
  const { document } = dom.window;
  const view = dom.window;
  let index = 0;
  for (const anchor of document.querySelectorAll("a")) {
    anchor.getBoundingClientRect = () => rect(10, index * 25, 50, 20);
    index++;
  }
  index = 0;
  for (const target of document.querySelectorAll("div")) {
    target.getBoundingClientRect = () => rect(10, index * 25 + 200, 50, 20);
    index++;
  }
  const result = collectStructuredLinks(document, view, 390, 10000);
  assert.ok(result.truncated);
  assert.ok(result.destinations.length <= 5000);
  dom.window.close();
});

test("structured capture preserves links as block metadata, not draw operations", async () => {
  const dom = new JSDOM(`<body><p style="font-size:16px">text</p><a href="https://example.test/">link</a></body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document } = dom.window;
  Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => 390 });
  Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => 390 });
  Object.defineProperty(document.body, "scrollHeight", { configurable: true, get: () => 200 });
  Object.defineProperty(document.defaultView, "innerWidth", { configurable: true, get: () => 390 });
  document.body.getBoundingClientRect = () => rect(0, 0, 390, 200);
  const paragraph = document.querySelector("p");
  const anchor = document.querySelector("a");
  paragraph.getBoundingClientRect = () => rect(0, 20, 390, 30);
  anchor.getBoundingClientRect = () => rect(10, 60, 80, 20);
  document.createRange = () => ({
    selectNodeContents() {},
    getClientRects() { return [rect(12, 25, 160, 20)]; },
  });
  const result = await captureStructuredDocument(document);
  assert.equal(result.contract.version, 3);
  const block = result.contract.pages[0].blocks[0];
  assert.equal(block.type, "layout");
  assert.ok(Array.isArray(block.links));
  assert.equal(block.links.length, 1);
  assert.equal(block.links[0].action.type, "uri");
  assert.ok(!block.elements.some(el => el.type === "link"), "links must not appear as visible elements");
  dom.window.close();
});
