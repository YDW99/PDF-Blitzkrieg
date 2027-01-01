// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import structured from "./.build/structured.cjs";

const { androidColor, captureStructuredDocument, layoutStructuredElements, collectStructuredLinks, layoutStructuredLinks, planStructuredSlices } = structured;
const pixel = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNgYGBgAAAABQABeqhXUAAAAABJRU5ErkJggg==";

function rect(left, top, width, height) {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top,  };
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
  assert.equal(result.contract.version, 4);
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

test("collectStructuredLinks rejects dangerous URL schemes while keeping mailto/tel actions", () => {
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
  assert.deepEqual(result.links.map(l => l.action.uri), ["mailto:test@example.com", "tel:+123"]);
  assert.equal(result.skipped, 5);
  dom.window.close();
});

test("collectStructuredLinks rejects control characters in href but encodes legal internal spaces", () => {
  const dom = new JSDOM(`<body><a href="https://example.test/path\x1ffile">ctrl</a><a href="https://example.test/path file">space</a></body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document } = dom.window;
  const view = dom.window;
  for (const anchor of document.querySelectorAll("a")) {
    anchor.getBoundingClientRect = () => rect(10, 10, 50, 20);
  }
  const result = collectStructuredLinks(document, view, 390, 200);
  assert.equal(result.links.length, 1, "internal spaces are legal in href (e.g. Google Maps city links) and get percent-encoded");
  assert.equal(result.links[0].action.uri, "https://example.test/path%20file");
  assert.equal(result.skipped, 1);
  assert.equal(result.skippedItems[0].reason, "empty or control-character href");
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
    anchor.getClientRects = () => Array.from({ length: 64 }, (_, j) => rect(10 + j * 3, 10, 2, 20));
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
  assert.equal(result.contract.version, 4);
  const block = result.contract.pages[0].blocks[0];
  assert.equal(block.type, "layout");
  assert.ok(Array.isArray(block.links));
  assert.equal(block.links.length, 1);
  assert.equal(block.links[0].action.type, "uri");
  assert.ok(!block.elements.some(el => el.type === "link"), "links must not appear as visible elements");
  dom.window.close();
});

test("visually clipped sr-only headings are excluded even when Range returns full text width", async () => {
  const dom = new JSDOM(`<body>
    <h2 style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0px, 0px, 0px, 0px)">Repository navigation</h2>
    <h2 style="position:absolute;width:1px;height:1px;overflow:hidden">Repository files navigation</h2>
    <p style="font-size:16px;color:#111111">可见正文</p>
  </body>`, { url: "https://github.example.test/repo", pretendToBeVisual: true });
  const { document } = dom.window;
  Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => 390 });
  Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => 390 });
  Object.defineProperty(document.body, "scrollHeight", { configurable: true, get: () => 400 });
  Object.defineProperty(document.defaultView, "innerWidth", { configurable: true, get: () => 390 });
  document.body.getBoundingClientRect = () => rect(0, 0, 390, 400);
  for (const el of document.querySelectorAll("h2")) el.getBoundingClientRect = () => rect(0, 0, 1, 1);
  document.querySelector("p").getBoundingClientRect = () => rect(0, 40, 390, 30);
  document.createRange = () => ({
    selectNodeContents() {}, setStart() {}, setEnd() {},
    getClientRects() { return [rect(0, 4, 260, 28)]; },
  });
  const result = await captureStructuredDocument(document);
  const texts = result.contract.pages.flatMap(p => p.blocks).flatMap(b => b.elements || []).filter(e => e.type === "text").map(e => e.text);
  assert.ok(!texts.includes("Repository navigation"), `sr-only heading leaked: ${texts}`);
  assert.ok(!texts.includes("Repository files navigation"), `clip heading leaked: ${texts}`);
  assert.ok(texts.some(t => t.includes("可见正文")));
  dom.window.close();
});

test("decorative aria-hidden SVG icons are visually rendered and local roots reset offsets", () => {
  const { visibleTextParent, normalizedFallbackRootCss } = structured;
  const dom = new JSDOM(`<body><button><svg aria-hidden="true" width="16" height="16" style="position:absolute;left:120px;top:340px;transform:translateX(4px)" viewBox="0 0 16 16"><path d="M2 2h12v12H2z" fill="#ffffff"></path></svg><span>Code</span></button></body>`, { url: "https://github.example.test/repo", pretendToBeVisual: true });
  const svg = dom.window.document.querySelector("svg");
  assert.equal(visibleTextParent(svg, dom.window), true, "aria-hidden decorative SVG must be treated as visually present");
  const span = dom.window.document.createElement("span");
  span.setAttribute("aria-hidden", "true");
  span.textContent = "无障碍隐藏文字绝不可选择";
  dom.window.document.body.append(span);
  assert.equal(visibleTextParent(span, dom.window), false, "HTML aria-hidden text labels stay excluded");
  const css = normalizedFallbackRootCss(16, 16);
  assert.match(css, /display:block/);
  assert.match(css, /position:static/);
  assert.match(css, /left:auto/);
  assert.match(css, /top:auto/);
  assert.match(css, /transform:none/);
  assert.match(css, /width:16px/);
  dom.window.close();
});

test("collectStructuredLinks drops contained duplicate line fragments for one anchor", () => {
  const dom = new JSDOM(`<body><a href="https://example.test/">link</a></body>`, { url: "https://example.test/page", pretendToBeVisual: true });
  const { document } = dom.window;
  const view = dom.window;
  const anchor = document.querySelector("a");
  anchor.getBoundingClientRect = () => rect(10, 10, 100, 20);
  anchor.getClientRects = () => [rect(10, 10, 100, 20), rect(12, 10, 96, 20)];
  const result = collectStructuredLinks(document, view, 390, 200);
  assert.equal(result.links.length, 1);
  assert.equal(result.links[0].fragments.length, 1);
  dom.window.close();
});

test("structured capture paints body background on canvas or body box depending on html background", async () => {
  const setup = (html) => {
    const dom = new JSDOM(html, { url: "https://example.test/", pretendToBeVisual: true });
    const { document, window: view } = dom.window;
    Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => 390 });
    Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => 390 });
    Object.defineProperty(document.body, "scrollHeight", { configurable: true, get: () => 200 });
    Object.defineProperty(view, "innerWidth", { configurable: true, get: () => 390 });
    Object.defineProperty(view, "innerHeight", { configurable: true, get: () => 200 });
    document.body.getBoundingClientRect = () => rect(0, 0, 390, 120);
    document.querySelector("p").getBoundingClientRect = () => rect(10, 20, 300, 24);
    document.createRange = () => ({
      selectNodeContents() {}, setStart() {}, setEnd() {},
      getClientRects() { return [rect(10, 20, 300, 24)]; },
      getBoundingClientRect() { return rect(10, 20, 300, 24); },
    });
    return dom;
  };
  {
    const dom = setup(`<body style="margin:0;background:#123456"><p style="font-size:16px">深色正文</p></body>`);
    const result = await captureStructuredDocument(dom.window.document);
    const elements = result.contract.pages[0].blocks[0].elements;
    const background = elements.find(element => element.type === "rect" && element.fill === "#123456");
    assert.ok(background, JSON.stringify(elements));
    assert.equal(background.width, 390);
    assert.equal(background.height, 200, "transparent html propagates the body background to the full canvas");
    assert.ok(elements.findIndex(element => element.fill === "#123456") < elements.findIndex(element => element.type === "text"));
    dom.window.close();
  }
  {
    const dom = setup(`<html style="background:#ffffff"><body style="margin:0;background:#123456"><p style="font-size:16px">白底正文</p></body></html>`);
    const result = await captureStructuredDocument(dom.window.document);
    const elements = result.contract.pages[0].blocks[0].elements;
    const bodyBackground = elements.find(element => element.type === "rect" && element.fill === "#123456");
    const htmlBackground = elements.find(element => element.type === "rect" && element.fill === "#FFFFFF");
    assert.ok(bodyBackground, JSON.stringify(elements));
    assert.ok(htmlBackground, JSON.stringify(elements));
    assert.equal(bodyBackground.height, 120, "an explicit html background keeps body background on the body box");
    assert.equal(htmlBackground.height, 200);
    dom.window.close();
  }
});

test("structured capture background-image fallback uses full-canvas rootBox and omits duplicate color", async () => {
  const previousSerializer = globalThis.XMLSerializer;
  const cases = [
    {
      html: `<html><body style="margin:0;width:390px;height:120px;background-color:rgba(200,100,50,0.5);background-image:linear-gradient(180deg,#ff0000,#0000ff)"><p style="font-size:16px;color:#fff">渐变正文</p></body></html>`,
      bodyRect: rect(0, 0, 390, 120),
      expect: { fill: "#80C86432", x: 0, y: 0, width: 390, height: 200, root: "width:390px;height:200px" },
    },
    {
      html: `<html style="background:#ffffff"><body style="margin:8px;width:374px;height:104px;background-color:rgba(0,0,0,0.2);background-image:linear-gradient(180deg,#ff0000,#0000ff)"><p style="font-size:16px;color:#000">带边距正文</p></body></html>`,
      bodyRect: rect(8, 8, 374, 104),
      expect: { fill: "#33000000", x: 8, y: 8, width: 374, height: 104, root: "width:374px;height:104px" },
    },
  ];
  for (const item of cases) {
    const dom = new JSDOM(item.html, { url: "https://example.test/", pretendToBeVisual: true });
    const { document, window: view } = dom.window;
    Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => 390 });
    Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => 390 });
    Object.defineProperty(document.body, "scrollHeight", { configurable: true, get: () => 200 });
    Object.defineProperty(view, "innerWidth", { configurable: true, get: () => 390 });
    Object.defineProperty(view, "innerHeight", { configurable: true, get: () => 200 });
    document.documentElement.getBoundingClientRect = () => rect(0, 0, 390, 200);
    document.body.getBoundingClientRect = () => item.bodyRect;
    document.querySelector("p").getBoundingClientRect = () => rect(10, 20, 300, 24);
    document.createRange = () => ({
      selectNodeContents() {}, setStart() {}, setEnd() {},
      getClientRects() { return [rect(10, 20, 300, 24)]; },
      getBoundingClientRect() { return rect(10, 20, 300, 24); },
    });
    const serialized = [];
    const originalSerialize = view.XMLSerializer.prototype.serializeToString;
    view.XMLSerializer.prototype.serializeToString = function (node) {
      const xml = originalSerialize.call(this, node);
      serialized.push(xml);
      return xml;
    };
    globalThis.XMLSerializer = view.XMLSerializer;
    view.Image = class {
      set src(_value) { queueMicrotask(() => this.onload && this.onload()); }
      get naturalWidth() { return item.expect.width; }
      get naturalHeight() { return item.expect.height; }
    };
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNgYGBgAAAABQABeqhXUAAAAABJRU5ErkJggg==";
    view.HTMLCanvasElement.prototype.getContext = function () {
      return {
        fillStyle: "#000", font: "", fillRect() {}, clearRect() {}, drawImage() {}, scale() {},
        measureText(text) { return { width: text.length * 8 }; },
        getImageData(_x, _y, width, height) {
          const data = new Uint8Array(Math.max(4, (width || 1) * (height || 1) * 4));
          for (let index = 0; index < data.length; index += 4) { data[index] = 10; data[index + 1] = 20; data[index + 2] = 30; data[index + 3] = 255; }
          return { data };
        },
      };
    };
    view.HTMLCanvasElement.prototype.toDataURL = () => "data:image/png;base64," + png;
    try {
      const result = await captureStructuredDocument(document);
      const elements = result.contract.pages.flatMap(page => page.blocks.flatMap(block => block.elements || []));
      const color = elements.find(element => element.type === "rect" && element.fill === item.expect.fill);
      const fallback = elements.find(element => element.type === "image" && element.role === "fallback");
      assert.ok(color, JSON.stringify(elements));
      assert.equal(color.width, item.expect.width);
      assert.equal(color.height, item.expect.height);
      assert.ok(fallback, JSON.stringify(elements));
      assert.equal(fallback.x, item.expect.x);
      assert.equal(fallback.y, item.expect.y);
      assert.equal(fallback.width, item.expect.width);
      assert.equal(fallback.height, item.expect.height);
      assert.equal(result.contract.resources[fallback.ref]?.mime, "image/png");
      assert.ok(serialized.some(xml => xml.includes("background-color:transparent!important")),
        "fallback clone must not repaint the background color recorded as a separate rect");
      assert.ok(serialized.some(xml => xml.includes(item.expect.root)),
        `root must be normalized to ${item.expect.root} so margins do not offset the background`);
    } finally {
      view.XMLSerializer.prototype.serializeToString = originalSerialize;
      if (previousSerializer) globalThis.XMLSerializer = previousSerializer;
      else delete globalThis.XMLSerializer;
      dom.window.close();
    }
  }
});

test("structured capture downscales oversized canvas PNGs before falling back to transparent", async () => {
  const previousSerializer = globalThis.XMLSerializer;
  const dom = new JSDOM(`<html><body style="margin:0"><canvas id="c" width="2000" height="1000" style="width:2000px;height:1000px"></canvas><p style="font-size:16px">画布正文</p></body></html>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });
  Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => 2000 });
  Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => 2000 });
  Object.defineProperty(document.body, "scrollHeight", { configurable: true, get: () => 1200 });
  Object.defineProperty(view, "innerWidth", { configurable: true, get: () => 2000 });
  Object.defineProperty(view, "innerHeight", { configurable: true, get: () => 1200 });
  document.documentElement.getBoundingClientRect = () => rect(0, 0, 2000, 1200);
  document.body.getBoundingClientRect = () => rect(0, 0, 2000, 1200);
  document.getElementById("c").getBoundingClientRect = () => rect(0, 0, 2000, 1000);
  document.querySelector("p").getBoundingClientRect = () => rect(10, 1050, 300, 24);
  document.createRange = () => ({
    selectNodeContents() {}, setStart() {}, setEnd() {},
    getClientRects() { return [rect(10, 1050, 300, 24)]; },
    getBoundingClientRect() { return rect(10, 1050, 300, 24); },
  });
  globalThis.XMLSerializer = view.XMLSerializer;
  view.Image = class {
    set src(_value) { queueMicrotask(() => this.onload && this.onload()); }
    get naturalWidth() { return 2000; }
    get naturalHeight() { return 1000; }
  };
  // Distinct from TRANSPARENT_PIXEL so a transparent fallback can never satisfy the success assertion.
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
  const big = "A".repeat(7 * 1024 * 1024);
  const serialized = [];
  const originalSerialize = view.XMLSerializer.prototype.serializeToString;
  view.XMLSerializer.prototype.serializeToString = function (node) {
    const xml = originalSerialize.call(this, node);
    serialized.push(xml);
    return xml;
  };
  globalThis.XMLSerializer = view.XMLSerializer;
  view.HTMLCanvasElement.prototype.getContext = function () {
    return {
      fillStyle: "#000", font: "", fillRect() {}, clearRect() {}, drawImage() {}, scale() {},
      measureText(text) { return { width: text.length * 8 }; },
      getImageData(_x, _y, width, height) {
        const data = new Uint8Array(Math.max(4, (width || 1) * (height || 1) * 4));
        for (let index = 0; index < data.length; index += 4) { data[index] = 10; data[index + 1] = 20; data[index + 2] = 30; data[index + 3] = 255; }
        return { data };
      },
    };
  };
  view.HTMLCanvasElement.prototype.toDataURL = function () {
    const large = (this.width || 0) * (this.height || 0) > 1_200_000;
    return "data:image/png;base64," + (large ? big : png);
  };
  try {
    const result = await captureStructuredDocument(document);
    const elements = result.contract.pages.flatMap(page => page.blocks.flatMap(block => block.elements || []));
    const fallback = elements.find(element => element.type === "image" && element.role === "fallback");
    assert.ok(fallback, JSON.stringify(elements));
    assert.ok(serialized.some(xml => xml.includes(`src="data:image/png;base64,${png}"`)),
      "clone-stage canvas replacement must use the downscaled PNG, not TRANSPARENT_PIXEL");
    assert.equal(result.contract.resources[fallback.ref]?.data, png);
  } finally {
    view.XMLSerializer.prototype.serializeToString = originalSerialize;
    if (previousSerializer) globalThis.XMLSerializer = previousSerializer;
    else delete globalThis.XMLSerializer;
    dom.window.close();
  }
});

