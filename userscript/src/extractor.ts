// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import { rawRequest } from "./bridge";
import { bestSrcset } from "./image-utils";
import { buildDefaultEnvelope, finalizeLosses, safeSourceUrl } from "./contract-v4";
import type { CaptureMode, ContractAttestation, CoverageClass, LossItem, ModeRiskRecord, SnapshotEnvelope } from "./contract-v4";

export interface PendingImage { ref: string; url: string; widthHint: number }
export interface PrintMeta {
  paper: "a4" | "letter";
  orientation: "portrait" | "landscape";
  margins: { top: number; right: number; bottom: number; left: number };
  pageRange: string;
}

export interface ContractMetaV4 {
  title: string;
  sourceUrl: string;
  createdAt: string;
  layout?: "structured" | "visual" | "article" | "visual-complete" | "raster";
  print?: PrintMeta;
  scriptVersion?: string;
  captureMode?: CaptureMode;
  coverageClass?: CoverageClass;
  envelope?: SnapshotEnvelope;
  risk?: ModeRiskRecord;
  trustedSurface?: string;
}

export interface ExtractionResult {
  contract: {
    contract: "pdf-blitzkrieg/page-content";
    version: 4;
    meta: ContractMetaV4;
    pages: { blocks: Record<string, unknown>[] }[];
    resources: Record<string, { mime: string; data: string }>;
    losses?: LossItem[];
    attestation?: ContractAttestation;
  };
  images: PendingImage[];
  warnings: string[];
}

const ignored = "script,style,noscript,nav,form,aside,svg,canvas,iframe,footer,[role='navigation'],[role='contentinfo']";
const negativeMarker = /comment|sidebar|footer|nav|menu|related|recommend|cookie|consent|paywall|subscribe/i;
const BLOCK_BOUNDARY = /^(H[1-6]|P|LI|BLOCKQUOTE|PRE|TABLE|IMG|DIV|SECTION|ARTICLE|MAIN|UL|OL)$/;

// Native Contract.kt Limits for v1 article blocks.
const MAX_ARTICLE_PAGES = 500;
const MAX_ARTICLE_BLOCKS_PER_PAGE = 2_000;
const MAX_ARTICLE_TOTAL_BLOCKS = 20_000;
const MAX_ARTICLE_PARAGRAPH_CHARS = 1_000_000;
const MAX_ARTICLE_TABLE_ROWS = 2_000;
const MAX_ARTICLE_TABLE_COLS = 24;
const MAX_ARTICLE_CELL_CHARS = 100_000;

let hiddenCache = new WeakMap<Element, boolean>();
function hidden(element: Element): boolean {
  const cached = hiddenCache.get(element);
  if (cached !== undefined) return cached;
  let result = Boolean(element.closest("[hidden],[aria-hidden='true'],[inert]"));
  if (!result) {
    try {
      const style = element.ownerDocument.defaultView?.getComputedStyle(element);
      result = style?.display === "none" || style?.visibility === "hidden" || style?.visibility === "collapse";
    } catch { result = false; }
  }
  hiddenCache.set(element, result);
  return result;
}

function excluded(element: Element, root: Element): boolean {
  if (hidden(element) || element.closest(ignored)) return true;
  let current: Element | null = element;
  while (current && current !== root) {
    if (negativeMarker.test(`${current.id} ${String(current.className)}`)) return true;
    current = current.parentElement;
  }
  return false;
}

