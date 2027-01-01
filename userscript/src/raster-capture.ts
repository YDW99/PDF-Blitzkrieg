// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import type { ExtractionResult } from "./extractor";
import { collectLayoutFormFields, collectStructuredLinks, layoutStructuredLinks, ownerSliceIndexInSlices } from "./structured";
import type { StructuredLink, StructuredText } from "./structured";
import { expandClosedDetailsForCapture, textNodeLines, visibleTextParent } from "./visual";
import type { CaptureOptions, ExpandedDetailsHandle } from "./visual";
import {
  DEFAULT_H_CAP,
  DEFAULT_P_CAP,
  MAX_PAGE_PT,
  buildDefaultEnvelope,
  cleanSingleLine,
  computeContentFingerprint,
  finalizeLosses,
  fingerprintText,
} from "./contract-v4";
import type { LayoutHeading, LayoutFormField, LossItem } from "./contract-v4";
import { detectCaptureRisks } from "./mode-policy";

/** Kotlin Limits.IMAGE_BYTES: single decoded image resource must not exceed 5 MiB. */
export const MAX_RASTER_IMAGE_BYTES = 5 * 1024 * 1024;
/** Kotlin Limits.REQUEST_BYTES (50 MiB): larger HTTP JSON bodies get 413 REQUEST_TOO_LARGE before body parsing. */
export const BRIDGE_REQUEST_BYTES_LIMIT = 50 * 1024 * 1024;
/** Cumulative base64 budget for visual-complete raster resources (aligned with MAX_TOTAL_IMAGE_CHARS). */
export const MAX_RASTER_TOTAL_RESOURCE_BASE64_CHARS = 44 * 1024 * 1024;
/** Serialized contract JSON ceiling, keeping >4 MiB headroom below Bridge's 50 MiB Content-Length limit. */
export const MAX_RASTER_REQUEST_JSON_BYTES = 46 * 1024 * 1024;
const OWN_UI_SELECTOR = "#pdf-blitzkrieg-generate,#pdf-blitzkrieg-style,#pdf-blitzkrieg-limitations";
/** Kotlin Limits.MAX_LAYOUT_ELEMENTS_PER_PAGE (4000): raster image element + underlay texts share this cap. */
export const MAX_RASTER_LAYOUT_ELEMENTS_PER_PAGE = 4_000;
/** Kotlin Limits.MAX_LAYOUT_ELEMENTS (30000): cumulative layout elements including raster image elements. */
export const MAX_RASTER_LAYOUT_ELEMENTS_TOTAL = 30_000;
/** Kotlin Limits.MAX_LAYOUT_TEXT_CHARS (600000): cumulative UTF-16 code units of layout text elements. */
export const MAX_RASTER_LAYOUT_TEXT_CHARS = 600_000;

/**
 * #77/#108: Deterministically apply layout element/text budgets to one slice's raster underlay texts.
 * Reserves 1 element slot for THIS slice's raster image (when present and allowed) AND `futureRasterReserve`
 * slots for all remaining planned slices' raster images so cumulative layout elements never exceed 30,000.
 * `emitRaster` is false when the global element budget cannot even hold this slice's raster image slot.
 */
export function applyRasterUnderlayBudget(
  candidates: StructuredText[],
  hasRasterImage: boolean,
  laidOutElements = 0,
  laidOutTextChars = 0,
  futureRasterReserve = 0,
): { kept: StructuredText[]; omitted: number; textChars: number; emitRaster: boolean } {
  const futureReserve = Math.max(0, Math.floor(futureRasterReserve));
  const budgetAfterPrior = Math.max(0, MAX_RASTER_LAYOUT_ELEMENTS_TOTAL - laidOutElements);
  const emitRaster = Boolean(hasRasterImage) && budgetAfterPrior - futureReserve >= 1;
  const reserved = (emitRaster ? 1 : 0) + futureReserve;
  const pageRoom = MAX_RASTER_LAYOUT_ELEMENTS_PER_PAGE - (hasRasterImage ? 1 : 0);
  const totalRoom = Math.max(0, MAX_RASTER_LAYOUT_ELEMENTS_TOTAL - laidOutElements - reserved);
  const pageLimit = Math.max(0, Math.min(pageRoom, totalRoom));
  let textRoomLeft = Math.max(0, MAX_RASTER_LAYOUT_TEXT_CHARS - laidOutTextChars);
  const kept: StructuredText[] = [];
  let omitted = 0;
  let textChars = 0;
  for (const item of candidates) {
    if (kept.length >= pageLimit || item.text.length > textRoomLeft) {
      omitted++;
      continue;
    }
    kept.push(item);
    textChars += item.text.length;
    textRoomLeft -= item.text.length;
  }
  return { kept, omitted, textChars, emitRaster };
}
const MAX_DOCUMENT_FRAMES = 400;
const MAX_DETAILS_EXPAND = 500;

interface CapturedRasterFrame extends RasterFrame {
  /** Effective CSS height covered by this frame ([scrollY, scrollY + __coveredCss]); original viewportHeight is preserved. */
  __coveredCss: number;
}

/** Exact decoded byte count from base64 length minus terminal '=' padding (ignores ASCII whitespace). */
export function base64DecodedByteLength(base64: string): number {
  let effective = 0;
  let padding = 0;
  for (let i = 0; i < base64.length; i++) {
    const code = base64.codePointAt(i) ?? 0;
    if (code === 32 || code === 9 || code === 10 || code === 13) continue;
    effective++;
    if (code === 61) padding++;
  }
  return Math.max(0, Math.floor((effective * 3) / 4) - padding);
}

/** Trim trailing whitespace without regex backtracking (Sonar S8786); returns null for blank lines. */
export function rasterLineTrimEnd(rawText: string): string | null {
  const t = rawText.trimEnd();
  return t.trim() ? t : null;
}

interface SliceEncodeOutcome {
  resource: { mime: string; data: string } | null;
  reencodedForBudget: boolean;
  pixelRatio: number;
  quality: number | null;
  mime: string;
  /** #133: set when all encoding attempts produced invalid/empty data URLs (e.g. "data:,") rather than oversized images. */
  failureReason?: "encode-invalid" | "over-budget";
}

/**
 * Encode one slice bitmap within MAX_RASTER_IMAGE_BYTES (5 MiB decoded). Tries original encoding first,
 * then lower JPEG qualities (q85->q70->q50->q35), then spatial bitmap downscaling on a separate canvas
 * (CSS sourceWidth/sourceHeight and element box are unchanged: fit="fill" maps back to the same source box).
 * Never returns a resource whose base64 decodes to more than 5 MiB.
 */
function encodeSliceImageWithinBudget(
  fullCanvas: HTMLCanvasElement,
  encodeCanvas: HTMLCanvasElement,
  imageFormat: "png" | "jpeg",
  baseQuality: number,
): SliceEncodeOutcome {
  const baseMime = imageFormat === "jpeg" ? "image/jpeg" : "image/png";
  const initialQuality = imageFormat === "jpeg" ? Math.min(1, Math.max(0.05, baseQuality || 0.85)) : null;
  // #133: reject invalid data URLs ("data:,", non-image MIME, empty base64 or zero decoded bytes) so a failed
  // canvas.toDataURL() is never admitted as a 0-byte image resource.
  const extractValidBase64 = (dataUrl: unknown, mime: "image/png" | "image/jpeg"): string | null => {
    if (typeof dataUrl !== "string") return null;
    const m = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl);
    if (!m || m[1].toLowerCase() !== mime) return null;
    const payload = dataUrl.slice(dataUrl.indexOf(",") + 1);
    return base64DecodedByteLength(payload) > 0 ? payload : null;
  };
  let anyValidEncode = false;
  const tryEncode = (canvas: HTMLCanvasElement, mime: "image/png" | "image/jpeg", quality: number | null) => {
    let dataUrl: unknown;
    try {
      dataUrl = quality !== null ? canvas.toDataURL(mime, quality) : canvas.toDataURL(mime);
    } catch {
      return { data: "", bytes: Number.POSITIVE_INFINITY, mime, quality };
    }
    const data = extractValidBase64(dataUrl, mime);
    if (data === null) return { data: "", bytes: Number.POSITIVE_INFINITY, mime, quality };
    anyValidEncode = true;
    return { data, bytes: base64DecodedByteLength(data), mime, quality };
  };

  const first = tryEncode(fullCanvas, baseMime, initialQuality);
  if (first.bytes <= MAX_RASTER_IMAGE_BYTES) {
    return { resource: { mime: first.mime, data: first.data }, reencodedForBudget: false, pixelRatio: 1, quality: initialQuality, mime: first.mime };
  }

  const drawScaled = (ratio: number): boolean => {
    const w = Math.max(1, Math.round(fullCanvas.width * ratio));
    const h = Math.max(1, Math.round(fullCanvas.height * ratio));
    if (w < 1 || h < 1) return false;
    encodeCanvas.width = w;
    encodeCanvas.height = h;
    const ectx = encodeCanvas.getContext("2d");
    if (!ectx) return false;
    try {
      ectx.fillStyle = "#ffffff";
      ectx.fillRect(0, 0, w, h);
      ectx.drawImage(fullCanvas, 0, 0, fullCanvas.width, fullCanvas.height, 0, 0, w, h);
      return true;
    } catch { return false; }
  };

  if (imageFormat === "jpeg" && initialQuality !== null) {
    for (const q of [0.85, 0.7, 0.5, 0.35]) {
      if (q >= initialQuality - 1e-6) continue;
      const r = tryEncode(fullCanvas, "image/jpeg", q);
      if (r.bytes <= MAX_RASTER_IMAGE_BYTES) {
        return { resource: { mime: r.mime, data: r.data }, reencodedForBudget: true, pixelRatio: 1, quality: q, mime: r.mime };
      }
    }
  }

  const ratios = [0.85, 0.7, 0.55, 0.4, 0.3, 0.2, 0.12];
  for (const ratio of ratios) {
    if (!drawScaled(ratio)) continue;
    const q = imageFormat === "jpeg" ? 0.5 : null;
    const r = tryEncode(encodeCanvas, baseMime, q);
    if (r.bytes <= MAX_RASTER_IMAGE_BYTES) {
      return { resource: { mime: r.mime, data: r.data }, reencodedForBudget: true, pixelRatio: ratio, quality: q, mime: r.mime };
    }
  }
  if (drawScaled(0.08)) {
    const q = imageFormat === "jpeg" ? 0.3 : null;
    const r = tryEncode(encodeCanvas, baseMime, q);
    if (r.bytes <= MAX_RASTER_IMAGE_BYTES) {
      return { resource: { mime: r.mime, data: r.data }, reencodedForBudget: true, pixelRatio: 0.08, quality: q, mime: r.mime };
    }
  }
  if (!anyValidEncode) {
    return { resource: null, failureReason: "encode-invalid", reencodedForBudget: false, pixelRatio: 0, quality: null, mime: baseMime };
  }
  return { resource: null, failureReason: "over-budget", reencodedForBudget: true, pixelRatio: 0, quality: null, mime: baseMime };
}

export interface RasterFrame {
  dataUrl: string;
  width: number;
  height: number;
  scrollX: number;
  scrollY: number;
  viewportWidth: number;
  viewportHeight: number;
}

export interface TrustedRasterProvider {
  surfaceKind: "chrome-cdp" | "extension-captureVisibleTab" | "android-webview" | "media-projection" | "host-injected";
  captureViewport(request: { scrollX: number; scrollY: number; width: number; height: number }): Promise<RasterFrame>;
}