test("planStructuredSlices never cuts through protected text lines even when card boundaries do", () => {
  // Line A spans 285..310; a coarse card bottom at 290 lies inside line A and inside the
  // 0.72..1.0 window [216, 300]. Earlier line bottoms inside the window are 180 and 262.
  const protectedSpans = [
    { top: 154, bottom: 180 },
    { top: 236, bottom: 262 },
    { top: 285, bottom: 310 },
    { top: 520, bottom: 546 },
    { top: 740, bottom: 766 },
  ];
  const plan = planStructuredSlices(900, 300, [290, 600], 10, protectedSpans);
  assert.ok(plan.slices.length >= 3, JSON.stringify(plan.slices));
  for (const slice of plan.slices) {
    // Elastic policy: slices stay within the elastic ceiling and never cut protected text lines.
    assert.ok(slice.height <= 300 * structured.MAX_ELASTIC_SLICE_RATIO, `slice exceeds elastic cap: ${JSON.stringify(slice)}`);
    for (const span of protectedSpans) {
      const cut = span.top < slice.top + slice.height - 0.01 && span.bottom > slice.top + slice.height + 0.01;
      assert.equal(cut, false, `slice boundary ${slice.top + slice.height} cuts text line ${JSON.stringify(span)}`);
    }
  }
  for (let index = 1; index < plan.slices.length; index++) {
    assert.equal(plan.slices[index].top, plan.slices[index - 1].top + plan.slices[index - 1].height);
  }
});

