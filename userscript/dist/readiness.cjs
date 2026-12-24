"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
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

// src/readiness.ts
var readiness_exports = {};
__export(readiness_exports, {
  preparePage: () => preparePage,
  promoteLazyImages: () => promoteLazyImages
});
module.exports = __toCommonJS(readiness_exports);
var defaults = {
  maxRounds: 24,
  stableRounds: 3,
  budgetMs: 12e3,
  stepDelayMs: 160,
  mutationQuietMs: 180,
  imageQuietMs: 900,
  shouldCancel: () => false
};
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
function heightOf(document) {
  var _a, _b;
  return Math.max(((_a = document.documentElement) == null ? void 0 : _a.scrollHeight) || 0, ((_b = document.body) == null ? void 0 : _b.scrollHeight) || 0);
}
function placeholder(source) {
  return !source || source === "about:blank" || /^data:image\/gif;base64,R0lGODlhAQAB/i.test(source);
}
function bestSrcset(value) {
  if (!value) return "";
  let best = "";
  let bestDensity = -1;
  for (const item of value.split(",")) {
    const parts = item.trim().split(/\s+/);
    if (!parts[0]) continue;
    const descriptor = parts[1] || "1x";
    const density = Number.parseFloat(descriptor) || 1;
    if (density > bestDensity) {
      best = parts[0];
      bestDensity = density;
    }
  }
  return best;
}
function promoteLazyImages(document) {
  for (const image of Array.from(document.querySelectorAll("img"))) {
    image.loading = "eager";
    const lazySrcset = image.getAttribute("data-srcset");
    if (lazySrcset && !image.getAttribute("srcset")) image.srcset = lazySrcset;
    const current = image.currentSrc || image.getAttribute("src") || "";
    if (!placeholder(current) && image.complete && image.naturalWidth > 0) continue;
    const candidate = [
      image.getAttribute("data-original"),
      image.getAttribute("data-lazy-src"),
      image.getAttribute("data-src"),
      image.getAttribute("data-url"),
      image.getAttribute("data-fullsrc"),
      image.getAttribute("data-large_image"),
      image.getAttribute("data-actualsrc"),
      bestSrcset(image.getAttribute("srcset") || lazySrcset)
    ].find((value) => value && !placeholder(value));
    if (candidate && candidate !== image.getAttribute("src")) image.src = candidate;
  }
}
async function observeQuiet(document, quietMs, maxWaitMs) {
  var _a;
  const Observer = (_a = document.defaultView) == null ? void 0 : _a.MutationObserver;
  if (maxWaitMs <= 0 || !Observer) return 0;
  return await new Promise((resolve) => {
    let mutations = 0;
    let quietTimer;
    let done = false;
    const observer = new Observer((records) => {
      mutations += records.length;
      if (quietTimer !== void 0) clearTimeout(quietTimer);
      quietTimer = setTimeout(finish, quietMs);
    });
    const finish = () => {
      if (done) return;
      done = true;
      observer.disconnect();
      if (quietTimer !== void 0) clearTimeout(quietTimer);
      clearTimeout(deadline);
      resolve(mutations);
    };
    const deadline = setTimeout(finish, maxWaitMs);
    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["src", "srcset", "style", "class"] });
    quietTimer = setTimeout(finish, quietMs);
  });
}
async function waitForVisibleImages(document, budgetMs) {
  const images = Array.from(document.images).filter((image) => {
    const rect = image.getBoundingClientRect();
    return image.src && rect.width > 0 && rect.height > 0 && !image.complete;
  });
  if (!images.length || budgetMs <= 0) return;
  await Promise.race([
    Promise.all(images.map((image) => new Promise((resolve) => {
      const finish = () => {
        image.removeEventListener("load", finish);
        image.removeEventListener("error", finish);
        resolve();
      };
      image.addEventListener("load", finish, { once: true });
      image.addEventListener("error", finish, { once: true });
    }))),
    sleep(budgetMs)
  ]);
}
async function preparePage(document, overrides = {}) {
  const options = __spreadValues(__spreadValues({}, defaults), overrides);
  const view = document.defaultView;
  if (!view) return { mutations: 0, scrollRounds: 0, truncated: false };
  const started = Date.now();
  const originalX = view.scrollX;
  const originalY = view.scrollY;
  let mutations = 0;
  let rounds = 0;
  let stable = 0;
  let truncated = false;
  try {
    if (options.shouldCancel()) throw new Error("CANCELLED");
    promoteLazyImages(document);
    mutations += await observeQuiet(document, options.mutationQuietMs, Math.min(1200, options.budgetMs));
    let previousHeight = heightOf(document);
    if (originalY !== 0) view.scrollTo(originalX, 0);
    while (rounds < options.maxRounds) {
      if (options.shouldCancel()) throw new Error("CANCELLED");
      const elapsed = Date.now() - started;
      if (elapsed >= options.budgetMs) {
        truncated = true;
        break;
      }
      const viewport = Math.max(view.innerHeight || 800, 200);
      const current = view.scrollY;
      const height = heightOf(document);
      const next = Math.min(current + viewport * 0.85, Math.max(height - viewport * 0.15, 0));
      const observation = observeQuiet(document, options.mutationQuietMs, Math.min(800, Math.max(options.budgetMs - (Date.now() - started), 0)));
      view.scrollTo(0, next);
      rounds++;
      await sleep(Math.min(options.stepDelayMs, Math.max(options.budgetMs - (Date.now() - started), 0)));
      if (options.shouldCancel()) throw new Error("CANCELLED");
      promoteLazyImages(document);
      const changed = await observation;
      mutations += changed;
      const newHeight = heightOf(document);
      const atEnd = next >= Math.max(newHeight - viewport * 0.2, 0) - 2;
      stable = changed === 0 && newHeight === previousHeight && atEnd ? stable + 1 : 0;
      previousHeight = newHeight;
      if (stable >= options.stableRounds) break;
      if (rounds >= options.maxRounds) truncated = true;
    }
    if (Date.now() - started >= options.budgetMs) truncated = true;
    await waitForVisibleImages(document, Math.min(options.imageQuietMs, Math.max(options.budgetMs - (Date.now() - started), 0)));
    return { mutations, scrollRounds: rounds, truncated };
  } finally {
    try {
      view.scrollTo(originalX, originalY);
    } catch (e) {
    }
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  preparePage,
  promoteLazyImages
});
