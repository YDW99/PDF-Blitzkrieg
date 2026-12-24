"use strict";
var __defProp = Object.defineProperty;
var __defProps = Object.defineProperties;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropDescs = Object.getOwnPropertyDescriptors;
var __getOwnPropNames = Object.getOwnPropertyNames;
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
  imageResource: () => imageResource,
  imageSource: () => imageSource,
  selectArticle: () => selectArticle
});
module.exports = __toCommonJS(extractor_exports);

// src/bridge.ts
var PORTS = Array.from({ length: 11 }, (_, index) => 47500 + index);
function fetchRequester(options) {
  const controller = new AbortController();
  const onload = options.onload;
  const onerror = options.onerror;
  const onabort = options.onabort;
  void fetch(String(options.url), {
    method: String(options.method || "GET"),
    headers: options.headers,
    body: options.data,
    credentials: "omit",
    cache: "no-store",
    signal: controller.signal
  }).then(async (response) => {
    const responseHeaders = Array.from(response.headers.entries()).map(([key, value]) => `${key}: ${value}`).join("\r\n");
    if (options.responseType === "arraybuffer") {
      onload == null ? void 0 : onload({ status: response.status, responseText: "", response: await response.arrayBuffer(), responseHeaders });
    } else {
      const responseText = await response.text();
      onload == null ? void 0 : onload({ status: response.status, responseText, response: responseText, responseHeaders });
    }
  }).catch((error) => {
    if (controller.signal.aborted) onabort == null ? void 0 : onabort();
    else onerror == null ? void 0 : onerror(error);
  });
  return { abort: () => controller.abort() };
}
function requester() {
  if (typeof GM_xmlhttpRequest === "function") return (options) => GM_xmlhttpRequest(options);
  const modern = typeof GM !== "undefined" ? GM : void 0;
  if (typeof (modern == null ? void 0 : modern.xmlHttpRequest) === "function") {
    return (options) => modern.xmlHttpRequest(options);
  }
  if (typeof fetch === "function") return fetchRequester;
  throw new Error("BRIDGE_API_UNAVAILABLE");
}
function rawRequest(options) {
  return new Promise((resolve, reject) => {
    var _a;
    let request;
    try {
      request = requester();
    } catch (error) {
      reject(error);
      return;
    }
    let settled = false;
    let abort;
    let timer;
    const finish = (callback) => {
      if (settled) return;
      settled = true;
      if (timer !== void 0) clearTimeout(timer);
      callback();
    };
    const timeoutMs = Number(options.timeout || 0);
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timer = setTimeout(() => {
        try {
          abort == null ? void 0 : abort();
        } catch (e) {
        }
        finish(() => reject(new Error("TIMEOUT")));
      }, timeoutMs);
    }
    try {
      const handle = request(__spreadProps(__spreadValues({}, options), {
        onload: (response) => finish(() => resolve(response)),
        onerror: () => finish(() => reject(new Error("NETWORK"))),
        onabort: () => finish(() => reject(new Error("CANCELLED"))),
        ontimeout: () => finish(() => reject(new Error("TIMEOUT")))
      }));
      abort = (_a = handle == null ? void 0 : handle.abort) == null ? void 0 : _a.bind(handle);
    } catch (error) {
      finish(() => reject(error instanceof Error ? error : new Error("NETWORK")));
    }
  });
}