export interface RasterCaptureOptions extends CaptureOptions {
  trustedRasterProvider?: TrustedRasterProvider;
  imageFormat?: "png" | "jpeg";
  jpegQuality?: number;
  envelopeStrategy?: "document" | "viewport-sequence";
  interactionState?: "visible" | "expand-all";
  hCap?: number;
  maxPageHeightPt?: number;
  contentHeightPt?: number;
  sleepMs?: (ms: number) => Promise<void>;
  /** #128: per-frame screenshot provider deadline in ms (default 60,000) racing shouldCancel. */
  captureFrameTimeoutMs?: number;
  decodeFrame?: (dataUrl: string) => Promise<HTMLImageElement>;
  riskRecord?: ExtractionResult["contract"]["meta"]["risk"];
}

export interface RasterSlicePlan {
  slices: Array<{ top: number; height: number; forced: boolean }>;
  forcedCount: number;
}

/**
 * Splits an image height into slices <= maxSliceHeightPx, preferring blank rows inside
 * [top + 0.55*maxSlice, top + maxSlice]; forced cuts are returned with forced=true so callers
 * can emit a FORCED_SPLIT ledger entry for 100% of them.
 */
export function planRasterSlices(
  imageHeightPx: number,
  maxSliceHeightPx: number,
  isBlankRow?: (y: number) => boolean,
): RasterSlicePlan {
  const slices: Array<{ top: number; height: number; forced: boolean }> = [];
  let forcedCount = 0;
  if (!Number.isFinite(imageHeightPx) || imageHeightPx <= 0 || !Number.isFinite(maxSliceHeightPx) || maxSliceHeightPx <= 0) {
    return { slices, forcedCount };
  }
  let top = 0;
  while (top < imageHeightPx - 0.01) {
    const remaining = imageHeightPx - top;
    if (remaining <= maxSliceHeightPx) {
      slices.push({ top, height: remaining, forced: false });
      break;
    }
    const minCut = Math.floor(top + maxSliceHeightPx * 0.55);
    const maxCut = Math.floor(top + maxSliceHeightPx);
    let cut = maxCut;
    let forced = true;
    if (isBlankRow) {
      for (let y = maxCut; y >= minCut; y--) {
        if (isBlankRow(y)) { cut = y; forced = false; break; }
      }
    }
    cut = Math.max(top + 1, Math.min(maxCut, cut));
    if (forced) forcedCount++;
    slices.push({ top, height: cut - top, forced });
    top = cut;
  }
  return { slices, forcedCount };
}

function getGlobalProvider(): TrustedRasterProvider | undefined {
  const hook = (globalThis as unknown as { __PDF_BLITZKRIEG_TRUSTED_RASTER__?: TrustedRasterProvider }).__PDF_BLITZKRIEG_TRUSTED_RASTER__;
  return hook && typeof hook.captureViewport === "function" ? hook : undefined;
}

function decodeImage(view: Window, dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const ImageCtor = (view as unknown as { Image: new () => HTMLImageElement }).Image;
    const img = new ImageCtor();
    const timer = setTimeout(() => reject(new Error("TRUSTED_FRAME_DECODE_TIMEOUT")), 15_000);
    (timer as unknown as { unref?: () => void }).unref?.();
    img.onload = () => { clearTimeout(timer); resolve(img); };
    img.onerror = () => { clearTimeout(timer); reject(new Error("TRUSTED_FRAME_DECODE_FAILED")); };
    img.src = dataUrl;
  });
}

function sampleBlankRows(canvas: HTMLCanvasElement): Uint8Array {
  const w = canvas.width, h = canvas.height;
  const flags = new Uint8Array(h);
  try {
    const ctx = canvas.getContext("2d");
    if (!ctx || w < 1 || h < 1) return flags;
    const img = ctx.getImageData(0, 0, w, h).data;
    const stepX = Math.max(1, Math.floor(w / 32));
    for (let y = 0; y < h; y++) {
      let sum = 0, sumSq = 0, n = 0;
      for (let x = 0; x < w; x += stepX) {
        const i = (y * w + x) * 4;
        const luma = 0.2126 * img[i] + 0.7152 * img[i + 1] + 0.0722 * img[i + 2];
        sum += luma; sumSq += luma * luma; n++;
      }
      const mean = n ? sum / n : 0;
      const variance = n ? Math.max(0, sumSq / n - mean * mean) : 0;
      if (Math.sqrt(variance) < 2.5) flags[y] = 1;
    }
  } catch { /* context unavailable -> forced cuts are still ledgered */ }
  return flags;
}

type OverlayText = StructuredText & { __docTop: number };

export interface RasterUnderlaySourceStats {
  nodeBudgetOmitted: number;
  incompleteLayoutCount: number;
  charTruncatedLines: number;
  charTruncatedChars: number;
}

export function appendShadowOrNodeText(docOwner: Document, rootNode: Node, view: Window, options: RasterCaptureOptions, texts: OverlayText[], counter: { n: number } & Partial<RasterUnderlaySourceStats>, depth: number, parentFilter?: (parent: Element) => boolean): void {
  if (depth > 6) return;
  const walker = docOwner.createTreeWalker(rootNode, 4);
  let node = walker.nextNode();
  while (node) {
    if (options.shouldCancel?.()) throw new Error("CANCELLED");
    const textNode = node as Text;
    // #139: direct ShadowRoot text children have parentElement === null -> use shadow host as context element.
    let parent: Element | null = textNode.parentElement;
    if (!parent) {
      let host: Element | null = rootNode.nodeType === 11 ? ((rootNode as ShadowRoot).host || null) : null;
      if (!host) {
        try {
          const rn = typeof textNode.getRootNode === "function" ? textNode.getRootNode() : null;
          if (rn && rn.nodeType === 11) host = (rn as ShadowRoot).host || null;
        } catch { /* ignore */ }
      }
      parent = host;
    }
    // P2-8: per-frame fixed-layer collection only walks fixed-tree text; other nodes neither emit nor
    // consume the collection budget.
    if (parentFilter && !(parent && parentFilter(parent))) { node = walker.nextNode(); continue; }
    counter.n++;
    // #140: after the 20,000 text-node budget keep counting non-empty omitted nodes (exact ledger) without pushing more.
    if (counter.n > 20_000) {
      if ((textNode.textContent || "").trim()) counter.nodeBudgetOmitted = (counter.nodeBudgetOmitted || 0) + 1;
      node = walker.nextNode();
      continue;
    }
    if (parent && (textNode.textContent || "").trim() && visibleTextParent(parent, view) &&
      !parent.closest(`script,style,noscript,svg,canvas,iframe,object,embed,${OWN_UI_SELECTOR}`)) {
      const cs = view.getComputedStyle(parent);
      const fontSize = Number.parseFloat(cs.fontSize);
      if (!(fontSize >= 1 && fontSize <= 512)) {
        node = walker.nextNode();
        continue;
      }
      const lsRaw = cs.letterSpacing === "normal" ? 0 : Number.parseFloat(cs.letterSpacing);
      const ls = Number.isFinite(lsRaw) ? Math.max(-100, Math.min(100, lsRaw)) : 0;
      const laidOut = textNodeLines(docOwner, textNode, { ...options, contextElement: parent });
      if (!laidOut.complete) counter.incompleteLayoutCount = (counter.incompleteLayoutCount || 0) + 1;
      for (const line of laidOut.lines) {
        const r = line.rect;
        const t = rasterLineTrimEnd(line.text);
        if (t === null) continue;
        if (t.length > 2_000) {
          counter.charTruncatedLines = (counter.charTruncatedLines || 0) + 1;
          counter.charTruncatedChars = (counter.charTruncatedChars || 0) + (t.length - 2_000);
        }
        texts.push({
          type: "text", text: t.slice(0, 2_000),
          x: Math.max(0, Math.round(r.left + view.scrollX)),
          y: Math.max(0, Math.round(r.top + view.scrollY)),
          width: Math.max(1, Math.round(r.width)), height: Math.max(1, Math.round(r.height)),
          fontSize, bold: /bold|^[6-9]00$/.test(cs.fontWeight), italic: /italic|oblique/.test(cs.fontStyle),
          color: "#000000", clipX: line.clipX === true, underlayText: true,
          ...(ls !== 0 ? { letterSpacing: Math.round(ls * 1000) / 1000 } : {}),
          __docTop: r.top + view.scrollY,
        });
      }
    }
    node = walker.nextNode();
  }
  if (depth < 6) {
    const scopeRoot = rootNode.nodeType === 9 ? (rootNode as Document).body : rootNode as Element;
    if (scopeRoot && (scopeRoot as Element).querySelectorAll) {
      for (const host of Array.from((scopeRoot as Element).querySelectorAll("*"))) {
        const sr = (host as Element & { shadowRoot?: ShadowRoot | null }).shadowRoot;
        if (sr) appendShadowOrNodeText(docOwner, sr, view, options, texts, counter, depth + 1, parentFilter);
      }
    }
  }
}

function collectOverlayTexts(document: Document, options: RasterCaptureOptions, parentFilter?: (parent: Element) => boolean): { texts: OverlayText[]; stats: RasterUnderlaySourceStats } {
  const view = document.defaultView!;
  const texts: OverlayText[] = [];
  const counter: { n: number } & RasterUnderlaySourceStats = { n: 0, nodeBudgetOmitted: 0, incompleteLayoutCount: 0, charTruncatedLines: 0, charTruncatedChars: 0 };
  appendShadowOrNodeText(document, document.body, view, options, texts, counter, 0, parentFilter);
  return {
    texts,
    stats: {
      nodeBudgetOmitted: counter.nodeBudgetOmitted,
      incompleteLayoutCount: counter.incompleteLayoutCount,
      charTruncatedLines: counter.charTruncatedLines,
      charTruncatedChars: counter.charTruncatedChars,
    },
  };
}

interface TextMaskCandidate {
  el: HTMLElement;
  value: string;
  docX: number;
  docY: number;
  vpTop: number;
  w: number;
  h: number;
  color: string;
  fontSize: number;
  fontWeight: string;
  isFixed: boolean;
}

/**
 * Visual-complete capture via an injected trusted raster surface (CDP, extension or platform bridge).
 * Fails closed with TRUSTED_SURFACE_UNAVAILABLE when no trusted surface is present — never substitutes
 * an SVG/foreignObject clone for U_ref.
 */