export function selectArticle(document: Document): Element {
  hiddenCache = new WeakMap<Element, boolean>();
  const body = document.body || document.documentElement;
  interface Stats { textLen: number; paraLen: number; headings: number; landmarks: number }
  const stats = new WeakMap<Element, Stats>();
  const skipped = new WeakSet<Element>();
  const postorder: Element[] = [];
  // One iterative postorder pass precomputes subtree text/paragraph/heading metrics so
  // candidate scoring is O(1) per candidate instead of rescanning nested subtrees.
  const stack: Array<{ el: Element; parentSkip: boolean }> = [{ el: body, parentSkip: false }];
  while (stack.length) {
    const { el, parentSkip } = stack.pop()!;
    if (parentSkip) continue;
    const style = document.defaultView?.getComputedStyle(el);
    const skipHere = el.hasAttribute("hidden") || el.hasAttribute("inert") || el.getAttribute("aria-hidden") === "true" ||
      el.matches(ignored) || style?.display === "none" || style?.visibility === "hidden" || style?.visibility === "collapse";
    if (skipHere) { skipped.add(el); hiddenCache.set(el, true); continue; }
    hiddenCache.set(el, false);
    postorder.push(el);
    stats.set(el, { textLen: 0, paraLen: 0, headings: 0, landmarks: 0 });
    for (const child of Array.from(el.children)) stack.push({ el: child, parentSkip: false });
  }
  for (let i = postorder.length - 1; i >= 0; i--) {
    const el = postorder[i];
    const own = stats.get(el)!;
    let textLen = 0;
    let paraLen = 0;
    let headings = /^H[1-3]$/.test(el.tagName) ? 1 : 0;
    let landmarks = /^(ARTICLE|MAIN)$/.test(el.tagName) ? 1 : 0;
    for (const child of Array.from(el.children)) {
      if (skipped.has(child)) continue;
      const cs = stats.get(child);
      if (!cs) continue;
      textLen += cs.textLen;
      paraLen += cs.paraLen;
      headings += cs.headings;
      landmarks += cs.landmarks;
    }
    if (el.tagName === "P") paraLen += textLen;
    let ownDirectText = 0;
    for (const child of Array.from(el.childNodes)) {
      if (child.nodeType === 3) ownDirectText += (child.textContent || "").trim().length;
    }
    own.textLen = Math.min(50_000, textLen + ownDirectText);
    own.paraLen = paraLen;
    own.headings = headings;
    own.landmarks = landmarks;
  }

  const prioritized = Array.from(document.querySelectorAll("article,main,[role='main']")).slice(0, 160);
  const regular = Array.from(document.querySelectorAll("section,div,body")).slice(0, 139);
  const pool = prioritized.concat(regular).filter((el, idx, arr) => arr.indexOf(el) === idx);
  if (!pool.includes(body)) pool.push(body);
  let best: Element = body;
  let bestScore = -Infinity;
  for (const element of pool) {
    if (element !== body && excluded(element, body)) continue;
    const s = stats.get(element);
    if (!s) continue;
    const textLength = s.textLen;
    if (textLength < 80 && element.tagName !== "BODY") continue;
    const marker = `${element.id} ${String(element.className)}`;
    let score = s.paraLen + Math.min(textLength, 20_000) * 0.15;
    score += element.tagName === "ARTICLE" ? 500 : element.tagName === "MAIN" ? 250 : 0;
    score += Math.min(s.headings, 12) * 12;
    if (/article|content|entry|post|story|main/i.test(marker)) score += 180;
    if (s.landmarks - (element.tagName === "ARTICLE" || element.tagName === "MAIN" ? 1 : 0) > 0) score -= 120;
    if (score > bestScore) { best = element; bestScore = score; }
  }
  return best;
}

function mergeRuns(runs: Record<string, unknown>[], collapseWhitespace: boolean): Record<string, unknown>[] {
  const merged: Record<string, unknown>[] = [];
  for (const run of runs) {
    const raw = String(run.text || "");
    const text = collapseWhitespace ? raw.replace(/\s+/g, " ") : raw;
    if (!text) continue;
    const last = merged[merged.length - 1];
    if (last && last.bold === run.bold && last.size === run.size && last.color === run.color) {
      last.text = String(last.text) + text;
    } else {
      merged.push({ ...run, text });
    }
  }
  if (collapseWhitespace && merged.length) {
    merged[0].text = String(merged[0].text).replace(/^\s+/, "");
    if (!merged[0].text) merged.shift();
  }
  if (collapseWhitespace && merged.length) {
    const last = merged[merged.length - 1];
    last.text = String(last.text).replace(/\s+$/, "");
    if (!last.text) merged.pop();
  }
  return merged.filter(run => String(run.text).length > 0);
}

