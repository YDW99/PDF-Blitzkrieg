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

// src/print-options.ts
var print_options_exports = {};
__export(print_options_exports, {
  DEFAULT_MARGINS: () => DEFAULT_MARGINS,
  DEFAULT_ORIENTATION: () => DEFAULT_ORIENTATION,
  DEFAULT_PAGE_RANGE: () => DEFAULT_PAGE_RANGE,
  DEFAULT_PAPER: () => DEFAULT_PAPER,
  DEFAULT_RATIO: () => DEFAULT_RATIO,
  computeContentGeometry: () => computeContentGeometry,
  confirmPrintOptions: () => confirmPrintOptions,
  isValidMargin: () => isValidMargin,
  paperDimensions: () => paperDimensions,
  parsePageRange: () => parsePageRange,
  printOptionsFromStorage: () => printOptionsFromStorage,
  validatePrintOptions: () => validatePrintOptions
});
module.exports = __toCommonJS(print_options_exports);
var A4_WIDTH = 595;
var A4_HEIGHT = 842;
var LETTER_WIDTH = 612;
var LETTER_HEIGHT = 792;
var DEFAULT_PAPER = "a4";
var DEFAULT_ORIENTATION = "portrait";
var DEFAULT_MARGINS = { top: 48, right: 48, bottom: 48, left: 48 };
var DEFAULT_PAGE_RANGE = "all";
var DEFAULT_RATIO = 746 / 499;
function paperDimensions(paper, orientation) {
  const isA4 = paper === "a4";
  const w = isA4 ? A4_WIDTH : LETTER_WIDTH;
  const h = isA4 ? A4_HEIGHT : LETTER_HEIGHT;
  return orientation === "landscape" ? { width: h, height: w } : { width: w, height: h };
}
function computeContentGeometry(print) {
  const { width: pageWidth, height: pageHeight } = paperDimensions(print.paper, print.orientation);
  const left = print.margins.left;
  const right = print.margins.right;
  const top = print.margins.top;
  const bottom = print.margins.bottom;
  const contentLeft = left;
  const contentTop = top;
  const contentRight = pageWidth - right;
  const contentBottom = pageHeight - Math.max(bottom, 28);
  const contentWidth = contentRight - contentLeft;
  const contentHeight = contentBottom - contentTop;
  return {
    contentLeft,
    contentTop,
    contentRight,
    contentBottom,
    contentWidth,
    contentHeight,
    contentRatio: contentHeight / contentWidth
  };
}
function isValidMargin(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 144;
}
function validatePageRange(raw) {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === "all") return "all";
  const parts = trimmed.split(",").map((p) => p.trim());
  if (parts.some((p) => p === "")) throw new Error("\u9875\u8303\u56F4\u5305\u542B\u7A7A\u6BB5");
  if (parts.length > 100) throw new Error("\u9875\u8303\u56F4\u6BB5\u6570\u8FC7\u591A\uFF08\u6700\u591A 100 \u6BB5\uFF09");
  const intervals = [];
  for (const part of parts) {
    if (/^\d+$/.test(part)) {
      const page = Number(part);
      if (page === 0 || page > 1e5) throw new Error(`\u9875\u7801 ${page} \u8D85\u51FA\u8303\u56F4`);
      intervals.push([page, page]);
    } else if (/^\d+-\d+$/.test(part)) {
      const [aStr, bStr] = part.split("-");
      const a = Number(aStr);
      const b = Number(bStr);
      if (a === 0 || b === 0 || a > 1e5 || b > 1e5) throw new Error("\u9875\u7801\u8D85\u51FA\u8303\u56F4");
      if (a > b) throw new Error("\u9875\u8303\u56F4\u4E0D\u80FD\u9006\u5E8F");
      intervals.push([a, b]);
    } else {
      throw new Error(`\u9875\u8303\u56F4\u683C\u5F0F\u65E0\u6548\uFF1A${part}`);
    }
  }
  intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [];
  for (const [start, end] of intervals) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1] + 1) {
      last[1] = Math.max(last[1], end);
    } else {
      merged.push([start, end]);
    }
  }
  return merged.map(([s, e]) => s === e ? String(s) : `${s}-${e}`).join(",");
}
function validatePrintOptions(input) {
  let paper;
  if (input.paper === void 0) {
    paper = DEFAULT_PAPER;
  } else if (input.paper === "a4" || input.paper === "letter") {
    paper = input.paper;
  } else {
    throw new Error("\u7EB8\u5F20\u5FC5\u987B\u662F a4 \u6216 letter");
  }
  let orientation;
  if (input.orientation === void 0) {
    orientation = DEFAULT_ORIENTATION;
  } else if (input.orientation === "portrait" || input.orientation === "landscape") {
    orientation = input.orientation;
  } else {
    throw new Error("\u65B9\u5411\u5FC5\u987B\u662F portrait \u6216 landscape");
  }
  let margins;
  if (input.margins === void 0) {
    margins = __spreadValues({}, DEFAULT_MARGINS);
  } else if (input.margins && typeof input.margins === "object") {
    const m = input.margins;
    const top = m.top;
    const right = m.right;
    const bottom = m.bottom;
    const left = m.left;
    if (!isValidMargin(top) || !isValidMargin(right) || !isValidMargin(bottom) || !isValidMargin(left)) {
      throw new Error("\u8FB9\u8DDD\u5FC5\u987B\u662F 0\u2013144 pt \u4E4B\u95F4\u7684\u56DB\u4E2A\u6570\u503C");
    }
    margins = { top, right, bottom, left };
  } else {
    throw new Error("\u8FB9\u8DDD\u683C\u5F0F\u65E0\u6548");
  }
  const pageRange = input.pageRange === void 0 ? DEFAULT_PAGE_RANGE : validatePageRange(input.pageRange);
  const result = { paper, orientation, margins, pageRange };
  const geometry = computeContentGeometry(result);
  if (geometry.contentWidth < 72 || geometry.contentHeight < 72) {
    throw new Error(`\u5185\u5BB9\u533A\u57DF ${Math.round(geometry.contentWidth)}\xD7${Math.round(geometry.contentHeight)} \u8FC7\u5C0F\uFF08\u81F3\u5C11 72\xD772 pt\uFF09`);
  }
  return result;
}
function parsePageRange(raw) {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === "all") return [];
  const parts = trimmed.split(",").map((p) => p.trim());
  if (parts.some((p) => p === "")) return [];
  const intervals = [];
  for (const part of parts) {
    if (/^\d+$/.test(part)) {
      const page = Number(part);
      if (page === 0 || page > 1e5) return [];
      intervals.push([page, page]);
    } else if (/^\d+-\d+$/.test(part)) {
      const [aStr, bStr] = part.split("-");
      const a = Number(aStr);
      const b = Number(bStr);
      if (a === 0 || b === 0 || a > 1e5 || b > 1e5 || a > b) return [];
      intervals.push([a, b]);
    } else {
      return [];
    }
  }
  intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [];
  for (const [start, end] of intervals) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1] + 1) {
      last[1] = Math.max(last[1], end);
    } else {
      merged.push([start, end]);
    }
  }
  return merged;
}
function printOptionsFromStorage(readValue) {
  const rawPaper = readValue("printPaper", "");
  const rawOrientation = readValue("printOrientation", "");
  const rawMargins = readValue("printMargins", "");
  const rawPageRange = readValue("printPageRange", "");
  const partial = {};
  if (rawPaper) partial.paper = rawPaper;
  if (rawOrientation) partial.orientation = rawOrientation;
  if (rawPageRange) partial.pageRange = rawPageRange;
  if (rawMargins === "none") {
    partial.margins = { top: 0, right: 0, bottom: 0, left: 0 };
  } else if (rawMargins === "default") {
    partial.margins = __spreadValues({}, DEFAULT_MARGINS);
  } else if (rawMargins) {
    const parts = rawMargins.split(",").map((p) => p.trim());
    if (parts.length === 4 && parts.every((p) => p !== "")) {
      const nums = parts.map((p) => Number(p));
      if (nums.every(isValidMargin)) {
        partial.margins = { top: nums[0], right: nums[1], bottom: nums[2], left: nums[3] };
      }
    }
  }
  try {
    return validatePrintOptions(partial);
  } catch (e) {
    return validatePrintOptions({});
  }
}
function confirmPrintOptions(print) {
  const geo = computeContentGeometry(print);
  const marginStr = `${print.margins.top},${print.margins.right},${print.margins.bottom},${print.margins.left}`;
  return `${print.paper.toUpperCase()} ${print.orientation === "portrait" ? "\u7EB5\u5411" : "\u6A2A\u5411"} \xB7 \u8FB9\u8DDD ${marginStr} pt \xB7 \u5185\u5BB9 ${Math.round(geo.contentWidth)}\xD7${Math.round(geo.contentHeight)} pt \xB7 \u8303\u56F4 ${print.pageRange}`;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  DEFAULT_MARGINS,
  DEFAULT_ORIENTATION,
  DEFAULT_PAGE_RANGE,
  DEFAULT_PAPER,
  DEFAULT_RATIO,
  computeContentGeometry,
  confirmPrintOptions,
  isValidMargin,
  paperDimensions,
  parsePageRange,
  printOptionsFromStorage,
  validatePrintOptions
});