export async function captureVisualCompleteDocument(document: Document, options: RasterCaptureOptions = {}): Promise<ExtractionResult> {
  const provider = options.trustedRasterProvider || getGlobalProvider();
  if (!provider || typeof provider.captureViewport !== "function") {
    throw new Error("TRUSTED_SURFACE_UNAVAILABLE");
  }
  const view = document.defaultView;
  if (!view || !document.body) throw new Error("EMPTY_PAGE");
  // #115: restore the user's original scroll offset (including horizontal) on exit, never force (0,0).
  const origScrollX = Number.isFinite(view.scrollX) ? view.scrollX : 0;
  const origScrollY = Number.isFinite(view.scrollY) ? view.scrollY : 0;

  const strategy = options.envelopeStrategy === "viewport-sequence" ? "viewport-sequence" : "document";
  const interactionState = options.interactionState === "expand-all" ? "expand-all" : "visible";
  const hCap = Number.isFinite(options.hCap) && (options.hCap as number) >= 64 ? Math.floor(options.hCap as number) : DEFAULT_H_CAP;
  const pCap = Number.isFinite(options.maxPages) ? Math.max(1, Math.min(DEFAULT_P_CAP, Math.floor(options.maxPages as number))) : DEFAULT_P_CAP;
  const wait = options.sleepMs || ((ms: number) => new Promise<void>(resolve => {
    const t = setTimeout(resolve, ms);
    (t as unknown as { unref?: () => void }).unref?.();
  }));
  const losses: Array<LossItem | null | undefined> = [];
  const warnings: string[] = [];
  const loss = (entry: LossItem) => losses.push(entry);

  const freezeStyle = document.createElement("style");
  freezeStyle.setAttribute("data-pdf-blitzkrieg-freeze", "1");
  freezeStyle.textContent = "*,*::before,*::after{animation-play-state:paused!important;transition:none!important}";
  (document.head || document.documentElement).appendChild(freezeStyle);

  // #2/#93: hide script UI ONLY inside each screenshot call so PDF never includes our UI, while keeping
  // the cancel button (#pdf-blitzkrieg-generate) visible and clickable between screenshots and during encoding.
  const uiHideStyle = document.createElement("style");
  uiHideStyle.setAttribute("data-pdf-blitzkrieg-hide-ui", "1");
  uiHideStyle.textContent = `${OWN_UI_SELECTOR}{display:none!important}`;
  // #141/#127: mask candidates are pre-planned from collectLayoutFormFields text items (enabled,
  // supported type, visible, >=6px, horizontal bounds, <=2,000 quota) inside the captured vertical
  // envelope with non-empty value. Any candidate that later fails to emit a formField on a page gets
  // its original value statically drawn back into that page's raster (zero disappearing values).
  const maskCandidates: TextMaskCandidate[] = [];
  const withOwnUiHidden = async <T>(run: () => Promise<T>): Promise<T> => {
    const saved: Array<{ el: HTMLElement; display: string; priority: string }> = [];
    // #159: only mask glyph fill + caret; NEVER touch `color`, because `color` drives `currentColor`
    // for border/outline/background/box-shadow and hiding it erased control chrome in screenshots.
    const savedGlyphFill: Array<{ el: HTMLElement; fill: string; fillPri: string; caret: string; caretPri: string }> = [];
    (document.head || document.documentElement).appendChild(uiHideStyle);
    for (const el of Array.from(document.querySelectorAll(OWN_UI_SELECTOR))) {
      const htmlEl = el as HTMLElement;
      if (!htmlEl.style) continue;
      saved.push({ el: htmlEl, display: htmlEl.style.getPropertyValue("display"), priority: htmlEl.style.getPropertyPriority("display") });
      htmlEl.style.setProperty("display", "none", "important");
    }
    for (const m of maskCandidates) {
      const htmlEl = m.el;
      if (!htmlEl.style) continue;
      savedGlyphFill.push({
        el: htmlEl,
        fill: htmlEl.style.getPropertyValue("-webkit-text-fill-color"), fillPri: htmlEl.style.getPropertyPriority("-webkit-text-fill-color"),
        caret: htmlEl.style.getPropertyValue("caret-color"), caretPri: htmlEl.style.getPropertyPriority("caret-color"),
      });
      htmlEl.style.setProperty("-webkit-text-fill-color", "transparent", "important");
      htmlEl.style.setProperty("caret-color", "transparent", "important");
    }
    try {
      return await run();
    } finally {
      for (const s of savedGlyphFill) {
        if (s.fill) s.el.style.setProperty("-webkit-text-fill-color", s.fill, s.fillPri);
        else s.el.style.removeProperty("-webkit-text-fill-color");
        if (s.caret) s.el.style.setProperty("caret-color", s.caret, s.caretPri);
        else s.el.style.removeProperty("caret-color");
      }
      for (const s of saved) {
        if (s.display) s.el.style.setProperty("display", s.display, s.priority);
        else s.el.style.removeProperty("display");
      }
      if (uiHideStyle.parentNode) uiHideStyle.parentNode.removeChild(uiHideStyle);
    }
  };

  // #128: bound each provider.captureViewport() with a deadline and cancellation race so a provider
  // that never settles cannot trap page UI/DOM cleanup. Runs INSIDE withOwnUiHidden so timeout/cancel
  // rejection immediately triggers withOwnUiHidden's finally restore; late settlement is ignored.
  const frameTimeoutMs = Number.isFinite(options.captureFrameTimeoutMs) && (options.captureFrameTimeoutMs as number) > 0
    ? Math.max(10, Math.floor(options.captureFrameTimeoutMs as number))
    : 60_000;
  const captureFrameWithDeadline = (run: () => Promise<RasterFrame>): Promise<RasterFrame> =>
    new Promise<RasterFrame>((resolve, reject) => {
      if (options.shouldCancel?.()) { reject(new Error("CANCELLED")); return; }
      const startedAt = Date.now();
      const timer = setInterval(() => {
        if (options.shouldCancel?.()) {
          clearInterval(timer);
          reject(new Error("CANCELLED"));
        } else if (Date.now() - startedAt >= frameTimeoutMs) {
          clearInterval(timer);
          reject(new Error("TRUSTED_FRAME_TIMEOUT"));
        }
      }, 20);
      // Keep this interval ref'd so Node's event loop never exits before a hanging provider times out;
      // it is always clearInterval()'d on resolve/reject/timeout/cancel so it never leaks afterwards.
      Promise.resolve()
        .then(run)
        .then(
          value => { clearInterval(timer); resolve(value); },
          err => { clearInterval(timer); reject(err); },
        );
    });

  // #114: anchors that are (or sit inside) position:fixed are painted in every viewport-sequence frame.
  const isFixedAnchor = (anchor: HTMLAnchorElement): boolean => {
    let cur: Element | null = anchor;
    for (let depth = 0; cur && depth < 64; depth++) {
      try { if (view.getComputedStyle(cur).position === "fixed") return true; } catch { /* keep walking */ }
      if (cur === document.documentElement) break;
      cur = cur.parentElement;
    }
    return false;
  };

  const fixedRestores: Array<() => void> = [];
  const stickyRestores: Array<() => void> = [];
  let detailsExpansion: ExpandedDetailsHandle | null = null;

  try {
    if (strategy === "document") {
      // #P1-2: fixed -> absolute conversion and sticky -> in-flow conversion below solve positions
      // from getBoundingClientRect() probes. Measure at scroll (0,0) so a non-zero initial scroll
      // (preparePage restores the user's offset) never leaks +scrollY into fixed/sticky document depth.
      view.scrollTo(0, 0);
      await wait(20);
      const conversionScrollX = Number.isFinite(view.scrollX) ? view.scrollX : 0;
      const conversionScrollY = Number.isFinite(view.scrollY) ? view.scrollY : 0;
      // #79: scan every element (no 3000 cap) so fixed/sticky layers late in the DOM are never skipped.
      let scanned = 0;
      for (const el of document.querySelectorAll("*")) {
        if ((scanned++ & 63) === 0 && options.shouldCancel?.()) throw new Error("CANCELLED");
        const htmlEl = el as HTMLElement;
        if (typeof htmlEl.matches === "function" && (htmlEl.matches(OWN_UI_SELECTOR) || (htmlEl.closest && htmlEl.closest(OWN_UI_SELECTOR)))) continue;
        let cs: CSSStyleDeclaration;
        try { cs = view.getComputedStyle(el); } catch { continue; }
        if (!htmlEl.style) continue;
        if (cs.position === "fixed") {
          const origRect = htmlEl.getBoundingClientRect();
          // #94/#119/#120/#134: convert position:fixed -> absolute once at its exact original screen box.
          // - Measure untransformed border-box size with self transform temporarily "none", then convert
          //   to CSS width/height via original box-sizing (never write transformed bounding-rect size).
          // - Solve (left, top) via a 3-point affine probe (0,0)/(100,0)/(0,100) WITH original transform
          //   retained: screen position of getBoundingClientRect().left/top is an exact affine function
          //   of CSS left/top under any affine self-transform and containing-block CTM, so the inverse
          //   cancels BOTH self transform double-shift (#119) and transformed containing block (#134).
          const nonNone = (v: string | undefined | null): boolean => Boolean(v && v !== "none" && v !== "");
          const isTransformCb = (st: CSSStyleDeclaration): boolean =>
            nonNone(st.transform) || nonNone(st.filter) || nonNone(st.perspective) ||
            /transform|filter|perspective/.test(st.willChange || "") ||
            Boolean(st.contain && /\b(layout|paint|strict|content)\b/.test(st.contain));
          let cbEl: HTMLElement | null = null;
          let anc = htmlEl.parentElement;
          while (anc && anc !== document.documentElement) {
            let acs: CSSStyleDeclaration;
            try { acs = view.getComputedStyle(anc); } catch { break; }
            if ((acs.position && acs.position !== "static") || isTransformCb(acs)) { cbEl = anc; break; }
            anc = anc.parentElement;
          }
          const boxSizing = cs.boxSizing || "content-box";
          const padL = Number.parseFloat(cs.paddingLeft) || 0;
          const padR = Number.parseFloat(cs.paddingRight) || 0;
          const padT = Number.parseFloat(cs.paddingTop) || 0;
          const padB = Number.parseFloat(cs.paddingBottom) || 0;
          const bordL = Number.parseFloat(cs.borderLeftWidth) || 0;
          const bordR = Number.parseFloat(cs.borderRightWidth) || 0;
          const bordT = Number.parseFloat(cs.borderTopWidth) || 0;
          const bordB = Number.parseFloat(cs.borderBottomWidth) || 0;
          const props = ["position", "top", "left", "right", "bottom", "width", "height", "transform"] as const;
          const savedProps = props.map(p => ({ p, v: htmlEl.style.getPropertyValue(p), pri: htmlEl.style.getPropertyPriority(p) }));
          const restoreFixed = () => {
            for (const s of savedProps) {
              if (s.v) htmlEl.style.setProperty(s.p, s.v, s.pri); else htmlEl.style.removeProperty(s.p);
            }
          };
          fixedRestores.push(restoreFixed);
          const px = (n: number): string => `${Math.round(n * 1000) / 1000}px`;
          try {
            const origTransform = savedProps[savedProps.length - 1];
            htmlEl.style.setProperty("transform", "none", "important");
            const bw = htmlEl.offsetWidth > 0 ? htmlEl.offsetWidth : htmlEl.getBoundingClientRect().width;
            const bh = htmlEl.offsetHeight > 0 ? htmlEl.offsetHeight : htmlEl.getBoundingClientRect().height;
            // Restore original inline transform IMMEDIATELY after size measurement (screenshots keep transform).
            if (origTransform.v) htmlEl.style.setProperty("transform", origTransform.v, origTransform.pri);
            else htmlEl.style.removeProperty("transform");

            const cssW = boxSizing === "border-box" ? bw : bw - (padL + padR + bordL + bordR);
            const cssH = boxSizing === "border-box" ? bh : bh - (padT + padB + bordT + bordB);
            htmlEl.style.setProperty("position", "absolute", "important");
            htmlEl.style.setProperty("right", "auto", "important");
            htmlEl.style.setProperty("bottom", "auto", "important");
            htmlEl.style.setProperty("width", px(Math.max(0.5, cssW)), "important");
            htmlEl.style.setProperty("height", px(Math.max(0.5, cssH)), "important");

            htmlEl.style.setProperty("left", "0px", "important");
            htmlEl.style.setProperty("top", "0px", "important");
            const r0 = htmlEl.getBoundingClientRect();
            htmlEl.style.setProperty("left", "100px", "important");
            const rx = htmlEl.getBoundingClientRect();
            htmlEl.style.setProperty("left", "0px", "important");
            htmlEl.style.setProperty("top", "100px", "important");
            const ry = htmlEl.getBoundingClientRect();

            const jxX = (rx.left - r0.left) / 100, jxY = (rx.top - r0.top) / 100;
            const jyX = (ry.left - r0.left) / 100, jyY = (ry.top - r0.top) / 100;
            const det = jxX * jyY - jyX * jxY;
            let absLeft: number, absTop: number;
            if (Number.isFinite(det) && Math.abs(det) > 1e-6 &&
              [origRect.left, origRect.top, r0.left, r0.top].every(Number.isFinite)) {
              const dx = origRect.left - r0.left;
              const dy = origRect.top - r0.top;
              // Subtract the scroll offset the probes were measured at: fixed viewport coordinates
              // are documented at scroll (0,0), so the solved offset is relative to the scroll-0 box.
              absLeft = (dx * jyY - dy * jyX) / det - conversionScrollX;
              absTop = (jxX * dy - jxY * dx) / det - conversionScrollY;
            } else {
              // Fallback for minimal/non-layout mocks with constant getBoundingClientRect: padding-box offset formula.
              // origRect is a viewport box; at scroll-0 document coordinates equal the viewport box.
              const docLeft = origRect.left;
              const docTop = origRect.top;
              absLeft = docLeft;
              absTop = docTop;
              if (cbEl) {
                const cbRect = cbEl.getBoundingClientRect();
                const cbStyle = view.getComputedStyle(cbEl);
                const borderL = Number.parseFloat(cbStyle.borderLeftWidth) || 0;
                const borderT = Number.parseFloat(cbStyle.borderTopWidth) || 0;
                absLeft = docLeft - (cbRect.left + conversionScrollX + borderL);
                absTop = docTop - (cbRect.top + conversionScrollY + borderT);
              }
            }
            htmlEl.style.setProperty("left", px(absLeft), "important");
            htmlEl.style.setProperty("top", px(absTop), "important");
            if (origTransform.v) htmlEl.style.setProperty("transform", origTransform.v, origTransform.pri);
            else htmlEl.style.removeProperty("transform");
          } catch {
            restoreFixed();
            fixedRestores.pop();
          }
        } else if (cs.position === "sticky") {
          // #38/#101/#102: stickyMode="in-flow": position:relative with ALL insets auto (left/right/bottom
          // must also be cleared so they cannot shift via relative offset rules) and z-index:0 when the
          // computed z-index was auto so sticky's stacking context is preserved for its z-indexed children.
          const stickyProps = ["position", "top", "right", "bottom", "left", "z-index"] as const;
          const savedSticky = stickyProps.map(p => ({ p, v: htmlEl.style.getPropertyValue(p), pri: htmlEl.style.getPropertyPriority(p) }));
          htmlEl.style.setProperty("position", "relative", "important");
          htmlEl.style.setProperty("top", "auto", "important");
          htmlEl.style.setProperty("right", "auto", "important");
          htmlEl.style.setProperty("bottom", "auto", "important");
          htmlEl.style.setProperty("left", "auto", "important");
          if (!cs.zIndex || cs.zIndex === "auto") htmlEl.style.setProperty("z-index", "0", "important");
          stickyRestores.push(() => {
            for (const s of savedSticky) {
              if (s.v) htmlEl.style.setProperty(s.p, s.v, s.pri); else htmlEl.style.removeProperty(s.p);
            }
          });
        }
      }
    }

    if (interactionState === "expand-all") {
      detailsExpansion = expandClosedDetailsForCapture(document, MAX_DETAILS_EXPAND);
      loss({ code: "INTERACTION_LIMIT_DOC", count: Math.max(1, detailsExpansion.count), bbox: null, mechanism: "M2", severity: "info", reason: `expand-all envelope opened ${detailsExpansion.count} closed <details> statically; JS click-driven tabs/accordions are not simulated` });
    }

    const vpCssH = Math.max(64, document.documentElement.clientHeight || view.innerHeight || 800);
    const cssWidth = Math.max(64, Math.min(8192, Math.floor(document.documentElement.clientWidth || view.innerWidth || 390)));

    if (strategy === "document") {
      const step = Math.max(64, Math.floor(vpCssH * 0.8));
      const maxSteps = Math.min(400, Math.ceil(hCap / step) + 64);
      let lastDocHeight = Math.max(document.documentElement.scrollHeight, document.body.scrollHeight);
      let stableBottomHits = 0;
      for (let s = 1; s <= maxSteps; s++) {
        if (options.shouldCancel?.()) throw new Error("CANCELLED");
        const goalY = Math.min(hCap, s * step);
        view.scrollTo(0, goalY);
        await wait(20);
        const newDocHeight = Math.max(document.documentElement.scrollHeight, document.body.scrollHeight);
        const atBottom = view.scrollY + vpCssH >= newDocHeight - 2;
        if (goalY >= hCap) break;
        if (atBottom && newDocHeight <= lastDocHeight + 2) {
          stableBottomHits++;
          if (stableBottomHits >= 2) break;
        } else {
          stableBottomHits = 0;
        }
        lastDocHeight = newDocHeight;
      }
      view.scrollTo(0, 0);
      await wait(20);
    }

    const docHeight = Math.ceil(Math.max(
      document.documentElement.scrollHeight,
      document.body.getBoundingClientRect().bottom + view.scrollY,
      document.body.scrollHeight,
    ));
    const capturedCssHeight = Math.min(docHeight, hCap);
    const contentHeightPt = options.contentHeightPt && options.contentHeightPt > 0
      ? options.contentHeightPt
      : (499 * (options.contentRatio || 746 / 499));
    const contentWidthPt = options.contentWidth && options.contentWidth > 0 ? options.contentWidth : 499;
    const idealSliceCssHeight = cssWidth * (contentHeightPt / Math.max(1, contentWidthPt));

    // #141: collect form fields BEFORE screenshots (after lazy-load settle) so the mask set is derived
    // strictly from collectLayoutFormFields text items — never blanket querySelectorAll("input,textarea").
    const overlayForms = collectLayoutFormFields(document, options);
    for (const item of overlayForms.unsupported) {
      loss({ code: "UNSUPPORTED_INTERACTION", count: 1, bbox: item.bbox, mechanism: "M3", severity: "warn", reason: item.reason, category: "F5" });
    }
    if (overlayForms.quotaOmittedControls > 0) {
      loss({
        code: "PAGE_BUDGET_REACHED", count: overlayForms.quotaOmittedControls, bbox: null, mechanism: "M5", severity: "warn",
        reason: `${overlayForms.quotaOmittedControls} visible form controls omitted after reaching the 2,000-item form collection quota`,
      });
      warnings.push(`栅格叠加表单控件超出 2,000 项收集配额，已省略 ${overlayForms.quotaOmittedControls} 项（PAGE_BUDGET_REACHED）`);
    }
    for (let fi = 0; fi < overlayForms.items.length; fi++) {
      const item = overlayForms.items[fi];
      const el = overlayForms.itemElements[fi];
      if (!el || item.field.fieldType !== "text") continue;
      const value = String(item.field.value || "");
      if (!value.trim()) continue; // empty value paints no old glyphs in the raster anyway
      // #160: use the ancestor-overflow-clipped + page-bounds-clipped geometry from
      // collectLayoutFormFields so mask candidates and static value fallback stay inside the
      // visible intersection (fully clipped controls never reach items/maskCandidates).
      const docX = item.field.rect.x;
      const docW = item.field.rect.width;
      const docY = item.docY;
      const docH = item.heightCss;
      if (docY + docH <= 0 || docY >= capturedCssHeight) continue; // outside captured pages
      if (Math.min(cssWidth, docX + docW) - Math.max(0, docX) < 0.5) continue;
      const cs = view.getComputedStyle(el);
      const fsParsed = Number.parseFloat(cs.fontSize);
      maskCandidates.push({
        el, value: value.slice(0, 2_000), docX, docY, vpTop: docY - view.scrollY, w: docW, h: docH,
        color: cs.color || "#000000", fontSize: Number.isFinite(fsParsed) && fsParsed > 0 ? fsParsed : 12,
        fontWeight: cs.fontWeight || "400", isFixed: Boolean(cs.position === "fixed"),
      });
    }

    const frames: CapturedRasterFrame[] = [];
    const fixedLinksByFrame: Array<ReturnType<typeof collectStructuredLinks>> = [];
    // P2-8: viewport-sequence paints fixed layers in every frame, so their selectable text layer
    // and headings must be collected per frame too (page 1 uses the scroll-0 base collection).
    const fixedTextsByFrame: Array<{ scrollY: number; texts: OverlayText[]; stats: RasterUnderlaySourceStats }> = [];
    const fixedHeadingsByFrame: Array<{ scrollY: number; headings: Array<{ level: number; text: string; docY: number }> }> = [];
    const isInFixedLayer = (element: Element): boolean => {
      let cur: Element | null = element;
      for (let depth = 0; cur && depth < 64; depth++) {
        try { if (view.getComputedStyle(cur).position === "fixed") return true; } catch { /* keep walking */ }
        if (cur === document.documentElement) break;
        cur = cur.parentElement;
      }
      return false;
    };
    const collectFixedHeadings = (): Array<{ level: number; text: string; docY: number }> => {
      const list: Array<{ level: number; text: string; docY: number }> = [];
      for (const hEl of Array.from(document.querySelectorAll("h1,h2,h3,h4,h5,h6")).slice(0, 2_000)) {
        if (!isInFixedLayer(hEl) || !visibleTextParent(hEl, view)) continue;
        const r = hEl.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        const title = cleanSingleLine(hEl.textContent || "", 300, "");
        if (title) list.push({ level: Number(hEl.tagName[1]), text: title, docY: r.top + view.scrollY });
      }
      return list;
    };
    const decoded: HTMLImageElement[] = [];
    const decodeFn = options.decodeFrame || ((dataUrl: string) => decodeImage(view, dataUrl));

    let actualCoveredCss = 0;
    let documentFrameStalled = false;
    let documentFrameCapHit = false;
    let vpSeqStoppedByPCap = false;

    if (strategy === "document") {
      let y = 0;
      while (y < capturedCssHeight - 0.5) {
        if (frames.length >= MAX_DOCUMENT_FRAMES) { documentFrameCapHit = true; break; }
        if (options.shouldCancel?.()) throw new Error("CANCELLED");
        const targetScroll = Math.max(0, Math.min(y, capturedCssHeight - vpCssH));
        view.scrollTo(0, targetScroll);
        await wait(30);
        const frame = await withOwnUiHidden(() => captureFrameWithDeadline(() => provider.captureViewport({ scrollX: 0, scrollY: targetScroll, width: cssWidth, height: Math.ceil(vpCssH) })));
        if (!frame || !frame.dataUrl || frame.width < 1 || frame.height < 1) throw new Error("TRUSTED_FRAME_INVALID");
        const actualSy = Number.isFinite(frame.scrollY) ? frame.scrollY : targetScroll;
        const vpH = frame.viewportHeight || frame.height / (frame.width / (frame.viewportWidth || cssWidth));
        if (!Number.isFinite(vpH) || vpH <= 0) throw new Error("TRUSTED_FRAME_INVALID");
        const effHeight = Math.min(vpH, capturedCssHeight - actualSy);
        if (effHeight <= 0) { documentFrameStalled = true; break; }
        // #39: keep original viewportHeight on frame; store effective covered CSS height separately.
        frames.push({ ...frame, scrollY: actualSy, viewportHeight: vpH, __coveredCss: effHeight });
        decoded.push(await decodeFn(frame.dataUrl));
        const nextY = actualSy + effHeight;
        // #40: never treat uncovered regions as captured white pages. Non-budget stall or a coverage
        // hole fails closed; frame-cap exit below plans slices over actualCoveredCss only.
        if (nextY <= y + 0.5 || actualSy > actualCoveredCss + 0.5) {
          documentFrameStalled = true;
          break;
        }
        actualCoveredCss = Math.min(capturedCssHeight, Math.max(actualCoveredCss, nextY));
        y = nextY;
      }
      view.scrollTo(0, 0);
      if (documentFrameStalled) throw new Error("TRUSTED_FRAME_STALLED");
    } else {
      const vpH = vpCssH;
      let vpSeqCoveredEnd = 0;
      for (let y = 0; y < capturedCssHeight - 0.5; y += vpH) {
        if (frames.length >= pCap) { vpSeqStoppedByPCap = true; break; }
        if (options.shouldCancel?.()) throw new Error("CANCELLED");
        view.scrollTo(0, y);
        await wait(30);
        const frame = await withOwnUiHidden(() => captureFrameWithDeadline(() => provider.captureViewport({ scrollX: 0, scrollY: y, width: cssWidth, height: Math.ceil(vpH) })));
        if (!frame || !frame.dataUrl || frame.width < 1 || frame.height < 1) throw new Error("TRUSTED_FRAME_INVALID");
        const actualSy = Number.isFinite(frame.scrollY) ? frame.scrollY : y;
        const origVpH = frame.viewportHeight || frame.height / (frame.width / (frame.viewportWidth || cssWidth)) || vpH;
        const effHeight = Math.min(origVpH, capturedCssHeight - actualSy);
        if (effHeight <= 0) break;
        // #142: fail closed on coverage holes (provider jump forward beyond covered end). Overlapping
        // frames remain allowed by design; gaps never become "complete" pages with white holes.
        if (actualSy > vpSeqCoveredEnd + 0.5) throw new Error("TRUSTED_FRAME_STALLED");
        vpSeqCoveredEnd = Math.max(vpSeqCoveredEnd, actualSy + effHeight);
        frames.push({ ...frame, scrollY: actualSy, viewportHeight: origVpH, __coveredCss: effHeight });
        // #114: while the DOM is still at THIS frame's scroll offset, collect the visible fixed-layer
        // anchors in document coordinates so page i can expose them at that frame's local position.
        // sourceHeight bounds link fragments to this frame while destination docY stays unclamped (#144).
        fixedLinksByFrame.push(collectStructuredLinks(document, view, cssWidth, Math.max(view.scrollY, actualSy) + vpH, { ...options, linkFilter: isFixedAnchor }));
        // P2-8: collect fixed-layer text/headings while the DOM is still at this frame's scroll offset;
        // docY is frameScrollY + viewportTop, later remapped onto this frame's own page top.
        const frameTextCollection = collectOverlayTexts(document, options, isInFixedLayer);
        fixedTextsByFrame.push({
          scrollY: Number.isFinite(view.scrollY) ? view.scrollY : actualSy,
          texts: frameTextCollection.texts,
          stats: frameTextCollection.stats,
        });
        fixedHeadingsByFrame.push({
          scrollY: Number.isFinite(view.scrollY) ? view.scrollY : actualSy,
          headings: collectFixedHeadings(),
        });
        decoded.push(await decodeFn(frame.dataUrl));
      }
      view.scrollTo(0, 0);
    }

    if (!frames.length) throw new Error("TRUSTED_FRAME_EMPTY");
    const firstScale = frames[0].viewportWidth > 0 ? frames[0].width / frames[0].viewportWidth : 1;
    const pagePixelWidth = Math.max(1, Math.round(cssWidth * firstScale));
    const coveragePlanCss = strategy === "document" ? Math.max(0, Math.min(capturedCssHeight, actualCoveredCss)) : capturedCssHeight;

    const blankCanvas = document.createElement("canvas");
    const stripHeight = Math.max(1, Math.min(32_000, Math.ceil(coveragePlanCss)));
    blankCanvas.width = 32;
    blankCanvas.height = stripHeight;
    let blankFlags: ReturnType<typeof sampleBlankRows> = new Uint8Array(stripHeight);
    try {
      const bctx = blankCanvas.getContext("2d");
      if (bctx) {
        bctx.fillStyle = "#ffffff";
        bctx.fillRect(0, 0, blankCanvas.width, blankCanvas.height);
        for (let i = 0; i < frames.length; i++) {
          const f = frames[i], img = decoded[i];
          if (!img) continue;
          // #39: blank analysis only samples the actually covered CSS interval [scrollY, scrollY+coveredCss]
          // using the ORIGINAL viewportHeight pixel ratio (no vertical compression).
          const drawTopCss = Math.max(0, f.scrollY);
          const drawBottomCss = Math.min(coveragePlanCss, f.scrollY + f.__coveredCss);
          if (drawBottomCss <= drawTopCss) continue;
          const srcYRatio = f.height > 0 ? f.height / Math.max(0.001, f.viewportHeight) : 1;
          const srcY = Math.max(0, Math.round((drawTopCss - f.scrollY) * srcYRatio));
          if (srcY >= f.height) continue;
          const srcH = Math.max(1, Math.min(Math.round((drawBottomCss - drawTopCss) * srcYRatio), f.height - srcY));
          bctx.drawImage(img, 0, srcY, f.width, srcH, 0, Math.round(drawTopCss), 32, Math.max(1, Math.round(drawBottomCss - drawTopCss)));
        }
        blankFlags = sampleBlankRows(blankCanvas);
      }
    } catch { /* forced cuts still ledgered */ }
    const isBlankSourceRow = (srcRow: number): boolean => {
      const y = Math.floor(srcRow);
      return y >= 0 && y < blankFlags.length ? blankFlags[y] === 1 : false;
    };

    let slicesPlan: Array<{ top: number; height: number; forced: boolean }>;
    let sliceFrameMap: Array<number | null>;
    if (strategy === "viewport-sequence") {
      slicesPlan = frames.map(f => ({ top: f.scrollY, height: f.__coveredCss, forced: false }));
      sliceFrameMap = frames.map((_, idx) => idx);
    } else {
      const maxPagePt = Math.min(MAX_PAGE_PT, options.maxPageHeightPt && options.maxPageHeightPt > 0 ? options.maxPageHeightPt : MAX_PAGE_PT);
      const scalePtPerCss = contentWidthPt / cssWidth;
      const maxSliceCssByPage = (maxPagePt * 0.999) / Math.max(0.01, scalePtPerCss);
      const sliceCssLimit = Math.max(16, Math.min(idealSliceCssHeight, maxSliceCssByPage));
      slicesPlan = planRasterSlices(coveragePlanCss, sliceCssLimit, isBlankSourceRow).slices;
      sliceFrameMap = slicesPlan.map(() => null);
    }

    // Re-measure after frame capture: infinite feeds can keep appending while we scroll for frames.
    // Claiming stopReason="complete" / coverageRatio=1 on a still-growing document is forbidden (Q3/T1/T6).
    const finalDocHeight = Math.ceil(Math.max(
      document.documentElement.scrollHeight,
      document.body.scrollHeight,
      document.body.getBoundingClientRect().bottom + view.scrollY,
    ));
    const totalObservedDocHeight = Math.max(docHeight, finalDocHeight, 1);
    const pCapCountExceeded = slicesPlan.length > pCap;
    const pCapTruncated = pCapCountExceeded || vpSeqStoppedByPCap;
    let truncatedByCap = capturedCssHeight < totalObservedDocHeight - 0.5 || pCapTruncated || coveragePlanCss < capturedCssHeight - 0.5;
    if (slicesPlan.length > pCap) {
      slicesPlan = slicesPlan.slice(0, pCap);
      sliceFrameMap = sliceFrameMap.slice(0, pCap);
    }
    const lastSlice = slicesPlan[slicesPlan.length - 1];
    const lastEnd = lastSlice ? lastSlice.top + lastSlice.height : 0;
    const effectiveHeightCss = Math.max(1, Math.min(capturedCssHeight, lastEnd > 0 ? lastEnd : capturedCssHeight));
    if (effectiveHeightCss < totalObservedDocHeight - 0.5) truncatedByCap = true;
    const stopReason: "complete" | "h-cap" | "p-cap" | "budget" = !truncatedByCap
      ? "complete"
      : (vpSeqStoppedByPCap
        ? "p-cap"
        : (effectiveHeightCss >= hCap - 0.5 && !documentFrameCapHit
          ? "h-cap"
          : (pCapCountExceeded && !documentFrameCapHit ? "p-cap" : "budget")));
    if (truncatedByCap) {
      const coveragePct = (Math.min(1, effectiveHeightCss / totalObservedDocHeight) * 100).toFixed(2);
      loss({
        code: "CONTENT_TRUNCATED", count: 1, bbox: null, mechanism: "M5", severity: "warn",
        reason: `Visual-complete capture stopped at ${Math.round(effectiveHeightCss)}px of observed ${Math.round(totalObservedDocHeight)}px (coverage=${coveragePct}%, stopReason=${stopReason}, H_cap=${hCap}, pCap=${pCap})`,
      });
      warnings.push(`页面已按包络截断：覆盖 ${coveragePct}%（CONTENT_TRUNCATED，原因 ${stopReason}）`);
    }

    const imageFormat = options.imageFormat === "jpeg" ? "jpeg" : "png";
    if (imageFormat === "jpeg") {
      loss({ code: "LOSSY_ENCODING", count: 1, bbox: { x: 0, y: 0, width: cssWidth, height: Math.max(1, effectiveHeightCss) }, mechanism: "M10", severity: "degraded", reason: "Visual-complete pages encoded with JPEG lossy option; E_vis must use measured MAD/delta>8, never assumed lossless" });
    }
    if (fixedRestores.length || stickyRestores.length) {
      loss({
        code: "ENVELOPE_POLICY_APPLIED", count: fixedRestores.length + stickyRestores.length, bbox: null, mechanism: "M7", severity: "info",
        reason: `document envelope converted ${fixedRestores.length} fixed elements to in-flow absolute positions (retained once) and ${stickyRestores.length} sticky elements to in-flow relative positions (top:auto, not repeated per viewport)`,
      });
    }
    // #21: wide-gamut pages are output under sRGB reference with explicit L2 ledger in visual-complete too.
    let wideGamutDetected = Boolean(options.riskRecord?.riskFeatures && options.riskRecord.riskFeatures.includes("wide-gamut-color"));
    if (!wideGamutDetected) {
      try { wideGamutDetected = detectCaptureRisks(document).wideGamutDetected; } catch { wideGamutDetected = false; }
    }
    if (wideGamutDetected) {
      loss({ code: "WIDE_GAMUT_L2", count: 1, bbox: null, mechanism: "M9", severity: "warn", category: "F5", reason: "Page uses display-p3/rec2020 wide-gamut colours; captured under default sRGB reference with gamut mapping/clipping (L2). Wide-gamut ICC capture remains gated on device+viewer verification." });
    }

    const overlayTextCollection = collectOverlayTexts(document, options);
    const overlayTexts = overlayTextCollection.texts;
    const underlaySourceStats = overlayTextCollection.stats;
    for (const frameTexts of fixedTextsByFrame) {
      underlaySourceStats.nodeBudgetOmitted += frameTexts.stats.nodeBudgetOmitted;
      underlaySourceStats.incompleteLayoutCount += frameTexts.stats.incompleteLayoutCount;
      underlaySourceStats.charTruncatedLines += frameTexts.stats.charTruncatedLines;
      underlaySourceStats.charTruncatedChars += frameTexts.stats.charTruncatedChars;
    }
    const underlaySourceOmissions =
      underlaySourceStats.nodeBudgetOmitted + underlaySourceStats.incompleteLayoutCount + underlaySourceStats.charTruncatedLines;

    // #143/#144/#145/#S-1: links and document-level destinations.
    // 1) One document-level destination table with true docY and globally unique IDs (never clamped to
    //    effectiveHeightCss or a frame bottom). Destinations beyond effectiveHeightCss are filtered out.
    // 2) Flow links (non-fixed in viewport-sequence) map goto IDs via targetY onto that document table.
    // 3) Per-frame fixed links contribute only their click rectangles (mapped onto THIS frame's slice)
    //    and bind goto to the same document-level destination IDs; merged with Android Contract.kt caps.
    const linkSourceHeight = Math.max(docHeight, finalDocHeight, effectiveHeightCss);
    const allLinkPass = collectStructuredLinks(document, view, cssWidth, linkSourceHeight, options);
    const docDests = allLinkPass.destinations.filter(d => d.y <= effectiveHeightCss);
    const docDestIdByY = new Map<number, string>();
    for (const d of allLinkPass.destinations) {
      if (!docDestIdByY.has(d.y)) docDestIdByY.set(d.y, d.id);
    }
    const docDestIds = new Set(docDests.map(d => d.id));

    const outOfRangeBoxes: Array<{ x: number; y: number; width: number; height: number }> = [];
    const remapLinksToDocDests = (rawLinks: Parameters<typeof layoutStructuredLinks>[0], destsById: Map<string, number>) => {
      const kept: Parameters<typeof layoutStructuredLinks>[0] = [];
      for (const l of rawLinks) {
        if (l.action.type !== "goto") { kept.push(l); continue; }
        const targetY = destsById.get(l.action.destination);
        const docId = targetY !== undefined ? docDestIdByY.get(targetY) : undefined;
        if (docId && targetY !== undefined && targetY <= effectiveHeightCss && docDestIds.has(docId)) {
          kept.push({ ...l, action: { type: "goto", destination: docId } });
        } else {
          const frag = l.fragments[0];
          outOfRangeBoxes.push(frag && frag.width > 0 && frag.height > 0
            ? { x: Math.max(0, frag.x), y: Math.max(0, frag.y), width: frag.width, height: frag.height }
            : { x: 0, y: 0, width: Math.max(1, cssWidth), height: 1 });
        }
      }
      return kept;
    };

    const linkCollectOptions = strategy === "viewport-sequence" ? { ...options, linkFilter: (a: HTMLAnchorElement) => !isFixedAnchor(a) } : options;
    const flowCollected = collectStructuredLinks(document, view, cssWidth, linkSourceHeight, linkCollectOptions);
    const flowDestY = new Map(flowCollected.destinations.map(d => [d.id, d.y]));
    const flowKeptLinks = remapLinksToDocDests(flowCollected.links, flowDestY);
    const pseudoSlices = slicesPlan.map(s => ({ top: s.top, height: s.height }));
    const linkLayout = layoutStructuredLinks(flowKeptLinks, docDests, pseudoSlices, cssWidth, options);

    let fixedLinkCapSkipped = 0;
    const fixedCapBoxes: Array<{ x: number; y: number; width: number; height: number }> = [];
    if (strategy === "viewport-sequence") {
      // Match Contract.kt Limits: per-page <= 1,000 links, total <= 10,000 links and <= 30,000 fragments.
      const RASTER_MAX_LINKS_PER_PAGE = 1_000;
      const RASTER_MAX_LINKS_TOTAL = 10_000;
      const RASTER_MAX_FRAGMENTS_TOTAL = 30_000;
      // Layout all per-frame fixed links over the FULL document slice list with FULL docDests so cross-page
      // goto links (e.g. page-0 fixed nav -> section on page 3) are never dropped by single-slice filtering.
      const allMappedFixed: Parameters<typeof layoutStructuredLinks>[0] = [];
      for (let fi = 0; fi < fixedLinksByFrame.length; fi++) {
        const fc = fixedLinksByFrame[fi];
        if (!fc.links.length) continue;
        const fcDestY = new Map(fc.destinations.map(d => [d.id, d.y]));
        for (const l of remapLinksToDocDests(fc.links, fcDestY)) allMappedFixed.push(l);
      }
      const fixedGlobal = layoutStructuredLinks(allMappedFixed, docDests, pseudoSlices, cssWidth, options);

      let totalLinks = linkLayout.links.reduce((sum, arr) => sum + arr.length, 0);
      let totalFragments = linkLayout.links.reduce((sum, arr) => sum + arr.reduce((s, l) => s + l.fragments.length, 0), 0);
      for (let i = 0; i < slicesPlan.length; i++) {
        const existingKeys = new Set((linkLayout.links[i] || []).map(l => `${JSON.stringify(l.action)}\n${JSON.stringify(l.fragments)}`));
        for (const l of fixedGlobal.links[i] || []) {
          const key = `${JSON.stringify(l.action)}\n${JSON.stringify(l.fragments)}`;
          if (existingKeys.has(key)) continue;
          const fragCount = l.fragments.length;
          if ((linkLayout.links[i] || []).length >= RASTER_MAX_LINKS_PER_PAGE ||
              totalLinks >= RASTER_MAX_LINKS_TOTAL ||
              totalFragments + fragCount > RASTER_MAX_FRAGMENTS_TOTAL || fragCount < 1) {
            fixedLinkCapSkipped++;
            const f0 = l.fragments[0];
            if (fixedCapBoxes.length < 20 && f0) fixedCapBoxes.push({ x: Math.max(0, f0.x), y: Math.max(0, f0.y), width: Math.max(1, f0.width), height: Math.max(1, f0.height) });
            continue;
          }
          existingKeys.add(key);
          linkLayout.links[i].push(l);
          totalLinks++;
          totalFragments += fragCount;
        }
      }
    }
    if (outOfRangeBoxes.length > 0) {
      loss({
        code: "LINK_SKIPPED", count: outOfRangeBoxes.length,
        bbox: outOfRangeBoxes[0],
        mechanism: "M12", severity: "warn",
        reason: `${outOfRangeBoxes.length} goto link(s) omitted because their target is outside final captured height ${Math.round(effectiveHeightCss)}px (no boundary-clamped substitute destination created)`,
      });
      warnings.push(`${outOfRangeBoxes.length} 个内部链接因目标超出最终捕获范围已省略（LINK_SKIPPED）`);
    }
    if (fixedLinkCapSkipped > 0) {
      loss({
        code: "LINK_SKIPPED", count: fixedLinkCapSkipped,
        bbox: fixedCapBoxes[0] || { x: 0, y: 0, width: Math.max(1, cssWidth), height: 1 },
        mechanism: "M12", severity: "warn",
        reason: `${fixedLinkCapSkipped} fixed-layer link(s) omitted when merging per-page fixed links exceeded Android Contract limits (1,000/page, 10,000 total links, 30,000 fragments) or had no fragment`,
      });
      warnings.push(`固定层链接合并超出链接/片段上限，已省略 ${fixedLinkCapSkipped} 条并记 LINK_SKIPPED（契约仍保持闭合）`);
    }

    const headings: Array<{ level: number; text: string; docY: number }> = [];
    for (const hEl of Array.from(document.querySelectorAll("h1,h2,h3,h4,h5,h6")).slice(0, 2_000)) {
      if (!visibleTextParent(hEl, view)) continue;
      const r = hEl.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      const title = cleanSingleLine(hEl.textContent || "", 300, "");
      if (title) headings.push({ level: Number(hEl.tagName[1]), text: title, docY: r.top + view.scrollY });
    }

    const resources: ExtractionResult["contract"]["resources"] = {};
    const pages: ExtractionResult["contract"]["pages"] = [];
    let blankUniformSlices = 0;
    let budgetOmittedSlices = 0;
    // #109: precompute unique half-open slice ownership for raster headings and form fields too.
    const headingOwnerSlice = headings.map(h => ownerSliceIndexInSlices(slicesPlan, h.docY));
    const formOwnerSlice = overlayForms.items.map(item => ownerSliceIndexInSlices(slicesPlan, item.docY));
    let cappedHeadingsForms = 0;
    let omittedUnderlayBudget = 0;
    let rasterElementBudgetOmitted = 0;
    let outOfBoundsFormFields = 0;
    let rasterStaticFallbackFields = 0;
    let laidOutElementTotal = 0;
    let laidOutTextCharTotal = 0;
    const jsonEncoder = new TextEncoder();
    // Non-resource JSON (meta, losses, attestation) stays well under 2 MiB; page and resource entries are metered exactly.
    const NON_RESOURCE_JSON_RESERVE_BYTES = 2 * 1024 * 1024;
    let acceptedResourceBase64Chars = 0;
    let acceptedResourceCount = 0;
    let resourcesJsonBytes = 2;
    let pagesJsonBytes = 2;
    let lastEmittedEndCss = 0;
    let aggregateBudgetStopped = false;

    const sliceCanvas = document.createElement("canvas");
    const encodeCanvas = document.createElement("canvas");
    try {
      for (let i = 0; i < slicesPlan.length; i++) {
        if (options.shouldCancel?.()) throw new Error("CANCELLED");
        const s = slicesPlan[i];
        if (s.top >= effectiveHeightCss - 0.01) break;
        const sliceH = Math.round(Math.min(s.height, effectiveHeightCss - s.top) * 1000) / 1000;
        if (sliceH <= 0.5) continue;
        const pxH = Math.max(1, Math.round(sliceH * firstScale));
        sliceCanvas.width = pagePixelWidth;
        sliceCanvas.height = pxH;
        const ctx = sliceCanvas.getContext("2d");
        if (!ctx) throw new Error("TRUSTED_SURFACE_UNAVAILABLE");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, sliceCanvas.width, sliceCanvas.height);

        // #42: viewport-sequence page i only draws its mapped frame frames[sliceFrameMap[i]];
        // document strategy keeps multi-frame stitching across overlapping covered bands.
        const frameIndices: number[] = strategy === "viewport-sequence"
          ? (sliceFrameMap[i] !== null && sliceFrameMap[i] !== undefined ? [sliceFrameMap[i] as number] : [])
          : frames.map((_, idx) => idx);
        for (const fi of frameIndices) {
          const f = frames[fi];
          const img = decoded[fi];
          if (!f || !img) continue;
          const coveredCss = Math.max(0, Math.min(f.__coveredCss, f.viewportHeight));
          const fEnd = f.scrollY + coveredCss;
          if (fEnd <= s.top + 0.001 || f.scrollY >= s.top + sliceH - 0.001) continue;
          const overlapTop = Math.max(s.top, f.scrollY);
          const overlapBottom = Math.min(s.top + sliceH, fEnd);
          if (overlapBottom <= overlapTop + 0.0005) continue;
          // #39: srcYRatio uses ORIGINAL f.viewportHeight, not coveredCss/effHeight.
          const srcYRatio = f.height > 0 ? f.height / Math.max(0.001, f.viewportHeight) : firstScale;
          const srcXRatio = f.width > 0 ? f.width / Math.max(1, f.viewportWidth || cssWidth) : firstScale;
          const sy = Math.max(0, Math.round((overlapTop - f.scrollY) * srcYRatio));
          if (sy >= f.height) continue;
          const sh = Math.max(1, Math.min(Math.round((overlapBottom - overlapTop) * srcYRatio), f.height - sy));
          const dy = Math.max(0, Math.round((overlapTop - s.top) * firstScale));
          const dh = Math.max(1, Math.round((overlapBottom - overlapTop) * firstScale));
          try { ctx.drawImage(img, 0, sy, Math.min(f.width, Math.round(cssWidth * srcXRatio)), sh, 0, dy, sliceCanvas.width, dh); } catch { /* keep background */ }
        }

        let sliceStd = 0;
        try {
          const data = ctx.getImageData(0, 0, sliceCanvas.width, sliceCanvas.height).data;
          let sum = 0, sumSq = 0, n = 0;
          for (let p = 0; p < data.length; p += 64) {
            const luma = 0.2126 * data[p] + 0.7152 * data[p + 1] + 0.0722 * data[p + 2];
            sum += luma; sumSq += luma * luma; n++;
          }
          const mean = n ? sum / n : 0;
          sliceStd = n ? Math.sqrt(Math.max(0, sumSq / n - mean * mean)) : 0;
        } catch { /* unmeasured */ }
        const isBlankUniform = sliceStd < 1.0;

        let pageCappedHere = 0;
        const formFields: LayoutFormField[] = [];
        const usedFormNames = new Set<string>();
        const emittedTextElsOnPage = new Set<HTMLElement>();
        for (let fi = 0; fi < overlayForms.items.length; fi++) {
          if (formOwnerSlice[fi] !== i) continue;
          const item = overlayForms.items[fi];
          const rawX = item.field.rect.x;
          const rawW = item.field.rect.width;
          const ix0 = Math.max(0, rawX);
          const ix1 = Math.min(cssWidth, rawX + rawW);
          // #146: raw vertical interval intersected with [s.top, s.top + sliceH) before localY clamp.
          const vTop = Math.max(s.top, item.docY);
          const vBot = Math.min(s.top + sliceH, item.docY + item.heightCss);
          if (ix1 <= ix0 || vBot <= vTop + 1e-6) { outOfBoundsFormFields++; continue; }
          if (formFields.length >= 200) { pageCappedHere++; continue; }
          let name = item.field.name;
          let suffix = 2;
          while (usedFormNames.has(name)) name = `${item.field.name.slice(0, 110)}__${suffix++}`;
          usedFormNames.add(name);
          const localY = Math.max(0, Math.min(sliceH - 0.5, vTop - s.top));
          const fx = Math.max(0, Math.min(Math.round(ix0 * 1000) / 1000, Math.max(0, Math.round((cssWidth - 0.5) * 1000) / 1000)));
          const fw = Math.min(Math.max(0.5, cssWidth - fx), Math.max(0.5, Math.round((ix1 - ix0) * 1000) / 1000));
          formFields.push({
            ...item.field,
            name,
            rect: {
              x: Math.round(fx * 1000) / 1000,
              y: Math.round(localY * 1000) / 1000,
              width: Math.round(fw * 1000) / 1000,
              height: Math.round(Math.max(0.5, Math.min(vBot - vTop, sliceH - localY)) * 1000) / 1000,
            },
          });
          const itemEl = overlayForms.itemElements[fi];
          if (itemEl) emittedTextElsOnPage.add(itemEl);
        }

        // #141: any text control whose value was masked in screenshots but has no formField on this
        // emitted page gets its original value statically drawn back into this slice's raster before
        // encoding (no disappearing values under caps/bounds/non-owner pages).
        for (const m of maskCandidates) {
          if (emittedTextElsOnPage.has(m.el)) continue;
          const topDoc = m.isFixed && strategy === "viewport-sequence" ? (s.top + m.vpTop) : m.docY;
          const botDoc = topDoc + m.h;
          const visTop = Math.max(s.top, topDoc);
          const visBot = Math.min(s.top + sliceH, botDoc);
          const visL = Math.max(0, m.docX);
          const visR = Math.min(cssWidth, m.docX + m.w);
          if (visBot - visTop < 0.5 || visR - visL < 0.5) continue;
          try {
            ctx.save();
            ctx.beginPath();
            ctx.rect(visL * firstScale, (visTop - s.top) * firstScale, (visR - visL) * firstScale, (visBot - visTop) * firstScale);
            ctx.clip();
            ctx.fillStyle = m.color;
            ctx.font = `${m.fontWeight} ${m.fontSize}px sans-serif`;
            const baseline = (topDoc - s.top + Math.max(2, m.h * 0.72)) * firstScale;
            ctx.fillText(m.value, (m.docX + 2) * firstScale, baseline, Math.max(1, (visR - visL) * firstScale));
            ctx.restore();
            rasterStaticFallbackFields++;
          } catch { /* canvas text fallback best-effort */ }
        }

        // #20: never place a >5 MiB decoded image into contract.resources.
        const encoded = encodeSliceImageWithinBudget(sliceCanvas, encodeCanvas, imageFormat, options.jpegQuality || 0.85);
        const ref = `img://raster-${i}`;

        // P2-8: pages after page 1 get this frame's fixed-layer text, remapped to the page's own
        // top so the repeated fixed bar is selectable/searchable on every page without duplicating
        // page 1 (which already has the scroll-0 base collection).
        const pageOverlayTexts: OverlayText[] = [];
        const sliceFrameIndex = strategy === "viewport-sequence" ? sliceFrameMap[i] : null;
        if (sliceFrameIndex !== null && sliceFrameIndex !== undefined && sliceFrameIndex > 0 && fixedTextsByFrame[sliceFrameIndex]) {
          const frameFixed = fixedTextsByFrame[sliceFrameIndex];
          for (const t of frameFixed.texts) {
            const localTop = Math.max(0, t.__docTop - frameFixed.scrollY);
            pageOverlayTexts.push({
              ...t,
              y: Math.round(localTop),
              __docTop: s.top + localTop,
            });
          }
        }
        const underlayCandidates: StructuredText[] = [];
        for (const t of (pageOverlayTexts.length ? [...overlayTexts, ...pageOverlayTexts] : overlayTexts)) {
          const docY = t.__docTop;
          if (docY < s.top - 0.5 || docY >= s.top + sliceH - 0.5) continue;
          if (t.x >= cssWidth - 0.5) continue;
          const copy: Record<string, unknown> = { ...t };
          delete copy.__docTop;
          const localY = Math.max(0, docY - s.top);
          const localH = Math.min(t.height, sliceH - localY);
          if (localH < 1) continue;
          copy.y = Math.round(localY * 1000) / 1000;
          copy.height = Math.round(localH * 1000) / 1000;
          copy.width = Math.max(1, Math.round(Math.min(t.width, cssWidth - t.x) * 1000) / 1000);
          underlayCandidates.push(copy as unknown as StructuredText);
        }
        // #108: reserve 1 future raster slot for each remaining planned slice so cumulative elements stay <=30,000.
        const underlayBudget = applyRasterUnderlayBudget(
          underlayCandidates,
          Boolean(encoded.resource),
          laidOutElementTotal,
          laidOutTextCharTotal,
          Math.max(0, slicesPlan.length - 1 - i),
        );
        const underlay = underlayBudget.kept;
        const emitRaster = Boolean(encoded.resource) && underlayBudget.emitRaster;

        const pageHeadings: LayoutHeading[] = [];
        for (let hi = 0; hi < headings.length; hi++) {
          if (headingOwnerSlice[hi] !== i) continue;
          const h = headings[hi];
          if (pageHeadings.length >= 200) { pageCappedHere++; continue; }
          pageHeadings.push({ level: h.level, text: h.text, y: Math.round(Math.max(0, Math.min(sliceH, h.docY - s.top)) * 1000) / 1000 });
        }
        if (sliceFrameIndex !== null && sliceFrameIndex !== undefined && sliceFrameIndex > 0 && fixedHeadingsByFrame[sliceFrameIndex]) {
          const frameHeadings = fixedHeadingsByFrame[sliceFrameIndex];
          for (const h of frameHeadings.headings) {
            const localY = h.docY - frameHeadings.scrollY;
            if (localY < -0.5 || localY >= sliceH - 0.5) continue;
            if (pageHeadings.length >= 200) { pageCappedHere++; continue; }
            pageHeadings.push({ level: h.level, text: h.text, y: Math.round(Math.max(0, Math.min(sliceH, localY)) * 1000) / 1000 });
          }
        }

        const candidatePage: ExtractionResult["contract"]["pages"][number] = { blocks: [{
          type: "layout", sourceWidth: cssWidth, sourceHeight: sliceH,
          elements: [
            ...underlay,
            ...(emitRaster && encoded.resource ? [{ type: "image" as const, ref, x: 0, y: 0, width: cssWidth, height: sliceH, role: "raster" as const, fit: "fill" as const, radius: 0 }] : []),
          ],
          links: linkLayout.links[i] || [],
          destinations: linkLayout.destinations[i] || [],
          headings: pageHeadings,
          formFields,
        }] };

        // #64: enforce cumulative base64 and serialized JSON budgets BEFORE admitting any resource/page/slice loss.
        // Only pure ASCII base64 strings are concatenated into resources, so entry JSON byte lengths are exact.
        const pageJsonBytes = jsonEncoder.encode(JSON.stringify(candidatePage)).length;
        const resourceEntryJsonBytes = emitRaster && encoded.resource
          ? jsonEncoder.encode(JSON.stringify(ref)).length + 1 + jsonEncoder.encode(JSON.stringify(encoded.resource)).length
          : 0;
        const nextResourcesJsonBytes = emitRaster && encoded.resource
          ? resourcesJsonBytes + resourceEntryJsonBytes + (acceptedResourceCount > 0 ? 1 : 0)
          : resourcesJsonBytes;
        const nextPagesJsonBytes = pagesJsonBytes + pageJsonBytes + (pages.length > 0 ? 1 : 0);
        const overBase64Budget = emitRaster && encoded.resource !== null &&
          acceptedResourceBase64Chars + encoded.resource.data.length > MAX_RASTER_TOTAL_RESOURCE_BASE64_CHARS;
        const overJsonBudget =
          NON_RESOURCE_JSON_RESERVE_BYTES + nextResourcesJsonBytes + nextPagesJsonBytes > MAX_RASTER_REQUEST_JSON_BYTES;
        if (overBase64Budget || overJsonBudget) {
          aggregateBudgetStopped = true;
          const omittedCount = Math.max(1, slicesPlan.slice(i).filter(item => item.top < effectiveHeightCss - 0.01).length);
          budgetOmittedSlices += omittedCount;
          const omittedCoveragePct = (Math.min(1, lastEmittedEndCss / totalObservedDocHeight) * 100).toFixed(2);
          loss({
            code: "BUDGET_IMAGE_BYTES", count: omittedCount, bbox: null,
            mechanism: "M5", severity: "degraded",
            reason: `Cumulative raster request budget reached (${(acceptedResourceBase64Chars / (1024 * 1024)).toFixed(2)} MiB base64 used); omitted ${omittedCount} further slice raster(s) to keep serialized request under Bridge 50 MiB limit`,
          });
          loss({
            code: "CONTENT_TRUNCATED", count: 1, bbox: null, mechanism: "M5", severity: "warn",
            reason: `Visual-complete capture stopped at ${Math.round(lastEmittedEndCss)}px of observed ${Math.round(totalObservedDocHeight)}px (coverage=${omittedCoveragePct}%, stopReason=budget, cumulative raster resource budget exhausted)`,
          });
          warnings.push(`页面已按包络截断：覆盖 ${omittedCoveragePct}%（CONTENT_TRUNCATED，原因 budget）：累计栅格资源超过请求体安全预算，已停止接收后续 ${omittedCount} 个切片并记 BUDGET_IMAGE_BYTES 账本（attestation=PARTIAL）`);
          break;
        }

        if (isBlankUniform) blankUniformSlices++;
        cappedHeadingsForms += pageCappedHere;
        omittedUnderlayBudget += underlayBudget.omitted;
        laidOutElementTotal += underlay.length + (emitRaster ? 1 : 0);
        laidOutTextCharTotal += underlayBudget.textChars;
        if (emitRaster && encoded.resource) {
          resources[ref] = encoded.resource;
          acceptedResourceBase64Chars += encoded.resource.data.length;
          acceptedResourceCount++;
          resourcesJsonBytes = nextResourcesJsonBytes;
          if (encoded.reencodedForBudget) {
            loss({
              code: "LOSSY_ENCODING", count: 1,
              bbox: { x: 0, y: Math.round(s.top * 1000) / 1000, width: cssWidth, height: sliceH },
              mechanism: "M10", severity: "degraded", sliceIndex: i,
              reason: `Slice ${i} exceeded 5 MiB at original encoding; re-encoded${encoded.quality !== null ? ` at JPEG quality ${encoded.quality}` : " as PNG"} with bitmap pixel scale ${encoded.pixelRatio} (spatial downsampling/lossy compression; sourceWidth/sourceHeight and CSS box unchanged via fit=fill)`,
            });
          }
        } else if (encoded.resource && !underlayBudget.emitRaster) {
          rasterElementBudgetOmitted++;
        } else if (encoded.failureReason === "encode-invalid") {
          // #133: canvas.toDataURL returned invalid/empty data URLs (e.g. "data:,") — never fabricate a
          // 5 MiB cause; omit raster image element and resource and ledger LOSSY_ENCODING (PARTIAL).
          budgetOmittedSlices++;
          loss({
            code: "LOSSY_ENCODING", count: 1,
            bbox: { x: 0, y: Math.round(s.top * 1000) / 1000, width: cssWidth, height: sliceH },
            mechanism: "M10", severity: "degraded", sliceIndex: i,
            reason: `Slice ${i} image encoding returned invalid or empty data URL (encode-invalid, e.g. data:, or non-image/zero-byte base64); raster image element and resource omitted because no decodable bitmap exists`,
          });
          warnings.push(`切片 ${i} 图像编码返回无效或空 data URL（encode-invalid），已省略栅格图元素与资源并记 LOSSY_ENCODING 账本（attestation=PARTIAL）`);
        } else {
          budgetOmittedSlices++;
          loss({
            code: "BUDGET_IMAGE_BYTES", count: 1,
            bbox: { x: 0, y: Math.round(s.top * 1000) / 1000, width: cssWidth, height: sliceH },
            mechanism: "M5", severity: "degraded", sliceIndex: i,
            reason: `Slice ${i} raster bitmap still exceeds 5 MiB (Limits.IMAGE_BYTES) after JPEG quality reduction and bitmap downsampling; raster image element and resource omitted to avoid App 413 IMAGE_LIMIT_EXCEEDED`,
          });
          warnings.push(`切片 ${i} 降质与降采样后仍超过单图 5 MiB 上限，已省略栅格图元素与资源并记 BUDGET_IMAGE_BYTES 账本（attestation 非 PASS）`);
        }

        if (s.forced && strategy !== "viewport-sequence") {
          // #43: FORCED_SPLIT bbox marks the actual cut position (s.top + sliceH), not slice start.
          const cutY = Math.max(0, Math.round(Math.min(s.top + sliceH, Math.max(0, effectiveHeightCss - 1)) * 1000) / 1000);
          loss({
            code: "FORCED_SPLIT", count: 1,
            bbox: { x: 0, y: cutY, width: cssWidth, height: 1 },
            mechanism: "M6", severity: "warn", sliceIndex: i,
            reason: `Forced raster slice cut at document y=${cutY}px (after ${Math.round(sliceH)}px slice) because no blank row existed before page-height limit`,
          });
        }

        pages.push(candidatePage);
        pagesJsonBytes = nextPagesJsonBytes;
        lastEmittedEndCss = Math.max(lastEmittedEndCss, s.top + sliceH);
        options.onProgress?.(i + 1, slicesPlan.length, "pages");
      }
    } finally {
      sliceCanvas.width = 1;
      sliceCanvas.height = 1;
      encodeCanvas.width = 1;
      encodeCanvas.height = 1;
    }

    if (cappedHeadingsForms > 0) {
      loss({ code: "PAGE_BUDGET_REACHED", count: cappedHeadingsForms, bbox: null, mechanism: "M5", severity: "warn", reason: `${cappedHeadingsForms} raster overlay headings/form fields exceeded 200-per-page limit and were omitted` });
    }
    if (omittedUnderlayBudget > 0) {
      loss({
        code: "PAGE_BUDGET_REACHED", count: omittedUnderlayBudget, bbox: null, mechanism: "M5", severity: "warn",
        reason: `${omittedUnderlayBudget} raster underlay text items omitted to enforce layout budgets (4000 elements/page incl. raster image, 30000 total elements, 600000 UTF-16 text chars)`,
      });
      warnings.push(`栅格底层文本超出元素/字符预算，已省略 ${omittedUnderlayBudget} 条并记 PAGE_BUDGET_REACHED（attestation 非 PASS）`);
    }
    if (rasterElementBudgetOmitted > 0) {
      loss({
        code: "PAGE_BUDGET_REACHED", count: rasterElementBudgetOmitted, bbox: null, mechanism: "M5", severity: "warn",
        reason: `${rasterElementBudgetOmitted} raster image(s) omitted because global 30000 layout element budget is fully used by reserved raster slots`,
      });
      warnings.push(`栅格图元素超出全局 30000 布局元素预算，已省略 ${rasterElementBudgetOmitted} 张栅格元素并记 PAGE_BUDGET_REACHED（attestation 非 PASS）`);
    }
    if (outOfBoundsFormFields > 0) {
      loss({
        code: "PAGE_BUDGET_REACHED", count: outOfBoundsFormFields, bbox: null, mechanism: "M5", severity: "warn",
        reason: `${outOfBoundsFormFields} raster form fields outside page horizontal bounds [0, ${cssWidth}) or vertical slice bounds omitted (empty horizontal or vertical intersection)`,
      });
      warnings.push(`超出页面水平或垂直边界的表单字段已省略 ${outOfBoundsFormFields} 项（PAGE_BUDGET_REACHED）`);
    }
    if (rasterStaticFallbackFields > 0) {
      warnings.push(`#141 字段未在某页输出的场景已将 ${rasterStaticFallbackFields} 处原值以静态文字回填该页栅格，避免控件文字凭空消失`);
    }
    // #140: underlay source-side truncations (2,000 char line slice, 20,000 node budget, incomplete layout) ledgered.
    if (underlaySourceStats.charTruncatedLines > 0) {
      loss({
        code: "UNSUPPORTED_TEXT", count: underlaySourceStats.charTruncatedLines,
        bbox: { x: 0, y: 0, width: Math.max(1, cssWidth), height: 1 },
        mechanism: "M8", severity: "warn", category: "F6",
        reason: `${underlaySourceStats.charTruncatedLines} raster underlay text line(s) truncated to 2,000 characters (${underlaySourceStats.charTruncatedChars} UTF-16 code units omitted)`,
      });
      warnings.push(`${underlaySourceStats.charTruncatedLines} 条栅格底层文本超长截断至 2,000 字符（省略 ${underlaySourceStats.charTruncatedChars} 码元，UNSUPPORTED_TEXT）`);
    }
    if (underlaySourceStats.nodeBudgetOmitted > 0) {
      loss({
        code: "PAGE_BUDGET_REACHED", count: underlaySourceStats.nodeBudgetOmitted,
        bbox: null, mechanism: "M5", severity: "warn",
        reason: `${underlaySourceStats.nodeBudgetOmitted} non-empty raster underlay text nodes omitted after reaching the 20,000 text-node collection budget`,
      });
      warnings.push(`栅格底层文本超出 20,000 节点采集预算，已省略 ${underlaySourceStats.nodeBudgetOmitted} 个非空文本节点（PAGE_BUDGET_REACHED）`);
    }
    if (underlaySourceStats.incompleteLayoutCount > 0) {
      loss({
        code: "UNSUPPORTED_TEXT", count: underlaySourceStats.incompleteLayoutCount,
        bbox: { x: 0, y: 0, width: Math.max(1, cssWidth), height: 1 },
        mechanism: "M8", severity: "warn", category: "F6",
        reason: `${underlaySourceStats.incompleteLayoutCount} raster underlay text node(s) had incomplete browser line layout; emitted text layer may be partial`,
      });
      warnings.push(`${underlaySourceStats.incompleteLayoutCount} 个栅格底层文本节点行布局不完整（UNSUPPORTED_TEXT，attestation=PARTIAL）`);
    }
    if (!pages.length) throw new Error("EMPTY_PAGE");
    // #71: budget/page cap can omit later slices after linkLayout planned all pseudoSlices. Remove
    // internal goto links whose target destination is not in retained pages (Android Contract.kt
    // validateLinksAndDestinations otherwise throws Missing structured link destination).
    const retainedDestIds = new Set<string>();
    for (const pg of pages) {
      for (const blk of pg.blocks) {
        if (blk.type !== "layout") continue;
        const dests = (Array.isArray(blk.destinations) ? blk.destinations : []) as Array<{ id: string }>;
        for (const d of dests) retainedDestIds.add(d.id);
      }
    }
    const droppedGotoBoxes: Array<{ x: number; y: number; width: number; height: number }> = [];
    let droppedGotoCount = 0;
    for (const pg of pages) {
      for (const blk of pg.blocks) {
        if (blk.type !== "layout") continue;
        const links = (Array.isArray(blk.links) ? blk.links : []) as StructuredLink[];
        const keptLinks: StructuredLink[] = [];
        for (const link of links) {
          if (link.action && link.action.type === "goto" && !retainedDestIds.has(link.action.destination)) {
            droppedGotoCount++;
            const frag = link.fragments && link.fragments[0];
            droppedGotoBoxes.push(frag && frag.width > 0 && frag.height > 0
              ? { x: frag.x, y: frag.y, width: frag.width, height: frag.height }
              : { x: 0, y: 0, width: Math.max(1, Math.round(cssWidth)), height: 1 });
            continue;
          }
          keptLinks.push(link);
        }
        if (keptLinks.length !== links.length) blk.links = keptLinks;
      }
    }
    for (const box of droppedGotoBoxes.slice(0, 200)) {
      loss({
        code: "LINK_SKIPPED", count: 1, bbox: box, mechanism: "M12", severity: "warn",
        reason: "Internal goto target lies in a slice omitted by budget/page limit; dangling link removed to keep destination closure",
      });
    }
    if (droppedGotoCount > 200) {
      loss({
        code: "LINK_SKIPPED", count: droppedGotoCount - 200, bbox: droppedGotoBoxes[0], mechanism: "M12", severity: "warn",
        reason: `Summary entry: ${droppedGotoCount - 200} additional goto links removed because their destination slices were omitted by budget/page limit`,
      });
    }
    const outputHeightCss = aggregateBudgetStopped
      ? Math.max(1, Math.min(effectiveHeightCss, lastEmittedEndCss))
      : effectiveHeightCss;
    const coverageRatio = totalObservedDocHeight > 0 ? Math.min(1, outputHeightCss / totalObservedDocHeight) : 1;
    const envelope = buildDefaultEnvelope({
      strategy,
      interactionState,
      hCap,
      pCap,
      finalHeightPx: outputHeightCss,
      coverageRatio,
      stopReason: aggregateBudgetStopped ? "budget" : stopReason,
      frozen: true,
      snapshotId: fingerprintText(`${strategy}|${interactionState}|${hCap}|${pCap}|${outputHeightCss}|${cssWidth}|${document.title}`),
    });

    const finalLosses = finalizeLosses(losses);
    const attestation = {
      status: budgetOmittedSlices > 0 || omittedUnderlayBudget > 0 || rasterElementBudgetOmitted > 0 || underlaySourceOmissions > 0 ? ("PARTIAL" as const) : ("NOT_RUN" as const),
      scope: "reference-raster" as const,
      referenceRasterizer: "",
      dpi: 0,
      mad: null,
      deltaGt8Ratio: null,
      textBboxCrossings: 0,
      blankPages: blankUniformSlices,
      blankFallbacksAccepted: 0,
      notes: [
        "Capture-side contract only: pixel MAD and delta>8 require external render-back harness measurement.",
        `Fingerprint: ${computeContentFingerprint({ pages, resources, losses: finalLosses })}`,
      ],
    };

    return {
      contract: {
        contract: "pdf-blitzkrieg/page-content",
        version: 4,
        meta: {
          title: document.title.trim().slice(0, 300) || "Untitled",
          sourceUrl: document.location?.href || "",
          createdAt: new Date().toISOString(),
          layout: "visual-complete",
          captureMode: "visual-complete",
          coverageClass: "U_ref",
          trustedSurface: provider.surfaceKind,
          envelope,
          risk: options.riskRecord || { riskFeatures: [], promptShown: false, selectedMode: "visual-complete", choiceSource: "explicit-menu", limitationsPresented: false, semanticLimitCodes: [] },
        },
        pages,
        resources,
        losses: finalLosses,
        attestation,
      },
      images: [],
      warnings,
    };
  } finally {
    for (let i = fixedRestores.length - 1; i >= 0; i--) {
      try { fixedRestores[i](); } catch { /* ignore */ }
    }
    for (let i = stickyRestores.length - 1; i >= 0; i--) {
      try { stickyRestores[i](); } catch { /* ignore */ }
    }
    detailsExpansion?.restore();
    view.scrollTo(origScrollX, origScrollY);
    if (freezeStyle.parentNode) freezeStyle.parentNode.removeChild(freezeStyle);
    if (uiHideStyle.parentNode) uiHideStyle.parentNode.removeChild(uiHideStyle);
  }
}
