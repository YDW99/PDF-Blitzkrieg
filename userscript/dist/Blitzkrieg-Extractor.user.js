// ==UserScript==
// @name         Blitzkrieg 全文提取器
// @namespace    https://pdf-blitzkrieg.local/
// @version      0.1.0
// @description  将当前网页正文转换为结构化 Contract，通过本地 Android 桥生成 PDF
// @match        http://*/*
// @match        https://*/*
// @grant        GM_xmlhttpRequest
// @grant        GM_notification
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @connect      127.0.0.1
// @connect      *
// @run-at       document-idle
// ==/UserScript==

// Contract: pdf-blitzkrieg/page-content v1. Local loopback only; no telemetry.
(() => {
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

  // src/main.ts
  var { extractDocument: extractDocument2 } = extractor_exports;
  var PORTS = Array.from({ length: 11 }, (_, index) => 47500 + index);
  var BUTTON_ID = "pdf-blitzkrieg-generate-v1";
  var busy = false;
  function request(options) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        ...options,
        timeout: options.timeout ?? 15e3,
        onload: resolve,
        onerror: () => reject(new Error("NETWORK")),
        ontimeout: () => reject(new Error("TIMEOUT")),
        onabort: () => reject(new Error("ABORTED"))
      });
    });
  }
  async function findBridge(force = false) {
    const cached = await GM_getValue("bridge_port", 0);
    const ports = force || !PORTS.includes(cached) ? PORTS : [cached, ...PORTS.filter((port) => port !== cached)];
    for (const port of ports) {
      try {
        const response = await request({ method: "GET", url: `http://127.0.0.1:${port}/v1/health`, responseType: "json", timeout: 1800 });
        const health = response.response ?? JSON.parse(response.responseText);
        if (response.status === 200 && health.status === "ok" && health.contract === "pdf-blitzkrieg/page-content") {
          await GM_setValue("bridge_port", port);
          return { port, token: String(health.token ?? ""), maxBodyBytes: Number(health.max_body_bytes ?? 52428800), maxImageBytes: Number(health.max_image_bytes ?? 5242880) };
        }
      } catch {
      }
    }
    throw new Error("NO_BRIDGE");
  }
  async function prepareImage(image, maxBytes) {
    const response = await request({ method: "GET", url: image.url, responseType: "blob", timeout: 2e4 });
    if (response.status < 200 || response.status >= 300) throw new Error(`IMAGE_HTTP_${response.status}`);
    if (response.response.size > maxBytes * 2) throw new Error("TOO_LARGE");
    const bitmap = await createImageBitmap(response.response);
    let scale = Math.min(1, 2400 / Math.max(bitmap.width, bitmap.height));
    let quality = 0.88;
    let blob;
    for (let attempt = 0; attempt < 6; attempt++) {
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext("2d");
      if (!context) throw new Error("CANVAS");
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
      if (!blob) throw new Error("CANVAS");
      if (blob.size <= maxBytes) break;
      quality = Math.max(0.55, quality - 0.1);
      scale *= 0.8;
    }
    bitmap.close();
    if (!blob || blob.size > maxBytes) throw new Error("TOO_LARGE");
    return blob;
  }
  function notify(title, text) {
    GM_notification({ title, text, timeout: 6e3 });
  }
  function messageFor(error) {
    const value = error instanceof Error ? error.message : String(error);
    const messages = {
      NO_BRIDGE: "\u672A\u627E\u5230 Android \u6865\u3002\u8BF7\u6253\u5F00\u4F34\u751F App \u5E76\u542F\u52A8\u672C\u5730\u670D\u52A1\u3002",
      UNAUTHORIZED: "\u672C\u5730\u6865\u4EE4\u724C\u5DF2\u53D8\u66F4\uFF0C\u8BF7\u91CD\u8BD5\u3002",
      TOO_LARGE: "\u9875\u9762\u6216\u5355\u5F20\u56FE\u7247\u8D85\u8FC7\u9650\u5236\uFF08\u8BF7\u6C42 50 MiB / \u5355\u56FE 5 MiB\uFF09\u3002",
      UPGRADE: "\u6CB9\u7334\u4E0E App \u534F\u8BAE\u7248\u672C\u4E0D\u4E00\u81F4\uFF0C\u8BF7\u540C\u65F6\u66F4\u65B0\u3002",
      TIMEOUT: "\u8FDE\u63A5\u6216\u56FE\u7247\u4E0B\u8F7D\u8D85\u65F6\u3002",
      EMPTY: "\u6CA1\u6709\u63D0\u53D6\u5230\u53EF\u8F93\u51FA\u7684\u6B63\u6587\u3002",
      NETWORK: "\u7F51\u7EDC\u8BF7\u6C42\u5931\u8D25\uFF1B\u8BF7\u68C0\u67E5 App \u4E0E\u6CB9\u7334\u6743\u9650\u3002"
    };
    return messages[value] ?? `\u751F\u6210\u5931\u8D25\uFF1A${value}`;
  }
  async function generate() {
    if (busy) return;
    busy = true;
    updateButton("\u6B63\u5728\u63D0\u53D6\u2026", true);
    try {
      const extracted = extractDocument2(document, location.href);
      if (!extracted.contract.pages.some((page) => page.blocks.length)) throw new Error("EMPTY");
      const bridge = await findBridge();
      const files = {};
      for (let index = 0; index < extracted.images.length; index++) {
        updateButton(`\u5904\u7406\u56FE\u7247 ${index + 1}/${extracted.images.length}`, true);
        const image = extracted.images[index];
        const blob = await prepareImage(image, bridge.maxImageBytes);
        const name = `${image.ref.slice(6)}.jpg`;
        const descriptor = extracted.contract.resources.find((item) => item.ref === image.ref);
        if (descriptor) descriptor.path = `files/${name}`;
        files[name] = { data: blob, type: "image/jpeg" };
      }
      const form = new FormData();
      form.append("contract", new Blob([JSON.stringify(extracted.contract)], { type: "application/json" }));
      Object.entries(files).forEach(([name, file]) => form.append(`file:${name}`, file.data, name));
      updateButton("\u6B63\u5728\u751F\u6210 PDF\u2026", true);
      const response = await request({ method: "POST", url: `http://127.0.0.1:${bridge.port}/v1/generate`, headers: { Authorization: `Bearer ${bridge.token}` }, data: form, responseType: "json", timeout: 12e4 });
      const payload = response.response ?? JSON.parse(response.responseText);
      if (response.status === 401) {
        await GM_setValue("bridge_port", 0);
        throw new Error("UNAUTHORIZED");
      }
      if (response.status === 413) throw new Error("TOO_LARGE");
      if (response.status === 426) throw new Error("UPGRADE");
      if (response.status !== 202 || !payload.job_id) throw new Error(payload.error ?? `HTTP_${response.status}`);
      notify("Blitzkrieg", `PDF \u4EFB\u52A1\u5DF2\u63D0\u4EA4\uFF08${payload.job_id}\uFF09\uFF0C\u8BF7\u5728 Android \u901A\u77E5\u4E2D\u67E5\u770B\u7ED3\u679C\u3002`);
      updateButton("\u5DF2\u63D0\u4EA4\uFF0C\u67E5\u770B\u624B\u673A\u901A\u77E5", false);
    } catch (error) {
      const message = messageFor(error);
      notify("Blitzkrieg \u751F\u6210\u5931\u8D25", message);
      updateButton(message, false);
    } finally {
      busy = false;
      window.setTimeout(() => updateButton("\u751F\u6210 PDF", false), 8e3);
    }
  }
  function updateButton(label, disabled) {
    const button = document.getElementById(BUTTON_ID);
    if (button) {
      button.textContent = label;
      button.disabled = disabled;
      button.style.opacity = disabled ? "0.72" : "1";
    }
  }
  function installButton() {
    if (!document.body || document.getElementById(BUTTON_ID)) return;
    const button = document.createElement("button");
    button.id = BUTTON_ID;
    button.type = "button";
    button.textContent = "\u751F\u6210 PDF";
    button.setAttribute("aria-label", "\u4F7F\u7528 Blitzkrieg \u5C06\u5F53\u524D\u7F51\u9875\u751F\u6210 PDF");
    button.style.cssText = "position:fixed;right:max(16px,env(safe-area-inset-right));bottom:max(20px,env(safe-area-inset-bottom));z-index:2147483646;min-height:48px;padding:0 18px;border:0;border-radius:24px;background:#172554;color:#fff;font:600 15px/1.2 system-ui;box-shadow:0 4px 18px #0005;cursor:pointer";
    button.addEventListener("click", () => void generate());
    document.body.appendChild(button);
  }
  GM_registerMenuCommand("\u751F\u6210 PDF\uFF08\u5F53\u524D\u9875\uFF09", () => void generate());
  installButton();
})();
