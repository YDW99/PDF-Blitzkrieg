// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import type { ExtractionResult } from "./extractor";
import { collectLayoutFormFields, collectStructuredLinks, layoutStructuredLinks } from "./structured";
import type { StructuredText } from "./structured";
import { textNodeLines, visibleTextParent } from "./visual";
import type { CaptureOptions } from "./visual";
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

function appendShadowOrNodeText(docOwner: Document, rootNode: Node, view: Window, options: RasterCaptureOptions, texts: OverlayText[], counter: { n: number }, depth: number): void {
  if (depth > 6) return;
  const walker = docOwner.createTreeWalker(rootNode, 4);
  let node = walker.nextNode();
  while (node) {
    if (options.shouldCancel?.()) throw new Error("CANCELLED");
    if (++counter.n > 20_000) return;
    const textNode = node as Text;
    const parent = textNode.parentElement;
    if (parent && (textNode.textContent || "").trim() && visibleTextParent(parent, view) &&
      !parent.closest("script,style,noscript,svg,canvas,iframe,object,embed,#pdf-blitzkrieg-generate")) {
      const cs = view.getComputedStyle(parent);
      const fontSize = Number.parseFloat(cs.fontSize);
      if (!(fontSize >= 1 && fontSize <= 512)) {
        node = walker.nextNode();
        continue;
      }
      const lsRaw = cs.letterSpacing === "normal" ? 0 : Number.parseFloat(cs.letterSpacing);
      const ls = Number.isFinite(lsRaw) ? Math.max(-100, Math.min(100, lsRaw)) : 0;
      const laidOut = textNodeLines(docOwner, textNode, options);
      for (const line of laidOut.lines) {
        const r = line.rect;
        const t = line.text.replace(/\s+$/, "");
        if (!t.trim()) continue;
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
        if (sr) appendShadowOrNodeText(docOwner, sr, view, options, texts, counter, depth + 1);
      }
    }
  }
}

