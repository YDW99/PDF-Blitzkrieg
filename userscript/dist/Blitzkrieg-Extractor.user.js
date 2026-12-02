// ==UserScript==
// @name         PDF Blitzkrieg Extractor
// @namespace    dev.pdfblitzkrieg
// @version      0.1.0
// @description  Extract readable page content and generate PDF through the local Android bridge.
// @match        *://*/*
// @grant        GM_xmlhttpRequest
// @grant        GM_notification
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @connect      localhost
// @connect      127.0.0.1
// @connect      *
// @run-at       document-idle
// ==/UserScript==

"use strict";
(() => {
  var __defProp = Object.defineProperty;
  var __defProps = Object.defineProperties;
  var __getOwnPropDescs = Object.getOwnPropertyDescriptors;
  var __getOwnPropSymbols = Object.getOwnPropertySymbols;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __propIsEnum = Object.prototype.propertyIsEnumerable;
  var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
  var __spreadValues = (a, b) => {
    for (var prop in b || (b = {}))
      if (__hasOwnProp.call(b, prop))
        __defNormalProp(a, prop, b[prop]);
    if (__getOwnPropSymbols)
      for (var prop of __getOwnPropSymbols(b)) {
        if (__propIsEnum.call(b, prop))
          __defNormalProp(a, prop, b[prop]);
      }
    return a;
  };
  var __spreadProps = (a, b) => __defProps(a, __getOwnPropDescs(b));

  // src/extractor.ts
  var ignored = "script,style,noscript,nav,form,aside,svg,canvas,iframe";
  function selectArticle(document2) {
    const candidates = Array.from(document2.querySelectorAll("article,main,section,div,body"));
    let best = document2.body;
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
    const document2 = element.ownerDocument;
    const walker = document2.createTreeWalker(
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
  function extractDocument(document2, sourceUrl) {
    var _a, _b, _c;
    const root = selectArticle(document2);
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
    const title = ((_c = (_b = root.querySelector("h1")) == null ? void 0 : _b.textContent) == null ? void 0 : _c.trim()) || document2.title.trim() || "Untitled";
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

  // src/main.ts
  var PORTS = Array.from({ length: 11 }, (_, index) => 47500 + index);
  var MAX_IMAGE_BYTES = 5 * 1024 * 1024;
  var supportedMime = /* @__PURE__ */ new Set(["image/png", "image/jpeg", "image/webp"]);
  function rawRequest(options) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest(__spreadProps(__spreadValues({}, options), {
        onload: (response) => resolve(response),
        onerror: () => reject(new Error("NETWORK")),
        ontimeout: () => reject(new Error("TIMEOUT"))
      }));
    });
  }
  async function jsonRequest(port, method, path, token = "", body, timeout = 15e3) {
    const started = Date.now();
    const response = await rawRequest({
      method,
      url: `http://127.0.0.1:${port}${path}`,
      headers: __spreadValues(__spreadValues({}, body ? { "Content-Type": "application/json" } : {}), token ? { "X-Blitzkrieg-Token": token } : {}),
      data: body,
      timeout
    });
    let json = {};
    try {
      json = JSON.parse(response.responseText || "{}");
    } catch (e) {
    }
    return { status: response.status, body: json, durationMs: Date.now() - started };
  }
  async function healthy(port) {
    try {
      const result = await jsonRequest(port, "GET", "/v1/health", "", void 0, 900);
      return result.status === 200 && result.body.ok === true && Array.isArray(result.body.contractVersions) && result.body.contractVersions.includes(1);
    } catch (e) {
      return false;
    }
  }
  async function findBridge() {
    const cached = Number(GM_getValue("bridgePort", 0));
    if (cached >= 47500 && cached <= 47510 && await healthy(cached)) return cached;
    for (const port of PORTS) {
      if (port === cached) continue;
      if (await healthy(port)) {
        GM_setValue("bridgePort", port);
        return port;
      }
    }
    return null;
  }
  function askToken() {
    const current = String(GM_getValue("bridgeToken", ""));
    const value = window.prompt("\u8F93\u5165 Android App \u4E2D\u663E\u793A\u7684 PDF Blitzkrieg \u4EE4\u724C\uFF1A", current);
    if (value == null ? void 0 : value.trim()) {
      GM_setValue("bridgeToken", value.trim());
      return value.trim();
    }
    return current;
  }
  function notify(text, title = "PDF Blitzkrieg") {
    GM_notification({ title, text, timeout: 6e3 });
  }
  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
      reader.onerror = () => reject(new Error("IMAGE_READ"));
      reader.readAsDataURL(blob);
    });
  }
  function decodeImage(blob) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const image = new Image();
      image.onload = () => {
        URL.revokeObjectURL(url);
        resolve(image);
      };
      image.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error("IMAGE_DECODE"));
      };
      image.src = url;
    });
  }
  async function compressImage(blob) {
    const image = await decodeImage(blob);
    for (const [maxDimension, quality] of [[1600, 0.82], [1200, 0.72], [900, 0.62]]) {
      const ratio = Math.min(1, maxDimension / Math.max(image.naturalWidth, image.naturalHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio));
      const context = canvas.getContext("2d");
      if (!context) throw new Error("CANVAS");
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const compressed = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
      canvas.width = canvas.height = 1;
      if (compressed && compressed.size <= MAX_IMAGE_BYTES) return compressed;
    }
    throw new Error("IMAGE_TOO_LARGE");
  }
  async function imageResource(image) {
    const response = await rawRequest({ method: "GET", url: image.url, responseType: "blob", timeout: 2e4 });
    if (response.status < 200 || response.status >= 300 || !(response.response instanceof Blob)) throw new Error("IMAGE_FETCH");
    let blob = response.response;
    if (!supportedMime.has(blob.type) || blob.size > MAX_IMAGE_BYTES) blob = await compressImage(blob);
    return { mime: blob.type, data: await blobToBase64(blob) };
  }
  async function pollJob(port, token, id) {
    const deadline = Date.now() + 10 * 6e4;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 1200));
      const result = await jsonRequest(port, "GET", `/v1/jobs/${id}`, token);
      if (result.status === 200 && result.body.state === "complete") return result.body;
      if (result.status === 500 || result.body.state === "failed") throw new Error(result.body.reason || "GENERATION");
    }
    throw new Error("TIMEOUT");
  }
  async function generate(button2) {
    button2.disabled = true;
    button2.textContent = "\u5BFB\u627E\u672C\u5730\u6865\u2026";
    const warnings = [];
    try {
      const port = await findBridge();
      if (!port) throw new Error("NO_BRIDGE");
      let token = String(GM_getValue("bridgeToken", ""));
      if (!token) token = askToken();
      if (!token) throw new Error("TOKEN_REQUIRED");
      button2.textContent = "\u63D0\u53D6\u6B63\u6587\u2026";
      const extracted = extractDocument(document, location.href);
      if (extracted.contract.pages[0].blocks.length === 0) throw new Error("EMPTY");
      for (let index = 0; index < extracted.images.length; index++) {
        const image = extracted.images[index];
        button2.textContent = `\u5904\u7406\u56FE\u7247 ${index + 1}/${extracted.images.length}\u2026`;
        try {
          extracted.contract.resources[image.ref] = await imageResource(image);
        } catch (e) {
          warnings.push(`\u5DF2\u8DF3\u8FC7\u56FE\u7247 ${image.ref}`);
          extracted.contract.pages[0].blocks = extracted.contract.pages[0].blocks.filter((block) => block.ref !== image.ref);
        }
      }
      button2.textContent = "\u7AEF\u4E0A\u751F\u6210\u4E2D\u2026";
      const result = await jsonRequest(port, "POST", "/v1/generate", token, JSON.stringify(extracted.contract), 13e4);
      if (result.status === 401) throw new Error("UNAUTHORIZED");
      if (result.status === 413) throw new Error("TOO_LARGE");
      if (result.status === 415) throw new Error("UPGRADE");
      if (result.status === 202) {
        const completed = await pollJob(port, token, String(result.body.jobId));
        notify(`PDF \u5DF2\u751F\u6210\uFF1A${completed.pages || "?"} \u9875\uFF0C\u5DF2\u4FDD\u5B58\u5230\u4E0B\u8F7D\u76EE\u5F55`);
      } else if (result.status === 200) {
        notify(`PDF \u5DF2\u751F\u6210\uFF1A${result.body.pages || "?"} \u9875\uFF0C\u5DF2\u4FDD\u5B58\u5230\u4E0B\u8F7D\u76EE\u5F55${warnings.length ? `\uFF1B${warnings.join("\u3001")}` : ""}`);
      } else throw new Error(result.body.error || `HTTP_${result.status}`);
    } catch (error) {
      const code = error instanceof Error ? error.message : "UNKNOWN";
      const messages = {
        NO_BRIDGE: "\u672A\u53D1\u73B0\u672C\u5730\u6865\u3002\u8BF7\u5148\u542F\u52A8 PDF Blitzkrieg\uFF1B\u82E5\u6D4F\u89C8\u5668\u63D0\u793A\u672C\u5730\u7F51\u7EDC\u8BBF\u95EE\uFF0C\u8BF7\u5141\u8BB8\u3002",
        TOKEN_REQUIRED: "\u9700\u8981 App \u4E2D\u663E\u793A\u7684\u8BBF\u95EE\u4EE4\u724C\u3002",
        UNAUTHORIZED: "\u4EE4\u724C\u4E0D\u6B63\u786E\uFF0C\u8BF7\u91CD\u65B0\u4ECE App \u590D\u5236\u3002",
        TOO_LARGE: "\u5185\u5BB9\u8D85\u8FC7 50 MiB \u6216\u5355\u56FE\u8D85\u8FC7 5 MiB\uFF0C\u8BF7\u51CF\u5C11\u5185\u5BB9\u540E\u91CD\u8BD5\u3002",
        UPGRADE: "\u811A\u672C\u4E0E App \u5951\u7EA6\u7248\u672C\u4E0D\u517C\u5BB9\uFF0C\u8BF7\u5347\u7EA7 App\u3002",
        TIMEOUT: "\u751F\u6210\u8D85\u65F6\u3002\u8BF7\u56DE\u5230 App \u68C0\u67E5\u4EFB\u52A1\u72B6\u6001\u3002",
        EMPTY: "\u672A\u8BC6\u522B\u5230\u53EF\u751F\u6210\u7684\u6B63\u6587\uFF0C\u53EF\u6539\u7528\u7CFB\u7EDF\u5206\u4EAB\u3002",
        NETWORK: "\u6865\u8FDE\u63A5\u4E2D\u65AD\u3002\u8BF7\u786E\u8BA4 App \u4ECD\u5728\u8FD0\u884C\u3002"
      };
      notify(messages[code] || `\u751F\u6210\u5931\u8D25\uFF1A${code}\u3002\u53EF\u6539\u7528\u7CFB\u7EDF\u5206\u4EAB\u3002`);
      if (code === "UNAUTHORIZED") askToken();
    } finally {
      button2.disabled = false;
      button2.textContent = "\u751F\u6210 PDF";
    }
  }
  var button = document.createElement("button");
  button.type = "button";
  button.textContent = "\u751F\u6210 PDF";
  button.setAttribute("aria-label", "\u4F7F\u7528 PDF Blitzkrieg \u751F\u6210 PDF");
  button.style.cssText = [
    "position:fixed",
    "right:calc(16px + env(safe-area-inset-right, 0px))",
    "bottom:calc(16px + env(safe-area-inset-bottom, 0px))",
    "z-index:2147483646",
    "min-width:112px",
    "min-height:48px",
    "padding:12px 18px",
    "border:1px solid #2a3a52",
    "border-radius:14px",
    "background:#fbbf24",
    "color:#08101c",
    "font:600 15px sans-serif",
    "box-shadow:0 8px 24px rgba(0,0,0,.24)",
    "touch-action:manipulation",
    "cursor:pointer"
  ].join(";");
  button.addEventListener("click", () => {
    void generate(button);
  });
  (document.body || document.documentElement).appendChild(button);
  GM_registerMenuCommand("\u8BBE\u7F6E PDF Blitzkrieg \u4EE4\u724C", askToken);
})();