// src/extractor.ts
var ignored = "script,style,noscript,nav,form,aside,svg,canvas,iframe,footer,[role='navigation'],[role='contentinfo']";
var negativeMarker = /comment|sidebar|footer|nav|menu|related|recommend|cookie|consent|paywall|subscribe/i;
var blockSelector = "h1,h2,h3,h4,h5,h6,p,li,blockquote,pre,table,img,div,section";
var nestedTextBlocks = "p,li,blockquote,pre,h1,h2,h3,h4,h5,h6";
function hidden(element) {
  var _a;
  if (element.closest("[hidden],[aria-hidden='true'],[inert]")) return true;
  try {
    const style = (_a = element.ownerDocument.defaultView) == null ? void 0 : _a.getComputedStyle(element);
    return (style == null ? void 0 : style.display) === "none" || (style == null ? void 0 : style.visibility) === "hidden" || (style == null ? void 0 : style.visibility) === "collapse";
  } catch (e) {
    return false;
  }
}
function excluded(element, root) {
  if (hidden(element) || element.closest(ignored)) return true;
  let current = element;
  while (current && current !== root) {
    if (negativeMarker.test(`${current.id} ${String(current.className)}`)) return true;
    current = current.parentElement;
  }
  return false;
}
function selectArticle(document) {
  const candidates = Array.from(document.querySelectorAll("article,main,section,div,body"));
  let best = document.body;
  let bestScore = -Infinity;
  for (const element of candidates) {
    if (excluded(element, document.body)) continue;
    const text = (element.textContent || "").trim();
    if (text.length < 80 && element.tagName !== "BODY") continue;
    const paragraphs = Array.from(element.querySelectorAll("p")).filter((p) => !p.closest(ignored) && !hidden(p));
    const paragraphLength = paragraphs.reduce((sum, p) => sum + (p.textContent || "").trim().length, 0);
    const marker = `${element.id} ${String(element.className)}`;
    let score = paragraphLength + Math.min(text.length, 2e4) * 0.15;
    score += element.tagName === "ARTICLE" ? 500 : element.tagName === "MAIN" ? 250 : 0;
    score += Math.min(element.querySelectorAll("h1,h2,h3").length, 12) * 12;
    if (negativeMarker.test(marker)) score -= 1e3;
    if (/article|content|entry|post|story|main/i.test(marker)) score += 180;
    if (element.querySelectorAll("article,main").length > 0) score -= 120;
    if (score > bestScore) {
      best = element;
      bestScore = score;
    }
  }
  return best;
}
function runsFor(element, directOnly = false) {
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
    const nearestTextBlock = parent == null ? void 0 : parent.closest(nestedTextBlocks);
    const nestedGeneric = parent == null ? void 0 : parent.closest("div,section");
    const ownedByDirectContainer = nearestTextBlock === element || nearestTextBlock === null && nestedGeneric === element;
    if (text && parent && !parent.closest(ignored) && !hidden(parent) && (!directOnly || ownedByDirectContainer)) {
      runs.push({ text, bold: Boolean(parent.closest("strong,b")), size: 16, color: "#111111" });
    }
    current = walker.nextNode();
  }
  return runs;
}
function paragraph(element, directOnly = false) {
  const runs = runsFor(element, directOnly);
  return runs.reduce((sum, run) => sum + String(run.text).trim().length, 0) > 0 ? { type: "paragraph", runs } : null;
}
function bestSrcset(value) {
  if (!value) return "";
  let best = "";
  let bestDensity = -1;
  for (const item of value.split(",")) {
    const parts = item.trim().split(/\s+/);
    if (!parts[0]) continue;
    const density = Number.parseFloat(parts[1] || "1x") || 1;
    if (density > bestDensity) {
      best = parts[0];
      bestDensity = density;
    }
  }
  return best;
}
function placeholder(source) {
  return !source || source === "about:blank" || /^data:image\/gif;base64,R0lGODlhAQAB/i.test(source);
}
function imageSource(image) {
  var _a;
  const lazy = [
    image.getAttribute("data-original"),
    image.getAttribute("data-lazy-src"),
    image.getAttribute("data-src"),
    image.getAttribute("data-url"),
    image.getAttribute("data-fullsrc"),
    image.getAttribute("data-large_image"),
    image.getAttribute("data-actualsrc")
  ];
  const loadedCandidate = image.currentSrc || image.getAttribute("src") || "";
  const loaded = image.complete && image.naturalWidth > 0 && !(loadedCandidate.startsWith("data:") && lazy.some((value) => value && !placeholder(value))) ? loadedCandidate : "";
  const candidates = [
    loaded,
    ...lazy,
    image.currentSrc,
    bestSrcset(image.getAttribute("srcset")),
    bestSrcset(image.getAttribute("data-srcset")),
    image.getAttribute("src")
  ];
  return ((_a = candidates.find((candidate) => Boolean((candidate == null ? void 0 : candidate.trim()) && !placeholder(candidate.trim())))) == null ? void 0 : _a.trim()) || "";
}
function base64(bytes) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 32768) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
  }
  return btoa(binary);
}
function mimeOf(bytes, declared) {
  if (bytes.length >= 8 && bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  if (bytes.length >= 12 && String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" && String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP") return "image/webp";
  if (bytes.length >= 12 && String.fromCharCode(...bytes.subarray(4, 8)) === "ftyp") {
    const brand = String.fromCharCode(...bytes.subarray(8, 12));
    if (brand === "avif" || brand === "avis") return "image/avif";
  }
  return declared.split(";", 1)[0].toLowerCase();
}
function validateImage(bytes, declared, allowBrowserFormats = false) {
  if (bytes.length === 0) throw new Error("EMPTY_IMAGE");
  if (bytes.length > 5 * 1024 * 1024) throw new Error("IMAGE_TOO_LARGE");
  const mime = mimeOf(bytes, declared);
  const supported = ["image/png", "image/jpeg", "image/webp"];
  if (allowBrowserFormats) supported.push("image/avif");
  if (!supported.includes(mime)) throw new Error("UNSUPPORTED_IMAGE");
  return { mime, data: base64(bytes) };
}
async function imageResource(image, options = {}) {
  var _a, _b;
  if (image.url.startsWith("data:")) {
    const match = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(image.url);
    if (!match) throw new Error("INVALID_IMAGE");
    let bytes;
    if (match[2]) {
      const binary = atob(match[3]);
      bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    } else bytes = new TextEncoder().encode(decodeURIComponent(match[3]));
    return validateImage(bytes, match[1] || "", options.allowBrowserFormats === true);
  }
  if (!/^https?:\/\//i.test(image.url)) throw new Error("UNSUPPORTED_IMAGE_URL");
  let lastError = new Error("NETWORK");
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await rawRequest({
        method: "GET",
        url: image.url,
        responseType: "arraybuffer",
        timeout: 1e4 + attempt * 2e3,
        headers: { Accept: options.allowBrowserFormats ? "image/avif,image/webp,image/png,image/jpeg,*/*;q=0.8" : "image/webp,image/png,image/jpeg,*/*;q=0.8" }
      });
      if (response.status < 200 || response.status >= 300) throw new Error(`IMAGE_HTTP_${response.status}`);
      const body = response.response;
      let bytes;
      if (body instanceof ArrayBuffer) bytes = new Uint8Array(body);
      else if (ArrayBuffer.isView(body)) bytes = new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
      else if (typeof Blob !== "undefined" && body instanceof Blob) bytes = new Uint8Array(await body.arrayBuffer());
      else if (body && typeof body.arrayBuffer === "function") {
        bytes = new Uint8Array(await body.arrayBuffer());
      } else {
        const text = response.responseText || (typeof body === "string" ? body : "");
        bytes = Uint8Array.from(text, (character) => character.charCodeAt(0) & 255);
      }
      const headers = String(response.responseHeaders || "");
      const declared = ((_b = (_a = /content-type:\s*([^\r\n]+)/i.exec(headers)) == null ? void 0 : _a[1]) == null ? void 0 : _b.trim()) || "";
      return validateImage(bytes, declared, options.allowBrowserFormats === true);
    } catch (error) {
      lastError = error;
      const code = error instanceof Error ? error.message : "NETWORK";
      const retryable = code === "NETWORK" || code === "TIMEOUT" || code === "IMAGE_HTTP_429" || /^IMAGE_HTTP_5\d\d$/.test(code);
      if (!retryable || attempt === 1) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  throw lastError;
}
function extractDocument(document, sourceUrl = ((_a) => (_a = document.location) == null ? void 0 : _a.href)() || "") {
  var _a2, _b, _c, _d;
  const root = selectArticle(document);
  const blocks = [];
  const images = [];
  const warnings = [];
  const refsByUrl = /* @__PURE__ */ new Map();
  const nodes = [root, ...Array.from(root.querySelectorAll(blockSelector))];
  for (const element of nodes) {
    if (excluded(element, root)) continue;
    if (element !== root && element.closest("table") && element.tagName !== "TABLE") continue;
    const ancestor = (_a2 = element.parentElement) == null ? void 0 : _a2.closest(nestedTextBlocks);
    if (ancestor && root.contains(ancestor) && ["P", "LI", "BLOCKQUOTE", "PRE"].includes(element.tagName)) continue;
    if (/^H[1-6]$/.test(element.tagName)) {
      const text = (element.textContent || "").trim();
      if (text) blocks.push({ type: "heading", level: Number(element.tagName[1]), text });
    } else if (["P", "LI", "BLOCKQUOTE", "PRE"].includes(element.tagName)) {
      const block = paragraph(element);
      if (block) blocks.push(block);
    } else if (element.tagName === "DIV" || element.tagName === "SECTION") {
      const block = paragraph(element, true);
      if (block) blocks.push(block);
    } else if (element.tagName === "TABLE") {
      const rows = Array.from(element.querySelectorAll("tr")).filter((row) => row.closest("table") === element).map(
        (row) => Array.from(row.querySelectorAll("th,td")).filter((cell) => cell.closest("tr") === row).map((cell) => (cell.textContent || "").trim())
      ).filter((row) => row.length > 0);
      const width = ((_b = rows[0]) == null ? void 0 : _b.length) || 0;
      const rectangular = rows.filter((row) => row.length === width);
      if (width > 0 && width <= 24 && rectangular.length > 0) {
        blocks.push({ type: "table", rows: rectangular, headerRow: element.querySelector("th") !== null });
      }
    } else if (element.tagName === "IMG") {
      const image = element;
      const source = imageSource(image);
      if (!source) {
        warnings.push("\u5DF2\u8DF3\u8FC7\u65E0\u6709\u6548\u5730\u5740\u7684\u5360\u4F4D\u56FE\u7247");
        continue;
      }
      let url = source;
      try {
        url = new URL(source, sourceUrl || document.baseURI).href;
      } catch (e) {
        warnings.push("\u5DF2\u8DF3\u8FC7\u5730\u5740\u65E0\u6548\u7684\u56FE\u7247");
        continue;
      }
      const widthHint = Math.min(Math.max(image.naturalWidth || image.width || 800, 16), 8192);
      let ref = refsByUrl.get(url);
      if (!ref) {
        ref = `img://${images.length}`;
        refsByUrl.set(url, ref);
        images.push({ ref, url, widthHint });
      }
      blocks.push({ type: "image", ref, widthHint });
    }
  }
  const title = ((_d = (_c = root.querySelector("h1")) == null ? void 0 : _c.textContent) == null ? void 0 : _d.trim()) || document.title.trim() || "Untitled";
  return {
    contract: {
      contract: "pdf-blitzkrieg/page-content",
      version: 1,
      meta: { title: title.slice(0, 300), sourceUrl, createdAt: (/* @__PURE__ */ new Date()).toISOString(), layout: "article" },
      pages: [{ blocks }],
      resources: {}
    },
    images,
    warnings
  };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  extractDocument,
  imageResource,
  imageSource,
  selectArticle
});