function collectOverlayTexts(document: Document, options: RasterCaptureOptions): OverlayText[] {
  const view = document.defaultView!;
  const texts: OverlayText[] = [];
  appendShadowOrNodeText(document, document.body, view, options, texts, { n: 0 }, 0);
  return texts;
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

  const fixedRestores: Array<() => void> = [];
  if (strategy === "document") {
    for (const el of Array.from(document.querySelectorAll("*")).slice(0, 3000)) {
      let cs: CSSStyleDeclaration;
      try { cs = view.getComputedStyle(el); } catch { continue; }
      if (cs.position !== "fixed") continue;
      const htmlEl = el as HTMLElement;
      if (!htmlEl.style) continue;
      const r = htmlEl.getBoundingClientRect();
      const oldPosition = htmlEl.style.position;
      const oldTop = htmlEl.style.top;
      const oldLeft = htmlEl.style.left;
      htmlEl.style.position = "absolute";
      htmlEl.style.top = `${r.top + view.scrollY}px`;
      htmlEl.style.left = `${r.left + view.scrollX}px`;
      fixedRestores.push(() => {
        htmlEl.style.position = oldPosition;
        htmlEl.style.top = oldTop;
        htmlEl.style.left = oldLeft;
      });
    }
  }

  try {
    if (interactionState === "expand-all") {
      const details = Array.from(document.querySelectorAll("details:not([open])")).slice(0, 500) as HTMLDetailsElement[];
      for (const d of details) d.open = true;
      loss({ code: "INTERACTION_LIMIT_DOC", count: Math.max(1, details.length), bbox: null, mechanism: "M2", severity: "info", reason: `expand-all envelope opened ${details.length} closed <details> statically; JS click-driven tabs/accordions are not simulated` });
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

    const frames: RasterFrame[] = [];
    const decoded: HTMLImageElement[] = [];
    const decodeFn = options.decodeFrame || ((dataUrl: string) => decodeImage(view, dataUrl));

    if (strategy === "document") {
      let y = 0;
      while (y < capturedCssHeight - 0.5 && frames.length < 400) {
        if (options.shouldCancel?.()) throw new Error("CANCELLED");
        const targetScroll = Math.max(0, Math.min(y, capturedCssHeight - vpCssH));
        view.scrollTo(0, targetScroll);
        await wait(30);
        const frame = await provider.captureViewport({ scrollX: 0, scrollY: targetScroll, width: cssWidth, height: Math.ceil(vpCssH) });
        if (!frame || !frame.dataUrl || frame.width < 1 || frame.height < 1) throw new Error("TRUSTED_FRAME_INVALID");
        const actualSy = Number.isFinite(frame.scrollY) ? frame.scrollY : targetScroll;
        const vpH = frame.viewportHeight || frame.height / (frame.width / (frame.viewportWidth || cssWidth));
        const effHeight = Math.min(vpH, capturedCssHeight - actualSy);
        if (effHeight <= 0) break;
        frames.push({ ...frame, scrollY: actualSy, viewportHeight: effHeight });
        decoded.push(await decodeFn(frame.dataUrl));
        const nextY = actualSy + effHeight;
        if (nextY <= y + 0.5) break;
        y = nextY;
      }
      view.scrollTo(0, 0);
    } else {
      const vpH = vpCssH;
      for (let y = 0; y < capturedCssHeight - 0.5 && frames.length < pCap; y += vpH) {
        if (options.shouldCancel?.()) throw new Error("CANCELLED");
        view.scrollTo(0, y);
        await wait(30);
        const frame = await provider.captureViewport({ scrollX: 0, scrollY: y, width: cssWidth, height: Math.ceil(vpH) });
        const actualSy = Number.isFinite(frame.scrollY) ? frame.scrollY : y;
        const effHeight = Math.min(vpH, capturedCssHeight - actualSy);
        frames.push({ ...frame, scrollY: actualSy, viewportHeight: effHeight });
        decoded.push(await decodeFn(frame.dataUrl));
      }
      view.scrollTo(0, 0);
    }

    if (!frames.length) throw new Error("TRUSTED_FRAME_EMPTY");
    const firstScale = frames[0].viewportWidth > 0 ? frames[0].width / frames[0].viewportWidth : 1;
    const pagePixelWidth = Math.max(1, Math.round(cssWidth * firstScale));

    const blankCanvas = document.createElement("canvas");
    const stripHeight = Math.max(1, Math.min(32_000, Math.ceil(capturedCssHeight)));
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
          bctx.drawImage(img, 0, 0, f.width, f.height, 0, Math.round(f.scrollY), 32, Math.max(1, Math.round(f.viewportHeight)));
        }
        blankFlags = sampleBlankRows(blankCanvas);
      }
    } catch { /* forced cuts still ledgered */ }
    const isBlankSourceRow = (srcRow: number): boolean => {
      const y = Math.floor(srcRow);
      return y >= 0 && y < blankFlags.length ? blankFlags[y] === 1 : false;
    };

    let slicesPlan: Array<{ top: number; height: number; forced: boolean }>;
    if (strategy === "viewport-sequence") {
      slicesPlan = frames.map(f => ({ top: f.scrollY, height: f.viewportHeight, forced: false }));
    } else {
      const maxPagePt = Math.min(MAX_PAGE_PT, options.maxPageHeightPt && options.maxPageHeightPt > 0 ? options.maxPageHeightPt : MAX_PAGE_PT);
      const scalePtPerCss = contentWidthPt / cssWidth;
      const maxSliceCssByPage = (maxPagePt * 0.999) / Math.max(0.01, scalePtPerCss);
      const sliceCssLimit = Math.max(16, Math.min(idealSliceCssHeight, maxSliceCssByPage));
      slicesPlan = planRasterSlices(capturedCssHeight, sliceCssLimit, isBlankSourceRow).slices;
    }

    // Re-measure after frame capture: infinite feeds can keep appending while we scroll for frames.
    // Claiming stopReason="complete" / coverageRatio=1 on a still-growing document is forbidden (Q3/T1/T6).
    const finalDocHeight = Math.ceil(Math.max(
      document.documentElement.scrollHeight,
      document.body.scrollHeight,
      document.body.getBoundingClientRect().bottom + view.scrollY,
    ));
    const totalObservedDocHeight = Math.max(docHeight, finalDocHeight, 1);
    const pCapTruncated = slicesPlan.length > pCap;
    let truncatedByCap = capturedCssHeight < totalObservedDocHeight - 0.5 || pCapTruncated;
    if (pCapTruncated) {
      slicesPlan = slicesPlan.slice(0, pCap);
    }
    const lastSlice = slicesPlan[slicesPlan.length - 1];
    const lastEnd = lastSlice ? lastSlice.top + lastSlice.height : 0;
    const effectiveHeightCss = Math.max(1, Math.min(capturedCssHeight, lastEnd > 0 ? lastEnd : capturedCssHeight));
    if (effectiveHeightCss < totalObservedDocHeight - 0.5) truncatedByCap = true;
    const stopReason: "complete" | "h-cap" | "p-cap" | "budget" = !truncatedByCap
      ? "complete"
      : (effectiveHeightCss >= hCap - 0.5 ? "h-cap" : (pCapTruncated ? "p-cap" : "budget"));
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
    if (fixedRestores.length) {
      loss({ code: "ENVELOPE_POLICY_APPLIED", count: fixedRestores.length, bbox: null, mechanism: "M7", severity: "info", reason: `document envelope converted ${fixedRestores.length} fixed elements to in-flow absolute positions so fixed chrome is retained once` });
    }

    const overlayTexts = collectOverlayTexts(document, options);
    const overlayForms = collectLayoutFormFields(document, options);
    for (const item of overlayForms.unsupported) {
      loss({ code: "UNSUPPORTED_INTERACTION", count: 1, bbox: item.bbox, mechanism: "M3", severity: "warn", reason: item.reason, category: "F5" });
    }

    const collectedLinks = collectStructuredLinks(document, view, cssWidth, effectiveHeightCss, options);
    const pseudoSlices = slicesPlan.map(s => ({ top: s.top, height: s.height }));
    const linkLayout = layoutStructuredLinks(collectedLinks.links, collectedLinks.destinations, pseudoSlices, cssWidth, options);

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

    const sliceCanvas = document.createElement("canvas");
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

      for (let fi = 0; fi < frames.length; fi++) {
        const f = frames[fi];
        const fEnd = f.scrollY + f.viewportHeight;
        if (fEnd <= s.top + 0.001 || f.scrollY >= s.top + sliceH - 0.001) continue;
        const overlapTop = Math.max(s.top, f.scrollY);
        const overlapBottom = Math.min(s.top + sliceH, fEnd);
        const srcYRatio = f.height > 0 ? f.height / Math.max(0.001, f.viewportHeight) : 1;
        const srcXRatio = f.width > 0 ? f.width / Math.max(1, f.viewportWidth || cssWidth) : firstScale;
        const sy = Math.max(0, Math.round((overlapTop - f.scrollY) * srcYRatio));
        const sh = Math.max(1, Math.min(f.height - sy, Math.round((overlapBottom - overlapTop) * srcYRatio)));
        const dy = Math.round((overlapTop - s.top) * firstScale);
        const dh = Math.max(1, Math.round((overlapBottom - overlapTop) * firstScale));
        try { ctx.drawImage(decoded[fi], 0, sy, Math.min(f.width, Math.round(cssWidth * srcXRatio)), sh, 0, dy, sliceCanvas.width, dh); } catch { /* keep background */ }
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
        if (sliceStd < 1.0) blankUniformSlices++;
      } catch { /* unmeasured */ }

      const dataUrl = imageFormat === "jpeg"
        ? sliceCanvas.toDataURL("image/jpeg", options.jpegQuality || 0.85)
        : sliceCanvas.toDataURL("image/png");
      const comma = dataUrl.indexOf(",");
      const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
      const ref = `img://raster-${i}`;
      resources[ref] = { mime: imageFormat === "jpeg" ? "image/jpeg" : "image/png", data: base64 };

      const underlay: StructuredText[] = [];
      for (const t of overlayTexts) {
        const docY = t.__docTop;
        if (docY < s.top - 0.5 || docY >= s.top + sliceH - 0.5) continue;
        const copy: Record<string, unknown> = { ...t };
        delete copy.__docTop;
        const localY = Math.max(0, docY - s.top);
        const localH = Math.min(t.height, sliceH - localY);
        if (localH < 1) continue;
        copy.y = Math.round(localY * 1000) / 1000;
        copy.height = Math.round(localH * 1000) / 1000;
        underlay.push(copy as unknown as StructuredText);
      }

      const pageHeadings: LayoutHeading[] = [];
      for (const h of headings) {
        if (h.docY < s.top - 0.5 || h.docY >= s.top + sliceH) continue;
        pageHeadings.push({ level: h.level, text: h.text, y: Math.round(Math.max(0, Math.min(sliceH, h.docY - s.top)) * 1000) / 1000 });
      }

      const formFields: LayoutFormField[] = [];
      const usedFormNames = new Set<string>();
      for (const item of overlayForms.items) {
        if (item.docY < s.top - 0.5 || item.docY >= s.top + sliceH) continue;
        let name = item.field.name;
        let suffix = 2;
        while (usedFormNames.has(name)) name = `${item.field.name.slice(0, 110)}__${suffix++}`;
        usedFormNames.add(name);
        const localY = Math.max(0, item.docY - s.top);
        formFields.push({
          ...item.field,
          name,
          rect: {
            x: item.field.rect.x,
            y: Math.round(localY * 1000) / 1000,
            width: Math.min(item.field.rect.width, cssWidth),
            height: Math.round(Math.max(0.5, Math.min(item.heightCss, sliceH - localY)) * 1000) / 1000,
          },
        });
      }

      if (s.forced && strategy !== "viewport-sequence") {
        loss({
          code: "FORCED_SPLIT", count: 1,
          bbox: { x: 0, y: Math.max(0, s.top), width: cssWidth, height: 1 },
          mechanism: "M6", severity: "warn", sliceIndex: i,
          reason: `Forced raster slice cut after ${Math.round(sliceH)}px because no blank row existed before page-height limit`,
        });
      }

      pages.push({ blocks: [{
        type: "layout", sourceWidth: cssWidth, sourceHeight: sliceH,
        elements: [
          ...underlay,
          { type: "image", ref, x: 0, y: 0, width: cssWidth, height: sliceH, role: "raster", fit: "fill", radius: 0 },
        ],
        links: linkLayout.links[i] || [],
        destinations: linkLayout.destinations[i] || [],
        headings: pageHeadings,
        formFields,
      }] });
      options.onProgress?.(i + 1, slicesPlan.length, "pages");
    }
    sliceCanvas.width = 1;
    sliceCanvas.height = 1;

    if (!pages.length) throw new Error("EMPTY_PAGE");
    const coverageRatio = totalObservedDocHeight > 0 ? Math.min(1, effectiveHeightCss / totalObservedDocHeight) : 1;
    const envelope = buildDefaultEnvelope({
      strategy,
      interactionState,
      hCap,
      pCap,
      finalHeightPx: effectiveHeightCss,
      coverageRatio,
      stopReason,
      frozen: true,
      snapshotId: fingerprintText(`${strategy}|${interactionState}|${hCap}|${pCap}|${effectiveHeightCss}|${cssWidth}|${document.title}`),
    });

    const finalLosses = finalizeLosses(losses);
    const attestation = {
      status: "NOT_RUN" as const,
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
    view.scrollTo(0, 0);
    if (freezeStyle.parentNode) freezeStyle.parentNode.removeChild(freezeStyle);
  }
}
