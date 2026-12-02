"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/extractor.ts
var extractor_exports = {};
__export(extractor_exports, {
  extractDocument: () => extractDocument,
  selectArticle: () => selectArticle
});
module.exports = __toCommonJS(extractor_exports);
var ignored = "script,style,noscript,nav,form,aside,svg,canvas,iframe";
function selectArticle(document) {
  const candidates = Array.from(document.querySelectorAll("article,main,section,div,body"));
  let best = document.body;
  let bestScore = -Infinity;
  for (const element of candidates) {
    const text = (element.textContent || "").trim();
    if (text.length < 80 && element.tagName !== "BODY") continue;
    const paragraphs = Array.from(element.querySelectorAll("p")).filter((p) => !p.closest(ignored));
    const paragraphLength = paragraphs.reduce((sum, p) => sum + (p.textContent || "").trim().length, 0);
    const marker = `${element.id} ${element.className}`;
    let score = paragraphLength + Math.min(text.length, 2e4) * 0.15;
    score += element.tagName === "ARTICLE" ? 500 : element.tagName === "MAIN" ? 250 : 0;
    score += Math.min(element.querySelectorAll("h1,h2,h3").length, 12) * 12;
    if (/comment|sidebar|footer|nav|menu|related|recommend/i.test(marker)) score -= 1e3;
    if (/article|content|entry|post|story|main/i.test(marker)) score += 180;
    if (score > bestScore) {
      best = element;
      bestScore = score;
    }
  }
  return best;
}
function runsFor(element) {
  const document = element.ownerDocument;
  const walker = document.createTreeWalker(
    element,
    4
    /* NodeFilter.SHOW_TEXT */
  );
  const runs = [];
  let current = walker.nextNode();
  while (current) {
    const text = current.textContent || "";
    const parent = current.parentElement;
    if (text && !(parent == null ? void 0 : parent.closest(ignored))) {
      runs.push({
        text,
        bold: Boolean(parent == null ? void 0 : parent.closest("strong,b")),
        size: 16,
        color: "#111111"
      });
    }
    current = walker.nextNode();
  }
  if (runs.length === 0) {
    const text = (element.textContent || "").trim();
    if (text) runs.push({ text, bold: false, size: 16, color: "#111111" });
  }
  return runs;
}
function extractDocument(document, sourceUrl) {
  var _a, _b, _c;
  const root = selectArticle(document);
  const blocks = [];
  const images = [];
  const nodes = Array.from(root.querySelectorAll("h1,h2,h3,h4,h5,h6,p,table,img"));
  for (const element of nodes) {
    if (element.closest(ignored)) continue;
    if (element.tagName !== "TABLE" && element.closest("table")) continue;
    if (/^H[1-6]$/.test(element.tagName)) {
      const text = (element.textContent || "").trim();
      if (text) blocks.push({ type: "heading", level: Number(element.tagName[1]), text });
    } else if (element.tagName === "P") {
      const runs = runsFor(element);
      if (runs.reduce((sum, run) => sum + String(run.text).trim().length, 0) > 0) {
        blocks.push({ type: "paragraph", runs });
      }
    } else if (element.tagName === "TABLE") {
      const rows = Array.from(element.querySelectorAll("tr")).map(
        (row) => Array.from(row.querySelectorAll("th,td")).map((cell) => (cell.textContent || "").trim())
      ).filter((row) => row.length > 0);
      const width = ((_a = rows[0]) == null ? void 0 : _a.length) || 0;
      const rectangular = rows.filter((row) => row.length === width);
      if (width > 0 && width <= 24 && rectangular.length > 0) {
        blocks.push({ type: "table", rows: rectangular, headerRow: element.querySelector("th") !== null });
      }
    } else if (element.tagName === "IMG") {
      const image = element;
      const source = image.currentSrc || image.src || image.getAttribute("data-src") || "";
      if (!source) continue;
      const ref = `img://${images.length}`;
      let url = source;
      try {
        url = new URL(source, sourceUrl).href;
      } catch (e) {
      }
      const widthHint = Math.min(Math.max(image.naturalWidth || image.width || 800, 16), 8192);
      blocks.push({ type: "image", ref, widthHint });
      images.push({ ref, url, widthHint });
    }
  }
  const title = ((_c = (_b = root.querySelector("h1")) == null ? void 0 : _b.textContent) == null ? void 0 : _c.trim()) || document.title.trim() || "Untitled";
  return {
    contract: {
      contract: "pdf-blitzkrieg/page-content",
      version: 1,
      meta: { title: title.slice(0, 300), sourceUrl, createdAt: (/* @__PURE__ */ new Date()).toISOString() },
      pages: [{ blocks }],
      resources: {}
    },
    images
  };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  extractDocument,
  selectArticle
});