function paragraphBlocksFromRuns(runs: Record<string, unknown>[]): Record<string, unknown>[] {
  if (!runs.some(run => String(run.text).trim())) return [];
  const blocks: Record<string, unknown>[] = [];
  let current: Record<string, unknown>[] = [];
  let chars = 0;
  const flush = () => {
    if (current.length) { blocks.push({ type: "paragraph", runs: current }); current = []; chars = 0; }
  };
  for (const run of runs) {
    let remaining = String(run.text);
    while (remaining.length) {
      const room = MAX_ARTICLE_PARAGRAPH_CHARS - chars;
      if (remaining.length <= room) {
        current.push({ ...run, text: remaining });
        chars += remaining.length;
        remaining = "";
        if (chars >= MAX_ARTICLE_PARAGRAPH_CHARS) flush();
        break;
      }
      let end = room;
      const last = remaining.charCodeAt(end - 1);
      if (last >= 0xD800 && last <= 0xDBFF) {
        const next = remaining.charCodeAt(end);
        if (next >= 0xDC00 && next <= 0xDFFF) {
          // The chunk boundary would split a valid surrogate pair: keep the pair for the next chunk.
          if (end <= 1) { flush(); continue; }
          end -= 1;
        } else {
          // Lone high surrogate at the boundary: drop it instead of emitting corrupt UTF-16.
          remaining = remaining.slice(0, end - 1) + remaining.slice(end);
          if (!remaining.length) break;
          continue;
        }
      }
      const piece = remaining.slice(0, end);
      current.push({ ...run, text: piece });
      chars += piece.length;
      remaining = remaining.slice(end);
      if (chars >= MAX_ARTICLE_PARAGRAPH_CHARS) flush();
    }
  }
  flush();
  return blocks;
}

function placeholder(source: string): boolean {
  return !source || source === "about:blank" || /^data:image\/gif;base64,R0lGODlhAQAB/i.test(source);
}

export function imageSource(image: HTMLImageElement): string {
  // Prefer pixels the browser has already decoded. Stale data-* attributes can otherwise
  // replace a valid lazy-loaded cover with an expired or lower-quality URL.
  const lazy = [
    image.getAttribute("data-original"),
    image.getAttribute("data-lazy-src"),
    image.getAttribute("data-src"),
    image.getAttribute("data-url"),
    image.getAttribute("data-fullsrc"),
    image.getAttribute("data-large_image"),
    image.getAttribute("data-actualsrc"),
  ];
  const loadedCandidate = image.currentSrc || image.getAttribute("src") || "";
  const loaded = image.complete && image.naturalWidth > 0 &&
    !(loadedCandidate.startsWith("data:") && lazy.some(value => value && !placeholder(value)))
    ? loadedCandidate
    : "";
  const candidates = [
    loaded,
    ...lazy,
    image.currentSrc,
    bestSrcset(image.getAttribute("srcset")),
    bestSrcset(image.getAttribute("data-srcset")),
    image.getAttribute("src"),
  ];
  return candidates.find((candidate): candidate is string => Boolean(candidate?.trim() && !placeholder(candidate.trim())))?.trim() || "";
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function mimeOf(bytes: Uint8Array): string {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 6) {
    const gif = String.fromCharCode(...bytes.subarray(0, 6));
    if (gif === "GIF87a" || gif === "GIF89a") return "image/gif";
  }
  if (bytes.length >= 12 && String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" && String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP") return "image/webp";
  if (bytes.length >= 12 && String.fromCharCode(...bytes.subarray(4, 8)) === "ftyp") {
    const brand = String.fromCharCode(...bytes.subarray(8, 12));
    if (brand === "avif" || brand === "avis") return "image/avif";
  }
  // Never fall back to a declared MIME: a 200 text/html rate-limit page must not be sent to BitmapFactory.
  return "";
}

export interface ImageResourceOptions { allowBrowserFormats?: boolean; signal?: AbortSignal }

