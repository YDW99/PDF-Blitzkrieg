// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import structured from "./.build/structured.cjs";

const { captureStructuredDocument } = structured;

test("v0.3.14: oversized pseudo-element hosts and icon PNGs are skipped with a warning", async () => {
  const setup = (html, toDataUrl) => {
    const dom = new JSDOM(html, { url: "https://example.test/", pretendToBeVisual: true });
    const { document, window: view } = dom.window;
    const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });
    Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => 3000 });
    Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => 3000 });
    Object.defineProperty(document.body, "scrollHeight", { configurable: true, get: () => 3000 });
    Object.defineProperty(view, "innerWidth", { configurable: true, get: () => 3000 });
    Object.defineProperty(view, "innerHeight", { configurable: true, get: () => 3000 });
    document.body.getBoundingClientRect = () => rect(0, 0, 3000, 3000);
    const host = document.getElementById("host");
    host.getBoundingClientRect = () => rect(0, 0, Number(host.getAttribute("data-w")), Number(host.getAttribute("data-h")));
    document.createRange = () => ({ selectNodeContents() {}, setStart() {}, setEnd() {}, getClientRects() { return []; }, getBoundingClientRect() { return rect(0, 0, 0, 0); } });
    document.fonts = { check: () => true };
    view.HTMLCanvasElement.prototype.getContext = function () {
      return { scale() {}, clearRect() {}, fillText() {}, measureText(text) { return { width: text.length * 10 }; } };
    };
    view.HTMLCanvasElement.prototype.toDataURL = toDataUrl;
    const original = view.getComputedStyle.bind(view);
    view.getComputedStyle = (node, pseudo) => {
      const base = original(node, pseudo);
      if (pseudo === "::before" && node === host) {
        return new Proxy(base, {
          get(target, prop) {
            if (prop === "content") return '"' + String.fromCodePoint(0xF0A6C) + '"';
            if (prop === "fontFamily") return "pc_home";
            if (prop === "fontSize") return "23px";
            if (prop === "color") return "rgb(0, 0, 0)";
            if (prop === "display") return "flex";
            if (prop === "visibility") return "visible";
            const value = target[prop];
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
      }
      return base;
    };
    return { dom, document };
  };
  {
    const { dom, document } = setup(
      `<html><body style="margin:0"><div id="host" data-w="3000" data-h="3000" style="background:#fff"></div></body></html>`,
      () => "data:image/png;base64,iVBORw0KGgo=",
    );
    const result = await captureStructuredDocument(document, {});
    assert.equal(Object.keys(result.contract.resources).some(key => key.startsWith("img://pseudo-icon-")), false);
    assert.ok(result.warnings.some(warning => warning.includes("无法栅格化")), JSON.stringify(result.warnings));
    dom.window.close();
  }
  {
    const big = "A".repeat(7 * 1024 * 1024);
    const { dom, document } = setup(
      `<html><body style="margin:0"><div id="host" data-w="44.8" data-h="27.2" style="background:#0086F6"></div></body></html>`,
      () => "data:image/png;base64," + big,
    );
    const result = await captureStructuredDocument(document, {});
    assert.equal(Object.keys(result.contract.resources).some(key => key.startsWith("img://pseudo-icon-")), false);
    assert.ok(result.warnings.some(warning => warning.includes("无法栅格化")), JSON.stringify(result.warnings));
    dom.window.close();
  }
});

test("v0.3.14: icon-font pseudo elements are rasterized with the page's own font", async () => {
  const dom = new JSDOM(`<html><body style="margin:0;font-size:16px">
    <a id="search" style="width:44.8px;height:27.2px;background:#0086F6"></a>
  </body></html>`, { url: "https://example.test/", pretendToBeVisual: true });
  const { document, window: view } = dom.window;
  const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });
  Object.defineProperty(document.documentElement, "scrollWidth", { configurable: true, get: () => 955 });
  Object.defineProperty(document.body, "scrollWidth", { configurable: true, get: () => 955 });
  Object.defineProperty(document.body, "scrollHeight", { configurable: true, get: () => 500 });
  Object.defineProperty(view, "innerWidth", { configurable: true, get: () => 955 });
  Object.defineProperty(view, "innerHeight", { configurable: true, get: () => 768 });
  document.body.getBoundingClientRect = () => rect(0, 0, 955, 500);
  const search = document.getElementById("search");
  search.getBoundingClientRect = () => rect(466.4, 15.2, 44.8, 27.2);
  document.createRange = () => ({ selectNodeContents() {}, setStart() {}, setEnd() {}, getClientRects: () => [], getBoundingClientRect: () => rect(0, 0, 0, 0) });
  document.fonts = { check: () => true };
  const drawn = [];
  view.HTMLCanvasElement.prototype.getContext = function () {
    return {
      scale() {}, clearRect() {}, fillText(text, x, y) { drawn.push({ text, x, y, font: this.font, fill: this.fillStyle }); },
      measureText(text) { return { width: text.length * 10 }; },
    };
  };
  view.HTMLCanvasElement.prototype.toDataURL = () => "data:image/png;base64,iVBORw0KGgo=";
  const original = view.getComputedStyle.bind(view);
  view.getComputedStyle = (node, pseudo) => {
    const base = original(node, pseudo);
    if (pseudo === "::before" && node === search) {
      return new Proxy(base, {
        get(target, prop) {
          if (prop === "content") return '"' + String.fromCodePoint(0xF0A6C) + '"';
          if (prop === "fontFamily") return "pc_home";
          if (prop === "fontSize") return "23px";
          if (prop === "color") return "rgb(255, 255, 255)";
          if (prop === "display") return "flex";
          if (prop === "visibility") return "visible";
          const value = target[prop];
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    }
    if (node === document.body && !pseudo) {
      return new Proxy(base, { get(target, prop) { if (prop === "zoom") return "0.8"; const value = target[prop]; return typeof value === "function" ? value.bind(target) : value; } });
    }
    return base;
  };
  const result = await captureStructuredDocument(document, {});
  const elements = result.contract.pages.flatMap(p => p.blocks.flatMap(b => b.elements || []));
  const icon = elements.find(e => e.type === "image" && String(e.ref).startsWith("img://pseudo-icon-"));
  assert.ok(icon, "PUA pseudo-element produces an icon image");
  assert.equal(icon.x, 466.4, "icon sits on the pseudo-element host box");
  assert.equal(icon.width, 44.8);
  assert.equal(icon.role, "icon");
  const resource = result.contract.resources[icon.ref];
  assert.equal(resource.mime, "image/png");
  assert.ok(resource.data.length > 0, "icon PNG data is attached");
  assert.equal(drawn.length, 1);
  assert.equal(drawn[0].text.codePointAt(0), 0xf0a6c, "draws the private-use glyph itself, not text");
  assert.match(drawn[0].font, /18\.4px pc_home/, "font size is scaled by the page zoom (23px * 0.8)");
  assert.equal(drawn[0].fill, "rgb(255, 255, 255)");
  const bgIndex = elements.findIndex(e => e.type === "rect" && e.fill === "#0086F6" && e.x === 466.4);
  const iconIndex = elements.findIndex(e => e.type === "image" && e.ref === icon.ref);
  assert.ok(bgIndex >= 0 && iconIndex > bgIndex, "icon paints above the host background");
});
