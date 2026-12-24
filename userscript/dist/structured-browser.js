"use strict";
var PDFStructured = (() => {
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

  // src/structured.ts
  var structured_exports = {};
  __export(structured_exports, {
    androidColor: () => androidColor,
    captureStructuredDocument: () => captureStructuredDocument,
    collectStructuredLinks: () => collectStructuredLinks,
    layoutStructuredElements: () => layoutStructuredElements,
    layoutStructuredLinks: () => layoutStructuredLinks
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
  var MAX_VISUAL_TEXT_JSON_BYTES = 2 * 1024 * 1024;
  var XHTML_NS = "http://www.w3.org/1999/xhtml";
  var SVG_NS = "http://www.w3.org/2000/svg";
  var TRANSPARENT_PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNgYGBgAAAABQABeqhXUAAAAABJRU5ErkJggg==";
  var OWN_UI = "#pdf-blitzkrieg-generate,#pdf-blitzkrieg-style";
  function normalizedText(value) {
    return value.replace(/\s+/g, " ").trim();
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

  // src/structured.ts
  var MAX_STRUCTURED_PAGES = 200;
  var MAX_DOM_NODES = 6e4;
  var MAX_STRUCTURED_ELEMENTS = 3e4;
  var MAX_STRUCTURED_ELEMENTS_PER_PAGE = 4e3;
  var MAX_STRUCTURED_TEXT_CHARS = 6e5;
  var MAX_STRUCTURED_JSON_BYTES = 6 * 1024 * 1024;
  var MAX_LOCAL_FALLBACKS = 300;
  var MAX_TOTAL_IMAGE_CHARS2 = 44 * 1024 * 1024;
  var MAX_STRUCTURED_LINKS = 1e4;
  var MAX_STRUCTURED_FRAGMENTS = 3e4;
  var MAX_LINK_FRAGMENTS_PER_LINK = 64;
  var MAX_STRUCTURED_DESTINATIONS = 5e3;
  var MAX_LINK_URI_CHARS = 8192;
  var OWN_UI2 = "#pdf-blitzkrieg-generate,#pdf-blitzkrieg-style";
  function rounded(value) {
    return Math.round(value * 1e3) / 1e3;
  }
  function checkpoint2(options) {
    var _a;
    if ((_a = options.shouldCancel) == null ? void 0 : _a.call(options)) throw new Error("CANCELLED");
  }
  function intersects(element, slice) {
    return element.y < slice.top + slice.height && element.y + element.height > slice.top;
  }
  function layoutStructuredElements(elements, slices, sourceWidth = Number.POSITIVE_INFINITY) {
    const pages = slices.map(() => []);
    const encoder = new TextEncoder();
    let truncated = false;
    let total = 0;
    let characters = 0;
    let jsonBytes = 0;
    for (const element of elements) {
      if (![element.x, element.y, element.width, element.height].every(Number.isFinite) || element.width <= 0 || element.height <= 0) {
        truncated = true;
        continue;
      }
      for (let index = 0; index < slices.length; index++) {
        const slice = slices[index];
        const isText = element.type === "text";
        const center = element.y + element.height / 2;
        if (isText ? !(center >= slice.top && center < slice.top + slice.height) : !intersects(element, slice)) continue;
        if (pages[index].length >= MAX_STRUCTURED_ELEMENTS_PER_PAGE || total >= MAX_STRUCTURED_ELEMENTS || characters >= MAX_STRUCTURED_TEXT_CHARS) {
          truncated = true;
          break;
        }
        let placed = __spreadProps(__spreadValues({}, element), { y: rounded(element.y - slice.top) });
        if (placed.type === "text") {
          const left = Math.max(0, placed.x);
          const right = Math.min(sourceWidth, placed.x + placed.width);
          const top = Math.max(0, placed.y);
          const bottom = Math.min(slice.height, placed.y + placed.height);
          if (right - left <= 0 || bottom - top <= 0) {
            truncated = true;
            continue;
          }
          placed = __spreadProps(__spreadValues({}, placed), { x: rounded(left), y: rounded(top), width: rounded(right - left), height: rounded(bottom - top) });
          if (characters + placed.text.length > MAX_STRUCTURED_TEXT_CHARS) {
            truncated = true;
            break;
          }
        }
        const bytes = encoder.encode(JSON.stringify(placed)).length + 1;
        if (jsonBytes + bytes > MAX_STRUCTURED_JSON_BYTES) {
          truncated = true;
          break;
        }
        pages[index].push(placed);
        total++;
        jsonBytes += bytes;
        if (placed.type === "text") characters += placed.text.length;
      }
    }
    return { pages, truncated };
  }
  function layoutStructuredLinks(captured, capturedDestinations, slices, sourceWidth) {
    const links = slices.map(() => []);
    const destinations = slices.map(() => []);
    let truncated = false;
    let linkCount = 0;
    let fragmentCount = 0;
    for (const link of captured) {
      const fragments = slices.map(() => []);
      for (const fragment of link.fragments) {
        for (let index = 0; index < slices.length; index++) {
          const slice = slices[index];
          const left = Math.max(0, fragment.x);
          const right = Math.min(sourceWidth, fragment.x + fragment.width);
          const top = Math.max(slice.top, fragment.y);
          const bottom = Math.min(slice.top + slice.height, fragment.y + fragment.height);
          if (right - left <= 0 || bottom - top <= 0) continue;
          if (fragments[index].length >= MAX_LINK_FRAGMENTS_PER_LINK || fragmentCount >= MAX_STRUCTURED_FRAGMENTS) {
            truncated = true;
            continue;
          }
          fragments[index].push({
            x: rounded(left),
            y: rounded(top - slice.top),
            width: rounded(right - left),
            height: rounded(bottom - top)
          });
          fragmentCount++;
        }
      }
      fragments.forEach((items, index) => {
        if (!items.length) return;
        if (linkCount >= MAX_STRUCTURED_LINKS) {
          truncated = true;
          return;
        }
        links[index].push({ fragments: items, action: link.action, description: link.description });
        linkCount++;
      });
    }
    for (const destination of capturedDestinations) {
      if (destinations.flat().length >= MAX_STRUCTURED_DESTINATIONS) {
        truncated = true;
        break;
      }
      let index = slices.findIndex((slice) => destination.y >= slice.top && destination.y < slice.top + slice.height);
      if (index < 0) index = destination.y < 0 ? 0 : slices.length - 1;
      if (index < 0) continue;
      const y = Math.max(0, Math.min(slices[index].height, destination.y - slices[index].top));
      destinations[index].push({ id: destination.id, y: rounded(y) });
    }
    return { links, destinations, truncated };
  }
  function withoutHash(url) {
    const copy = new URL(url.href);
    copy.hash = "";
    return copy.href;
  }
  function collectStructuredLinks(document, view, sourceWidth, sourceHeight, options = {}) {
    var _a, _b;
    const links = [];
    const destinations = [];
    const destinationTargets = /* @__PURE__ */ new Map();
    let skipped = 0;
    let truncated = false;
    let fragments = 0;
    const documentUrl = new URL(((_a = document.location) == null ? void 0 : _a.href) || document.baseURI);
    const anchors = Array.from(document.querySelectorAll("a[href]"));
    for (const item of anchors) {
      checkpoint2(options);
      const anchor = item;
      if (!visibleTextParent(anchor, view) || anchor.matches(OWN_UI2) || anchor.closest(OWN_UI2)) continue;
      if (links.length >= MAX_STRUCTURED_LINKS || fragments >= MAX_STRUCTURED_FRAGMENTS) {
        truncated = true;
        break;
      }
      try {
        const raw = ((_b = anchor.getAttribute("href")) == null ? void 0 : _b.trim()) || "";
        if (!raw || Array.from(raw).some((character) => character.charCodeAt(0) <= 32 || character.charCodeAt(0) === 127)) {
          skipped++;
          continue;
        }
        const url = new URL(raw, document.baseURI);
        let action;
        if (url.hash.length > 1 && withoutHash(url) === withoutHash(documentUrl)) {
          let id;
          try {
            id = decodeURIComponent(url.hash.slice(1));
          } catch (e) {
            skipped++;
            continue;
          }
          const target = document.getElementById(id) || Array.from(document.getElementsByName(id))[0];
          if (!target || !visibleTextParent(target, view)) {
            skipped++;
            continue;
          }
          let destination = destinationTargets.get(target);
          if (!destination) {
            if (destinations.length >= MAX_STRUCTURED_DESTINATIONS) {
              truncated = true;
              skipped++;
              continue;
            }
            const targetRect = target.getBoundingClientRect();
            if (!Number.isFinite(targetRect.top)) {
              skipped++;
              continue;
            }
            destination = `dest-${destinationTargets.size}`;
            destinationTargets.set(target, destination);
            destinations.push({
              id: destination,
              y: rounded(Math.max(0, Math.min(sourceHeight, targetRect.top + view.scrollY)))
            });
          }
          action = { type: "goto", destination };
        } else {
          if (!["http:", "https:"].includes(url.protocol) || url.href.length > MAX_LINK_URI_CHARS) {
            skipped++;
            continue;
          }
          action = { type: "uri", uri: url.href };
        }
        const clientRects = typeof anchor.getClientRects === "function" ? Array.from(anchor.getClientRects()) : [];
        const rectangles = clientRects.length ? clientRects : [anchor.getBoundingClientRect()];
        const lineFragments = [];
        for (const rectangle of rectangles) {
          const x = rectangle.left + view.scrollX;
          const y = rectangle.top + view.scrollY;
          if (![x, y, rectangle.width, rectangle.height].every(Number.isFinite) || rectangle.width <= 0 || rectangle.height <= 0 || x >= sourceWidth || x + rectangle.width <= 0 || y >= sourceHeight || y + rectangle.height <= 0) continue;
          if (lineFragments.length >= MAX_LINK_FRAGMENTS_PER_LINK || fragments >= MAX_STRUCTURED_FRAGMENTS) {
            truncated = true;
            break;
          }
          lineFragments.push({
            x: rounded(x),
            y: rounded(y),
            width: rounded(rectangle.width),
            height: rounded(rectangle.height)
          });
          fragments++;
        }
        if (!lineFragments.length) {
          skipped++;
          continue;
        }
        links.push({
          fragments: lineFragments,
          action,
          description: (anchor.getAttribute("aria-label") || anchor.textContent || "").trim().slice(0, 500)
        });
      } catch (e) {
        skipped++;
      }
    }
    return { links, destinations, skipped, truncated };
  }
  function androidColor(value) {
    const input = value.trim().toLowerCase();
    if (!input || input === "transparent") return null;
    const short = /^#([0-9a-f]{3,4})$/i.exec(input);
    if (short) {
      const digits = short[1].split("").map((character) => character + character).join("");
      return androidColor(`#${digits}`);
    }
    const hex = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(input);
    if (hex) return hex[2] ? `#${hex[2]}${hex[1]}`.toUpperCase() : `#${hex[1]}`.toUpperCase();
    const rgb = /^rgba?\(\s*([^)]*)\)$/.exec(input);
    if (!rgb) return null;
    const parts = rgb[1].split(/[\s,\/]+/).filter(Boolean);
    if (parts.length < 3) return null;
    const channel = (part) => {
      const number = Number.parseFloat(part);
      if (!Number.isFinite(number)) return null;
      return Math.round(Math.max(0, Math.min(255, part.endsWith("%") ? number * 2.55 : number)));
    };
    const channels = parts.slice(0, 3).map(channel);
    if (channels.some((channel2) => channel2 === null)) return null;
    let alpha = 255;
    if (parts.length >= 4) {
      const parsed = Number.parseFloat(parts[3]);
      if (!Number.isFinite(parsed)) return null;
      alpha = Math.round(Math.max(0, Math.min(1, parts[3].endsWith("%") ? parsed / 100 : parsed)) * 255);
    }
    if (alpha === 0) return null;
    const hexChannel = (number) => number.toString(16).padStart(2, "0");
    const color = channels.map(hexChannel).join("");
    return alpha === 255 ? `#${color}`.toUpperCase() : `#${hexChannel(alpha)}${color}`.toUpperCase();
  }
  function decoration(element, style, rect, view) {
    const x = rect.left + view.scrollX;
    const y = rect.top + view.scrollY;
    const base = { x: rounded(x), y: rounded(y), width: rounded(rect.width), height: rounded(rect.height) };
    const fill = androidColor(style.backgroundColor);
    const radius = Math.max(0, Number.parseFloat(style.borderTopLeftRadius) || 0);
    const widths = [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth].map((value) => Math.max(0, Number.parseFloat(value) || 0));
    const colors = [style.borderTopColor, style.borderRightColor, style.borderBottomColor, style.borderLeftColor].map(androidColor);
    const styles = [style.borderTopStyle, style.borderRightStyle, style.borderBottomStyle, style.borderLeftStyle];
    const visibleBorders = widths.map((width, index) => ({ width, color: colors[index], style: styles[index] })).filter((border) => border.width > 0 && border.color && border.style !== "none" && border.style !== "hidden");
    if (!visibleBorders.length) return fill ? [__spreadProps(__spreadValues({ type: "rect" }, base), { fill, radius })] : [];
    const uniform = visibleBorders.length === 4 && widths.every((width) => width === widths[0]) && colors.every((color) => color === colors[0]) && styles.every((value) => value === "solid");
    if (uniform) {
      return [__spreadProps(__spreadValues(__spreadValues({ type: "rect" }, base), fill ? { fill } : {}), { stroke: colors[0], strokeWidth: widths[0], radius })];
    }
    const output = fill ? [__spreadProps(__spreadValues({ type: "rect" }, base), { fill, radius })] : [];
    const sides = [
      { x, y, width: rect.width, height: widths[0], color: colors[0] },
      { x: x + rect.width - widths[1], y, width: widths[1], height: rect.height, color: colors[1] },
      { x, y: y + rect.height - widths[2], width: rect.width, height: widths[2], color: colors[2] },
      { x, y, width: widths[3], height: rect.height, color: colors[3] }
    ];
    sides.forEach((side, index) => {
      if (widths[index] <= 0 || !side.color || styles[index] === "none" || styles[index] === "hidden") return;
      output.push({
        type: "rect",
        x: rounded(side.x),
        y: rounded(side.y),
        width: rounded(side.width),
        height: rounded(side.height),
        fill: side.color,
        radius: 0
      });
    });
    return output;
  }
  function imageFit(style) {
    return style.objectFit === "cover" || style.objectFit === "contain" ? style.objectFit : "fill";
  }
  async function captureStructuredDocument(document, options = {}) {
    var _a, _b;
    const view = document.defaultView;
    if (!view || !document.body) throw new Error("EMPTY_PAGE");
    checkpoint2(options);
    const width = Math.ceil(Math.max(document.documentElement.scrollWidth, document.body.scrollWidth, view.innerWidth));
    const bodyRect = document.body.getBoundingClientRect();
    const height = Math.ceil(Math.max(document.body.scrollHeight, bodyRect.bottom + view.scrollY));
    if (width < 16 || height < 1) throw new Error("EMPTY_PAGE");
    if (width > 8192 || height > 2e6) throw new Error("TOO_LARGE");
    const plan = planVisualSlices(width, height, boundariesOf(document, width, options.contentRatio), options.maxPages || MAX_STRUCTURED_PAGES, options.contentRatio);
    if (!plan.slices.length) throw new Error("EMPTY_PAGE");
    const warnings = [];
    if (plan.truncated) warnings.push("\u9875\u9762\u8FC7\u957F\uFF0C\u7ED3\u6784\u5316\u5143\u7D20\u5DF2\u8FBE\u5230\u9875\u6570\u4E0A\u9650");
    const records = [];
    const images = [];
    const refsByUrl = /* @__PURE__ */ new Map();
    const resources = {};
    const fallbackTasks = [];
    let order = 0;
    let nodes = 0;
    let truncatedText = false;
    let unsupported = 0;
    let fallbackOverflow = 0;
    const record = (element) => {
      records.push({ order: order++, element });
    };
    const sourceUrl = ((_a = document.location) == null ? void 0 : _a.href) || document.baseURI || "";
    const htmlFill = androidColor(view.getComputedStyle(document.documentElement).backgroundColor);
    if (htmlFill) record({ type: "rect", x: 0, y: 0, width, height, fill: htmlFill, radius: 0 });
    const addImage = (element, url, role, style) => {
      const rect = element.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      let ref = refsByUrl.get(url);
      if (!ref) {
        ref = `img://structured-${images.length}`;
        refsByUrl.set(url, ref);
        const natural = element instanceof view.HTMLImageElement ? element.naturalWidth : rect.width;
        images.push({ ref, url, widthHint: Math.min(8192, Math.max(16, Math.round(natural || rect.width || 800))) });
      }
      record({
        type: "image",
        ref,
        x: rounded(rect.left + view.scrollX),
        y: rounded(rect.top + view.scrollY),
        width: rounded(rect.width),
        height: rounded(rect.height),
        role,
        fit: imageFit(style),
        radius: Math.max(0, Number.parseFloat(style.borderTopLeftRadius) || 0)
      });
    };
    const addFallback = (element, role, decorationOnly, complex) => {
      const rect = element.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      if (fallbackTasks.length >= MAX_LOCAL_FALLBACKS) {
        fallbackOverflow++;
        return;
      }
      const style = view.getComputedStyle(element);
      const ref = `img://${role}-${fallbackTasks.length}`;
      fallbackTasks.push({ element, ref, decorationOnly, complex });
      record({
        type: "image",
        ref,
        x: rounded(rect.left + view.scrollX),
        y: rounded(rect.top + view.scrollY),
        width: rounded(rect.width),
        height: rounded(rect.height),
        role,
        fit: "fill",
        radius: Math.max(0, Number.parseFloat(style.borderTopLeftRadius) || 0)
      });
    };
    const walker = document.createTreeWalker(
      document.body,
      1 | 4
      /* element and text nodes */
    );
    let current = walker.nextNode();
    while (current) {
      checkpoint2(options);
      if (++nodes > MAX_DOM_NODES) {
        truncatedText = true;
        break;
      }
      if (current.nodeType === view.Node.TEXT_NODE) {
        const text = current;
        const parent = text.parentElement;
        if (!parent || !(text.textContent || "").trim() || parent.closest("svg,canvas,script,style,noscript,iframe,object,embed") || !visibleTextParent(parent, view)) {
          current = walker.nextNode();
          continue;
        }
        const style2 = view.getComputedStyle(parent);
        if (style2.writingMode && style2.writingMode !== "horizontal-tb") {
          truncatedText = true;
          current = walker.nextNode();
          continue;
        }
        const laidOut2 = textNodeLines(document, text, options);
        if (!laidOut2.complete) truncatedText = true;
        const weight = Number.parseInt(style2.fontWeight, 10);
        const bold = /bold/i.test(style2.fontWeight) || Number.isFinite(weight) && weight >= 600;
        const fontSize = Number.parseFloat(style2.fontSize);
        const color = androidColor(style2.color) || "#111111";
        for (const line of laidOut2.lines) {
          if (!Number.isFinite(fontSize) || fontSize < 1 || fontSize > 512) {
            truncatedText = true;
            continue;
          }
          record({
            type: "text",
            text: line.text,
            x: rounded(line.rect.left + view.scrollX),
            y: rounded(line.rect.top + view.scrollY),
            width: rounded(line.rect.width),
            height: rounded(line.rect.height),
            fontSize,
            bold,
            italic: /italic|oblique/i.test(style2.fontStyle),
            color
          });
        }
        current = walker.nextNode();
        continue;
      }
      const element = current;
      const tag = element.tagName.toUpperCase();
      if (element.matches(OWN_UI2) || element.closest(OWN_UI2) || ((_b = element.parentElement) == null ? void 0 : _b.closest("svg,canvas")) || element.closest("[hidden],[aria-hidden='true'],[inert],script,style,noscript,iframe,object,embed") || !visibleTextParent(element, view)) {
        current = walker.nextNode();
        continue;
      }
      const rect = element.getBoundingClientRect();
      const style = view.getComputedStyle(element);
      if (tag === "IMG") {
        const source = imageSource(element);
        if (!source) warnings.push("\u5DF2\u8DF3\u8FC7\u65E0\u6709\u6548\u5730\u5740\u7684\u5360\u4F4D\u56FE\u7247");
        else {
          try {
            addImage(element, new URL(source, sourceUrl).href, "image", style);
          } catch (e) {
            warnings.push("\u5DF2\u8DF3\u8FC7\u5730\u5740\u65E0\u6548\u7684\u56FE\u7247");
          }
        }
      } else if (tag === "VIDEO") {
        const poster = element.poster;
        if (poster) {
          try {
            addImage(element, new URL(poster, sourceUrl).href, "image", style);
          } catch (e) {
            unsupported++;
          }
        } else unsupported++;
      } else if (tag === "SVG") addFallback(element, "icon", false, false);
      else if (tag === "CANVAS") addFallback(element, "fallback", false, true);
      else if (["IFRAME", "OBJECT", "EMBED"].includes(tag)) unsupported++;
      else if (rect.width > 0 && rect.height > 0) {
        const complex = Boolean(style.backgroundImage && style.backgroundImage !== "none" || style.clipPath && style.clipPath !== "none" || style.maskImage && style.maskImage !== "none");
        if (complex) addFallback(element, "fallback", true, true);
        else decoration(element, style, rect, view).forEach(record);
      }
      current = walker.nextNode();
    }
    let cursor = 0;
    let failedFallbacks = 0;
    let complexFallbacks = 0;
    let totalCharacters = 0;
    const failedRefs = /* @__PURE__ */ new Set();
    const worker = async () => {
      var _a2;
      while (cursor < fallbackTasks.length) {
        checkpoint2(options);
        const index = cursor++;
        const task = fallbackTasks[index];
        try {
          const resource = await rasterizeIndependentElement(document, task.element, __spreadProps(__spreadValues({}, options), {
            decorationOnly: task.decorationOnly
          }));
          totalCharacters += resource.data.length;
          if (totalCharacters > MAX_TOTAL_IMAGE_CHARS2) throw new Error("TOO_LARGE");
          resources[task.ref] = resource;
          if (task.complex) complexFallbacks++;
        } catch (error) {
          if (error instanceof Error && ["CANCELLED", "TOO_LARGE"].includes(error.message)) throw error;
          failedRefs.add(task.ref);
          failedFallbacks++;
        } finally {
          (_a2 = options.onProgress) == null ? void 0 : _a2.call(options, index + 1, fallbackTasks.length, "resources");
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, fallbackTasks.length) }, worker));
    const finalElements = records.filter((item) => !(item.element.type === "image" && failedRefs.has(item.element.ref))).sort((a, b) => a.order - b.order).map((item) => item.element);
    if (!finalElements.length) throw new Error("EMPTY_PAGE");
    const laidOut = layoutStructuredElements(finalElements, plan.slices, width);
    const collectedLinks = collectStructuredLinks(document, view, width, height, options);
    const linkLayout = layoutStructuredLinks(collectedLinks.links, collectedLinks.destinations, plan.slices, width);
    if (truncatedText || laidOut.truncated) warnings.push("\u53EF\u89C1\u5143\u7D20\u8FC7\u591A\u6216\u5750\u6807\u4E0D\u53D7\u652F\u6301\uFF0C\u7ED3\u6784\u5316\u5185\u5BB9\u5DF2\u6309\u5B89\u5168\u4E0A\u9650\u622A\u65AD");
    if (collectedLinks.skipped) warnings.push(`${collectedLinks.skipped} \u4E2A\u65E0\u6548\u3001\u4E0D\u53EF\u89C1\u6216\u4E0D\u5B89\u5168\u7684\u94FE\u63A5\u5DF2\u8DF3\u8FC7`);
    if (collectedLinks.truncated || linkLayout.truncated) warnings.push("\u94FE\u63A5\u6216\u5185\u90E8\u76EE\u6807\u8D85\u8FC7\u5B89\u5168\u4E0A\u9650\uFF0C\u5DF2\u6309\u987A\u5E8F\u622A\u65AD");
    if (failedFallbacks) warnings.push(`${failedFallbacks} \u4E2A\u72EC\u7ACB\u56FE\u6807\u6216\u5C40\u90E8\u964D\u7EA7\u533A\u57DF\u65E0\u6CD5\u8BFB\u53D6\uFF0C\u5DF2\u8DF3\u8FC7`);
    if (complexFallbacks) warnings.push(`${complexFallbacks} \u5904\u753B\u5E03\u6216\u590D\u6742\u80CC\u666F\u5DF2\u6309\u72EC\u7ACB\u5C40\u90E8\u56FE\u50CF\u4FDD\u7559\uFF0C\u672A\u751F\u6210\u6574\u9875\u622A\u56FE`);
    if (fallbackOverflow) warnings.push(`${fallbackOverflow} \u5904\u5C40\u90E8\u964D\u7EA7\u5185\u5BB9\u8D85\u8FC7\u6570\u91CF\u4E0A\u9650\uFF0C\u5DF2\u8DF3\u8FC7`);
    if (unsupported) warnings.push(`${unsupported} \u5904\u5D4C\u5165\u5185\u5BB9\u65E0\u6CD5\u5B89\u5168\u62C6\u5206\uFF0C\u5DF2\u8DF3\u8FC7`);
    return {
      contract: {
        contract: "pdf-blitzkrieg/page-content",
        version: 3,
        meta: {
          title: document.title.trim().slice(0, 300) || "Untitled",
          sourceUrl,
          createdAt: (/* @__PURE__ */ new Date()).toISOString(),
          layout: "structured"
        },
        pages: laidOut.pages.map((elements, index) => ({ blocks: [{
          type: "layout",
          sourceWidth: width,
          sourceHeight: plan.slices[index].height,
          elements,
          links: linkLayout.links[index],
          destinations: linkLayout.destinations[index]
        }] })),
        resources
      },
      images,
      warnings
    };
  }
  return __toCommonJS(structured_exports);
})();