/** The native PDF contract only accepts raster bytes; logos and article illustrations are often SVG. */
function looksLikeSvg(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, 1024);
  let head = "";
  for (let index = 0; index < limit; index++) head += String.fromCharCode(bytes[index]);
  return /<svg[\s>]/i.test(head) || /<!doctype\s+svg/i.test(head);
}

function encodeCanvasPng(canvas: HTMLCanvasElement): string {
  return canvas.toDataURL("image/png").split(",", 2)[1] || "";
}

/**
 * Rasterize SVG bytes with the page's own decoder (correct gradients, masks, embedded fonts) so
 * vector logos survive: the Android core rejects an SVG MIME with UNSUPPORTED_IMAGE, which is why
 * the MiniMax hero title and every "Latest Research" illustration disappeared from the PDF.
 */
async function rasterizeSvg(bytes: Uint8Array, widthHint: number): Promise<{ mime: string; data: string }> {
  if (bytes.length > 5 * 1024 * 1024) throw new Error("IMAGE_TOO_LARGE");
  const doc = (globalThis as { document?: Document }).document;
  if (!doc || typeof doc.createElement !== "function" || typeof URL.createObjectURL !== "function") {
    throw new Error("UNSUPPORTED_IMAGE");
  }
  // Without a real 2D canvas (Node/jsdom tests) rasterization is impossible: fail fast instead
  // of waiting forever for an <img> load event that jsdom never fires for SVG.
  let canRasterize = false;
  try { canRasterize = Boolean(doc.createElement("canvas").getContext("2d")); } catch { canRasterize = false; }
  if (!canRasterize) throw new Error("UNSUPPORTED_IMAGE");
  const blob = new Blob([bytes as unknown as BlobPart], { type: "image/svg+xml" });
  const objectUrl = URL.createObjectURL(blob);
  try {
    const image = doc.createElement("img");
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("UNSUPPORTED_IMAGE"));
      image.src = objectUrl;
    });
    const naturalWidth = image.naturalWidth || widthHint || 0;
    const naturalHeight = image.naturalHeight || 0;
    if (!(naturalWidth > 0 && naturalHeight > 0)) throw new Error("UNSUPPORTED_IMAGE");
    const longest = Math.max(naturalWidth, naturalHeight);
    let scale = Math.min(3, 2048 / longest);
    if (!(scale > 0.05)) throw new Error("ELEMENT_TOO_LARGE");
    let canvas = doc.createElement("canvas");
    canvas.width = Math.max(1, Math.round(naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(naturalHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("UNSUPPORTED_IMAGE");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    for (let attempt = 0; attempt < 4; attempt++) {
      const data = encodeCanvasPng(canvas);
      if (data && data.length * 3 / 4 <= 5 * 1024 * 1024) return { mime: "image/png", data };
      const next = doc.createElement("canvas");
      next.width = Math.max(1, Math.round(canvas.width * 0.6));
      next.height = Math.max(1, Math.round(canvas.height * 0.6));
      const nextContext = next.getContext("2d");
      if (!nextContext) break;
      nextContext.drawImage(canvas, 0, 0, next.width, next.height);
      canvas = next;
    }
    throw new Error("IMAGE_TOO_LARGE");
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function validateImage(bytes: Uint8Array, allowBrowserFormats = false): { mime: string; data: string } {
  if (bytes.length === 0) throw new Error("EMPTY_IMAGE");
  if (bytes.length > 5 * 1024 * 1024) throw new Error("IMAGE_TOO_LARGE");
  const mime = mimeOf(bytes);
  const supported = ["image/png", "image/jpeg", "image/webp"];
  if (allowBrowserFormats) supported.push("image/avif", "image/gif");
  if (!mime || !supported.includes(mime)) throw new Error("UNSUPPORTED_IMAGE");
  return { mime, data: base64(bytes) };
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error("CANCELLED");
}

export async function imageResource(image: PendingImage, options: ImageResourceOptions = {}): Promise<{ mime: string; data: string }> {
  throwIfAborted(options.signal);
  if (image.url.startsWith("data:")) {
    const match = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(image.url);
    if (!match) throw new Error("INVALID_IMAGE");
    let bytes: Uint8Array;
    if (match[2]) {
      const binary = atob(match[3]);
      bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    } else bytes = new TextEncoder().encode(decodeURIComponent(match[3]));
    if (looksLikeSvg(bytes) || /image\/svg\+xml/i.test(match[1] || "")) return rasterizeSvg(bytes, image.widthHint || 0);
    return validateImage(bytes, options.allowBrowserFormats === true);
  }
  if (!/^https?:\/\//i.test(image.url)) throw new Error("UNSUPPORTED_IMAGE_URL");
  let lastError: unknown = new Error("NETWORK");
  // One bounded retry covers transient mobile-network and CDN failures without allowing a
  // permanent failure to stall the whole capture. Contract-invalid images are never retried.
  for (let attempt = 0; attempt < 2; attempt++) {
    throwIfAborted(options.signal);
    try {
      const response = await rawRequest({
        method: "GET", url: image.url, responseType: "arraybuffer", timeout: 10_000 + attempt * 2_000,
        anonymous: true,
        ...(options.signal ? { signal: options.signal } : {}),
        headers: { Accept: options.allowBrowserFormats
          ? "image/avif,image/webp,image/png,image/jpeg,*/*;q=0.8"
          : "image/webp,image/png,image/jpeg,*/*;q=0.8" },
      });
      throwIfAborted(options.signal);
      if (response.status < 200 || response.status >= 300) throw new Error(`IMAGE_HTTP_${response.status}`);
      const body = response.response;
      let bytes: Uint8Array;
      if (body instanceof ArrayBuffer) bytes = new Uint8Array(body);
      else if (ArrayBuffer.isView(body)) bytes = new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
      else if (typeof Blob !== "undefined" && body instanceof Blob) bytes = new Uint8Array(await body.arrayBuffer());
      else if (body && typeof (body as { arrayBuffer?: unknown }).arrayBuffer === "function") {
        bytes = new Uint8Array(await (body as { arrayBuffer: () => Promise<ArrayBuffer> }).arrayBuffer());
      } else {
        const text = response.responseText || (typeof body === "string" ? body : "");
        bytes = Uint8Array.from(text, (character) => character.charCodeAt(0) & 0xff);
      }
      const headers = String((response as RawResponseWithHeaders).responseHeaders || "");
      const declared = /content-type:\s*([^\r\n]+)/i.exec(headers)?.[1]?.trim() || "";
      if (looksLikeSvg(bytes) || /image\/svg\+xml/i.test(declared)) return rasterizeSvg(bytes, image.widthHint || 0);
      return validateImage(bytes, options.allowBrowserFormats === true);
    } catch (error) {
      throwIfAborted(options.signal);
      lastError = error;
      const code = error instanceof Error ? error.message : "NETWORK";
      const retryable = code === "NETWORK" || code === "TIMEOUT" || code === "IMAGE_HTTP_429" || /^IMAGE_HTTP_5\d\d$/.test(code);
      if (!retryable || attempt === 1) throw error;
      await new Promise<void>((resolve) => setTimeout(resolve, 250));
    }
  }
  throw lastError;
}

interface RawResponseWithHeaders { responseHeaders?: string }

/**
 * Partition discarded article blocks into budget drops and page-cap drops without double counting:
 * emitted === buffered + droppedByBudget and buffered >= retained, so droppedTotal = emitted - retained.
 */
export function computeArticleTruncationCounts(emitted: number, buffered: number, retained: number, droppedByBudget: number): {
  droppedByBudget: number;
  droppedByPageLimit: number;
  droppedTotal: number;
} {
  const budgetDrops = Math.max(0, droppedByBudget);
  const pageDrops = Math.max(0, buffered - retained);
  // Conservation (when emitted === buffered + droppedByBudget): budgetDrops + pageDrops === emitted - retained.
  const droppedTotal = budgetDrops + pageDrops;
  return { droppedByBudget: budgetDrops, droppedByPageLimit: pageDrops, droppedTotal };
}

export function extractDocument(document: Document, sourceUrlInput?: string, options?: { interactionState?: "visible" | "expand-all" }): ExtractionResult {
  // S1226: avoid optional chaining in default parameter (esbuild emits _a param reassignment IIFE).
  const sourceUrl = sourceUrlInput === undefined ? ((document.location ? document.location.href : "") || "") : sourceUrlInput;
  hiddenCache = new WeakMap<Element, boolean>();
  const root = selectArticle(document);
  const blocks: Record<string, unknown>[] = [];
  const images: PendingImage[] = [];
  const warnings: string[] = [];
  const refsByUrl = new Map<string, string>();
  let emitted = 0;
  let droppedByBudget = 0;
  let budgetFull = false;
  const pushBlock = (block: Record<string, unknown>) => {
    emitted++;
    if (blocks.length >= MAX_ARTICLE_TOTAL_BLOCKS) { droppedByBudget++; budgetFull = true; return; }
    blocks.push(block);
  };

  const emitParagraphRuns = (runs: Record<string, unknown>[]) => {
    for (const block of paragraphBlocksFromRuns(runs)) pushBlock(block);
  };

  const emitTable = (element: Element) => {
    const rawRows = Array.from(element.querySelectorAll("tr")).filter((row) => row.closest("table") === element).map((row) =>
      Array.from(row.querySelectorAll("th,td")).filter((cell) => cell.closest("tr") === row).map((cell) => (cell.textContent || "").trim()),
    ).filter((row) => row.length > 0);
    const width = Math.min(rawRows[0]?.length || 0, MAX_ARTICLE_TABLE_COLS);
    if (width < 1) return;
    const rows = rawRows.map(row => row.slice(0, width).concat(Array(Math.max(0, width - row.length)).fill(""))
      .map(cell => cell.slice(0, MAX_ARTICLE_CELL_CHARS)));
    const headerRow = element.querySelector("th") !== null && rows.length > 0;
    const header = rows[0];
    const bodyRows = headerRow ? rows.slice(1) : rows;
    const maxChunkRows = headerRow ? MAX_ARTICLE_TABLE_ROWS - 1 : MAX_ARTICLE_TABLE_ROWS;
    const makeChunks = bodyRows.length ? bodyRows : [null];
    for (let start = 0; start < makeChunks.length; start += maxChunkRows) {
      const sliceRows = bodyRows.length
        ? bodyRows.slice(start, start + maxChunkRows)
        : [header];
      pushBlock({ type: "table", rows: headerRow ? [header, ...sliceRows] : sliceRows, headerRow });
    }
  };

  const emitImage = (element: Element) => {
    const image = element as HTMLImageElement;
    const source = imageSource(image);
    if (!source) { warnings.push("已跳过无有效地址的占位图片"); return; }
    let url = source;
    try { url = new URL(source, sourceUrl || document.baseURI).href; } catch { warnings.push("已跳过地址无效的图片"); return; }
    const widthHint = Math.min(Math.max(image.naturalWidth || image.width || 800, 16), 8192);
    let ref = refsByUrl.get(url);
    if (!ref) {
      ref = `img://${images.length}`;
      refsByUrl.set(url, ref);
      images.push({ ref, url, widthHint });
    }
    pushBlock({ type: "image", ref, widthHint });
  };

  const visitInlineNode = (node: Node, runs: Record<string, unknown>[], flush: () => void): void => {
    if (node.nodeType === 3) {
      const text = node.textContent || "";
      const parent = (node as Text).parentElement;
      if (text && parent) runs.push({ text, bold: Boolean(parent.closest("strong,b")), size: 16, color: "#111111" });
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    if (BLOCK_BOUNDARY.test(el.tagName)) {
      // Preserve DOM order for nested images/tables/headings: close the current inline run first.
      flush();
      visitElement(el);
      return;
    }
    if (excluded(el, root)) return;
    for (const child of Array.from(el.childNodes)) visitInlineNode(child, runs, flush);
  };

  const visitChildren = (container: Element) => {
    const inlineRuns: Record<string, unknown>[] = [];
    const isPre = container.tagName === "PRE";
    const flushInline = () => {
      if (!inlineRuns.length) return;
      const merged = mergeRuns(inlineRuns, !isPre);
      // Clear in place so recursive inline traversal keeps appending to the live buffer.
      inlineRuns.length = 0;
      emitParagraphRuns(merged);
    };
    for (const child of Array.from(container.childNodes)) {
      if (budgetFull) { flushInline(); return; }
      visitInlineNode(child, inlineRuns, flushInline);
    }
    flushInline();
  };

  const visitElement = (element: Element): void => {
    if (budgetFull || (element !== root && excluded(element, root))) return;
    if (element.tagName === "TABLE") { emitTable(element); return; }
    if (element.tagName === "IMG") { emitImage(element); return; }
    if (/^H[1-6]$/.test(element.tagName)) {
      const text = (element.textContent || "").trim();
      if (text) pushBlock({ type: "heading", level: Number(element.tagName[1]), text });
      return;
    }
    visitChildren(element);
  };

  visitElement(root);
  const pages: Array<{ blocks: Record<string, unknown>[] }> = [];
  for (let start = 0; start < blocks.length; start += MAX_ARTICLE_BLOCKS_PER_PAGE) {
    if (pages.length >= MAX_ARTICLE_PAGES) break;
    pages.push({ blocks: blocks.slice(start, start + MAX_ARTICLE_BLOCKS_PER_PAGE) });
  }
  const retained = pages.reduce((sum, page) => sum + page.blocks.length, 0);
  // Count each discarded block exactly once (emitted === blocks.length + droppedByBudget).
  const { droppedByBudget: budgetDrops, droppedByPageLimit, droppedTotal } = computeArticleTruncationCounts(emitted, blocks.length, retained, droppedByBudget);
  if (retained < emitted || droppedTotal > 0) {
    warnings.push(`正文超长已截断：原生页数/块数上限内保留前 ${retained} 个内容块（原提取 ${emitted} 块）`);
  }
  const title = root.querySelector("h1")?.textContent?.trim() || document.title.trim() || "Untitled";
  const truncated = retained < emitted || droppedTotal > 0;
  const losses: LossItem[] = [];
  if (truncated) {
    losses.push({
      code: "CONTENT_TRUNCATED", count: Math.max(1, droppedTotal),
      bbox: null, mechanism: "M5",
      reason: `Article reflow truncated by native budget: retained ${retained}/${emitted} blocks (${budgetDrops} dropped by total-block budget, ${droppedByPageLimit} by page budget)`,
      severity: "warn",
    });
  }
  const safeUrl = safeSourceUrl(sourceUrl);
  if (sourceUrl && !safeUrl) warnings.push("来源 URL 不是可安全导出的 http(s) 地址，已在契约 meta.sourceUrl 中省略（仅保留在本地页面上下文）");
  return {
    contract: {
      contract: "pdf-blitzkrieg/page-content",
      version: 4,
      meta: {
        title: title.slice(0, 300), sourceUrl: safeUrl, createdAt: new Date().toISOString(), layout: "article",
        captureMode: "article", coverageClass: "U_sem",
        envelope: buildDefaultEnvelope({
          strategy: "document",
          stickyMode: "in-flow",
          fixedMode: "once-ledger",
          interactionState: options?.interactionState === "expand-all" ? "expand-all" : "visible",
          finalHeightPx: 0,
          coverageRatio: emitted > 0 ? Math.min(1, retained / emitted) : 1,
          stopReason: truncated ? "budget" : "complete",
          snapshotId: `article-${Math.min(retained, 99999999)}-${truncated ? 1 : 0}`,
        }),
      },
      pages: pages.length ? pages : [{ blocks: [] }],
      resources: {},
      losses: finalizeLosses(losses),
      attestation: {
        status: losses.length ? "PARTIAL" : "NOT_RUN",
        scope: "contract-geometry",
        referenceRasterizer: "",
        dpi: 0,
        mad: null,
        deltaGt8Ratio: null,
        blankFallbacksAccepted: 0,
        notes: ["Article reflow mode intentionally re-flows DOM text/headings/tables/images and does not claim source layout pixels."],
      },
    },
    images,
    warnings,
  };
}
