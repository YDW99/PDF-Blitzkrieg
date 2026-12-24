export interface PrintMargins {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface PrintOptions {
  paper: "a4" | "letter";
  orientation: "portrait" | "landscape";
  margins: PrintMargins;
  pageRange: string;
}

const A4_WIDTH = 595;
const A4_HEIGHT = 842;
const LETTER_WIDTH = 612;
const LETTER_HEIGHT = 792;

export const DEFAULT_PAPER: PrintOptions["paper"] = "a4";
export const DEFAULT_ORIENTATION: PrintOptions["orientation"] = "portrait";
export const DEFAULT_MARGINS: PrintMargins = { top: 48, right: 48, bottom: 48, left: 48 };
export const DEFAULT_PAGE_RANGE = "all";
export const DEFAULT_RATIO = 746 / 499;

export function paperDimensions(paper: PrintOptions["paper"], orientation: PrintOptions["orientation"]): { width: number; height: number } {
  const isA4 = paper === "a4";
  const w = isA4 ? A4_WIDTH : LETTER_WIDTH;
  const h = isA4 ? A4_HEIGHT : LETTER_HEIGHT;
  return orientation === "landscape" ? { width: h, height: w } : { width: w, height: h };
}

export interface ContentGeometry {
  contentLeft: number;
  contentTop: number;
  contentRight: number;
  contentBottom: number;
  contentWidth: number;
  contentHeight: number;
  contentRatio: number;
}

export function computeContentGeometry(print: PrintOptions): ContentGeometry {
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
    contentRatio: contentHeight / contentWidth,
  };
}

export function isValidMargin(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 144;
}

function validatePageRange(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === "all") return "all";
  const parts = trimmed.split(",").map(p => p.trim());
  if (parts.some(p => p === "")) throw new Error("页范围包含空段");
  if (parts.length > 100) throw new Error("页范围段数过多（最多 100 段）");
  const intervals: Array<[number, number]> = [];
  for (const part of parts) {
    if (/^\d+$/.test(part)) {
      const page = Number(part);
      if (page === 0 || page > 100000) throw new Error(`页码 ${page} 超出范围`);
      intervals.push([page, page]);
    } else if (/^\d+-\d+$/.test(part)) {
      const [aStr, bStr] = part.split("-");
      const a = Number(aStr);
      const b = Number(bStr);
      if (a === 0 || b === 0 || a > 100000 || b > 100000) throw new Error("页码超出范围");
      if (a > b) throw new Error("页范围不能逆序");
      intervals.push([a, b]);
    } else {
      throw new Error(`页范围格式无效：${part}`);
    }
  }
  intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<[number, number]> = [];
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

export function validatePrintOptions(input: Partial<PrintOptions>): PrintOptions {
  let paper: PrintOptions["paper"];
  if (input.paper === undefined) {
    paper = DEFAULT_PAPER;
  } else if (input.paper === "a4" || input.paper === "letter") {
    paper = input.paper;
  } else {
    throw new Error("纸张必须是 a4 或 letter");
  }

  let orientation: PrintOptions["orientation"];
  if (input.orientation === undefined) {
    orientation = DEFAULT_ORIENTATION;
  } else if (input.orientation === "portrait" || input.orientation === "landscape") {
    orientation = input.orientation;
  } else {
    throw new Error("方向必须是 portrait 或 landscape");
  }

  let margins: PrintMargins;
  if (input.margins === undefined) {
    margins = { ...DEFAULT_MARGINS };
  } else if (input.margins && typeof input.margins === "object") {
    const m = input.margins as unknown as Record<string, unknown>;
    const top = m.top;
    const right = m.right;
    const bottom = m.bottom;
    const left = m.left;
    if (!isValidMargin(top) || !isValidMargin(right) || !isValidMargin(bottom) || !isValidMargin(left)) {
      throw new Error("边距必须是 0–144 pt 之间的四个数值");
    }
    margins = { top, right, bottom, left };
  } else {
    throw new Error("边距格式无效");
  }

  const pageRange = input.pageRange === undefined ? DEFAULT_PAGE_RANGE : validatePageRange(input.pageRange);

  const result: PrintOptions = { paper, orientation, margins, pageRange };
  const geometry = computeContentGeometry(result);
  if (geometry.contentWidth < 72 || geometry.contentHeight < 72) {
    throw new Error(`内容区域 ${Math.round(geometry.contentWidth)}×${Math.round(geometry.contentHeight)} 过小（至少 72×72 pt）`);
  }
  return result;
}

export function parsePageRange(raw: string): Array<[number, number]> {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === "all") return [];
  const parts = trimmed.split(",").map(p => p.trim());
  if (parts.some(p => p === "")) return [];
  const intervals: Array<[number, number]> = [];
  for (const part of parts) {
    if (/^\d+$/.test(part)) {
      const page = Number(part);
      if (page === 0 || page > 100000) return [];
      intervals.push([page, page]);
    } else if (/^\d+-\d+$/.test(part)) {
      const [aStr, bStr] = part.split("-");
      const a = Number(aStr);
      const b = Number(bStr);
      if (a === 0 || b === 0 || a > 100000 || b > 100000 || a > b) return [];
      intervals.push([a, b]);
    } else {
      return [];
    }
  }
  intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<[number, number]> = [];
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

export function printOptionsFromStorage(readValue: <T>(key: string, fallback: T) => T): PrintOptions {
  const rawPaper = readValue<string>("printPaper", "");
  const rawOrientation = readValue<string>("printOrientation", "");
  const rawMargins = readValue<string>("printMargins", "");
  const rawPageRange = readValue<string>("printPageRange", "");

  const partial: Partial<PrintOptions> = {};
  if (rawPaper) partial.paper = rawPaper as PrintOptions["paper"];
  if (rawOrientation) partial.orientation = rawOrientation as PrintOptions["orientation"];
  if (rawPageRange) partial.pageRange = rawPageRange;

  if (rawMargins === "none") {
    partial.margins = { top: 0, right: 0, bottom: 0, left: 0 };
  } else if (rawMargins === "default") {
    partial.margins = { ...DEFAULT_MARGINS };
  } else if (rawMargins) {
    const parts = rawMargins.split(",").map(p => p.trim());
    if (parts.length === 4 && parts.every(p => p !== "")) {
      const nums = parts.map(p => Number(p));
      if (nums.every(isValidMargin)) {
        partial.margins = { top: nums[0], right: nums[1], bottom: nums[2], left: nums[3] };
      }
    }
  }

  try {
    return validatePrintOptions(partial);
  } catch {
    return validatePrintOptions({});
  }
}

export function confirmPrintOptions(print: PrintOptions): string {
  const geo = computeContentGeometry(print);
  const marginStr = `${print.margins.top},${print.margins.right},${print.margins.bottom},${print.margins.left}`;
  return `${print.paper.toUpperCase()} ${print.orientation === "portrait" ? "纵向" : "横向"} · 边距 ${marginStr} pt · 内容 ${Math.round(geo.contentWidth)}×${Math.round(geo.contentHeight)} pt · 范围 ${print.pageRange}`;
}
