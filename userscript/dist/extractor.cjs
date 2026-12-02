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
var BLOCKED = "script,style,noscript,nav,header,footer,aside,form,button,input,textarea,select,svg,canvas,iframe";
function normalized(value) {
  return value.replace(/\s+/g, " ").trim();
}
function selectArticle(document2) {
  const candidates = Array.from(document2.querySelectorAll("article, main, section, div, body"));
  let best = document2.body;
  let bestScore = 0;
  for (const element of candidates) {
    if (element.closest(BLOCKED)) continue;
    const clone = element.cloneNode(true);
    clone.querySelectorAll(BLOCKED).forEach((node) => node.remove());
    const text = normalized(clone.textContent ?? "");
    if (text.length < 40 && element.tagName !== "BODY") continue;
    const paragraphs = clone.querySelectorAll("p").length;
    const links = Array.from(clone.querySelectorAll("a")).reduce((sum, link) => sum + normalized(link.textContent ?? "").length, 0);
    const linkRatio = text.length ? links / text.length : 1;
    const score = text.length + paragraphs * 90 + clone.querySelectorAll("img,table,h1,h2,h3").length * 30 - text.length * linkRatio * 0.75;
    if (score > bestScore) {
      best = element;
      bestScore = score;
    }
  }
  return best;
}
function runsFor(element) {
  const runs = [];
  const walk = (node, inherited) => {
    if (node.nodeType === 3) {
      const text = normalized(node.textContent ?? "");
      if (text) runs.push({ text, ...inherited });
      return;
    }
    if (!(node instanceof HTMLElement) || node.matches(BLOCKED) || node.tagName === "BR") return;
    const tag = node.tagName.toLowerCase();
    const bold = inherited.bold || tag === "strong" || tag === "b" || Number(node.style.fontWeight) >= 600 || node.style.fontWeight === "bold";
    const italic = inherited.italic || tag === "em" || tag === "i" || node.style.fontStyle === "italic";
    const style = { ...inherited };
    if (bold) style.bold = true;
    if (italic) style.italic = true;
    if (tag === "code") style.monospace = true;
    node.childNodes.forEach((child) => walk(child, style));
  };
  element.childNodes.forEach((node) => walk(node, {}));
  return runs.slice(0, 500);
}
function imageResource(image, sourceUrl, resources, images) {
  const raw = image.currentSrc || image.getAttribute("src") || "";
  if (!raw || raw.startsWith("data:") || raw.startsWith("blob:")) return null;
  let url;
  try {
    url = new URL(raw, sourceUrl).href;
  } catch {
    return null;
  }
  if (!/^https?:$/.test(new URL(url).protocol)) return null;
  const existing = images.find((item) => item.url === url);
  if (existing) return existing.ref;
  if (images.length >= 200) return null;
  const ref = `img://${images.length}`;
  const width = Math.round(image.naturalWidth || Number(image.getAttribute("width")) || 0) || void 0;
  const height = Math.round(image.naturalHeight || Number(image.getAttribute("height")) || 0) || void 0;
  resources.push({ type: "image", ref, ...width ? { width } : {}, ...height ? { height } : {}, caption: normalized(image.alt).slice(0, 300) || void 0 });
  images.push({ ref, url });
  return ref;
}
function tableBlock(table) {
  const rows = Array.from(table.querySelectorAll("tr")).slice(0, 100).map((row) => Array.from(row.children).filter((cell) => ["TD", "TH"].includes(cell.tagName)).map((cell) => normalized(cell.textContent ?? "").slice(0, 2e3)));
  const widths = new Set(rows.map((row) => row.length));
  if (!rows.length || rows[0].length === 0 || rows[0].length > 24 || widths.size !== 1) return null;
  return { type: "table", header: rows[0], rows: rows.slice(1), columnWidths: Array(rows[0].length).fill(1 / rows[0].length) };
}
function extractDocument(document2, sourceUrl) {
  const root = selectArticle(document2);
  const blocks = [];
  const resources = [];
  const images = [];
  const push = (block) => {
    if (blocks.length < 2e3) blocks.push(block);
  };
  const visit = (element) => {
    if (blocks.length >= 2e3 || element.matches(BLOCKED)) return;
    const tag = element.tagName.toLowerCase();
    if (/^h[1-6]$/.test(tag)) {
      const text = normalized(element.textContent ?? "");
      if (text) push({ type: "heading", text, level: Number(tag[1]) });
      return;
    }
    if (tag === "p") {
      const runs = runsFor(element);
      if (runs.length) push({ type: "rich_text", runs });
      return;
    }
    if (tag === "pre") {
      const text = element.textContent?.trim();
      if (text) push({ type: "rich_text", runs: [{ text: text.slice(0, 1e4), monospace: true }] });
      return;
    }
    if (tag === "blockquote") {
      const runs = runsFor(element);
      if (runs.length) push({ type: "rich_text", runs, quote: true });
      return;
    }
    if (tag === "img") {
      const ref = imageResource(element, sourceUrl, resources, images);
      if (ref) push({ type: "image", ref });
      return;
    }
    if (tag === "table") {
      const table2 = tableBlock(element);
      if (table2) push(table2);
      return;
    }
    if (tag === "ul" || tag === "ol") {
      Array.from(element.children).filter((item) => item.tagName === "LI").forEach((item, index) => {
        const runs = runsFor(item);
        if (runs.length) {
          const prefix = tag === "ol" ? `${index + 1}. ` : "\u2022 ";
          push({ type: "rich_text", runs: [{ text: prefix }, ...runs] });
        }
      });
      return;
    }
    const meaningfulChildren = Array.from(element.children).filter((child) => !child.matches(BLOCKED));
    if (meaningfulChildren.length) {
      meaningfulChildren.forEach(visit);
    } else {
      const runs = runsFor(element);
      if (runs.length) push({ type: "rich_text", runs });
    }
  };
  if (["P", "H1", "H2", "H3", "H4", "H5", "H6", "IMG", "TABLE", "PRE", "BLOCKQUOTE", "UL", "OL"].includes(root.tagName)) visit(root);
  else Array.from(root.children).forEach(visit);
  if (!blocks.length) {
    const text = normalized(root.textContent ?? "");
    if (text) push({ type: "text", text });
  }
  const title = normalized(document2.querySelector('meta[property="og:title"]')?.getAttribute("content") || document2.title || "Webpage").slice(0, 300);
  return { contract: { version: "pdf-blitzkrieg/page-content", meta: { title, source_url: sourceUrl, created_at: (/* @__PURE__ */ new Date()).toISOString() }, pages: [{ blocks }], resources }, images };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  extractDocument,
  selectArticle
});