test("font-size:0 on icon links or UL containers never hides visible links or children", () => {
  const dom = new JSDOM(`<body>
    <ul id="tabs" style="font-size:0px"><a id="tab" href="https://m.bilibili.com/channel/c/anime/" style="font-size:33.6px"><span id="tabtext" style="font-size:14px">番剧</span></a></ul>
    <a id="logo" href="https://m.bilibili.com" style="font-size:0px;width:144px;height:65px"><img id="logoimg" src="${pixel}" width="120" height="54"></a>
  </body>`, { url: "https://m.bilibili.com/", pretendToBeVisual: true });
  const { document } = dom.window;
  const { visibleTextParent } = structured;
  assert.equal(visibleTextParent(document.getElementById("tab"), dom.window), true);
  assert.equal(visibleTextParent(document.getElementById("tabtext"), dom.window), true);
  assert.equal(visibleTextParent(document.getElementById("logo"), dom.window), true);
  assert.equal(visibleTextParent(document.getElementById("logoimg"), dom.window), true);
  dom.window.close();
});

test("collectStructuredLinks clips hotspots to overflow ancestors and drops off-container links", () => {
  const dom = new JSDOM(`<body><div id="c" style="overflow:hidden;width:100px;height:100px">
    <a id="part" href="https://example.test/a">partial</a>
    <a id="outside" href="https://example.test/b">off container</a>
    <a id="full" href="https://example.test/c">full</a>
  </div></body>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document } = dom.window;
  const view = dom.window;
  document.getElementById("c").getBoundingClientRect = () => rect(0, 0, 100, 100);
  document.getElementById("part").getClientRects = () => [rect(10, 10, 200, 30)];
  document.getElementById("outside").getClientRects = () => [rect(200, 10, 60, 20)];
  document.getElementById("full").getClientRects = () => [rect(10, 50, 80, 20)];
  const result = collectStructuredLinks(document, view, 390, 200);
  assert.equal(result.links.length, 2, JSON.stringify(result.links));
  const a = result.links.find(l => l.action.uri === "https://example.test/a");
  assert.ok(a);
  assert.equal(a.fragments.length, 1);
  assert.ok(Math.abs(a.fragments[0].x - 10) < 0.01 && Math.abs(a.fragments[0].width - 90) < 0.01, JSON.stringify(a.fragments));
  dom.window.close();
});

test("layoutStructuredLinks merges overlapping fragments and drops tiny cross-page slivers", () => {
  const linkA = { action: { type: "uri", uri: "https://example.test/a" }, description: "a", fragments: [
    { x: 10, y: 10, width: 100, height: 20 },
    { x: 12, y: 10, width: 96, height: 18 },
  ] };
  const linkB = { action: { type: "uri", uri: "https://example.test/b" }, description: "b", fragments: [
    { x: 200, y: 99.8, width: 60, height: 20 },
  ] };
  const out = layoutStructuredLinks([linkA, linkB], [], [{ top: 0, height: 100 }, { top: 100, height: 200 }], 390);
  const a0 = out.links[0].find(l => l.action.uri === "https://example.test/a");
  assert.ok(a0);
  assert.equal(a0.fragments.length, 1, JSON.stringify(a0.fragments));
  assert.equal(out.links[0].some(l => l.action.uri === "https://example.test/b"), false, "0.2px boundary sliver must be dropped");
  const b1 = out.links[1].find(l => l.action.uri === "https://example.test/b");
  assert.ok(b1, "main body of cross-page link must remain on page 2");
  assert.equal(b1.fragments.length, 1);
  assert.ok(b1.fragments[0].height > 19);
});
