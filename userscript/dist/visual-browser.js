"use strict";
var PDFVisual = (() => {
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

  // src/visual.ts
  var visual_exports = {};
  __export(visual_exports, {
    TRANSPARENT_PIXEL: () => TRANSPARENT_PIXEL,
    boundariesOf: () => boundariesOf,
    captureVisualDocument: () => captureVisualDocument,
    layoutVisualTextRuns: () => layoutVisualTextRuns,
    normalizeImageResource: () => normalizeImageResource,
    planVisualSlices: () => planVisualSlices,
    rasterizeIndependentElement: () => rasterizeIndependentElement,
    textNodeLines: () => textNodeLines,
    visibleTextParent: () => visibleTextParent
  });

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

  // src/visual.ts
  var PDF_CONTENT_RATIO = 746 / 499;
  var MAX_VISUAL_PAGES = 200;
  var MAX_INLINE_RESOURCES = 1500;
  var MAX_INLINE_RESOURCE_CHARS = 44 * 1024 * 1024;
  var MAX_TOTAL_IMAGE_CHARS = 44 * 1024 * 1024;
  var MAX_VISUAL_TEXT_NODES = 3e4;
  var MAX_VISUAL_TEXT_RUNS = 3e4;
  var MAX_VISUAL_TEXT_RUNS_PER_SLICE = 2e3;
  var MAX_VISUAL_TEXT_CHARS = 6e5;
  var MAX_VISUAL_TEXT_RUN_CHARS = 2e3;
  var MAX_VISUAL_TEXT_NODE_CHARS = 2e5;
  var MAX_VISUAL_TEXT_JSON_BYTES = 2 * 1024 * 1024;
  var XHTML_NS = "http://www.w3.org/1999/xhtml";
  var SVG_NS = "http://www.w3.org/2000/svg";
  var TRANSPARENT_PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNgYGBgAAAABQABeqhXUAAAAABJRU5ErkJggg==";
  var OWN_UI = "#pdf-blitzkrieg-generate,#pdf-blitzkrieg-style";
  function normalizedText(value) {
    return value.replace(/\s+/g, " ").trim();
  }
  function rounded(value) {
    return Math.round(value * 1e3) / 1e3;
  }
  function visibleTextParent(element, view) {
    let current = element;
    while (current) {
      if (current.matches(OWN_UI) || current.closest(OWN_UI) || current.closest("[hidden],[aria-hidden='true'],[inert],script,style,noscript,iframe,object,embed")) return false;
      const style = view.getComputedStyle(current);
      if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" || style.contentVisibility === "hidden" || Number.parseFloat(style.opacity || "1") === 0) return false;
      if (current === element.ownerDocument.body) break;
      current = current.parentElement;
    }
    return true;
  }
  function textNodeLines(document, node, options) {
    const value = node.textContent || "";
    const range = document.createRange();
    const rectangles = () => Array.from(range.getClientRects()).filter((rect) => rect.width > 0 && rect.height > 0);
    const lines = [];
    if (!value.trim()) return { lines, complete: true };
    range.selectNodeContents(node);
    const initial = rectangles();
    if (!initial.length) return { lines, complete: true };
    if (initial.length === 1) {
      const text = normalizedText(value);
      if (text) lines.push({ text, rect: initial[0] });
      return { lines, complete: true };
    }
    let start = 0;
    let complete = true;
    let iterations = 0;
    while (start < value.length) {
      checkpoint(options);
      while (start < value.length && /\s/.test(value[start])) start++;
      if (start >= value.length) break;
      if (++iterations > initial.length + 8) {
        complete = false;
        break;
      }
      range.setStart(node, start);
      range.setEnd(node, value.length);
      const remaining = rectangles();
      if (!remaining.length) {
        if (normalizedText(value.slice(start))) complete = false;
        break;
      }
      if (remaining.length === 1) {
        const text2 = normalizedText(value.slice(start));
        if (text2) lines.push({ text: text2, rect: remaining[0] });
        break;
      }
      let low = start + 1;
      let high = value.length;
      while (low < high) {
        const middle = Math.floor((low + high) / 2);
        range.setEnd(node, middle);
        if (rectangles().length > 1) high = middle;
        else low = middle + 1;
      }
      const split = low;
      const lineEnd = Math.max(start + 1, split - 1);
      range.setEnd(node, lineEnd);
      const lineRect = rectangles()[0];
      const text = normalizedText(value.slice(start, lineEnd));
      if (text && lineRect) lines.push({ text, rect: lineRect });
      const next = split - 1;
      start = next > start ? next : start + 1;
    }
    return { lines, complete };
  }
  function collectVisualText(document, options) {
    const view = document.defaultView;
    if (!view || !document.body) return { runs: [], truncated: false, hasVisibleText: false };
    const runs = [];
    const walker = document.createTreeWalker(
      document.body,
      4
      /* NodeFilter.SHOW_TEXT */
    );
    let truncated = false;
    let nodes = 0;
    let characters = 0;
    let current = walker.nextNode();
    while (current) {
      checkpoint(options);
      if (++nodes > MAX_VISUAL_TEXT_NODES) {
        truncated = true;
        break;
      }
      const parent = current.parentElement;
      const raw = current.textContent || "";
      if (!parent || !raw.trim() || !visibleTextParent(parent, view)) {
        current = walker.nextNode();
        continue;
      }
      const style = view.getComputedStyle(parent);
      if (style.writingMode !== "horizontal-tb") {
        if (normalizedText(raw)) truncated = true;
        current = walker.nextNode();
        continue;
      }
      if (raw.length > MAX_VISUAL_TEXT_NODE_CHARS) {
        truncated = true;
        current = walker.nextNode();
        continue;
      }
      const fontSize = Number.parseFloat(style.fontSize);
      const weight = Number.parseInt(style.fontWeight, 10);
      const bold = /bold/i.test(style.fontWeight) || Number.isFinite(weight) && weight >= 600;
      const laidOut = textNodeLines(document, current, options);
      if (!laidOut.complete) truncated = true;
      for (const line of laidOut.lines) {
        if (runs.length >= MAX_VISUAL_TEXT_RUNS || characters >= MAX_VISUAL_TEXT_CHARS) {
          truncated = true;
          break;
        }
        let text = line.text.slice(0, MAX_VISUAL_TEXT_RUN_CHARS);
        if (text.length !== line.text.length) truncated = true;
        if (characters + text.length > MAX_VISUAL_TEXT_CHARS) {
          truncated = true;
          break;
        }
        if (!Number.isFinite(fontSize) || fontSize < 1 || fontSize > 512) {
          truncated = true;
          continue;
        }
        runs.push({
          text,
          x: line.rect.left + view.scrollX,
          y: line.rect.top + view.scrollY,
          width: line.rect.width,
          height: line.rect.height,
          fontSize,
          bold
        });
        characters += text.length;
      }
      if (truncated && (runs.length >= MAX_VISUAL_TEXT_RUNS || characters >= MAX_VISUAL_TEXT_CHARS)) break;
      current = walker.nextNode();
    }
    const hasVisibleText = typeof document.body.innerText === "string" ? Boolean(document.body.innerText.trim()) : runs.length > 0;
    return { runs, truncated, hasVisibleText };
  }
  function layoutVisualTextRuns(runs, slices, sourceWidth) {
    const output = slices.map(() => []);
    let truncated = false;
    let totalRuns = 0;
    let totalCharacters = 0;
    let totalJsonBytes = 0;
    const encoder = new TextEncoder();
    for (const run of runs) {
      if (![run.x, run.y, run.width, run.height, run.fontSize].every(Number.isFinite) || !run.text.trim()) {
        truncated = true;
        continue;
      }
      const center = run.y + run.height / 2;
      let low = 0;
      let high = slices.length;
      while (low < high) {
        const middle = Math.floor((low + high) / 2);
        if (slices[middle].top + slices[middle].height <= center) low = middle + 1;
        else high = middle;
      }
      const index = low;
      const slice = slices[index];
      if (!slice || center < slice.top || center >= slice.top + slice.height) {
        truncated = true;
        continue;
      }
      const left = Math.max(0, run.x);
      const right = Math.min(sourceWidth, run.x + run.width);
      const top = Math.max(0, run.y - slice.top);
      const bottom = Math.min(slice.height, run.y + run.height - slice.top);
      if (right - left <= 0 || bottom - top <= 0) {
        truncated = true;
        continue;
      }
      if (output[index].length >= MAX_VISUAL_TEXT_RUNS_PER_SLICE || totalRuns >= MAX_VISUAL_TEXT_RUNS || totalCharacters >= MAX_VISUAL_TEXT_CHARS) {
        truncated = true;
        break;
      }
      const text = run.text.slice(0, MAX_VISUAL_TEXT_RUN_CHARS);
      if (text.length !== run.text.length || totalCharacters + text.length > MAX_VISUAL_TEXT_CHARS) {
        truncated = true;
        if (totalCharacters + text.length > MAX_VISUAL_TEXT_CHARS) break;
      }
      const placed = {
        text,
        x: rounded(left),
        y: rounded(top),
        width: rounded(right - left),
        height: rounded(bottom - top),
        fontSize: run.fontSize,
        bold: run.bold
      };
      const bytes = encoder.encode(JSON.stringify(placed)).length + 1;
      if (totalJsonBytes + bytes > MAX_VISUAL_TEXT_JSON_BYTES) {
        truncated = true;
        break;
      }
      output[index].push(placed);
      totalRuns++;
      totalCharacters += text.length;
      totalJsonBytes += bytes;
    }
    return { slices: output, truncated };
  }
  function planVisualSlices(width, height, boundaries, maxPages = MAX_VISUAL_PAGES, ratio = PDF_CONTENT_RATIO) {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 16 || height < 1) throw new Error("EMPTY_PAGE");
    if (!Number.isFinite(ratio) || ratio <= 0) throw new Error("EMPTY_PAGE");
    const numericLimit = Number.isFinite(maxPages) ? Math.floor(maxPages) : MAX_VISUAL_PAGES;
    const limit = Math.max(1, Math.min(MAX_VISUAL_PAGES, numericLimit));
    const idealHeight = width * ratio;
    const sorted = Array.from(new Set(boundaries.filter((value) => Number.isFinite(value) && value > 0 && value < height).map((value) => Math.round(value)))).sort((a, b) => a - b);
    const slices = [];
    let top = 0;
    let cursor = 0;
    while (top < height - 1 && slices.length < limit) {
      const remaining = height - top;
      let end = height;
      if (remaining > idealHeight * 1.08) {
        const ideal = top + idealHeight;
        const minimum = top + idealHeight * 0.55;
        while (cursor < sorted.length && sorted[cursor] <= top + 1) cursor++;
        let best = null;
        let bestDistance = Number.POSITIVE_INFINITY;
        for (let index = cursor; index < sorted.length && sorted[index] <= ideal; index++) {
          const candidate = sorted[index];
          if (candidate < minimum || height - candidate < 8) continue;
          const distance = ideal - candidate;
          if (distance < bestDistance) {
            best = candidate;
            bestDistance = distance;
          }
        }
        end = best != null ? best : ideal;
        if (height - end < 8) end = height;
      }
      if (end > top) slices.push({ top, height: end - top });
      top = end;
    }
    return { slices, truncated: top < height - 1 };
  }
  function checkpoint(options) {
    var _a;
    if ((_a = options.shouldCancel) == null ? void 0 : _a.call(options)) throw new Error("CANCELLED");
  }
  function boundariesOf(document, width, ratio = PDF_CONTENT_RATIO) {
    const view = document.defaultView;
    if (!view || !document.body) return [];
    const scrollY = view.scrollY || 0;
    const result = [];
    const maximumElementHeight = width * ratio * 1.1;
    for (const element of Array.from(document.body.querySelectorAll("*"))) {
      if (element.matches(OWN_UI) || element.closest(OWN_UI)) continue;
      if (/^(IMG|PICTURE|VIDEO|CANVAS|SVG|H[1-6]|P|SPAN|SMALL|TIME|STRONG|EM|B|I)$/.test(element.tagName)) continue;
      const rect = element.getBoundingClientRect();
      if (rect.width < width * 0.25 || rect.height < 6 || rect.height > maximumElementHeight) continue;
      const style = view.getComputedStyle(element);
      if (style.display === "none" || style.display === "inline" || style.visibility !== "visible" || style.position === "fixed") continue;
      result.push(rect.bottom + scrollY);
    }
    return result;
  }
  function cssText(style) {
    const declarations = [];
    for (let index = 0; index < style.length; index++) {
      const property = style.item(index);
      if (!property || /^(animation|transition|scroll-behavior|caret-color)/.test(property)) continue;
      const value = style.getPropertyValue(property);
      if (value) declarations.push(`${property}:${value}`);
    }
    declarations.push("animation:none", "transition:none", "content-visibility:visible", "caret-color:transparent", "overflow-anchor:none");
    return declarations.join(";");
  }
  function pseudoText(content) {
    if (!content || content === "none" || content === "normal" || content.includes("url(")) return null;
    const quote = content[0];
    if ((quote === '"' || quote === "'") && content.endsWith(quote)) return content.slice(1, -1);
    return null;
  }
  function cloneVisual(document, width, height, options, root = document.body) {
    const view = document.defaultView;
    if (!view || !root) throw new Error("EMPTY_PAGE");
    const resources = /* @__PURE__ */ new Map();
    const tokensByUrl = /* @__PURE__ */ new Map();
    let resourceCount = 0;
    const tokenFor = (url) => {
      const existing = tokensByUrl.get(url);
      if (existing) return existing;
      if (resourceCount >= MAX_INLINE_RESOURCES) throw new Error("TOO_LARGE");
      const token = `data:application/x-pdf-blitzkrieg,${resourceCount++}`;
      resources.set(token, url);
      tokensByUrl.set(url, token);
      return token;
    };
    const absoluteUrl = (raw) => raw.startsWith("data:") ? raw : new URL(raw, document.baseURI).href;
    const replaceUrls = (css) => css.replace(/url\(\s*(["']?)(.*?)\1\s*\)/gi, (match, _quote, raw) => {
      if (!raw || raw.startsWith("#")) return match;
      try {
        return `url("${tokenFor(absoluteUrl(raw))}")`;
      } catch (e) {
        return "none";
      }
    });
    const applyStyle = (source, target, pseudo) => {
      const computed = view.getComputedStyle(source, pseudo || null);
      if (computed.display === "none") {
        target.setAttribute("style", "display:none");
        return;
      }
      let css = replaceUrls(cssText(computed));
      if (computed.position === "fixed" || computed.position === "sticky") {
        const rect = source.getBoundingClientRect();
        css += `;position:absolute;left:${rect.left + view.scrollX}px;top:${rect.top + view.scrollY}px;right:auto;bottom:auto`;
      }
      target.setAttribute("style", css);
    };
    const cloneNode = (source) => {
      checkpoint(options);
      if (source.nodeType === view.Node.TEXT_NODE) return document.createTextNode(source.textContent || "");
      if (source.nodeType !== view.Node.ELEMENT_NODE) return null;
      const element = source;
      const tag = element.tagName.toLowerCase();
      if (["script", "style", "noscript", "link", "meta", "base", "iframe", "object", "embed", "source"].includes(tag)) return null;
      if (element.matches(OWN_UI) || element.closest(OWN_UI) || element.hasAttribute("hidden") || element.getAttribute("aria-hidden") === "true") return null;
      let target;
      if (tag === "canvas") {
        target = document.createElementNS(XHTML_NS, "img");
        try {
          target.setAttribute("src", element.toDataURL("image/png"));
        } catch (e) {
          target.setAttribute("src", TRANSPARENT_PIXEL);
        }
      } else if (tag === "video") {
        target = document.createElementNS(XHTML_NS, "img");
        const poster = element.poster;
        if (poster) {
          try {
            target.setAttribute("src", tokenFor(absoluteUrl(poster)));
          } catch (e) {
            target.setAttribute("src", TRANSPARENT_PIXEL);
          }
        } else target.setAttribute("src", TRANSPARENT_PIXEL);
      } else {
        const namespace = element.namespaceURI || XHTML_NS;
        target = document.createElementNS(namespace, namespace === SVG_NS ? element.localName : tag);
        for (let index = 0; index < element.attributes.length; index++) {
          const attribute = element.attributes[index];
          if (/^on/i.test(attribute.name) || ["srcdoc", "nonce", "integrity", "srcset"].includes(attribute.name)) continue;
          if (tag === "img" && attribute.name === "src" || tag === "image" && namespace === SVG_NS && ["href", "xlink:href"].includes(attribute.name)) continue;
          target.setAttribute(attribute.name, attribute.value);
        }
      }
      applyStyle(element, target);
      if (tag === "img") {
        const image = element;
        const sourceUrl = imageSource(image);
        target.removeAttribute("srcset");
        if (sourceUrl) {
          try {
            target.setAttribute("src", tokenFor(absoluteUrl(sourceUrl)));
          } catch (e) {
            target.setAttribute("src", TRANSPARENT_PIXEL);
          }
        } else target.setAttribute("src", TRANSPARENT_PIXEL);
        if (!target.hasAttribute("alt")) target.setAttribute("alt", image.alt || "");
      }
      if (tag === "image" && element.namespaceURI === SVG_NS) {
        for (const name of ["href", "xlink:href"]) {
          const raw = element.getAttribute(name) || "";
          if (!raw || raw.startsWith("#")) continue;
          try {
            target.setAttribute(name, tokenFor(absoluteUrl(raw)));
          } catch (e) {
            target.removeAttribute(name);
          }
        }
      }
      if (tag === "use") {
        for (const name of ["href", "xlink:href"]) {
          const raw = target.getAttribute(name) || "";
          if (raw && !raw.startsWith("#")) target.removeAttribute(name);
        }
      }
      if (tag === "input") {
        const input = element;
        target.setAttribute("value", input.value);
        if (input.checked) target.setAttribute("checked", "checked");
        else target.removeAttribute("checked");
      }
      if (tag === "textarea") target.textContent = element.value;
      if (tag === "option") {
        if (element.selected) target.setAttribute("selected", "selected");
        else target.removeAttribute("selected");
      }
      const before = (() => {
        const style = view.getComputedStyle(element, "::before");
        const text = pseudoText(style.content);
        if (text === null || style.display === "none") return null;
        const span = document.createElementNS(XHTML_NS, "span");
        span.textContent = text;
        applyStyle(element, span, "::before");
        return span;
      })();
      if (before) target.append(before);
      for (const child of Array.from(element.childNodes)) {
        const cloned = cloneNode(child);
        if (cloned) target.append(cloned);
      }
      const afterStyle = view.getComputedStyle(element, "::after");
      const afterText = pseudoText(afterStyle.content);
      if (afterText !== null && afterStyle.display !== "none") {
        const after = document.createElementNS(XHTML_NS, "span");
        after.textContent = afterText;
        applyStyle(element, after, "::after");
        target.append(after);
      }
      return target;
    };
    const body = cloneNode(root);
    if (!body) throw new Error("EMPTY_PAGE");
    if (options.decorationOnly) while (body.firstChild) body.removeChild(body.firstChild);
    const wrapper = document.createElementNS(XHTML_NS, "div");
    const bodyBackground = view.getComputedStyle(document.body).backgroundColor;
    const htmlBackground = view.getComputedStyle(document.documentElement).backgroundColor;
    const background = bodyBackground && bodyBackground !== "transparent" && bodyBackground !== "rgba(0, 0, 0, 0)" ? bodyBackground : htmlBackground;
    wrapper.setAttribute("style", `box-sizing:border-box;width:${width}px;min-height:${height}px;margin:0;padding:0;background-color:${options.transparentBackground ? "transparent" : background || "#fff"}`);
    wrapper.append(body);
    return { clone: wrapper, resources };
  }
  async function normalizeImageResource(document, resource) {
    if (resource.mime !== "image/avif") return resource;
    const image = await loadImage(document, `data:${resource.mime};base64,${resource.data}`);
    const sourceWidth = image.naturalWidth;
    const sourceHeight = image.naturalHeight;
    if (!(sourceWidth > 0 && sourceHeight > 0)) throw new Error("INVALID_IMAGE");
    const scale = Math.min(
      1,
      4096 / sourceWidth,
      4096 / sourceHeight,
      Math.sqrt(16e6 / (sourceWidth * sourceHeight))
    );
    if (!Number.isFinite(scale) || scale <= 0) throw new Error("IMAGE_TOO_LARGE");
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.floor(sourceWidth * scale));
    canvas.height = Math.max(1, Math.floor(sourceHeight * scale));
    try {
      const context = canvas.getContext("2d", { alpha: false });
      if (!context) throw new Error("VISUAL_RENDER_FAILED");
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      return encodedJpeg(canvas);
    } finally {
      canvas.width = 1;
      canvas.height = 1;
    }
  }
  async function browserImageData(document, url) {
    const resource = await imageResource({ ref: "img://visual-source", url, widthHint: 800 }, { allowBrowserFormats: true });
    const normalized = await normalizeImageResource(document, resource);
    return `data:${normalized.mime};base64,${normalized.data}`;
  }
  async function inlineResources(clone, options, warnings) {
    const entries = Array.from(clone.resources.entries());
    const cache = /* @__PURE__ */ new Map();
    let cursor = 0;
    let completed = 0;
    let failures = 0;
    let totalCharacters = 0;
    const fetchOne = (url) => {
      const cached = cache.get(url);
      if (cached) return cached;
      const promise = browserImageData(clone.clone.ownerDocument, url).catch((error) => {
        if (error instanceof Error && error.message === "CANCELLED") throw error;
        failures++;
        return TRANSPARENT_PIXEL;
      });
      cache.set(url, promise);
      return promise;
    };
    const replacements = /* @__PURE__ */ new Map();
    const worker = async () => {
      var _a;
      while (cursor < entries.length) {
        checkpoint(options);
        const index = cursor++;
        const [token, url] = entries[index];
        const data = await fetchOne(url);
        checkpoint(options);
        replacements.set(token, data);
        totalCharacters += data.length;
        if (totalCharacters > MAX_INLINE_RESOURCE_CHARS) throw new Error("TOO_LARGE");
        completed++;
        (_a = options.onProgress) == null ? void 0 : _a.call(options, completed, entries.length, "resources");
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, entries.length) }, worker));
    if (failures) warnings.push(`${failures} \u4E2A\u89C6\u89C9\u8D44\u6E90\u5730\u5740\u4E0D\u53EF\u7528\uFF0C\u5DF2\u4FDD\u7559\u5176\u5E03\u5C40\u4F4D\u7F6E`);
    let xml = new XMLSerializer().serializeToString(clone.clone);
    for (const [token, data] of replacements) xml = xml.split(token).join(data);
    clone.resources.clear();
    clone.xml = xml;
  }
  function loadImage(document, url) {
    return new Promise((resolve, reject) => {
      var _a;
      const ImageConstructor = (_a = document.defaultView) == null ? void 0 : _a.Image;
      if (!ImageConstructor) {
        reject(new Error("VISUAL_RENDER_FAILED"));
        return;
      }
      const image = new ImageConstructor();
      let settled = false;
      const timer = setTimeout(() => finish(new Error("VISUAL_RENDER_FAILED")), 2e4);
      const finish = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        image.onload = null;
        image.onerror = null;
        if (error) reject(error);
        else resolve(image);
      };
      image.onload = () => finish();
      image.onerror = () => finish(new Error("VISUAL_RENDER_FAILED"));
      image.src = url;
    });
  }
  async function renderSlice(document, xml, width, totalHeight, slice, scale, transparent = false) {
    const output = document.createElement("canvas");
    output.width = Math.max(1, Math.floor(width * scale));
    output.height = Math.max(1, Math.floor(slice.height * scale));
    const context = output.getContext("2d", { alpha: transparent });
    if (!context) throw new Error("VISUAL_RENDER_FAILED");
    if (!transparent) {
      context.fillStyle = "#fff";
      context.fillRect(0, 0, output.width, output.height);
    }
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${output.width}" height="${output.height}" viewBox="0 ${slice.top} ${width} ${slice.height}"><foreignObject x="0" y="0" width="${width}" height="${totalHeight}">${xml}</foreignObject></svg>`;
    const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    const image = await loadImage(document, url);
    context.drawImage(image, 0, 0, output.width, output.height);
    return output;
  }
  function encodedJpeg(canvas) {
    let data = "";
    for (const quality of [0.92, 0.84, 0.76, 0.66, 0.56]) {
      data = canvas.toDataURL("image/jpeg", quality).split(",", 2)[1] || "";
      if (data && data.length * 3 / 4 <= 5 * 1024 * 1024) return { mime: "image/jpeg", data };
    }
    throw new Error("TOO_LARGE");
  }
  function encodedPng(canvas) {
    const data = canvas.toDataURL("image/png").split(",", 2)[1] || "";
    if (!data || data.length * 3 / 4 > 5 * 1024 * 1024) throw new Error("TOO_LARGE");
    return { mime: "image/png", data };
  }
  async function rasterizeIndependentElement(document, element, options = {}) {
    const view = document.defaultView;
    if (!view) throw new Error("EMPTY_PAGE");
    const rect = element.getBoundingClientRect();
    const width = Math.ceil(rect.width);
    const height = Math.ceil(rect.height);
    if (width < 1 || height < 1) throw new Error("EMPTY_IMAGE");
    const scaleLimit = Math.min(2, 4096 / width, 8192 / height, Math.sqrt(16e6 / (width * height)));
    const scale = Math.min(Math.max(0.75, Math.min(view.devicePixelRatio || 1, 2)), scaleLimit);
    if (!Number.isFinite(scale) || scale < 0.75) throw new Error("TOO_LARGE");
    const localOptions = __spreadProps(__spreadValues({}, options), { transparentBackground: true });
    const cloned = cloneVisual(document, width, height, localOptions, element);
    const warnings = [];
    await inlineResources(cloned, localOptions, warnings);
    if (!cloned.xml) throw new Error("VISUAL_RENDER_FAILED");
    const canvas = await renderSlice(document, cloned.xml, width, height, { top: 0, height }, scale, true);
    try {
      return encodedPng(canvas);
    } finally {
      canvas.width = 1;
      canvas.height = 1;
    }
  }
  function mostlyBlank(document, canvas) {
    const sample = document.createElement("canvas");
    sample.width = 96;
    sample.height = 96;
    const context = sample.getContext("2d", { alpha: false, willReadFrequently: true });
    if (!context) return true;
    context.fillStyle = "#fff";
    context.fillRect(0, 0, sample.width, sample.height);
    context.drawImage(canvas, 0, 0, sample.width, sample.height);
    const pixels = context.getImageData(0, 0, sample.width, sample.height).data;
    let nonWhite = 0;
    let samples = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      samples++;
      if (pixels[index] < 245 || pixels[index + 1] < 245 || pixels[index + 2] < 245) nonWhite++;
    }
    const blank = samples > 0 && nonWhite / samples < 1e-3;
    sample.width = 1;
    sample.height = 1;
    return blank;
  }
  async function captureVisualDocument(document, options = {}) {
    var _a, _b;
    const view = document.defaultView;
    if (!view || !document.body) throw new Error("EMPTY_PAGE");
    const width = Math.ceil(Math.max(document.documentElement.scrollWidth, document.body.scrollWidth, view.innerWidth));
    const bodyRect = document.body.getBoundingClientRect();
    const height = Math.ceil(Math.max(document.body.scrollHeight, bodyRect.bottom + view.scrollY));
    if (width < 16 || height < 1) throw new Error("EMPTY_PAGE");
    if (width > 8192 || height > 2e6) throw new Error("TOO_LARGE");
    checkpoint(options);
    const plan = planVisualSlices(width, height, boundariesOf(document, width), options.maxPages, options.contentRatio);
    if (!plan.slices.length) throw new Error("EMPTY_PAGE");
    const warnings = [];
    if (plan.truncated) warnings.push("\u9875\u9762\u8FC7\u957F\uFF0C\u89C6\u89C9\u5FEB\u7167\u5DF2\u8FBE\u5230\u9875\u6570\u4E0A\u9650");
    const collectedText = collectVisualText(document, options);
    const visualText = layoutVisualTextRuns(collectedText.runs, plan.slices, width);
    if (collectedText.truncated || visualText.truncated) {
      warnings.push("\u53EF\u89C1\u6587\u5B57\u8FC7\u591A\u6216\u5750\u6807\u4E0D\u53D7\u652F\u6301\uFF0C\u53EF\u9009\u62E9\u6587\u672C\u5C42\u5DF2\u6309\u4E0A\u9650\u622A\u65AD\uFF1B\u89C6\u89C9\u9875\u9762\u4E0D\u53D7\u5F71\u54CD");
    }
    if (collectedText.hasVisibleText && collectedText.runs.length === 0) {
      warnings.push("\u672A\u80FD\u8BFB\u53D6\u53EF\u89C1\u6587\u5B57\u5750\u6807\uFF0C\u5F53\u524D PDF \u53EF\u80FD\u6CA1\u6709\u53EF\u9009\u62E9\u6587\u672C");
    }
    const cloned = cloneVisual(document, width, height, options);
    await inlineResources(cloned, options, warnings);
    if (!cloned.xml) throw new Error("VISUAL_RENDER_FAILED");
    const maxSliceHeight = Math.max(...plan.slices.map((slice) => slice.height));
    const scaleLimit = Math.min(
      2,
      4096 / width,
      8192 / maxSliceHeight,
      Math.sqrt(16e6 / (width * maxSliceHeight))
    );
    const desiredScale = Math.max(0.75, Math.min(view.devicePixelRatio || 1, 2));
    const scale = Math.min(desiredScale, scaleLimit);
    if (!Number.isFinite(scale) || scale < 0.75) throw new Error("TOO_LARGE");
    const pages = [];
    const resources = {};
    let totalCharacters = 0;
    let nonBlank = 0;
    for (let index = 0; index < plan.slices.length; index++) {
      checkpoint(options);
      const canvas = await renderSlice(document, cloned.xml, width, height, plan.slices[index], scale);
      try {
        checkpoint(options);
        if (!mostlyBlank(document, canvas)) nonBlank++;
        const resource = encodedJpeg(canvas);
        totalCharacters += resource.data.length;
        if (totalCharacters > MAX_TOTAL_IMAGE_CHARS) throw new Error("TOO_LARGE");
        const ref = `img://visual-${index}`;
        resources[ref] = resource;
        pages.push({ blocks: [{
          type: "image",
          ref,
          widthHint: 499,
          sourceWidth: width,
          sourceHeight: plan.slices[index].height,
          textRuns: visualText.slices[index]
        }] });
        (_a = options.onProgress) == null ? void 0 : _a.call(options, index + 1, plan.slices.length, "pages");
      } finally {
        canvas.width = 1;
        canvas.height = 1;
      }
    }
    if (!nonBlank && (document.body.textContent || "").trim()) throw new Error("VISUAL_RENDER_FAILED");
    return {
      contract: {
        contract: "pdf-blitzkrieg/page-content",
        version: 1,
        meta: { title: document.title.trim().slice(0, 300) || "Untitled", sourceUrl: ((_b = document.location) == null ? void 0 : _b.href) || "", createdAt: (/* @__PURE__ */ new Date()).toISOString(), layout: "visual" },
        pages,
        resources
      },
      images: [],
      warnings
    };
  }
  return __toCommonJS(visual_exports);
})();
