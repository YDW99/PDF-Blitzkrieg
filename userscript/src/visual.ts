// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import { imageResource, imageSource } from "./extractor";
import type { ExtractionResult } from "./extractor";
import { rawRequest } from "./bridge";
import { normalizeFontGlyphs, safeSourceUrl } from "./contract-v4";
import type { LossItem } from "./contract-v4";

const PDF_CONTENT_RATIO = 746 / 499;
const MAX_VISUAL_PAGES = 200;
const MAX_INLINE_RESOURCES = 1500;
const MAX_INLINE_RESOURCE_CHARS = 44 * 1024 * 1024;
const MAX_TOTAL_IMAGE_CHARS = 44 * 1024 * 1024;
const MAX_VISUAL_TEXT_NODES = 30_000;
const MAX_VISUAL_TEXT_RUNS = 30_000;
export const MAX_VISUAL_TEXT_RUNS_PER_SLICE = 2_000;
const MAX_VISUAL_TEXT_CHARS = 600_000;
const MAX_VISUAL_TEXT_RUN_CHARS = 2_000;
const MAX_VISUAL_TEXT_NODE_CHARS = 200_000;
// Leave room inside the bridge's 50 MiB request limit after the 44 MiB JPEG budget.
const MAX_VISUAL_TEXT_JSON_BYTES = 2 * 1024 * 1024;
const MAX_RENDER_CHUNK_HEIGHT = 16_384;
const MAX_LOCAL_RASTER_PIXELS = 6_000_000;
const MAX_USE_DEPTH = 16;
const MAX_USE_EXPANDED_NODES = 60_000;
const XHTML_NS = "http://www.w3.org/1999/xhtml";
const SVG_NS = "http://www.w3.org/2000/svg";
// Valid, independently decoded 1×1 transparent PNG.
export const TRANSPARENT_PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNgYGBgAAAABQABeqhXUAAAAABJRU5ErkJggg==";
const OWN_UI = "#pdf-blitzkrieg-generate,#pdf-blitzkrieg-style,#pdf-blitzkrieg-limitations";
const HIDDEN_SELECTOR = "[hidden],[inert],script,style,noscript,iframe,object,embed";

export interface VisualSlice { top: number; height: number }
export interface VisualPlan { slices: VisualSlice[]; truncated: boolean }
export type VisualProgressPhase = "resources" | "pages";
export interface CaptureOptions {
  shouldCancel?: () => boolean;
  onProgress?: (completed: number, total: number, phase: VisualProgressPhase) => void;
  maxPages?: number;
  /** Actual printed content width in pt; visual image blocks use it as widthHint. */
  contentWidth?: number;
  /** External cancellation signal propagated to image loads and subrequests. */
  signal?: AbortSignal;
  /** Internal standalone-element capture controls; never used for the legacy whole-page mode. */
  transparentBackground?: boolean;
  decorationOnly?: boolean;
  contentRatio?: number;
  /** Internal structured-capture set of elements omitted as overlapping floating fixed overlays. */
  omitElements?: WeakSet<Element>;
  /** Internal local-root override for full-canvas background layers (html/body). */
  rootBox?: { width: number; height: number };
  /** Internal: the structured layer already paints this root's background-color separately. */
  omitRootBackgroundColor?: boolean;
  /** Internal: structured layer applies effectiveOpacity on the image element, so a local root
   * snapshot must not bake the root's own opacity into the bitmap a second time. */
  omitRootOpacity?: boolean;
  /**
   * Internal (v0.3.22): ignore aria-hidden ancestry for text/link visibility. Set only when an
   * aria-hidden marker covers nearly all visible text (a focus-trap/modal/reader-mode state that
   * hides nothing on screen); otherwise aria-hidden labels stay excluded as usual.
   */
  ignoreAriaHidden?: boolean;
  /** Contract v4 optional policy/audit inputs (Workflow attaches risk decision record). */
  riskRecord?: import("./contract-v4").ModeRiskRecord;
  envelopeStrategy?: "document" | "viewport-sequence";
  interactionState?: "visible" | "expand-all";
  /** User toggle to thoroughly expand inner overflow scroll panels in place instead of appending continuation pages. */
  thoroughScrollContainerExpansion?: boolean;
  hCap?: number;
  colorSpace?: "srgb";
  /** Per-item LINK_SKIPPED detail ledger cap (default 2000); overflow is recorded as one summary entry. */
  maxSkippedLinkDetails?: number;
  /** Internal (#123): explicit style/overflow context element for text nodes without parentElement (e.g. direct ShadowRoot text children). */
  contextElement?: Element;
  /** Internal (#114): optional anchor predicate filter (anchors failing the predicate are neither collected nor counted as skipped). */
  linkFilter?: (anchor: HTMLAnchorElement) => boolean;
  /** Internal (OP-1.6): semantic link ledger enabled; rewrites anchor URL resolution and budgets skipped anchors. */
  semanticLinkLedger?: boolean;
  /** Internal (OP-1.5): prefer continuation-clone targets by id when resolving in-document destinations. */
  preferContinuationTargets?: boolean;
}

export interface VisualTextRun {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
  bold: boolean;
}

export interface LineRect { x: number; y: number; left: number; right: number; top: number; bottom: number; width: number; height: number }
export interface TextLine { text: string; rect: LineRect; clipX?: boolean }
interface VisualTextCollection { runs: VisualTextRun[]; truncated: boolean; hasVisibleText: boolean }
export interface VisualTextLayout { slices: VisualTextRun[][]; truncated: boolean }

function normalizedText(value: string): string { return normalizeFontGlyphs(value.replace(/\s+/g, " ").trim()); }
function rounded(value: number): number { return Math.round(value * 1000) / 1000; }
function centerY(rect: { top: number; bottom?: number; height: number }): number {
  return rect.top + ((rect.bottom ?? rect.top + rect.height) - rect.top) / 2;
}
function truncateUtf16(value: string, max: number): string {
  if (value.length <= max) return value;
  const sliced = value.slice(0, max);
  return /[\uD800-\uDBFF]$/.test(sliced) ? sliced.slice(0, -1) : sliced;
}
function checkpoint(options: CaptureOptions): void {
  if (options.shouldCancel?.() || options.signal?.aborted) throw new Error("CANCELLED");
}

function clipPathHidesAll(style: CSSStyleDeclaration, current: Element): boolean {
  const clip = style.clip || "";
  if (clip && clip !== "auto") {
    const match = /rect\(([^)]+)\)/i.exec(clip);
    if (match) {
      const edges = match[1].trim().split(/[\s,]+/);
      if (edges.length === 4) {
        const num = (edge: string) => edge === "auto" ? null : (Number.isFinite(Number.parseFloat(edge)) ? Number.parseFloat(edge) : null);
        const top = num(edges[0]);
        const right = num(edges[1]);
        const bottom = num(edges[2]);
        const left = num(edges[3]);
        // right:auto means unconstrained right edge; a known collapsed pair is enough to hide.
        if ((top !== null && bottom !== null && bottom <= top) ||
          (left !== null && right !== null && right <= left)) return true;
      }
    }
  }
  const cp = (style.clipPath || "").trim();
  if (cp && cp !== "none") {
    const circle = /^circle\(\s*([^)]+)\)/i.exec(cp);
    if (circle) {
      const radius = circle[1].split(/\s+/)[0];
      if (Number.parseFloat(radius) === 0) return true;
    }
    const ellipse = /^ellipse\(\s*([^)]+)\)/i.exec(cp);
    if (ellipse) {
      const radii = ellipse[1].split(/\s+/).slice(0, 2);
      if (radii.some(r => Number.parseFloat(r) === 0)) return true;
    }
    const inset = /^inset\(\s*([^)]+)\)/i.exec(cp);
    if (inset) {
      const tokens = inset[1].trim().split(/[\s,]+/).filter(Boolean).map(token => ({
        value: Number.parseFloat(token), percent: token.endsWith("%"),
      })).filter(t => Number.isFinite(t.value));
      if (tokens.length >= 1 && tokens.length <= 4) {
        const [t, r, b, l] = tokens.length === 1 ? [tokens[0], tokens[0], tokens[0], tokens[0]]
          : tokens.length === 2 ? [tokens[0], tokens[1], tokens[0], tokens[1]]
          : tokens.length === 3 ? [tokens[0], tokens[1], tokens[2], tokens[1]] : tokens;
        const needBox = [t, r, b, l].some(v => !v.percent);
        const box = needBox ? current.getBoundingClientRect() : null;
        const toPx = (v: { value: number; percent: boolean }, base: number) => v.percent ? v.value * base / 100 : v.value;
        const w = box?.width || 0;
        const h = box?.height || 0;
        const verticalHidden = t.percent && b.percent ? t.value + b.value >= 99.9 : (h > 0 && toPx(t, h) + toPx(b, h) >= h - 0.01);
        const horizontalHidden = l.percent && r.percent ? l.value + r.value >= 99.9 : (w > 0 && toPx(l, w) + toPx(r, w) >= w - 0.01);
        if (verticalHidden || horizontalHidden) return true;
      }
    }
  }
  return false;
}

/**
 * Modern browsers keep closed <details> content in the DOM and hide it through the
 * `::details-content` pseudo-element (grid-rows 0fr / content-visibility), so neither the
 * child nor any DOM ancestor reports display:none or visibility:hidden. Walk up to the
 * owning <details> and treat everything outside its <summary> as hidden while it is closed.
 */
function hiddenInsideClosedDetails(element: Element): boolean {
  let current: Element | null = element.parentElement;
  while (current) {
    if (current.tagName === "DETAILS" && !(current as HTMLDetailsElement).open) {
      const summary = Array.from(current.children).find(child => child.tagName === "SUMMARY") || null;
      if (!summary || !summary.contains(element)) return true;
    }
    if (current === element.ownerDocument.body) break;
    current = current.parentElement;
  }
  return false;
}

function visibleParent(element: Element, view: Window, allowAriaHidden: boolean, ignoreAriaHidden = false): boolean {
  // closest() includes the element itself; run these once instead of at every ancestor level.
  if (element.closest(OWN_UI) || element.closest(HIDDEN_SELECTOR) || hiddenInsideClosedDetails(element)) return false;
  const inSvg = element.namespaceURI === SVG_NS || Boolean(element.closest("svg"));
  let current: Element | null = element;
  while (current) {
    const style = view.getComputedStyle(current);
    if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" ||
      style.contentVisibility === "hidden" || Number.parseFloat(style.opacity || "1") === 0) return false;
    // Decorative SVGs use aria-hidden while remaining visually rendered, so keep them;
    // plain HTML spans marked aria-hidden (duplicate/animation-only labels) stay excluded.
    if (!allowAriaHidden && !ignoreAriaHidden && current.getAttribute("aria-hidden") === "true" && !inSvg) return false;
    if (clipPathHidesAll(style, current)) return false;
    if ((style.position === "absolute" || style.position === "fixed") &&
      (style.overflowX === "hidden" || style.overflowX === "clip" || style.overflowY === "hidden" || style.overflowY === "clip")) {
      const box = current.getBoundingClientRect();
      if (box.width <= 2 && box.height <= 2) return false;
    }
    if (current === element.ownerDocument.body) break;
    current = current.parentElement;
  }
  return true;
}

export function visibleTextParent(element: Element, view: Window, options?: { ignoreAriaHidden?: boolean }): boolean {
  return visibleParent(element, view, false, Boolean(options?.ignoreAriaHidden));
}

/**
 * v0.3.34: carousel / ticker slides (Sohu weather + notice bar) mark every slide span
 * aria-hidden="true" because the widget is exposed as a single link. Those slides are still
 * painted when their transformed box intersects the small overflow-hidden viewport, and the
 * visible one is real page content; dropping it left an empty gradient bar in the PDF.
 * Only rescue a small positioned slide clipped by a short overflow-hidden ancestor; ordinary
 * aria-hidden duplicates / screen-reader layers keep their existing exclusion.
 */
export function visibleAriaHiddenTickerText(element: Element, view: Window): boolean {
  if (visibleParent(element, view, false, false)) return false;
  if (!visibleParent(element, view, true, false)) return false;
  let hider: Element | null = null;
  let current: Element | null = element;
  while (current && current !== element.ownerDocument.body) {
    if (current.getAttribute && current.getAttribute("aria-hidden") === "true") { hider = current; break; }
    current = current.parentElement;
  }
  if (!hider) return false;
  const slide = hider.getBoundingClientRect();
  if (!(slide.width > 0 && slide.height > 0 && slide.height <= 96)) return false;
  const slideStyle = view.getComputedStyle(hider);
  const positioned = slideStyle.position === "relative" || slideStyle.position === "absolute" ||
    Boolean(slideStyle.transform && slideStyle.transform !== "none");
  if (!positioned) return false;
  let clip: Element | null = hider.parentElement;
  while (clip && clip !== element.ownerDocument.body) {
    const style = view.getComputedStyle(clip);
    const hidden = /hidden|clip/.test(style.overflowX || "") || /hidden|clip/.test(style.overflowY || "") ||
      /hidden|clip/.test(style.overflow || "");
    if (hidden) {
      const viewport = clip.getBoundingClientRect();
      if (viewport.width > 0 && viewport.height > 0 && viewport.height <= 96) {
        const overlapH = Math.min(slide.bottom, viewport.bottom) - Math.max(slide.top, viewport.top);
        const overlapW = Math.min(slide.right, viewport.right) - Math.max(slide.left, viewport.left);
        if (overlapH >= Math.min(slide.height, viewport.height) * 0.5 &&
          overlapW >= Math.min(slide.width, viewport.width) * 0.25) return true;
      }
    }
    clip = clip.parentElement;
  }
  return false;
}

export interface AriaHiddenTrapInfo {
  /** True when an aria-hidden marker covers nearly all visually rendered page text. */
  active: boolean;
  /** Short label of the dominant aria-hidden container, e.g. `BODY` or `DIV#content_container`. */
  root: string | null;
  hiddenChars: number;
  totalChars: number;
  ratio: number;
}

/**
 * v0.3.22: aria-hidden only hides content from assistive technology — it never hides anything on
 * screen. Focus-trap/modal libraries, browser reader helpers or a stuck page state occasionally
 * leave `aria-hidden="true"` on BODY / the app shell while every pixel still renders. Because
 * visibleTextParent (rightly) drops aria-hidden text and link hotspots, such a state shipped a
 * PDF with all chrome/images intact but zero text (Outlook mobile sample: 29 pages, no text).
 *
 * Detect that document-level state: when >= 85% of structurally visible text characters sit
 * inside an aria-hidden container that is itself on screen and large, report it so capture can
 * ignore aria-hidden for this run (and warn the user). Ordinary aria-hidden labels (decorative
 * duplicates, screen-reader-only text, carousel slides marked inert) stay excluded.
 */
export function detectAriaHiddenContentTrap(document: Document, view?: Window | null): AriaHiddenTrapInfo {
  const win = view || document.defaultView;
  const body = document.body;
  const idle: AriaHiddenTrapInfo = { active: false, root: null, hiddenChars: 0, totalChars: 0, ratio: 0 };
  if (!win || !body || typeof document.createTreeWalker !== "function") return idle;
  let totalChars = 0;
  let hiddenChars = 0;
  let visited = 0;
  const rootChars = new Map<Element, number>();
  const skipTags = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "TEXTAREA", "TITLE"]);
  const structurallyVisible = (element: Element): boolean => {
    if (element.closest(OWN_UI) || element.closest(HIDDEN_SELECTOR)) return false;
    let current: Element | null = element;
    while (current) {
      let style: CSSStyleDeclaration;
      try { style = win.getComputedStyle(current); } catch { return false; }
      if (!style || style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" ||
        style.contentVisibility === "hidden" || Number.parseFloat(style.opacity || "1") === 0) return false;
      if (current === body) break;
      current = current.parentElement;
    }
    return true;
  };
  try {
    const walker = document.createTreeWalker(body, 4 /* NodeFilter.SHOW_TEXT */);
    let node = walker.nextNode();
    while (node) {
      if (++visited > 40000) break;
      const text = (node.nodeValue || "").trim();
      const parent = (node as Text).parentElement;
      if (text && parent && !skipTags.has(parent.tagName.toUpperCase()) &&
        !parent.closest("svg,canvas,script,style,noscript,template,iframe,object,embed") &&
        !parent.closest(OWN_UI) && structurallyVisible(parent)) {
        totalChars += text.length;
        let current: Element | null = parent;
        let hiddenBy: Element | null = null;
        while (current) {
          if (current.getAttribute && current.getAttribute("aria-hidden") === "true") { hiddenBy = current; break; }
          if (current === body) break;
          current = current.parentElement;
        }
        if (hiddenBy) {
          hiddenChars += text.length;
          rootChars.set(hiddenBy, (rootChars.get(hiddenBy) || 0) + text.length);
        }
      }
      node = walker.nextNode();
    }
  } catch { return idle; }
  const ratio = totalChars > 0 ? hiddenChars / totalChars : 0;
  let dominant: Element | null = null;
  let dominantChars = 0;
  for (const [element, chars] of rootChars) {
    if (chars > dominantChars) { dominant = element; dominantChars = chars; }
  }
  let largeEnough = false;
  if (dominant) {
    try {
      const box = dominant.getBoundingClientRect();
      const docWidth = Math.max(document.documentElement?.clientWidth || 0, body.clientWidth || body.getBoundingClientRect().width || 0);
      const docHeight = Math.max(document.documentElement?.scrollHeight || 0, body.scrollHeight || body.getBoundingClientRect().height || 0);
      largeEnough = box.width >= Math.max(160, docWidth * 0.5) && box.height >= Math.max(200, docHeight * 0.3);
    } catch { largeEnough = false; }
  }
  const active = totalChars >= 24 && hiddenChars >= 24 && ratio >= 0.85 && largeEnough;
  let root: string | null = null;
  if (dominant) {
    const id = dominant.id ? `#${dominant.id}` : "";
    const cls = typeof dominant.className === "string" && dominant.className.trim() ? `.${dominant.className.trim().split(/\s+/)[0].slice(0, 32)}` : "";
    root = `${dominant.tagName.toUpperCase()}${id}${cls}`;
  }
  return { active, root, hiddenChars, totalChars, ratio };
}

/**
 * Decoration-only layers (hero scrims, background posters, duplicated artwork) are
 * frequently marked aria-hidden while still painting on screen. They must contribute pixels to a
 * printed page, but never contribute text: text nodes keep using visibleTextParent.
 */
export function visibleDecorationParent(element: Element, view: Window): boolean {
  return visibleParent(element, view, true);
}

/**
 * The printable canvas is the whole page width, so page-level shells never narrow horizontal
 * clip (neither for drawn text/decoration nor for link hotspots). A narrow viewport (e.g. an
 * Android desktop-mode tab whose layout viewport is 535 CSS px while the page lays out at
 * 955 px via min-width + body zoom:0.8) leaves BODY/HTML/#content_container rects ending at
 * the viewport edge; clipping to them truncated every Ctrip link on the right third.
 */
export function isHorizontalClipShell(view: Window, ancestor: Element): boolean {
  const document = view.document;
  return ancestor === document.body || ancestor === document.documentElement ||
    ancestor.getAttribute(EXPAND_ATTR) !== null || isPageScrollContainer(view, ancestor);
}

/**
 * getBoundingClientRect() reports visual pixels, while clientWidth/clientHeight/offsetWidth
 * stay in layout pixels. Pages such as Ctrip apply CSS `zoom` (e.g. body zoom:0.8), so mixing
 * the two coordinate systems would loosen every overflow clip by 1/zoom. Derive the axis scale
 * from the element's own border box instead of assuming 1.
 */
function layoutScale(element: Element): { x: number; y: number } {
  const rect = element.getBoundingClientRect();
  const size = element as HTMLElement;
  const offsetWidth = size.offsetWidth || 0;
  const offsetHeight = size.offsetHeight || 0;
  return {
    x: offsetWidth > 0 && rect.width > 0 ? rect.width / offsetWidth : 1,
    y: offsetHeight > 0 && rect.height > 0 ? rect.height / offsetHeight : 1,
  };
}

function ancestorOverflowClipBox(document: Document, parent: Element): { left: number; right: number; top: number; bottom: number } {
  let left = -Number.MAX_VALUE, top = -Number.MAX_VALUE;
  let right = Number.MAX_VALUE, bottom = Number.MAX_VALUE;
  const view = document.defaultView;
  if (view) {
    let ancestor: Element | null = parent;
    while (ancestor) {
      const style = view.getComputedStyle(ancestor);
      const overflowX = style.overflowX || style.overflow || "";
      const overflowY = style.overflowY || style.overflow || "";
      if ((overflowX && overflowX !== "visible") || (overflowY && overflowY !== "visible")) {
        const bounds = ancestor.getBoundingClientRect();
        if (bounds.width > 0 && bounds.height > 0) {
          // CSS overflow clips to the padding box (border box inset by clientLeft/clientTop).
          const scale = layoutScale(ancestor);
          const padLeft = bounds.left + (ancestor.clientLeft || 0) * scale.x;
          const padTop = bounds.top + (ancestor.clientTop || 0) * scale.y;
          const clientW = ancestor.clientWidth > 0 ? ancestor.clientWidth * scale.x : bounds.width;
          const clientH = ancestor.clientHeight > 0 ? ancestor.clientHeight * scale.y : bounds.height;
          // The printable canvas is the whole page width, so the root box never narrows it
          // horizontally. A page-level scroll shell (native overflow:auto, or one we expanded
          // and pinned) exposes horizontally scrollable layout that must stay visible; inner
          // card carousels are not page shells and keep their horizontal clip.
          const expandsPage = isHorizontalClipShell(view, ancestor);
          if (overflowX && overflowX !== "visible" && !expandsPage) {
            left = Math.max(left, padLeft);
            right = Math.min(right, padLeft + clientW);
          }
          if (overflowY && overflowY !== "visible") {
            top = Math.max(top, padTop);
            bottom = Math.min(bottom, padTop + clientH);
          }
        }
      }
      if (ancestor === document.body) break;
      ancestor = ancestor.parentElement;
    }
  }
  return { left, right, top, bottom };
}

/** Intersection of every clipping ancestor's padding box (no own-rect or viewport intersection). */
export function visibleAncestorClipBox(document: Document, element: Element): ElementClipBox {
  // ancestorOverflowClipBox starts walking at the element it is handed, so skip the subject itself:
  // an element's own overflow must clip its children, not its outer box-shadow.
  return ancestorOverflowClipBox(document, element.parentElement ?? element);
}

export interface ElementClipBox { left: number; top: number; right: number; bottom: number }

/**
 * Visible slice of an element's border box after every clipping ancestor has been applied.
 * Viewport limits are intentionally ignored: full-page capture prints content beyond both the
 * vertical fold and the horizontal scrollport. Returns null when the element is fully clipped.
 */
/** Clip box for an element's own content (includes the element's overflow, unlike visibleAncestorClipBox). */
export function contentClipBox(document: Document, element: Element): ElementClipBox {
  return ancestorOverflowClipBox(document, element);
}

export function visibleElementClipBox(document: Document, element: Element): ElementClipBox | null {
  const view = document.defaultView;
  if (!view) return null;
  const rect = element.getBoundingClientRect();
  const box = ancestorOverflowClipBox(document, element);
  const left = Math.max(rect.left, box.left);
  const right = Math.min(rect.right, box.right);
  const top = Math.max(rect.top, box.top);
  const bottom = Math.min(rect.bottom, box.bottom);
  if (!(right - left > 0.5) || !(bottom - top > 0.5)) return null;
  return { left, top, right, bottom };
}

export function captureViewportWidth(document: Document): number {
  const view = document.defaultView;
  const root = document.documentElement;
  const viewport = Math.max(view?.innerWidth || 0, root?.clientWidth || 0);
  if (viewport >= 16) return Math.ceil(viewport);
  return Math.ceil(Math.max(root?.scrollWidth || 0, document.body?.scrollWidth || 0, 0));
}

/**
 * Full printable width of the page: the viewport widened by every horizontally reachable
 * layout box. Desktop sites often keep a fixed minimum canvas (Ctrip: 864px content inside a
 * vertically scrolling shell, plus CSS zoom:0.8); clipping at innerWidth would silently drop
 * the right half of the booking form, cards and footer on portrait phones. scrollWidth values
 * are layout pixels, so convert them with each element's own visual scale before expanding.
 */
export function capturePageWidth(document: Document): number {
  const view = document.defaultView;
  const root = document.documentElement;
  const body = document.body;
  const viewport = Math.max(view?.innerWidth || 0, root?.clientWidth || 0);
  if (!view || !root || !body || viewport < 16) {
    return Math.ceil(Math.max(root?.scrollWidth || 0, body?.scrollWidth || 0, 0));
  }
  let width = viewport;
  width = Math.max(
    width,
    (root.scrollWidth || 0) * layoutScale(root).x,
    (body.scrollWidth || 0) * layoutScale(body).x,
  );
  // Union native expandable shells with ALREADY-expanded pinned shells: after expansion their
  // overflowY is "visible" so findExpandableScrollContainers alone would miss them and fall back
  // to the viewport width (Ctrip desktop home: dropped from 1193 back down to 1070, cutting columns).
  const shells = new Set<Element>([
    ...findExpandableScrollContainers(document),
    ...Array.from(document.querySelectorAll(`[${EXPAND_ATTR}="pin"]`)),
  ]);
  for (const element of shells) {
    const box = element.getBoundingClientRect();
    const scale = layoutScale(element).x;
    const extent = ((element.clientLeft || 0) + (element.scrollWidth || 0)) * scale;
    width = Math.max(width, box.left + extent, box.left + box.width);
  }
  return Math.ceil(width);
}

const EXPAND_ATTR = "data-pdf-blitzkrieg-expand";
const EXPAND_STYLE_ID = "pdf-blitzkrieg-expand-style";
const EXPAND_WIDTH_VAR = "--pdf-blitzkrieg-expand-width";
const EXPAND_CSS = [
  `[${EXPAND_ATTR}="pin"]{height:auto!important;max-height:none!important;overflow-x:visible!important;overflow-y:visible!important;width:var(${EXPAND_WIDTH_VAR})!important}`,
  `html[${EXPAND_ATTR}="root"],body[${EXPAND_ATTR}="root"]{height:auto!important;max-height:none!important;overflow-x:visible!important;overflow-y:visible!important}`,
  // A BODY that is itself the page's fixed-viewport scroller (position:absolute/fixed + height:100vh + overflow:auto,
  // e.g. CSS Zen Garden 219) must leave the containing-block constraint (top:0;bottom:0 would otherwise keep the
  // height pinned to the viewport) before height:auto can expose the full scrollHeight.
  // Keep position:relative (not static) so absolutely positioned descendants still resolve against the
  // body box (static changed their containing block to the initial containing block and shifted
  // them the wrong side of the canvas), while clearing inset offsets releases the viewport pin.
  `body[${EXPAND_ATTR}="root-scroll"]{height:auto!important;max-height:none!important;overflow-x:visible!important;overflow-y:visible!important;position:relative!important;top:auto!important;right:auto!important;bottom:auto!important;left:auto!important}`,
].join("\n");

export interface ScrollExpansion { count: number; restore: () => void }

function isFixedPositioned(view: Window, element: Element): boolean {
  const root = view.document.documentElement;
  for (let node: Element | null = element; node && node !== root; node = node.parentElement) {
    if (view.getComputedStyle(node).position === "fixed") return true;
  }
  return false;
}

/**
 * Sites that scroll inside an app shell (html/body overflow:hidden plus an inner overflow:auto
 * container) otherwise expose only one viewport of content to full-page capture. Temporarily
 * relax those page-level scrollers so the whole document lays out, restoring afterwards.
 */
/** True when the root document itself handles vertical scrolling normally (not a fixed app shell). */
function documentScrollsNativelyVertically(view: Window): boolean {
  const root = view.document?.documentElement;
  const body = view.document?.body;
  if (!root || !body) return false;
  const vh = Math.max(view.innerHeight || 0, root.clientHeight || 0);
  if (vh < 160) return false;
  const docHeight = Math.max(root.scrollHeight || 0, body.scrollHeight || 0);
  if (docHeight <= vh + 40) return false;
  try {
    const clipped = (style: CSSStyleDeclaration): boolean => /(hidden|clip)/.test(style.overflowY || style.overflow || "");
    return !clipped(view.getComputedStyle(root)) && !clipped(view.getComputedStyle(body));
  } catch { return false; }
}

function isPageScrollContainer(view: Window, element: Element): boolean {
  if (element.matches(OWN_UI) || element.closest(OWN_UI) || element.closest("svg,canvas")) return false;
  // On a document whose root already scrolls vertically natively, an overflow:auto subtree is
  // embedded content (e.g. CSS Zen Garden 110's fixed-height .supporting text panel), not an SPA
  // page shell. Expanding it in place would push it over bottom landmarks; structured capture
  // instead keeps page 1 faithful and appends the hidden overflow as a continuation page.
  if (documentScrollsNativelyVertically(view)) return false;
  const style = view.getComputedStyle(element);
  if (style.display === "none" || style.visibility === "hidden" || Number.parseFloat(style.opacity || "1") === 0) return false;
  const overflowX = style.overflowX || style.overflow || "";
  const overflowY = style.overflowY || style.overflow || "";
  const verticalScrollable = /(auto|scroll|overlay)/.test(overflowY);
  const horizontalScrollable = /(auto|scroll|overlay)/.test(overflowX);
  if (!verticalScrollable && !horizontalScrollable) return false;
  const root = view.document.documentElement;
  const viewportWidth = Math.max(view.innerWidth || 0, root?.clientWidth || 0);
  const viewportHeight = Math.max(view.innerHeight || 0, root?.clientHeight || 0);
  const box = element.getBoundingClientRect();
  if (box.width < 160 || box.height < 160) return false;
  if (viewportWidth >= 160 && box.width < viewportWidth * 0.5) return false;
  const verticalExtent = verticalScrollable &&
    element.clientHeight > 0 && element.scrollHeight > element.clientHeight + 40 &&
    element.scrollHeight >= element.clientHeight * 1.08;
  const horizontalExtent = horizontalScrollable &&
    element.clientWidth > 0 && element.scrollWidth > element.clientWidth + 40 &&
    element.scrollWidth >= element.clientWidth * 1.08;
  if (!verticalExtent && !horizontalExtent) return false;
  // Apple-style carousels: a normal vertically scrolling page embeds wide horizontal galleries
  // (`.scroll-container`, 390x510, scrollWidth 2418+). Expanding them as page shells poisoned
  // capturePageWidth (5189px) and destroyed every downstream slice. Horizontal-only expansion is
  // reserved for fixed/SPA documents whose root does not vertically scroll natively.
  if (horizontalExtent && !verticalExtent && documentScrollsNativelyVertically(view)) return false;
  // v0.3.32: only expand page-level app shells, not small scrollable widgets embedded in a
  // normal page. lichess's lobby feed is a fixed 20em (256px) overflow-y:auto card; on touch
  // devices it was mistaken for a page shell and expanded, making its hidden entries spill
  // over the open-tournaments row and footer. A page shell occupies most of the viewport height.
  if (viewportHeight >= 160 && box.height < viewportHeight * 0.6) return false;
  if (isFixedPositioned(view, element)) return false;
  return true;
}

function findExpandableScrollContainers(document: Document): Element[] {
  const view = document.defaultView;
  const root = document.documentElement;
  if (!view || !document.body || !root) return [];
  const candidates: Element[] = [];
  // BODY itself can be the page's scroll shell (CSS Zen Garden 219: html overflow:hidden +
  // body position:absolute; height:100vh; overflow:auto; body.scrollHeight 4447 vs html 900).
  // The old descendant-only scan never saw it, so capture silently lost everything below the first fold.
  for (const element of [document.body, ...Array.from(document.body.querySelectorAll("*"))]) {
    if (isPageScrollContainer(view, element)) candidates.push(element);
  }
  return candidates;
}

export function expandScrollContainers(document: Document): ScrollExpansion {
  const view = document.defaultView;
  const root = document.documentElement;
  if (!view || !document.body || !root) return { count: 0, restore: () => {} };
  const candidates = findExpandableScrollContainers(document);
  if (!candidates.length) return { count: 0, restore: () => {} };
  // v0.4.0-rc.9: SPA shells nest the scrolling panel inside full-viewport overflow-clipping
  // wrappers (SonarCloud: 623px outer overflow-x:auto with scrollLeft=86 + fixed-height
  // overflow-y:hidden wrapper around the 1280px vertical scroller). Expanding only the inner
  // scroller still clipped all children to the outer viewport box, dropping right columns and
  // leaving giant blank margins. Include large clipping ancestors of page shells and relax
  // them with the same pin CSS (width pinned to horizontal scroll extent, height auto).
  const shellSet = new Set<Element>(candidates);
  const viewportWidth = Math.max(view.innerWidth || 0, root.clientWidth || 0);
  const viewportHeight = Math.max(view.innerHeight || 0, root.clientHeight || 0);
  for (const candidate of candidates) {
    let parent: Element | null = candidate.parentElement;
    while (parent && parent !== document.body && parent !== root) {
      if (!parent.matches(OWN_UI) && !parent.closest(OWN_UI) && !parent.closest("svg,canvas")) {
        const style = view.getComputedStyle(parent);
        const overflowX = style.overflowX || style.overflow || "";
        const overflowY = style.overflowY || style.overflow || "";
        const clips = (overflowX && overflowX !== "visible") || (overflowY && overflowY !== "visible");
        if (clips) {
          const box = parent.getBoundingClientRect();
          const large = box.width >= 160 && box.height >= 160 &&
            (viewportWidth < 160 || box.width >= viewportWidth * 0.5) &&
            (viewportHeight < 160 || box.height >= viewportHeight * 0.5);
          if (large) shellSet.add(parent);
        }
      }
      parent = parent.parentElement;
    }
  }
  const shells = Array.from(shellSet);
  const saved: Array<{ element: Element; previous: string | null; previousWidth: string; previousScrollLeft?: number; previousScrollTop?: number }> = [];
  const savedByElement = new Map<Element, (typeof saved)[number]>();
  const mark = (element: Element, value: string, pinnedWidth?: number): void => {
    const htmlElement = element as HTMLElement;
    if (!savedByElement.has(element)) {
      const entry = {
        element,
        previous: element.getAttribute(EXPAND_ATTR),
        previousWidth: htmlElement.style?.getPropertyValue(EXPAND_WIDTH_VAR) || "",
        previousScrollLeft: typeof htmlElement.scrollLeft === "number" ? htmlElement.scrollLeft : undefined,
        previousScrollTop: typeof htmlElement.scrollTop === "number" ? htmlElement.scrollTop : undefined,
      };
      saved.push(entry);
      savedByElement.set(element, entry);
    }
    if (pinnedWidth !== undefined) htmlElement.style.setProperty(EXPAND_WIDTH_VAR, `${pinnedWidth}px`);
    element.setAttribute(EXPAND_ATTR, value);
  };
  const pinWidthFor = (element: Element): number => {
    const box = element.getBoundingClientRect();
    const style = view.getComputedStyle(element);
    const px = (value: string): number => Number.parseFloat(value) || 0;
    const scale = layoutScale(element).x;
    // Page shells also clip horizontal overflow when only their viewport-bound box.width is pinned
    // (Ctrip's inner app scroller is 993px wide with 1116px of scroll content, hiding the right ~120px).
    // Widen the pinned box to include the shell's horizontal scroll extent while preserving box-sizing math.
    const borderPx = px(style.borderLeftWidth) + px(style.borderRightWidth);
    const padPx = px(style.paddingLeft) + px(style.paddingRight);
    const fullScrollVisualWidth = ((element.clientLeft || 0) + (element.scrollWidth || 0)) * scale;
    const targetVisualWidth = Math.max(box.width, fullScrollVisualWidth);
    if (style.boxSizing === "border-box") return Math.max(1, targetVisualWidth);
    return Math.max(1, targetVisualWidth - (padPx + borderPx) * scale);
  };
  const styleElement = document.createElement("style");
  styleElement.id = EXPAND_STYLE_ID;
  styleElement.textContent = EXPAND_CSS;
  (document.head || root).appendChild(styleElement);
  const bodyIsScrollShell = shellSet.has(document.body);
  for (const element of shells) {
    if (element === document.body) continue;
    mark(element, "pin", Math.round(pinWidthFor(element) * 100) / 100);
  }
  mark(root, "root");
  if (document.body !== root) mark(document.body, bodyIsScrollShell ? "root-scroll" : "root");
  // A horizontally shifted app shell (SonarCloud keeps scrollLeft=86 on its outer overflow-x
  // wrapper) would otherwise leave the first 86px of the widened layout off-canvas.
  for (const element of shells) {
    const htmlElement = element as HTMLElement;
    if (typeof htmlElement.scrollLeft === "number" && htmlElement.scrollLeft !== 0) htmlElement.scrollLeft = 0;
    if (typeof htmlElement.scrollTop === "number" && htmlElement.scrollTop !== 0) htmlElement.scrollTop = 0;
  }
  void root.getBoundingClientRect();
  return {
    count: candidates.length,
    restore: () => {
      for (const item of saved) {
        const htmlElement = item.element as HTMLElement;
        if (item.previous === null) item.element.removeAttribute(EXPAND_ATTR);
        else if (item.previous !== undefined) item.element.setAttribute(EXPAND_ATTR, item.previous);
        if (htmlElement.style) {
          if (item.previousWidth) htmlElement.style.setProperty(EXPAND_WIDTH_VAR, item.previousWidth);
          else htmlElement.style.removeProperty(EXPAND_WIDTH_VAR);
        }
        if (item.previousScrollLeft !== undefined) htmlElement.scrollLeft = item.previousScrollLeft;
        if (item.previousScrollTop !== undefined) htmlElement.scrollTop = item.previousScrollTop;
      }
      styleElement.remove();
    },
  };
}

async function settleExpandedPage(document: Document): Promise<void> {
  const view = document.defaultView;
  const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
  if (view && typeof view.requestAnimationFrame === "function") {
    await new Promise<void>(resolve => view.requestAnimationFrame(() => resolve()));
    await new Promise<void>(resolve => view.requestAnimationFrame(() => resolve()));
  } else {
    await wait(16);
  }
  const deadline = Date.now() + 900;
  let lastHeight = -1;
  let stableTicks = 0;
  while (Date.now() < deadline) {
    const height = document.body?.scrollHeight || 0;
    if (height > 0 && height === lastHeight) stableTicks++;
    else stableTicks = 0;
    lastHeight = height;
    if (stableTicks >= 2) break;
    await wait(60);
  }
}

export interface HorizontalRailExpansion {
  count: number;
  restore: () => void;
}

/**
 * v0.4.0-rc.11 horizontal carousel capture. A card rail keeps only the first 1-2 slides inside
 * the viewport and clips the rest (Apple's 9 galleries are 3k-6.7k px wide inside a 980 px
 * column). On a normal vertically scrolling page the rail is content, not an app shell:
 * temporarily unfold it into a responsive grid so every slide is captured whole. Full-width
 * media slides keep their original size in one column; narrower cards share two columns with
 * their fixed-width captions clamped to the new card width. The DOM is restored afterwards.
 */
export function linearizeHorizontalRailsForCapture(document: Document): HorizontalRailExpansion {
  const view = document.defaultView;
  const body = document.body;
  if (!view || !body || !documentScrollsNativelyVertically(view)) return { count: 0, restore() {} };
  type SavedStyle = { element: HTMLElement; style: string | null; scrollLeft: number; scrollTop: number };
  const saved: SavedStyle[] = [];
  const savedAttributes: Array<{ element: Element; name: string; value: string | null }> = [];
  const remembered = new Set<HTMLElement>();
  const clearAttribute = (element: Element, name: string): void => {
    if (!element.hasAttribute(name)) return;
    savedAttributes.push({ element, name, value: element.getAttribute(name) });
    element.removeAttribute(name);
  };
  const remember = (element: Element): HTMLElement | null => {
    if (!(element instanceof view.HTMLElement)) return null;
    const html = element as HTMLElement;
    if (!remembered.has(html)) {
      remembered.add(html);
      saved.push({
        element: html, style: html.getAttribute("style"),
        scrollLeft: typeof html.scrollLeft === "number" ? html.scrollLeft : 0,
        scrollTop: typeof html.scrollTop === "number" ? html.scrollTop : 0,
      });
    }
    return html;
  };
  const setImportant = (element: Element, properties: Record<string, string>): void => {
    const html = remember(element);
    if (!html || !html.style) return;
    for (const [name, value] of Object.entries(properties)) html.style.setProperty(name, value, "important");
  };
  const computed = (element: Element): CSSStyleDeclaration | null => {
    try { return view.getComputedStyle(element); } catch { return null; }
  };
  const shown = (element: Element): boolean => {
    const style = computed(element);
    return Boolean(style) && style!.display !== "none" && style!.visibility !== "hidden" &&
      Number.parseFloat(style!.opacity || "1") !== 0;
  };
  const isTableStructure = (element: Element): boolean =>
    element.matches("table,thead,tbody,tfoot,tr,th,td,[role='table'],[role='grid'],[role='rowgroup'],[role='row'],[role='columnheader'],[role='cell'],[role='gridcell']");
  const isHorizontalScroller = (element: Element): boolean => {
    const style = computed(element);
    if (!style || style.display === "none" || style.visibility === "hidden" ||
      Number.parseFloat(style.opacity || "1") === 0 || style.position === "fixed") return false;
    if (element.matches(OWN_UI) || element.closest(OWN_UI) ||
      element.closest("svg,canvas,iframe,object,embed,script,style,noscript")) return false;
    // A horizontally overflowing data table is not a card carousel: rewriting its internal
    // grid rows into responsive card columns stacks header cells and breaks alignment.
    if (isTableStructure(element) || element.closest("table,[role='table'],[role='grid']") ||
      element.querySelector("table,[role='table'],[role='grid']")) return false;
    const overflowX = style.overflowX || style.overflow || "";
    if (!/(auto|scroll|overlay)/.test(overflowX)) return false;
    const width = element.clientWidth || 0;
    const height = element.clientHeight || 0;
    if (width < 280 || height < 80) return false;
    const scrollWidth = element.scrollWidth || 0;
    return scrollWidth > width + 40 && scrollWidth >= width * 1.08;
  };
  const findCardTrack = (rail: Element, railWidth: number): Element | null => {
    const candidates = [rail, ...Array.from(rail.querySelectorAll("*")).slice(0, 120)];
    for (const candidate of candidates) {
      if (isTableStructure(candidate)) continue;
      if (candidate.children.length < 2 || candidate.children.length > 80) continue;
      const style = computed(candidate);
      if (!style) continue;
      const display = style.display || "";
      const isGrid = /grid/.test(display);
      const isFlex = /flex/.test(display);
      if (!isGrid && !isFlex) continue;
      if (isFlex && /column/.test(style.flexDirection || "")) continue;
      const kids = Array.from(candidate.children).filter(child => {
        const rect = child.getBoundingClientRect();
        return rect.width >= 80 && rect.height >= 32 && shown(child);
      });
      if (kids.length < 2) continue;
      const rects = kids.map(child => child.getBoundingClientRect());
      const first = rects[0];
      const horizontalPair = rects.slice(1).some(rect => {
        const overlapY = Math.min(first.bottom, rect.bottom) - Math.max(first.top, rect.top);
        const minHeight = Math.min(first.height, rect.height);
        const centerDx = Math.abs((rect.left + rect.width / 2) - (first.left + first.width / 2));
        return overlapY >= minHeight * 0.5 && centerDx >= Math.min(first.width, rect.width) * 0.2;
      });
      if (!horizontalPair) continue;
      const extent = Math.max(...rects.map(rect => rect.right)) - Math.min(...rects.map(rect => rect.left));
      if (extent <= railWidth + 20) continue;
      return candidate;
    }
    return null;
  };
  const rails = Array.from(body.querySelectorAll("*")).filter(isHorizontalScroller);
  const processed: Element[] = [];
  let count = 0;
  const hasRenderableContent = (card: Element): boolean => {
    for (const child of Array.from(card.children)) {
      const rect = child.getBoundingClientRect();
      if (rect.width >= 8 && rect.height >= 8 && shown(child)) return true;
    }
    if (card.childElementCount === 0) return (card.textContent || "").trim().length > 0;
    return false;
  };
  for (const rail of rails) {
    if (processed.some(done => done.contains(rail) || rail.contains(done))) continue;
    const railWidth = rail.clientWidth || 0;
    const track = findCardTrack(rail, railWidth);
    if (!track) continue;
    const trackStyle = computed(track);
    if (!trackStyle) continue;
    const cards = Array.from(track.children).filter(child => {
      const rect = child.getBoundingClientRect();
      return rect.width >= 80 && rect.height >= 32 && shown(child) && hasRenderableContent(child);
    });
    if (cards.length < 2) continue;
    const maxCardWidth = Math.max(...cards.map(card => card.getBoundingClientRect().width));
    const singleColumn = maxCardWidth >= railWidth * 0.72;
    const columns = singleColumn ? "minmax(0, 1fr)" : "repeat(auto-fit, minmax(300px, 1fr))";
    const gapValue = (raw: string | undefined, fallback: number): number => {
      const parsed = Number.parseFloat(raw || "");
      return Number.isFinite(parsed) && parsed >= 0 && parsed <= 120 ? parsed : fallback;
    };
    const rowGap = gapValue(trackStyle.rowGap, 24);
    const columnGap = gapValue(trackStyle.columnGap, 20);
    try {
      let wrapper: Element | null = track.parentElement;
      while (wrapper && wrapper !== rail) {
        setImportant(wrapper, {
          width: "auto", "max-width": "none", height: "auto", "max-height": "none", overflow: "visible",
        });
        wrapper = wrapper.parentElement;
      }
      setImportant(rail, {
        overflow: "visible", "overflow-x": "visible", "overflow-y": "visible", height: "auto", "max-height": "none",
      });
      setImportant(track, {
        display: "grid", "grid-template-columns": columns, "grid-auto-flow": "row", "grid-auto-rows": "auto",
        "row-gap": `${rowGap}px`, "column-gap": `${columnGap}px`,
        width: "auto", "max-width": "none", height: "auto", "max-height": "none",
        "align-items": "start", "justify-items": "stretch",
      });
      const visibleCards = new Set<Element>(cards);
      for (const card of Array.from(track.children)) {
        if (!visibleCards.has(card)) {
          // Carousels often keep off-screen/placeholder slides with zero opacity or a display:none
          // card (Apple media gallery keeps 5 uninitialized 576px rows): leaving them in the grid
          // unfolds into empty pages, so they are removed from flow during capture.
          setImportant(card, { display: "none" });
          continue;
        }
        // Carousel accessibility marks non-active-but-rendered slides inert/aria-hidden (Apple's
        // second highlighted slide has a visible .card yet is skipped by capture as inert). The
        // unfolded slide is real visible content, so lift those two markers while capturing.
        clearAttribute(card, "inert");
        if (card.getAttribute("aria-hidden") === "true") clearAttribute(card, "aria-hidden");
        setImportant(card, {
          width: "auto", "min-width": "0", "max-width": "none", height: "auto", "max-height": "none", "align-self": "start",
        });
        const cardStyle = computed(card);
        if (cardStyle && /grid/.test(cardStyle.display || "")) {
          setImportant(card, { "grid-template-columns": "minmax(0, 1fr)", "grid-auto-flow": "row", "grid-auto-rows": "auto" });
        }
        if (!singleColumn) {
          for (const node of Array.from(card.querySelectorAll("*"))) {
            if (node.namespaceURI === SVG_NS || node.closest("svg")) continue;
            setImportant(node, { "max-width": "100%", "min-width": "0" });
          }
        }
      }
      const railHtml = remember(rail);
      if (railHtml) railHtml.scrollLeft = 0;
      processed.push(rail);
      count++;
    } catch {
      // A DOM that rejects inline style writes keeps its original layout; restore still runs.
    }
  }
  void body.getBoundingClientRect();
  let restored = false;
  return {
    count,
    restore: () => {
      if (restored) return;
      restored = true;
      for (let index = saved.length - 1; index >= 0; index--) {
        const item = saved[index];
        try {
          if (item.style === null) item.element.removeAttribute("style");
          else item.element.setAttribute("style", item.style);
        } catch { /* detached node */ }
        try {
          item.element.scrollLeft = item.scrollLeft;
          item.element.scrollTop = item.scrollTop;
        } catch { /* detached node */ }
      }
      for (let index = savedAttributes.length - 1; index >= 0; index--) {
        const item = savedAttributes[index];
        try {
          if (item.value === null) item.element.removeAttribute(item.name);
          else item.element.setAttribute(item.name, item.value);
        } catch { /* detached node */ }
      }
    },
  };
}

export interface ScrollablePanelExpansion {
  count: number;
  restore: () => void;
}

/**
 * v0.4.0-rc.12 inner scroll panels (CSS Zen Garden 110: #zen-supporting is a 630px
 * overflow:auto box holding 1162px of article + footer links). Screen capture clips the hidden
 * remainder; print output should keep it. Expand such panels to their scroll height, stretch the
 * opaque backdrop shell that sits behind the panel, and push bottom-anchored absolute decorations
 * and footer bars down by the same delta so nothing overlaps. In-flow content below the panel
 * shifts naturally. The DOM is restored after capture.
 */
export function expandScrollablePanelsForCapture(document: Document): ScrollablePanelExpansion {
  const view = document.defaultView;
  const body = document.body;
  const root = document.documentElement;
  if (!view || !body || !root) return { count: 0, restore() {} };
  const computed = (element: Element): CSSStyleDeclaration | null => {
    try { return view.getComputedStyle(element); } catch { return null; }
  };
  const rootStyle = computed(root);
  const bodyStyle = computed(body);
  if (!rootStyle || !bodyStyle) return { count: 0, restore() {} };
  const clipped = (style: CSSStyleDeclaration): boolean => /(hidden|clip)/.test(style.overflowY || style.overflow || "");
  if (clipped(rootStyle) || clipped(bodyStyle)) return { count: 0, restore() {} };
  type Saved = { element: HTMLElement; style: string | null; scrollTop: number; scrollLeft: number };
  const saved: Saved[] = [];
  const remembered = new Set<HTMLElement>();
  const remember = (element: Element): HTMLElement | null => {
    if (!(element instanceof view.HTMLElement)) return null;
    const html = element as HTMLElement;
    if (!remembered.has(html)) {
      remembered.add(html);
      saved.push({
        element: html, style: html.getAttribute("style"),
        scrollTop: typeof html.scrollTop === "number" ? html.scrollTop : 0,
        scrollLeft: typeof html.scrollLeft === "number" ? html.scrollLeft : 0,
      });
    }
    return html;
  };
  const setImportant = (element: Element, properties: Record<string, string>): void => {
    const html = remember(element);
    if (!html || !html.style) return;
    for (const [name, value] of Object.entries(properties)) html.style.setProperty(name, value, "important");
  };
  const isFixed = (element: Element): boolean => {
    let current: Element | null = element;
    while (current && current !== body) {
      const style = computed(current);
      if (style && style.position === "fixed") return true;
      current = current.parentElement;
    }
    return false;
  };
  const candidates = Array.from(body.querySelectorAll("*")).filter(element => {
    const tag = element.tagName.toUpperCase();
    if (["INPUT", "TEXTAREA", "SELECT", "OPTION", "SCRIPT", "STYLE", "NOSCRIPT", "SVG", "CANVAS", "IFRAME", "OBJECT", "EMBED", "VIDEO", "AUDIO"].includes(tag)) return false;
    if (element.matches(OWN_UI) || element.closest(OWN_UI) ||
      element.closest("svg,canvas,iframe,object,embed,script,style,noscript")) return false;
    if (element.getAttribute(EXPAND_ATTR) !== null) return false;
    const style = computed(element);
    if (!style || style.display === "none" || style.visibility === "hidden" ||
      Number.parseFloat(style.opacity || "1") === 0 || style.position === "fixed" || isFixed(element)) return false;
    const overflowY = style.overflowY || style.overflow || "";
    if (!/(auto|scroll|overlay)/.test(overflowY)) return false;
    const width = element.clientWidth || 0;
    const height = element.clientHeight || 0;
    const scrollHeight = element.scrollHeight || 0;
    if (width < 160 || height < 100) return false;
    if (!(scrollHeight > height + 60 && scrollHeight >= height * 1.12 && scrollHeight <= height * 6 + 400)) return false;
    let text = "";
    try { text = ((element as HTMLElement).innerText || element.textContent || "").trim(); } catch { text = (element.textContent || "").trim(); }
    return text.length >= 80;
  });
  const processed: Element[] = [];
  let count = 0;
  for (const panel of candidates) {
    if (processed.some(done => done.contains(panel) || panel.contains(done))) continue;
    const panelStyle = computed(panel);
    if (!panelStyle) continue;
    const panelRect = panel.getBoundingClientRect();
    const viewScrollY = view.scrollY || 0;
    const oldTop = panelRect.top + viewScrollY;
    const oldBottom = panelRect.bottom + viewScrollY;
    const oldHeight = panel.clientHeight || 0;
    const targetHeight = Math.max(oldHeight, panel.scrollHeight || 0);
    const delta = targetHeight - oldHeight;
    if (delta < 20) continue;
    // Collect absolute overlays/decorations BEFORE mutating layout so all rects are comparable.
    const others = Array.from(body.querySelectorAll("*")).filter(other => {
      if (other === panel || other === body || other === root || panel.contains(other) || other.contains(panel)) return false;
      const tag = other.tagName.toUpperCase();
      if (["SCRIPT", "STYLE", "NOSCRIPT", "HTML", "HEAD"].includes(tag)) return false;
      if (other.matches(OWN_UI) || other.closest(OWN_UI)) return false;
      const style = computed(other);
      if (!style || style.display === "none" || style.visibility === "hidden" ||
        Number.parseFloat(style.opacity || "1") === 0 || style.position !== "absolute" || isFixed(other)) return false;
      const rect = other.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) return false;
      const hOverlap = Math.min(rect.right, panelRect.right) - Math.max(rect.left, panelRect.left);
      return hOverlap > 0.5;
    });
    const backdrop: Element[] = [];
    const shifted: Element[] = [];
    for (const other of others) {
      const rect = other.getBoundingClientRect();
      const top = rect.top + viewScrollY;
      const style = computed(other);
      if (!style) continue;
      const containsPanel = rect.left <= panelRect.left + 24 && rect.right >= panelRect.right - 24 &&
        top <= oldTop + 48 && rect.bottom + viewScrollY >= oldBottom - 24;
      let hasText = false;
      try { hasText = ((other as HTMLElement).innerText || "").trim().length > 0; } catch { hasText = (other.textContent || "").trim().length > 0; }
      const background = (style.backgroundImage && style.backgroundImage !== "none") ||
        Boolean(androidColorOrNull(style.backgroundColor));
      if (containsPanel && !hasText && background) {
        backdrop.push(other);
        continue;
      }
      if (top >= oldBottom - 90 && !hasText) {
        shifted.push(other);
        continue;
      }
      // Text-bearing absolute elements anchored below the panel (footer/nav bars) also move.
      if (top >= oldBottom - 90) shifted.push(other);
    }
    try {
      setImportant(panel, {
        height: `${targetHeight}px`, "max-height": "none", overflow: "visible",
        "overflow-x": "visible", "overflow-y": "visible",
      });
      const htmlPanel = remember(panel);
      if (htmlPanel) htmlPanel.scrollTop = 0;
      for (const shell of backdrop) {
        const style = computed(shell);
        const rect = shell.getBoundingClientRect();
        if (!style) continue;
        const properties: Record<string, string> = { height: `${rect.height + delta}px` };
        if ((style.backgroundImage || "").includes("url(")) properties["background-size"] = "100% 100%";
        setImportant(shell, properties);
      }
      for (const item of shifted) {
        if (shifted.some(other => other !== item && other.contains(item))) continue;
        if (backdrop.some(shell => shell.contains(item))) continue;
        const style = computed(item);
        if (!style) continue;
        const topValue = Number.parseFloat(style.top);
        if (Number.isFinite(topValue)) {
          setImportant(item, { top: `${topValue + delta}px` });
          continue;
        }
        const bottomValue = Number.parseFloat(style.bottom);
        if (Number.isFinite(bottomValue)) {
          setImportant(item, { bottom: `${bottomValue - delta}px` });
          continue;
        }
        setImportant(item, { transform: `translateY(${delta}px)` });
      }
      processed.push(panel);
      count++;
    } catch {
      // Best effort: restore still runs if a host rejects inline styles.
    }
  }
  void body.getBoundingClientRect();
  let restored = false;
  return {
    count,
    restore: () => {
      if (restored) return;
      restored = true;
      for (let index = saved.length - 1; index >= 0; index--) {
        const item = saved[index];
        try {
          if (item.style === null) item.element.removeAttribute("style");
          else item.element.setAttribute("style", item.style);
        } catch { /* detached node */ }
        try {
          item.element.scrollTop = item.scrollTop;
          item.element.scrollLeft = item.scrollLeft;
        } catch { /* detached node */ }
      }
    },
  };
}

export interface ScrollPanelContinuation {
  count: number;
  forcedBreaks: number[];
  /** Loss entries for overflow panels that were intentionally skipped (never silently dropped). */
  losses: LossItem[];
  restore: () => void;
}

interface ContinuationInnerPlan {
  /** Child-index path to the first block fully below the fold (null when nothing can be kept). */
  path: number[] | null;
  /** True when a fold-straddling leaf before the retained tail had to be discarded. */
  discardedStraddler: boolean;
}

/**
 * P2-4: find the first block descendant fully below `oldBottom`, descending through wrapper
 * containers that straddle the fold. Returns the child-index path so the clone can be pruned
 * down to only hidden content; visible content above the fold is never copied into the
 * continuation page.
 */
function findHiddenDescendantPath(
  container: Element,
  oldBottom: number,
  scrollY: number,
  computed: (element: Element) => CSSStyleDeclaration | null,
): ContinuationInnerPlan {
  const children = Array.from(container.children);
  let discarded = false;
  for (let index = 0; index < children.length; index++) {
    const child = children[index];
    const style = computed(child);
    if (!style || style.display === "none") continue;
    const rect = child.getBoundingClientRect();
    if (!(rect.width > 0 && rect.height > 0)) continue;
    const top = rect.top + scrollY;
    const bottom = rect.bottom + scrollY;
    if (bottom <= oldBottom - 2) continue;
    if (top >= oldBottom - 2) return { path: [index], discardedStraddler: discarded };
    if (child.children.length > 0) {
      const inner = findHiddenDescendantPath(child, oldBottom, scrollY, computed);
      if (inner.path && inner.path.length) {
        return { path: [index, ...inner.path], discardedStraddler: discarded || inner.discardedStraddler };
      }
      discarded = true;
    } else {
      discarded = true;
    }
  }
  return { path: null, discardedStraddler: discarded };
}

/** Keep only the child-index path and its following siblings at each level of a cloned panel. */
function pruneContinuationClone(root: Element, path: number[]): void {
  let node: Element = root;
  for (let depth = 0; depth < path.length; depth++) {
    const children = Array.from(node.children);
    const keep = path[depth];
    if (keep < 0 || keep >= children.length) return;
    for (let index = 0; index < keep; index++) children[index].remove();
    if (depth < path.length - 1) node = children[keep];
  }
}

/**
 * v0.4.0-rc.13 overflow:auto continuation pages. Screen-faithful capture clips a scroll panel at
 * its visible border box (CSS Zen Garden #110: #zen-supporting shows 630px of 1162px). Expanding
 * that box in place moves bottom-anchored decorations and shrinks the whole page to 4pt; instead
 * keep the original document untouched for page 1 and append only the hidden panel blocks as a
 * continuation region below a forced slice break. The continuation clone keeps the same width,
 * typography and links, sits on a natural-size copy of the panel's paper backdrop, and is removed
 * after capture; original landmarks retain their exact coordinates.
 */
export function appendScrollPanelContinuationsForCapture(document: Document): ScrollPanelContinuation {
  const view = document.defaultView;
  const body = document.body;
  const root = document.documentElement;
  const none: ScrollPanelContinuation = { count: 0, forcedBreaks: [], losses: [], restore() {} };
  if (!view || !body || !root) return none;
  const computed = (element: Element): CSSStyleDeclaration | null => {
    try { return view.getComputedStyle(element); } catch { return null; }
  };
  const rootStyle = computed(root);
  const bodyStyle = computed(body);
  if (!rootStyle || !bodyStyle) return none;
  const clipped = (style: CSSStyleDeclaration): boolean => /(hidden|clip)/.test(style.overflowY || style.overflow || "");
  if (clipped(rootStyle) || clipped(bodyStyle)) return none;
  const isFixed = (element: Element): boolean => {
    let current: Element | null = element;
    while (current && current !== body) {
      const style = computed(current);
      if (style && style.position === "fixed") return true;
      current = current.parentElement;
    }
    return false;
  };
  const scrollX = view.scrollX || 0;
  const scrollY = view.scrollY || 0;
  const skippedLosses: LossItem[] = [];
  const panels: Element[] = [];
  const panelBox = (element: Element): { x: number; y: number; width: number; height: number } => {
    const rect = element.getBoundingClientRect();
    return {
      x: Math.max(0, rect.left + scrollX),
      y: Math.max(0, rect.top + scrollY),
      width: Math.max(1, rect.width),
      height: Math.max(1, rect.height),
    };
  };
  const recordSkipped = (element: Element, code: string, reason: string): void => {
    skippedLosses.push({
      code, count: 1, bbox: panelBox(element), mechanism: "M5", severity: "warn",
      reason: cleanContinuationReason(reason),
    });
  };
  for (const element of Array.from(body.querySelectorAll("*"))) {
    const tag = element.tagName.toUpperCase();
    if (["INPUT", "TEXTAREA", "SELECT", "OPTION", "SCRIPT", "STYLE", "NOSCRIPT", "SVG", "CANVAS", "IFRAME", "OBJECT", "EMBED", "VIDEO", "AUDIO"].includes(tag)) continue;
    if (element.matches(OWN_UI) || element.closest(OWN_UI) ||
      element.closest("svg,canvas,iframe,object,embed,script,style,noscript")) continue;
    if (element.getAttribute(EXPAND_ATTR) !== null) continue;
    const style = computed(element);
    if (!style || style.display === "none" || style.visibility === "hidden" ||
      Number.parseFloat(style.opacity || "1") === 0 || style.position === "fixed" || isFixed(element)) continue;
    const overflowY = style.overflowY || style.overflow || "";
    if (!/(auto|scroll|overlay)/.test(overflowY)) continue;
    const width = element.clientWidth || 0;
    const height = element.clientHeight || 0;
    const scrollHeight = element.scrollHeight || 0;
    if (width < 160 || height < 40) continue;
    if (!(scrollHeight > height + 60 && scrollHeight >= height * 1.12)) continue;
    // P2-5: every visible overflow panel with clipped content is either continued or ledgered.
    if (height < 100) {
      recordSkipped(element, "SCROLL_PANEL_OVERFLOW_DROPPED", `overflow panel ${Math.round(width)}x${Math.round(height)} has ${Math.round(scrollHeight)}px scroll content; panel shorter than 100px continuation floor, hidden ${Math.round(scrollHeight - height)}px not captured`);
      continue;
    }
    if (scrollHeight > height * 6 + 400) {
      recordSkipped(element, "SCROLL_PANEL_OVERFLOW_DROPPED", `overflow panel ${Math.round(width)}x${Math.round(height)} has ${Math.round(scrollHeight)}px scroll content exceeding the 6x+400px continuation cap (${Math.round(height * 6 + 400)}px); hidden ${Math.round(scrollHeight - height)}px not captured`);
      continue;
    }
    if (element.children.length < 1) {
      recordSkipped(element, "SCROLL_PANEL_OVERFLOW_DROPPED", `overflow panel ${Math.round(width)}x${Math.round(height)} has ${Math.round(scrollHeight)}px scroll content but no child blocks to clip into a continuation; hidden ${Math.round(scrollHeight - height)}px not captured`);
      continue;
    }
    let text = "";
    try { text = ((element as HTMLElement).innerText || element.textContent || "").trim(); } catch { text = (element.textContent || "").trim(); }
    if (text.length < 80) {
      recordSkipped(element, "SCROLL_PANEL_OVERFLOW_DROPPED", `overflow panel ${Math.round(width)}x${Math.round(height)} has ${Math.round(scrollHeight)}px scroll content but under 80 text chars; hidden ${Math.round(scrollHeight - height)}px not captured`);
      continue;
    }
    panels.push(element);
  }
  if (!panels.length && !skippedLosses.length) return none;
  // Original document height from visible element boxes (excluding clipped panel descendants), so
  // an absolute-only page or a mobile layout viewport taller than its content keeps a tight break.
  let baseBottom = 0;
  for (const element of Array.from(body.querySelectorAll("*")).slice(0, 80_000)) {
    if (element.matches(OWN_UI) || element.closest(OWN_UI)) continue;
    if (panels.some(panel => panel !== element && panel.contains(element))) continue;
    const style = computed(element);
    if (!style || style.display === "none" || style.visibility === "hidden" ||
      Number.parseFloat(style.opacity || "1") === 0 || style.position === "fixed") continue;
    const rect = element.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) baseBottom = Math.max(baseBottom, rect.bottom + scrollY);
  }
  if (!(baseBottom >= 1)) baseBottom = Math.max(root.scrollHeight || 0, body.scrollHeight || 0, view.innerHeight || 0);
  const baseHeight = Math.ceil(baseBottom);
  if (baseHeight < 16) return none;
  const created: HTMLElement[] = [];
  const processed: Element[] = [];
  const forcedBreaks: number[] = [];
  let count = 0;
  let continuationTop = baseHeight + 42;
  for (const panel of panels) {
    if (processed.some(done => done.contains(panel) || panel.contains(done))) continue;
    const panelStyle = computed(panel);
    if (!panelStyle) continue;
    const panelRect = panel.getBoundingClientRect();
    const panelLeft = panelRect.left + scrollX;
    const panelTop = panelRect.top + scrollY;
    const oldBottom = panelRect.bottom + scrollY;
    // Direct children keep the rc.13 selection rule (first block whose bottom passes the fold).
    // A single wrapper spanning visible + hidden content is descended recursively (P2-4); if no
    // block fully below the fold exists inside it, the panel is skipped with a loss rather than
    // copying visible content onto the continuation page.
    const directChildren = Array.from(panel.children);
    const keepIndex = directChildren.findIndex(child => {
      const rect = child.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && rect.bottom + scrollY > oldBottom - 2;
    });
    let keepPath: number[] | null = null;
    if (keepIndex < 0 || keepIndex >= directChildren.length) {
      recordSkipped(panel, "CONTINUATION_UNSUPPORTED", "overflow panel has no direct block passing the fold; continuation skipped");
      continue;
    }
    const candidate = directChildren[keepIndex];
    const candidateRect = candidate.getBoundingClientRect();
    const candidateTop = candidateRect.top + scrollY;
    if (candidateTop >= oldBottom - 2) {
      keepPath = [keepIndex];
    } else if (candidate.children.length > 0) {
      const innerPlan = findHiddenDescendantPath(candidate, oldBottom, scrollY, computed);
      if (!innerPlan.path || !innerPlan.path.length) {
        recordSkipped(panel, "CONTINUATION_UNSUPPORTED", "overflow panel wrapper has no block fully below the fold (all content straddles the clip line); continuation skipped to avoid duplicating visible text");
        continue;
      }
      keepPath = [keepIndex, ...innerPlan.path];
      if (innerPlan.discardedStraddler) {
        recordSkipped(panel, "SCROLL_PANEL_OVERFLOW_DROPPED", "overflow panel fold-straddling block was discarded before the hidden tail to avoid duplicating visible text; its hidden remainder is not continued");
      }
    } else {
      // Straddling direct leaf: preserve rc.13 semantics, but never when it starts above the panel.
      if (candidateTop < panelTop) {
        recordSkipped(panel, "CONTINUATION_UNSUPPORTED", "overflow panel fold-crossing block starts above the panel box; continuation skipped to avoid misplaced content");
        continue;
      }
      keepPath = [keepIndex];
    }
    // Backdrop shells behind the panel (paper texture / card background) are cloned at natural
    // size on the continuation page instead of stretching the original image.
    const backdrops: Array<{ element: Element; rect: DOMRect; offsetTop: number; offsetLeft: number }> = [];
    for (const other of Array.from(body.querySelectorAll("*")).slice(0, 80_000)) {
      if (other === panel || other === body || other === root || panel.contains(other) || other.contains(panel)) continue;
      if (created.includes(other as HTMLElement)) continue;
      const tag = other.tagName.toUpperCase();
      if (["SCRIPT", "STYLE", "NOSCRIPT", "HTML", "HEAD"].includes(tag)) continue;
      if (other.matches(OWN_UI) || other.closest(OWN_UI)) continue;
      const style = computed(other);
      if (!style || style.display === "none" || style.visibility === "hidden" ||
        Number.parseFloat(style.opacity || "1") === 0 || style.position !== "absolute" || isFixed(other)) continue;
      const rect = other.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) continue;
      const top = rect.top + scrollY;
      const left = rect.left + scrollX;
      if (left > panelLeft + 24 || left + rect.width < panelLeft + panelRect.width - 24 ||
        top > panelTop + 48 || top + rect.height < oldBottom - 24) continue;
      let hasText = false;
      try { hasText = ((other as HTMLElement).innerText || "").trim().length > 0; } catch { hasText = (other.textContent || "").trim().length > 0; }
      if (hasText) continue;
      const background = (style.backgroundImage && style.backgroundImage !== "none") ||
        Boolean(androidColorOrNull(style.backgroundColor));
      if (!background) continue;
      backdrops.push({ element: other, rect, offsetTop: panelTop - top, offsetLeft: left - panelLeft });
    }
    const maxBackdropOffset = backdrops.reduce((max, item) => Math.max(max, item.offsetTop), 0);
    const gapAbove = Math.max(42, maxBackdropOffset + 12);
    continuationTop = Math.max(continuationTop, baseHeight + gapAbove);
    const clone = panel.cloneNode(true) as HTMLElement;
    pruneContinuationClone(clone, keepPath);
    // Keep the id so id-scoped CSS (#zen-supporting footer, etc.) still applies; the clone is
    // removed before capture returns and has no anchor link targeting it.
    clone.setAttribute("data-pdf-blitzkrieg-continuation", "1");
    const computedPanelStyle = panelStyle;
    const copyProperties = ["width", "min-width", "max-width", "padding-top", "padding-right", "padding-bottom", "padding-left",
      "box-sizing", "font-family", "font-size", "line-height", "color", "z-index", "text-align", "letter-spacing"];
    clone.style.setProperty("position", "absolute", "important");
    clone.style.setProperty("left", `${rounded(panelLeft)}px`, "important");
    clone.style.setProperty("top", `${rounded(continuationTop)}px`, "important");
    clone.style.setProperty("height", "auto", "important");
    clone.style.setProperty("max-height", "none", "important");
    clone.style.setProperty("overflow", "visible", "important");
    clone.style.setProperty("overflow-x", "visible", "important");
    clone.style.setProperty("overflow-y", "visible", "important");
    clone.style.setProperty("margin", "0", "important");
    for (const property of copyProperties) {
      const value = computedPanelStyle.getPropertyValue(property);
      if (value && value !== "auto" && value !== "none") clone.style.setProperty(property, value, "important");
    }
    for (const backdrop of backdrops) {
      const shell = backdrop.element.cloneNode(false) as HTMLElement;
      shell.removeAttribute("id");
      shell.setAttribute("data-pdf-blitzkrieg-continuation", "1");
      const style = computed(backdrop.element);
      const top = continuationTop - backdrop.offsetTop;
      const left = panelLeft + backdrop.offsetLeft;
      shell.style.setProperty("position", "absolute", "important");
      shell.style.setProperty("left", `${rounded(left)}px`, "important");
      shell.style.setProperty("top", `${rounded(top)}px`, "important");
      if (style) {
        for (const property of ["width", "height", "background-image", "background-repeat", "background-position", "background-size", "background-color", "z-index", "opacity", "border-radius"]) {
          const value = style.getPropertyValue(property);
          if (value) shell.style.setProperty(property, value);
        }
      }
      body.appendChild(shell);
      created.push(shell);
    }
    body.appendChild(clone);
    created.push(clone);
    const cloneRect = clone.getBoundingClientRect();
    let bottom = cloneRect.bottom + scrollY;
    for (const shell of created) {
      const rect = shell.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) bottom = Math.max(bottom, rect.bottom + scrollY);
    }
    continuationTop = bottom + 28;
    processed.push(panel);
    count++;
  }
  if (!count) {
    for (const element of created) element.remove();
    return { count: 0, forcedBreaks: [], losses: skippedLosses, restore() {} };
  }
  forcedBreaks.push(baseHeight);
  void body.getBoundingClientRect();
  let restored = false;
  return {
    count,
    forcedBreaks,
    losses: skippedLosses,
    restore: () => {
      if (restored) return;
      restored = true;
      for (let index = created.length - 1; index >= 0; index--) {
        try { created[index].remove(); } catch { /* detached node */ }
      }
    },
  };
}

function cleanContinuationReason(value: string): string {
  return String(value || "").replace(/[\u0000-\u001F\u007F]+/g, " ").replace(/\s{2,}/g, " ").trim().slice(0, 500);
}

function androidColorOrNull(value: string | null | undefined): string | null {
  if (!value) return null;
  const color = String(value).trim().toLowerCase();
  if (!color || color === "transparent" || color === "rgba(0, 0, 0, 0)") return null;
  return color;
}

export interface ExpandedDetailsHandle {
  count: number;
  restore: () => void;
}

/**
 * Open closed <details> for expand-all capture. HTML allows same-name <details> groups to be
 * mutually exclusive; without temporarily removing `name` from every group member, opening a
 * selected closed member closes the previously open member and restore cannot reliably return
 * the original DOM state (comment #16). Returns exact selected count and an idempotent restore.
 */
export function expandClosedDetailsForCapture(document: Document, limit = 500): ExpandedDetailsHandle {
  const selected = Array.from(document.querySelectorAll("details:not([open])")).slice(0, Math.max(0, limit)) as HTMLDetailsElement[];
  if (!selected.length) return { count: 0, restore() {} };
  const allDetails = Array.from(document.querySelectorAll("details")) as HTMLDetailsElement[];
  const saved = new Map<HTMLDetailsElement, { open: boolean; name: string | null }>();
  const remember = (d: HTMLDetailsElement): void => { if (!saved.has(d)) saved.set(d, { open: d.open, name: d.getAttribute("name") }); };
  for (const d of selected) {
    remember(d);
    const name = d.getAttribute("name");
    if (name) {
      for (const member of allDetails) {
        if (member.getAttribute("name") !== name) continue;
        remember(member);
        try { member.removeAttribute("name"); } catch { /* ignore */ }
      }
    }
    try { d.open = true; } catch { /* ignore */ }
  }
  let restored = false;
  return {
    count: selected.length,
    restore(): void {
      if (restored) return;
      restored = true;
      for (const [el, state] of saved) {
        try {
          if (state.name === null) el.removeAttribute("name"); else el.setAttribute("name", state.name);
          el.open = state.open;
        } catch { /* ignore */ }
      }
    },
  };
}

export async function withExpandedPage<T>(document: Document, run: (expanded: boolean) => Promise<T>): Promise<T> {
  const expansion = expandScrollContainers(document);
  try {
    if (expansion.count > 0) await settleExpandedPage(document);
    return await run(expansion.count > 0);
  } finally {
    expansion.restore();
  }
}

function unionClippedLineRect(document: Document, parent: Element, rects: Array<{ left: number; right: number; top: number; bottom: number }>): LineRect | null {
  if (!rects.length) return null;
  const box = ancestorOverflowClipBox(document, parent);
  const left = Math.max(Math.min(...rects.map(rect => rect.left)), box.left);
  const top = Math.max(Math.min(...rects.map(rect => rect.top)), box.top);
  const right = Math.min(Math.max(...rects.map(rect => rect.right)), box.right);
  const bottom = Math.min(Math.max(...rects.map(rect => rect.bottom)), box.bottom);
  const width = right - left;
  const height = bottom - top;
  if (width <= 0 || height <= 0) return null;
  return { x: left, y: top, width, height, left, right, top, bottom };
}

interface CharBox { left: number; right: number; top: number; bottom: number; width: number; height: number }

/** Split a text node at browser line boxes using character-centre monotonic binary search. */
export function textNodeLines(document: Document, node: Text, options: CaptureOptions): { lines: TextLine[]; complete: boolean } {
  const contextEl = options.contextElement || node.parentElement;
  if (!contextEl) return { lines: [], complete: false };
  const value = node.textContent || "";
  const range = document.createRange();
  const rectangles = (): DOMRect[] => Array.from(range.getClientRects()).filter(rect => rect.width > 0 && rect.height > 0);
  const lines: TextLine[] = [];
  const rectsFor = (from: number, to: number): DOMRect[] => {
    try {
      range.setStart(node, from);
      range.setEnd(node, to);
    } catch { /* minimal test Range mock */ }
    return Array.from(range.getClientRects()).filter(rect => rect.width > 0 && rect.height > 0);
  };
  const charRects = new Map<number, CharBox>();
  const charBox = (index: number): CharBox | null => {
    if (index < 0 || index >= value.length) return null;
    const cached = charRects.get(index);
    if (cached) return cached;
    let box: CharBox | null = null;
    try {
      range.setStart(node, index);
      range.setEnd(node, index + 1);
      if (typeof range.getBoundingClientRect === "function") {
        const b = range.getBoundingClientRect();
        if (b && b.width > 0 && b.height > 0) {
          box = { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height };
        }
      }
    } catch { /* fall back to client rects */ }
    if (!box) {
      const list = rectsFor(index, index + 1);
      if (list.length) {
        const b = list[0];
        box = { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height };
      }
    }
    if (box) charRects.set(index, box);
    return box;
  };
  const charCenter = (index: number, anchor: number): number => {
    const box = charBox(index);
    return box ? centerY(box) : anchor;
  };
  let cssFontSize = 16;
  let directionRtl = false;
  try {
    const style = document.defaultView?.getComputedStyle(contextEl);
    const parsed = Number.parseFloat(style?.fontSize || "");
    if (Number.isFinite(parsed) && parsed > 0) cssFontSize = parsed;
    directionRtl = style?.direction === "rtl";
  } catch { /* keep estimated defaults */ }

  let lastEmittedNonSpace = -1;
  let overflowHiddenText = false;
  const lastNonSpaceIn = (lo: number, hi: number): number => {
    for (let i = hi - 1; i >= lo; i--) if (!/\s/.test(value[i])) return i;
    return -1;
  };
  const lineIndexSpans: Array<[number, number]> = [];
  const spanWidth = (lo: number, hi: number): number => {
    let width = 0;
    for (let i = lo; i < hi; i++) {
      const b = charBox(i);
      width += b && b.width > 0 && b.width <= Math.max(24, cssFontSize * 2.5) ? b.width : cssFontSize * 0.5;
    }
    return width;
  };
  // CSS line-clamp and ancestor overflow truncate DOM text without emitting a text-node ellipsis.
  // Append a real U+2026 glyph (advance = 1em in bundled OTF) inside the visible box using real
  // per-character widths so neither readers nor copy-paste mistake a cut sentence for full text.
  // `text-overflow: clip` (without line-clamp) cuts the glyph run at the overflow edge and draws
  // no U+2026 marker; only ellipsis/clamp truncation may synthesize one.
  const cssDrawsEllipsis = (): boolean => {
    let current: Element | null = contextEl;
    let lineClamped = false;
    let ellipsis = false;
    while (current) {
      try {
        const style = document.defaultView?.getComputedStyle(current) as (CSSStyleDeclaration & { webkitLineClamp?: string }) | undefined;
        if (style) {
          const clampRaw = style.webkitLineClamp || (typeof style.getPropertyValue === "function" ? style.getPropertyValue("-webkit-line-clamp") : "");
          if (clampRaw && clampRaw !== "none" && clampRaw !== "0") lineClamped = true;
          const overflowX = style.overflowX || style.overflow || "";
          const textOverflow = style.textOverflow || "";
          // Browsers always report `clip` or `ellipsis`; an empty value (minimal DOM mocks) keeps
          // the historical ellipsis behaviour. Explicit leaf-only `clip` draws no U+2026 marker.
          if (/hidden|clip/.test(overflowX) && (textOverflow === "ellipsis" || textOverflow === "")) ellipsis = true;
        }
      } catch { /* detached node: keep defaults */ }
      if (current === document.body) break;
      current = current.parentElement;
    }
    return ellipsis || lineClamped;
  };
  const appendEllipsisIfClamped = (): void => {
    if (!lines.length || !lineIndexSpans.length) return;
    let globalLast = value.length - 1;
    while (globalLast >= 0 && /\s/.test(value[globalLast])) globalLast--;
    if (lastEmittedNonSpace < 0 || lastEmittedNonSpace >= globalLast || !overflowHiddenText) return;
    const last = lines[lines.length - 1];
    if (/…$|\.\.\.$/.test(last.text)) return;
    const clipBox = ancestorOverflowClipBox(document, contextEl);
    const maxW = clipBox.right - last.rect.left;
    if (!Number.isFinite(maxW) || maxW < cssFontSize * 1.4) return;
    const [spanStart, spanEnd] = lineIndexSpans[lineIndexSpans.length - 1];
    if (!cssDrawsEllipsis()) {
      // Hard clip: keep only the characters that fit inside the clip box, never synthesize `…`.
      let clipEnd = Math.max(spanStart, spanEnd);
      let clipBody = normalizedText(value.slice(spanStart, clipEnd));
      let guard = 0;
      while (clipBody && spanWidth(spanStart, clipEnd) > maxW && clipEnd > spanStart && guard++ < 400) {
        clipEnd--;
        while (clipEnd > spanStart && /\s/.test(value[clipEnd - 1])) clipEnd--;
        clipBody = normalizedText(value.slice(spanStart, clipEnd));
      }
      if (!clipBody) return;
      last.text = clipBody;
      last.clipX = true;
      const fitted = Math.min(maxW, Math.max(spanWidth(spanStart, clipEnd), cssFontSize * 0.5));
      const newWidth = Math.min(maxW, Math.max(last.rect.width, fitted));
      last.rect.width = newWidth;
      last.rect.right = last.rect.left + newWidth;
      last.rect.x = last.rect.left;
      return;
    }
    let endIdx = Math.max(spanStart, spanEnd);
    let body = normalizedText(value.slice(spanStart, endIdx));
    let drops = 0;
    // Native draws with an extra +2pt horizontal clip slack, so reserve exactly the 1em glyph
    // advance here without an extra safety buffer that would drop a fitting character.
    while (spanWidth(spanStart, endIdx) + cssFontSize > maxW && body.length > 1 && drops < 4) {
      endIdx--;
      while (endIdx > spanStart && /\s/.test(value[endIdx - 1])) endIdx--;
      body = normalizedText(value.slice(spanStart, endIdx));
      drops++;
    }
    if (!body || spanWidth(spanStart, endIdx) + cssFontSize > maxW) return;
    last.text = `${body}…`;
    last.clipX = true;
    const needed = spanWidth(spanStart, endIdx) + cssFontSize;
    const newWidth = Math.min(maxW, Math.max(last.rect.width, needed));
    last.rect.width = newWidth;
    last.rect.right = last.rect.left + newWidth;
    last.rect.x = last.rect.left;
  };

  const pushLine = (from: number, to: number, rects: DOMRect[], refCenter: number, lineStep: number, fallbackChar?: CharBox | null): void => {
    const baseText = normalizedText(value.slice(from, to));
    if (!baseText) return;
    const tolerance = Math.max(2, lineStep * 0.65);
    const kept = rects.filter(rect => Math.abs(centerY(rect) - refCenter) <= tolerance);
    const usable = kept.length ? kept : (fallbackChar ? [fallbackChar] : rects.slice(0, 1));
    if (!usable.length) return;
    const rect = unionClippedLineRect(document, contextEl, usable);
    if (!rect) { overflowHiddenText = true; return; }

    // Em-boxes whose centre is outside an overflow-clipped container belong to rows hidden by
    // line-clamp/overflow and must not paint partial ghost lines into the PDF.
    const minTop = Math.min(...usable.map(r => r.top));
    const maxBottom = Math.max(...usable.map(r => r.bottom));
    const verticalClipped = rect.top > minTop + 0.5 || rect.bottom < maxBottom - 0.5;
    if (verticalClipped && (refCenter < rect.top - 0.5 || refCenter > rect.bottom + 0.5)) {
      overflowHiddenText = true;
      return;
    }

    const rawLeft = Math.min(...usable.map(r => r.left));
    const rawRight = Math.max(...usable.map(r => r.right));
    const hClipped = !directionRtl && (rect.left > rawLeft + 0.5 || rect.right < rawRight - 0.5);
    let plausibleBoxes = 0;
    if (hClipped) {
      for (let i = from; i < to && plausibleBoxes < 3; i++) {
        if (/\s/.test(value[i])) continue;
        const b = charBox(i);
        if (b && b.width > 0 && b.width <= Math.max(24, cssFontSize * 2.5)) plausibleBoxes++;
      }
    }

    if (hClipped && plausibleBoxes > 0) {
      const maxOverhang = Math.max(1.5, cssFontSize * 0.2);
      const charVisible = (i: number): boolean => {
        if (/\s/.test(value[i])) return true;
        const b = charBox(i);
        if (!b || b.width > Math.max(24, cssFontSize * 2.5)) return true; // non-discriminating mock box
        const cx = (b.left + b.right) / 2;
        return b.left >= rect.left - 1 && b.right <= rect.right + maxOverhang &&
          cx >= rect.left - 0.5 && cx <= rect.right + 0.5;
      };
      let firstKept = -1;
      let lastKept = -1;
      for (let i = from; i < to; i++) {
        if (/\s/.test(value[i])) continue;
        if (!charVisible(i)) {
          if (firstKept === -1) continue; // leading characters outside left overflow bound
          break; // first clipped trailing character: keep only the contiguous visible run
        }
        if (firstKept === -1) firstKept = i;
        lastKept = i;
      }
      if (firstKept < 0 || lastKept < firstKept) { overflowHiddenText = true; return; }
      const textOut = normalizedText(value.slice(firstKept, lastKept + 1));
      if (!textOut) { overflowHiddenText = true; return; }
      lastEmittedNonSpace = Math.max(lastEmittedNonSpace, lastKept);
      const firstOrig = (() => { for (let i = from; i < to; i++) if (!/\s/.test(value[i])) return i; return from; })();
      const lastOrig = lastNonSpaceIn(from, to);
      const droppedSome = firstKept > firstOrig || lastKept < lastOrig;
      if (droppedSome) {
        const firstBox = charBox(firstKept);
        const lastBox = charBox(lastKept);
        const lineLeft = firstBox ? Math.max(rect.left, firstBox.left) : rect.left;
        const lineRight = lastBox ? Math.max(lineLeft + 1, lastBox.right) : rect.right;
        lines.push({
          text: textOut,
          rect: {
            x: lineLeft, y: rect.top, width: lineRight - lineLeft, height: rect.height,
            left: lineLeft, right: lineRight, top: rect.top, bottom: rect.bottom,
          },
          clipX: true,
        });
        lineIndexSpans.push([firstKept, lastKept + 1]);
        overflowHiddenText = true;
        return;
      }
    }

    const lastNs = lastNonSpaceIn(from, to);
    if (lastNs >= 0) lastEmittedNonSpace = Math.max(lastEmittedNonSpace, lastNs);
    // v0.3.23: `baseText` is trimmed/normalised, so the browser line box must be trimmed too.
    // Previously leading/trailing whitespace widths stayed inside the record width, and the native
    // renderer stretched the visible glyphs over them ("Day 2 of the" + FIDE fused together, or
    // " and " rendered as "a n d").
    let outRect = rect;
    const firstNs = (() => { for (let i = from; i < to; i++) if (!/\s/.test(value[i])) return i; return -1; })();
    if (firstNs >= from && lastNs >= firstNs && (firstNs > from || lastNs < to - 1)) {
      const firstBox = charBox(firstNs);
      const lastBox = charBox(lastNs);
      const sameLine = (b: CharBox | null): b is CharBox => Boolean(b) && Math.abs(centerY(b as CharBox) - refCenter) <= tolerance;
      if (sameLine(firstBox) && sameLine(lastBox)) {
        const left = Math.max(rect.left, Math.min(rect.right - 0.5, firstBox.left));
        const right = Math.max(left + 0.5, Math.min(rect.right, lastBox.right));
        outRect = { ...rect, x: left, left, right, width: right - left };
      }
    }
    lines.push({ text: baseText, rect: outRect });
    lineIndexSpans.push([from, to]);
  };

  if (!value.trim()) return { lines, complete: true };
  range.selectNodeContents(node);
  const initial = rectangles();
  if (!initial.length) return { lines, complete: true };
  if (initial.length === 1) {
    pushLine(0, value.length, initial, centerY(initial[0]), Math.max(2, (initial[0].bottom - initial[0].top) * 0.5));
    appendEllipsisIfClamped();
    return { lines, complete: true };
  }

  // Cluster the native range client rects into visual line bands once, then walk non-space
  // glyphs with a forward-only cursor. The former per-line binary search over single-character
  // centres relied on that centre being monotonic; a space (or an unmeasurable glyph) returning
  // an empty/zero rect made charCenter() fall back to the anchor, so the search merged a line
  // break into the previous band and pushLine() then paired text.slice(from,to) (several lines)
  // with rects filtered to one centre (a single baseline). The text and the same-slice rects
  // now always come from one band, so a wrapped line cannot leap over its neighbours.
  const sortedHeights = initial.map(r => r.height).sort((x, y) => x - y);
  const medianHeight = sortedHeights[Math.floor(sortedHeights.length / 2)] || 1;
  const normalRects = initial.filter(r => r.height <= medianHeight * 1.6);
  const wholeRects = (normalRects.length ? normalRects : initial).slice().sort((x, y) => centerY(x) - centerY(y));
  const bands: Array<{ top: number; bottom: number; cy: number }> = [];
  for (const r of wholeRects) {
    const cy = centerY(r);
    const last = bands[bands.length - 1];
    if (last && Math.abs(cy - last.cy) <= Math.max(2, Math.min(last.bottom - last.top, r.height) * 0.55) &&
      r.top < last.bottom - 0.01 && r.bottom > last.top + 0.01) {
      last.top = Math.min(last.top, r.top);
      last.bottom = Math.max(last.bottom, r.bottom);
      last.cy = (last.top + last.bottom) / 2;
    } else {
      bands.push({ top: r.top, bottom: r.bottom, cy });
    }
  }
  bands.sort((x, y) => x.cy - y.cy);

  if (bands.length <= 1) {
    const band = bands[0] || { top: initial[0].top, bottom: initial[0].bottom, cy: centerY(initial[0]) };
    const whole = rectsFor(0, value.length).filter(r => r.height <= medianHeight * 1.6);
    pushLine(0, value.length, whole.length ? whole : initial, band.cy, Math.max(2, band.bottom - band.top), charBox(0));
    appendEllipsisIfClamped();
    return { lines, complete: true };
  }

  const bandBoundary = (k: number): number => (bands[k].cy + bands[k + 1].cy) / 2;
  const firstNonSpaceInBand: number[] = new Array(bands.length).fill(-1);
  let curBand = 0;
  let lastBoxedNonSpace = -1;
  for (let i = 0; i < value.length; i++) {
    if (i % 256 === 0) checkpoint(options);
    if (/\s/.test(value[i])) continue; // spaces never move the band cursor
    const b = charBox(i);
    if (!b) {
      if (firstNonSpaceInBand[curBand] < 0) firstNonSpaceInBand[curBand] = i;
      continue;
    }
    // A tall ::first-letter drop-cap box is taller than a normal line; keep it on the current
    // band instead of letting its shifted centre pull following glyphs onto another band.
    const oversized = b.height > medianHeight * 1.6;
    if (!oversized) {
      const effCy = centerY(b);
      while (curBand + 1 < bands.length && effCy > bandBoundary(curBand)) curBand++;
      lastBoxedNonSpace = i;
    }
    if (firstNonSpaceInBand[curBand] < 0) firstNonSpaceInBand[curBand] = i;
  }
  if (lastBoxedNonSpace >= 0) {
    for (let i = lastBoxedNonSpace + 1; i < value.length; i++) {
      if (!/\s/.test(value[i])) { overflowHiddenText = true; break; }
    }
  }
  for (let k = 0; k < bands.length; k++) {
    checkpoint(options);
    let from = -1;
    let to = value.length;
    for (let j = k; j < bands.length; j++) if (firstNonSpaceInBand[j] >= 0) { from = firstNonSpaceInBand[j]; break; }
    if (from < 0) continue;
    for (let j = k + 1; j < bands.length; j++) if (firstNonSpaceInBand[j] >= 0) { to = firstNonSpaceInBand[j]; break; }
    if (to <= from) continue;
    const band = bands[k];
    const candidates = rectsFor(from, to).filter(r => r.height <= medianHeight * 1.6);
    pushLine(from, to, candidates.length ? candidates : rectsFor(from, to), band.cy, Math.max(2, band.bottom - band.top), charBox(from));
  }
  appendEllipsisIfClamped();
  return { lines, complete: true };
}

function hasFixedOffset(element: Element, view: Window): boolean {
  let current: Element | null = element;
  while (current) {
    const position = view.getComputedStyle(current).position;
    if (position === "fixed" || position === "sticky") return true;
    if (current === element.ownerDocument.body) break;
    current = current.parentElement;
  }
  return false;
}

function collectVisualText(document: Document, options: CaptureOptions): VisualTextCollection {
  const view = document.defaultView;
  if (!view || !document.body) return { runs: [], truncated: false, hasVisibleText: false };
  const runs: VisualTextRun[] = [];
  const walker = document.createTreeWalker(document.body, 4 /* NodeFilter.SHOW_TEXT */);
  const fixedCache = new WeakMap<Element, boolean>();
  let truncated = false;
  let nodes = 0;
  let characters = 0;
  let current = walker.nextNode() as Text | null;
  while (current) {
    checkpoint(options);
    if (++nodes > MAX_VISUAL_TEXT_NODES) { truncated = true; break; }
    const parent = current.parentElement;
    const raw = current.textContent || "";
    if (!parent || !raw.trim() || !visibleTextParent(parent, view)) { current = walker.nextNode() as Text | null; continue; }
    const style = view.getComputedStyle(parent);
    if (style.writingMode !== "horizontal-tb") {
      if (normalizedText(raw)) truncated = true;
      current = walker.nextNode() as Text | null;
      continue;
    }
    if (raw.length > MAX_VISUAL_TEXT_NODE_CHARS) { truncated = true; current = walker.nextNode() as Text | null; continue; }
    const fontSize = Number.parseFloat(style.fontSize);
    if (!Number.isFinite(fontSize) || fontSize < 1) { current = walker.nextNode() as Text | null; continue; }
    const weight = Number.parseInt(style.fontWeight, 10);
    const bold = /bold/i.test(style.fontWeight) || (Number.isFinite(weight) && weight >= 600);
    let fixedOffset = fixedCache.get(parent);
    if (fixedOffset === undefined) { fixedOffset = hasFixedOffset(parent, view); fixedCache.set(parent, fixedOffset); }
    const offsetX = fixedOffset ? 0 : view.scrollX;
    const offsetY = fixedOffset ? 0 : view.scrollY;
    const laidOut = textNodeLines(document, current, options);
    if (!laidOut.complete) truncated = true;
    for (const line of laidOut.lines) {
      if (runs.length >= MAX_VISUAL_TEXT_RUNS || characters >= MAX_VISUAL_TEXT_CHARS) { truncated = true; break; }
      const text = truncateUtf16(line.text, MAX_VISUAL_TEXT_RUN_CHARS);
      if (text.length !== line.text.length) truncated = true;
      if (!text.trim()) continue;
      if (characters + text.length > MAX_VISUAL_TEXT_CHARS) { truncated = true; break; }
      if (!Number.isFinite(fontSize) || fontSize < 1 || fontSize > 512) { truncated = true; continue; }
      runs.push({
        text,
        x: line.rect.left + offsetX,
        y: line.rect.top + offsetY,
        width: line.rect.width,
        height: line.rect.height,
        fontSize,
        bold,
      });
      characters += text.length;
    }
    if (truncated && (runs.length >= MAX_VISUAL_TEXT_RUNS || characters >= MAX_VISUAL_TEXT_CHARS)) break;
    current = walker.nextNode() as Text | null;
  }
  const hasVisibleText = typeof document.body.innerText === "string"
    ? Boolean(document.body.innerText.trim())
    : runs.length > 0;
  return { runs, truncated, hasVisibleText };
}

/** Assign each document-space line to exactly one slice and clip its selection box to that slice. */
export function layoutVisualTextRuns(runs: VisualTextRun[], slices: VisualSlice[], sourceWidth: number): VisualTextLayout {
  const output = slices.map(() => [] as VisualTextRun[]);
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
    if (!slice || center < slice.top || center >= slice.top + slice.height) { truncated = true; continue; }
    const left = Math.max(0, run.x);
    const right = Math.min(sourceWidth, run.x + run.width);
    const top = Math.max(0, run.y - slice.top);
    const bottom = Math.min(slice.height, run.y + run.height - slice.top);
    if (right - left <= 0 || bottom - top <= 0) { truncated = true; continue; }
    if (totalRuns >= MAX_VISUAL_TEXT_RUNS || totalCharacters >= MAX_VISUAL_TEXT_CHARS) { truncated = true; break; }
    if (output[index].length >= MAX_VISUAL_TEXT_RUNS_PER_SLICE) { truncated = true; continue; }
    const text = truncateUtf16(run.text, MAX_VISUAL_TEXT_RUN_CHARS);
    if (text.length !== run.text.length) truncated = true;
    if (totalCharacters + text.length > MAX_VISUAL_TEXT_CHARS) { truncated = true; break; }
    if (!text.trim()) continue;
    const placed: VisualTextRun = {
      text,
      x: rounded(left),
      y: rounded(top),
      width: rounded(right - left),
      height: rounded(bottom - top),
      fontSize: run.fontSize,
      bold: run.bold,
    };
    const bytes = encoder.encode(JSON.stringify(placed)).length + 1;
    if (totalJsonBytes + bytes > MAX_VISUAL_TEXT_JSON_BYTES) { truncated = true; break; }
    output[index].push(placed);
    totalRuns++;
    totalCharacters += text.length;
    totalJsonBytes += bytes;
  }
  return { slices: output, truncated };
}

/** Plan continuous A4-content-shaped slices, preferring real element boundaries and never exceeding hCap. */
export function planVisualSlices(width: number, height: number, boundaries: number[], maxPages = MAX_VISUAL_PAGES, ratio = PDF_CONTENT_RATIO, hCap?: number): VisualPlan {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 16 || height < 1) throw new Error("EMPTY_PAGE");
  if (!Number.isFinite(ratio) || ratio <= 0) throw new Error("EMPTY_PAGE");
  const numericLimit = Number.isFinite(maxPages) ? Math.floor(maxPages) : MAX_VISUAL_PAGES;
  const limit = Math.max(1, Math.min(MAX_VISUAL_PAGES, numericLimit));
  const effectiveHeight = Number.isFinite(hCap) && (hCap as number) >= 64 ? Math.min(height, Math.floor(hCap as number)) : height;
  const idealHeight = width * ratio;
  const sorted = Array.from(new Set(boundaries.filter((value) => Number.isFinite(value) && value > 0 && value < effectiveHeight)
    .map((value) => Math.round(value)))).sort((a, b) => a - b);
  const slices: VisualSlice[] = [];
  let top = 0;
  let cursor = 0;
  while (top < effectiveHeight - 1 && slices.length < limit) {
    const remaining = effectiveHeight - top;
    let end = effectiveHeight;
    if (remaining > idealHeight * 1.08) {
      const ideal = top + idealHeight;
      const minimum = top + idealHeight * 0.55;
      while (cursor < sorted.length && sorted[cursor] <= top + 1) cursor++;
      let best: number | null = null;
      let bestDistance = Number.POSITIVE_INFINITY;
      for (let index = cursor; index < sorted.length && sorted[index] <= ideal; index++) {
        const candidate = sorted[index];
        if (candidate < minimum || effectiveHeight - candidate < 8) continue;
        const distance = ideal - candidate;
        if (distance < bestDistance) { best = candidate; bestDistance = distance; }
      }
      end = best ?? ideal;
      if (effectiveHeight - end < 8) end = effectiveHeight;
    }
    if (end > top) slices.push({ top, height: end - top });
    top = end;
  }
  return { slices, truncated: effectiveHeight < height || top < effectiveHeight - 1 };
}

export function boundariesOf(document: Document, width: number, ratio = PDF_CONTENT_RATIO, options?: CaptureOptions): number[] {
  const view = document.defaultView;
  if (!view || !document.body) return [];
  const scrollY = view.scrollY || 0;
  const result: number[] = [];
  const maximumElementHeight = width * ratio * 1.1;
  const elements = Array.from(document.body.querySelectorAll("*"));
  for (let i = 0; i < elements.length; i++) {
    if (options && i % 100 === 0) checkpoint(options);
    const element = elements[i];
    if (element.matches(OWN_UI) || element.closest(OWN_UI)) continue;
    // Image and text bottoms are not safe card boundaries: they split the card's
    // title from its thumbnail. Block cards, list items and containers are preferred.
    if (/^(IMG|PICTURE|VIDEO|CANVAS|SVG|H[1-6]|P|SPAN|SMALL|TIME|STRONG|EM|B|I)$/.test(element.tagName)) continue;
    const rect = element.getBoundingClientRect();
    if (rect.width < width * 0.25 || rect.height < 6 || rect.height > maximumElementHeight) continue;
    const style = view.getComputedStyle(element);
    if (style.display === "none" || style.display === "inline" || style.visibility !== "visible" || style.position === "fixed") continue;
    result.push(rect.bottom + scrollY);
  }
  return result;
}

// Critical rendering properties only: serializing all ~350 longhands per node produced 8–20KB
// inline style strings per element and ran url() regexes on values that cannot contain URLs.
export const STYLE_PROPERTIES = [
  "display", "position", "top", "right", "bottom", "left", "float", "clear",
  "width", "height", "min-width", "min-height", "max-width", "max-height", "box-sizing", "aspect-ratio",
  "margin-top", "margin-right", "margin-bottom", "margin-left",
  "padding-top", "padding-right", "padding-bottom", "padding-left",
  "font-family", "font-size", "font-weight", "font-style", "font-stretch", "line-height",
  "letter-spacing", "word-spacing", "text-align", "text-decoration", "text-decoration-color", "text-decoration-line",
  "text-decoration-style", "text-transform", "text-indent", "text-shadow", "white-space", "word-break", "overflow-wrap",
  "tab-size", "direction", "unicode-bidi", "color",
  "background-color", "background-image", "background-position", "background-repeat", "background-size",
  "background-origin", "background-clip", "background-attachment", "background-blend-mode",
  "border-top-width", "border-top-style", "border-top-color", "border-right-width", "border-right-style", "border-right-color",
  "border-bottom-width", "border-bottom-style", "border-bottom-color", "border-left-width", "border-left-style", "border-left-color",
  "border-top-left-radius", "border-top-right-radius", "border-bottom-right-radius", "border-bottom-left-radius",
  "border-collapse", "border-spacing", "box-shadow", "opacity", "visibility", "z-index",
  "overflow-x", "overflow-y", "clip", "clip-path", "mask-image", "mask-size", "mask-repeat", "mask-position",
  "filter", "backdrop-filter", "transform", "transform-origin", "transform-box", "transform-style", "perspective", "perspective-origin",
  "flex-direction", "flex-wrap", "flex-grow", "flex-shrink", "flex-basis", "align-items", "align-self", "align-content",
  "justify-content", "justify-items", "justify-self", "order", "gap", "row-gap", "column-gap",
  "grid-template-columns", "grid-template-rows", "grid-column", "grid-row", "grid-auto-flow", "grid-auto-columns", "grid-auto-rows",
  "object-fit", "object-position", "vertical-align", "writing-mode", "isolation", "mix-blend-mode",
  "list-style-type", "list-style-position", "list-style-image", "table-layout", "caption-side", "empty-cells",
  "fill", "fill-opacity", "fill-rule", "stroke", "stroke-width", "stroke-opacity", "stroke-linecap", "stroke-linejoin", "stroke-dasharray", "stroke-dashoffset",
  "d", "clip-rule",
  "stop-color", "stop-opacity", "flood-color", "flood-opacity", "shape-rendering", "paint-order", "vector-effect",
  "-webkit-line-clamp", "-webkit-box-orient",
];

function cssText(style: CSSStyleDeclaration): string {
  const declarations: string[] = [];
  for (const property of STYLE_PROPERTIES) {
    const value = style.getPropertyValue(property);
    if (value && value !== "normal") declarations.push(`${property}:${value}`);
  }
  declarations.push("animation:none", "transition:none", "content-visibility:visible", "caret-color:transparent", "overflow-anchor:none");
  return declarations.join(";");
}

function pseudoText(content: string): string | null {
  if (!content || content === "none" || content === "normal" || content.includes("url(")) return null;
  const quote = content[0];
  if ((quote === "\"" || quote === "'") && content.endsWith(quote)) return content.slice(1, -1);
  return null;
}

interface CloneResult { clone: Element; resources: Map<string, string>; xml?: string; warnings: string[] }

/** CSS applied to a locally cloned fallback root so it renders at the wrapper's origin. */
export function normalizedFallbackRootCss(width: number, height: number): string {
  return `display:block;position:static;left:auto;top:auto;margin:0;transform:none;box-sizing:border-box;` +
    `width:${Math.ceil(width)}px;height:${Math.ceil(height)}px;max-width:none;max-height:none`;
}

function resolveSvgLength(raw: string | null, base: number, fallback: number): number {
  if (!raw) return fallback;
  const value = Number.parseFloat(raw);
  if (!Number.isFinite(value)) return fallback;
  return raw.includes("%") ? value * base / 100 : value;
}

function svgViewport(element: Element, fallbackW: number, fallbackH: number): { vw: number; vh: number } {
  const svg = element.closest("svg");
  if (!svg) return { vw: fallbackW, vh: fallbackH };
  const vb = (svg.getAttribute("viewBox") || "").trim().split(/[\s,]+/).map(Number);
  if (vb.length === 4 && vb.every(Number.isFinite) && vb[2] > 0 && vb[3] > 0) return { vw: vb[2], vh: vb[3] };
  const box = svg.getBoundingClientRect();
  const vw = Number.parseFloat(svg.getAttribute("width") || "") || box.width || fallbackW;
  const vh = Number.parseFloat(svg.getAttribute("height") || "") || box.height || fallbackH;
  return { vw: vw || fallbackW, vh: vh || fallbackH };
}

const externalSvgCache = new Map<string, Promise<Map<string, Element> | null>>();

function fetchExternalSvg(document: Document, url: string, options: CaptureOptions): Promise<Map<string, Element> | null> {
  const cached = externalSvgCache.get(url);
  if (cached) return cached;
  const promise = (async () => {
    try {
      const response = await rawRequest({
        method: "GET", url, timeout: 8_000, anonymous: true,
        ...(options.signal ? { signal: options.signal } : {}),
        headers: { Accept: "image/svg+xml,application/xml,text/xml,*/*;q=0.5" },
      });
      if (response.status < 200 || response.status >= 300) return null;
      const text = response.responseText || (typeof response.response === "string" ? response.response : "");
      if (!text || text.length > 5 * 1024 * 1024) return null;
      const Parser = document.defaultView?.DOMParser || DOMParser;
      const parsed = new Parser().parseFromString(text, "image/svg+xml");
      if (parsed.querySelector("parsererror")) return null;
      const byId = new Map<string, Element>();
      for (const el of Array.from(parsed.getElementsByTagName("*"))) {
        const id = el.getAttribute("id");
        if (id && !byId.has(id)) byId.set(id, el);
      }
      return byId;
    } catch { return null; }
  })();
  externalSvgCache.set(url, promise);
  if (externalSvgCache.size > 32) {
    const oldest = externalSvgCache.keys().next().value;
    if (oldest && oldest !== url) externalSvgCache.delete(oldest);
  }
  return promise;
}

async function resolveExternalUses(document: Document, root: Element, options: CaptureOptions, warnings: string[]): Promise<Map<Element, Element>> {
  const externalUses = new Map<Element, Element>();
  const list: Element[] = [];
  if (root.tagName.toLowerCase() === "use") list.push(root);
  list.push(...Array.from(root.querySelectorAll("use")));
  const byUrl = new Map<string, Promise<Map<string, Element> | null>>();
  let failures = 0;
  for (const use of list) {
    checkpoint(options);
    const raw = use.getAttribute("href") || use.getAttribute("xlink:href") || "";
    if (!raw || raw.startsWith("#")) continue;
    try {
      const parsed = new URL(raw, document.baseURI);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") { failures++; continue; }
      let id = "";
      try { id = decodeURIComponent(parsed.hash.slice(1)); } catch { failures++; continue; }
      parsed.hash = "";
      if (!byUrl.has(parsed.href)) byUrl.set(parsed.href, fetchExternalSvg(document, parsed.href, options));
      const byId = await byUrl.get(parsed.href)!;
      const target = byId?.get(id) || null;
      if (target) externalUses.set(use, target);
      else failures++;
    } catch { failures++; }
  }
  if (failures) warnings.push("部分外部 SVG 图标因跨域/来源不可达未内联");
  return externalUses;
}

/** Clone the browser's resolved layout; no JavaScript from the page is copied. */
function cloneVisual(
  document: Document,
  width: number,
  height: number,
  options: CaptureOptions,
  root: Element = document.body,
  externalUses: Map<Element, Element> = new Map(),
  warnings: string[] = [],
): CloneResult {
  const view = document.defaultView;
  if (!view || !root) throw new Error("EMPTY_PAGE");
  const resources = new Map<string, string>();
  const tokensByUrl = new Map<string, string>();
  let resourceCount = 0;
  let useNodeBudget = MAX_USE_EXPANDED_NODES;
  let useBudgetWarned = false;
  let localUseWarned = false;
  const rootRect = root.getBoundingClientRect();
  const isLocalRoot = root !== document.body;
  const tokenFor = (url: string): string => {
    const existing = tokensByUrl.get(url);
    if (existing) return existing;
    if (resourceCount >= MAX_INLINE_RESOURCES) throw new Error("TOO_LARGE");
    // Terminated token prevents token 1 from being a prefix of token 10 during replacement.
    const token = `data:application/x-pdf-blitzkrieg,${resourceCount++};end`;
    resources.set(token, url);
    tokensByUrl.set(url, token);
    return token;
  };
  const absoluteUrl = (raw: string): string => raw.startsWith("data:") ? raw : new URL(raw, document.baseURI).href;
  const replaceUrls = (css: string): string => css.includes("url(")
    ? css.replace(/url\(\s*(["']?)(.*?)\1\s*\)/gi, (match, _quote, raw: string) => {
      if (!raw || raw.startsWith("#")) return match;
      try { return `url("${tokenFor(absoluteUrl(raw))}")`; }
      catch { return "none"; }
    }) : css;
  const applyStyle = (source: Element, target: Element, pseudo?: string, inUse = false): void => {
    let computed: CSSStyleDeclaration;
    try { computed = view.getComputedStyle(source, pseudo || null); } catch { return; }
    if (computed.display === "none") {
      target.setAttribute("style", "display:none");
      return;
    }
    let css = replaceUrls(cssText(computed));
    if (computed.position === "fixed" || computed.position === "sticky") {
      const rect = source.getBoundingClientRect();
      // Whole-page snapshots map fixed/sticky chrome to page 1's viewport position (not scrollY depth);
      // local rasterizations map relative to the cloned root's own box.
      const left = isLocalRoot ? rect.left - rootRect.left : rect.left;
      const top = isLocalRoot ? rect.top - rootRect.top : rect.top;
      css += `;position:absolute;left:${rounded(left)}px;top:${rounded(top)}px;right:auto;bottom:auto`;
    }
    target.setAttribute("style", css);
    if (inUse && target.namespaceURI === SVG_NS) {
      const hasExplicitFill = (source.hasAttribute("fill") && source.getAttribute("fill") !== "currentColor") ||
        /(^|;)\s*fill\s*:/i.test(source.getAttribute("style") || "");
      if (source.getAttribute("fill") === "currentColor" || !hasExplicitFill) {
        (target as SVGElement).style.removeProperty("fill");
        target.setAttribute("fill", "currentColor");
      }
      const hasExplicitColor = source.hasAttribute("color") || /(^|;)\s*color\s*:/i.test(source.getAttribute("style") || "");
      if (!hasExplicitColor) (target as SVGElement).style.removeProperty("color");
    }
  };

  interface UseContext { usePath: ReadonlySet<Element>; inUse: boolean; useDepth: number }
  const initialCtx: UseContext = { usePath: new Set(), inUse: false, useDepth: 0 };

  const cloneNode = (source: Node, ctx: UseContext = initialCtx): Node | null => {
    checkpoint(options);
    if (ctx.inUse && useNodeBudget-- <= 0) {
      if (!useBudgetWarned) { warnings.push("SVG 图标引用展开超过节点预算，已停止继续展开"); useBudgetWarned = true; }
      return null;
    }
    if (source.nodeType === view.Node.TEXT_NODE) return document.createTextNode(source.textContent || "");
    if (source.nodeType !== view.Node.ELEMENT_NODE) return null;
    const element = source as Element;
    const tag = element.tagName.toLowerCase();
    if (["script", "style", "noscript", "link", "meta", "base", "iframe", "object", "embed", "source"].includes(tag)) return null;
    // aria-hidden only hides from assistive tech (icons rely on it); never drop visible graphics.
    if (element !== root && (element.matches(OWN_UI) || element.hasAttribute("hidden"))) return null;

    if (tag === "use") {
      const wrapper = document.createElementNS(SVG_NS, "g") as SVGElement;
      applyStyle(element, wrapper, undefined, ctx.inUse);
      const wrapperStyle = wrapper.style;
      let cssTransform = "";
      if (wrapperStyle && typeof wrapperStyle.getPropertyValue === "function") {
        cssTransform = wrapperStyle.getPropertyValue("transform");
        if (cssTransform && cssTransform !== "none") wrapperStyle.removeProperty("transform");
        else cssTransform = "";
      }
      const useComputed = (() => { try { return view.getComputedStyle(element); } catch { return null; } })();
      if (useComputed && wrapperStyle) wrapperStyle.setProperty("color", useComputed.color);
      const existingTransform = wrapper.getAttribute("transform") || "";
      if (existingTransform || cssTransform) wrapper.setAttribute("transform", `${existingTransform} ${cssTransform}`.trim());

      const raw = element.getAttribute("href") || element.getAttribute("xlink:href") || "";
      let reference: Element | null = null;
      if (raw.startsWith("#")) reference = document.getElementById(raw.slice(1));
      else reference = externalUses.get(element) || null;
      const cycle = Boolean(reference && (reference === element || reference.contains(element) || ctx.usePath.has(reference)));
      if (!reference || cycle || ctx.useDepth >= MAX_USE_DEPTH || useNodeBudget <= 0) {
        if (ctx.useDepth >= MAX_USE_DEPTH || useNodeBudget <= 0) {
          if (!useBudgetWarned) { warnings.push("SVG 图标引用嵌套过深或过大，已停止继续展开"); useBudgetWarned = true; }
        } else if (raw.startsWith("#") && !localUseWarned) {
          warnings.push(cycle ? "部分循环引用 SVG 图标已跳过展开" : "部分本地 SVG 图标目标不存在，已跳过空白引用");
          localUseWarned = true;
        }
        return wrapper;
      }

      const inner = document.createElementNS(SVG_NS, "g");
      wrapper.append(inner);
      const { vw, vh } = svgViewport(element, width, height);
      const x = resolveSvgLength(element.getAttribute("x"), vw, 0);
      const y = resolveSvgLength(element.getAttribute("y"), vh, 0);
      const nextCtx: UseContext = { usePath: new Set(ctx.usePath).add(reference), inUse: true, useDepth: ctx.useDepth + 1 };
      if (reference.tagName.toLowerCase() === "symbol") {
        const viewBox = (reference.getAttribute("viewBox") || "").split(/[\s,]+/).map(Number.parseFloat);
        const hasViewBox = viewBox.length === 4 && viewBox.every(Number.isFinite) && viewBox[2] > 0 && viewBox[3] > 0;
        const w = resolveSvgLength(element.getAttribute("width"), vw, vw);
        const h = resolveSvgLength(element.getAttribute("height"), vh, vh);
        const scaleX = hasViewBox && w > 0 ? w / viewBox[2] : 1;
        const scaleY = hasViewBox && h > 0 ? h / viewBox[3] : 1;
        const tx = x - (hasViewBox ? scaleX * viewBox[0] : 0);
        const ty = y - (hasViewBox ? scaleY * viewBox[1] : 0);
        inner.setAttribute("transform", `translate(${rounded(tx)} ${rounded(ty)})` +
          (scaleX !== 1 || scaleY !== 1 ? ` scale(${rounded(scaleX)} ${rounded(scaleY)})` : ""));
        for (const child of Array.from(reference.childNodes)) {
          const cloned = cloneNode(child, nextCtx);
          if (cloned) inner.append(cloned);
        }
      } else {
        if (x || y) inner.setAttribute("transform", `translate(${rounded(x)} ${rounded(y)})`);
        const expanded = cloneNode(reference, nextCtx) as Element | null;
        if (expanded) inner.append(expanded);
      }
      return wrapper;
    }

    let target: Element;
    if (tag === "canvas") {
      target = document.createElementNS(XHTML_NS, "img");
      const source = element as HTMLCanvasElement;
      const encodeWithinLimit = (canvas: HTMLCanvasElement): string => {
        // Keep the source canvas intact for the later encodedPng retry path; shrink bounded copies
        // until the PNG fits the 5 MiB contract budget, only falling back to a transparent pixel
        // when every attempt fails.
        let current = canvas;
        for (let attempt = 0; attempt < 5; attempt++) {
          let data = "";
          try { data = current.toDataURL("image/png"); } catch { data = ""; }
          if (data.startsWith("data:image/png;base64,") && data.length * 3 / 4 <= 5 * 1024 * 1024) {
            if (current !== canvas) { current.width = 1; current.height = 1; }
            return data;
          }
          if (current.width <= 1 && current.height <= 1) break;
          const next = document.createElement("canvas");
          next.width = Math.max(1, Math.round(current.width * 0.6));
          next.height = Math.max(1, Math.round(current.height * 0.6));
          const nextContext = next.getContext("2d");
          if (!nextContext) break;
          try { nextContext.drawImage(current, 0, 0, next.width, next.height); } catch { break; }
          if (current !== canvas) { current.width = 1; current.height = 1; }
          current = next;
        }
        if (current !== canvas) { current.width = 1; current.height = 1; }
        return TRANSPARENT_PIXEL;
      };
      try {
        const cw = source.width || 0;
        const ch = source.height || 0;
        const scale = cw >= 1 && ch >= 1
          ? Math.min(1, 4096 / cw, 8192 / ch, Math.sqrt(MAX_LOCAL_RASTER_PIXELS / (cw * ch)))
          : 0;
        if (!(scale > 0) || !Number.isFinite(scale)) {
          target.setAttribute("src", TRANSPARENT_PIXEL);
        } else if (scale >= 1) {
          target.setAttribute("src", encodeWithinLimit(source));
        } else {
          const scaled = document.createElement("canvas");
          scaled.width = Math.max(1, Math.floor(cw * scale));
          scaled.height = Math.max(1, Math.floor(ch * scale));
          const context = scaled.getContext("2d");
          if (!context) target.setAttribute("src", TRANSPARENT_PIXEL);
          else {
            context.drawImage(source, 0, 0, scaled.width, scaled.height);
            target.setAttribute("src", encodeWithinLimit(scaled));
            scaled.width = 1;
            scaled.height = 1;
          }
        }
      } catch { target.setAttribute("src", TRANSPARENT_PIXEL); }
    } else if (tag === "video") {
      target = document.createElementNS(XHTML_NS, "img");
      const poster = (element as HTMLVideoElement).poster;
      if (poster) {
        try { target.setAttribute("src", tokenFor(absoluteUrl(poster))); }
        catch { target.setAttribute("src", TRANSPARENT_PIXEL); }
      } else target.setAttribute("src", TRANSPARENT_PIXEL);
    } else {
      const namespace = element.namespaceURI || XHTML_NS;
      target = document.createElementNS(namespace, namespace === SVG_NS ? element.localName : tag);
      for (let index = 0; index < element.attributes.length; index++) {
        const attribute = element.attributes[index];
        if (/^on/i.test(attribute.name) || ["srcdoc", "nonce", "integrity", "srcset"].includes(attribute.name)) continue;
        if ((tag === "img" && attribute.name === "src") || (tag === "image" && namespace === SVG_NS && ["href", "xlink:href"].includes(attribute.name))) continue;
        target.setAttribute(attribute.name, attribute.value);
      }
    }
    applyStyle(element, target, undefined, ctx.inUse);
    if (tag === "img") {
      const image = element as HTMLImageElement;
      const sourceUrl = imageSource(image);
      target.removeAttribute("srcset");
      if (sourceUrl) {
        try { target.setAttribute("src", tokenFor(absoluteUrl(sourceUrl))); }
        catch { target.setAttribute("src", TRANSPARENT_PIXEL); }
      } else target.setAttribute("src", TRANSPARENT_PIXEL);
      if (!target.hasAttribute("alt")) target.setAttribute("alt", image.alt || "");
    }
    if (tag === "image" && element.namespaceURI === SVG_NS) {
      for (const name of ["href", "xlink:href"]) {
        const raw = element.getAttribute(name) || "";
        if (!raw || raw.startsWith("#")) continue;
        try { target.setAttribute(name, tokenFor(absoluteUrl(raw))); }
        catch { target.removeAttribute(name); }
      }
    }
    if (tag === "input") {
      const input = element as HTMLInputElement;
      target.setAttribute("value", input.value);
      if (input.checked) target.setAttribute("checked", "checked");
      else target.removeAttribute("checked");
    }
    if (tag === "textarea") target.textContent = (element as HTMLTextAreaElement).value;
    if (tag === "option") {
      if ((element as HTMLOptionElement).selected) target.setAttribute("selected", "selected");
      else target.removeAttribute("selected");
    }

    if (element.namespaceURI !== SVG_NS) {
      try {
        const beforeStyle = view.getComputedStyle(element, "::before");
        const text = pseudoText(beforeStyle.content);
        if (text !== null && beforeStyle.display !== "none") {
          const span = document.createElementNS(XHTML_NS, "span");
          span.textContent = text;
          applyStyle(element, span, "::before", ctx.inUse);
          target.append(span);
        }
      } catch { /* detached external SVG nodes */ }
    }
    for (const child of Array.from(element.childNodes)) {
      const cloned = cloneNode(child, ctx);
      if (cloned) target.append(cloned);
    }
    if (element.namespaceURI !== SVG_NS) {
      try {
        const afterStyle = view.getComputedStyle(element, "::after");
        const afterText = pseudoText(afterStyle.content);
        if (afterText !== null && afterStyle.display !== "none") {
          const after = document.createElementNS(XHTML_NS, "span");
          after.textContent = afterText;
          applyStyle(element, after, "::after", ctx.inUse);
          target.append(after);
        }
      } catch { /* ignore pseudo style failure */ }
    }
    return target;
  };

  const body = cloneNode(root) as HTMLElement | null;
  if (!body) throw new Error("EMPTY_PAGE");
  if (isLocalRoot || options.rootBox) {
    const box = options.rootBox ?? { width: rootRect.width, height: rootRect.height };
    body.setAttribute("style", `${body.getAttribute("style") || ""};${normalizedFallbackRootCss(box.width, box.height)}`);
  }
  if (options.omitRootBackgroundColor) {
    // The structured layer records the background color as its own rect; avoid compositing it twice.
    body.setAttribute("style", `${body.getAttribute("style") || ""};background-color:transparent!important`);
  }
  if (options.omitRootOpacity) {
    // record() applies effectiveOpacity() to the fallback image element; keep the bitmap's root
    // opaque so element/ancestor opacity is multiplied exactly once (comment #17).
    body.setAttribute("style", `${body.getAttribute("style") || ""};opacity:1!important`);
  }
  if (options.decorationOnly) while (body.firstChild) body.removeChild(body.firstChild);
  const wrapper = document.createElementNS(XHTML_NS, "div");
  const bodyBackground = view.getComputedStyle(document.body).backgroundColor;
  const htmlBackground = view.getComputedStyle(document.documentElement).backgroundColor;
  const background = bodyBackground && bodyBackground !== "transparent" && bodyBackground !== "rgba(0, 0, 0, 0)" ? bodyBackground : htmlBackground;
  wrapper.setAttribute("style", `box-sizing:border-box;width:${width}px;min-height:${height}px;margin:0;padding:0;background-color:${options.transparentBackground ? "transparent" : (background || "#fff")}`);
  wrapper.append(body);
  return { clone: wrapper, resources, warnings };
}

/** Normalize browser-only image formats before they enter either PDF contract. */
export async function normalizeImageResource(document: Document, resource: { mime: string; data: string }, options: CaptureOptions = {}): Promise<{ mime: string; data: string }> {
  if (resource.mime !== "image/avif" && resource.mime !== "image/gif") return resource;
  const image = await loadImage(document, `data:${resource.mime};base64,${resource.data}`, options);
  const sourceWidth = image.naturalWidth;
  const sourceHeight = image.naturalHeight;
  if (!(sourceWidth > 0 && sourceHeight > 0)) throw new Error("INVALID_IMAGE");
  const scale = Math.min(1, 4096 / sourceWidth, 4096 / sourceHeight,
    Math.sqrt(MAX_LOCAL_RASTER_PIXELS / (sourceWidth * sourceHeight)));
  if (!Number.isFinite(scale) || scale <= 0) throw new Error("IMAGE_TOO_LARGE");
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(sourceWidth * scale));
  canvas.height = Math.max(1, Math.floor(sourceHeight * scale));
  try {
    checkpoint(options);
    if (resource.mime === "image/gif") {
      // Classic CSS Zen Garden designs are built from transparent GIF backgrounds; keep the
      // alpha channel and emit a PNG the core contract accepts instead of flattening to JPEG.
      const context = canvas.getContext("2d", { alpha: true });
      if (!context) throw new Error("VISUAL_RENDER_FAILED");
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      return encodedPng(document, canvas);
    }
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

async function browserImageData(document: Document, url: string, options: CaptureOptions): Promise<string> {
  const resource = await imageResource({ ref: "img://visual-source", url, widthHint: 800 }, { allowBrowserFormats: true, signal: options.signal });
  const normalized = await normalizeImageResource(document, resource, options);
  return `data:${normalized.mime};base64,${normalized.data}`;
}

async function inlineResources(clone: CloneResult, options: CaptureOptions, warnings: string[]): Promise<void> {
  const entries = Array.from(clone.resources.entries());
  const cache = new Map<string, Promise<string>>();
  let cursor = 0;
  let completed = 0;
  let failures = 0;
  let totalCharacters = 0;
  let fatal = false;
  const fetchOne = (url: string): Promise<string> => {
    const cached = cache.get(url);
    if (cached) return cached;
    const promise = browserImageData(clone.clone.ownerDocument, url, options)
      .catch((error: unknown) => {
        if (error instanceof Error && error.message === "CANCELLED") throw error;
        checkpoint(options);
        failures++;
        return TRANSPARENT_PIXEL;
      });
    cache.set(url, promise);
    return promise;
  };
  const replacements = new Map<string, string>();
  const worker = async (): Promise<void> => {
    while (!fatal && cursor < entries.length) {
      try {
        checkpoint(options);
        const index = cursor++;
        const [token, url] = entries[index];
        const data = await fetchOne(url);
        checkpoint(options);
        replacements.set(token, data);
        totalCharacters += data.length;
        if (totalCharacters > MAX_INLINE_RESOURCE_CHARS) throw new Error("TOO_LARGE");
        completed++;
        options.onProgress?.(completed, entries.length, "resources");
      } catch (error) {
        fatal = true;
        throw error;
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(4, entries.length) }, worker));
  } catch (error) {
    for (const promise of cache.values()) void promise.catch(() => undefined);
    throw error;
  }
  if (failures) warnings.push(`${failures} 个视觉资源地址不可用，已保留其布局位置`);
  // Single-pass O(XML length) replacement using the terminated token suffix.
  const xml = new XMLSerializer().serializeToString(clone.clone)
    .replace(/data:application\/x-pdf-blitzkrieg,\d+;end/g, token => replacements.get(token) ?? TRANSPARENT_PIXEL);
  clone.resources.clear();
  clone.xml = xml;
}

function loadImage(document: Document, url: string, options?: CaptureOptions): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const ImageConstructor = document.defaultView?.Image;
    if (!ImageConstructor) { reject(new Error("VISUAL_RENDER_FAILED")); return; }
    const signal = options?.signal;
    if (signal?.aborted || options?.shouldCancel?.()) { reject(new Error("CANCELLED")); return; }
    const image = new ImageConstructor();
    let settled = false;
    const timer = setTimeout(() => finish(new Error("VISUAL_RENDER_FAILED")), 20_000);
    const onAbort = () => finish(new Error("CANCELLED"));
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      image.onload = null;
      image.onerror = null;
      if (error) reject(error);
      else resolve(image);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    image.onload = () => finish();
    image.onerror = () => finish(new Error("VISUAL_RENDER_FAILED"));
    image.src = url;
  });
}

function sliceSvgDataUrl(xml: string, width: number, totalHeight: number, top: number, height: number, outW: number, outH: number): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${outW}" height="${outH}" viewBox="0 ${top} ${width} ${height}"><foreignObject x="0" y="0" width="${width}" height="${totalHeight}">${xml}</foreignObject></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function makeOutputCanvas(document: Document, width: number, height: number, scale: number, transparent: boolean): HTMLCanvasElement {
  const output = document.createElement("canvas");
  output.width = Math.max(1, Math.floor(width * scale));
  output.height = Math.max(1, Math.floor(height * scale));
  const context = output.getContext("2d", { alpha: transparent });
  if (!context) throw new Error("VISUAL_RENDER_FAILED");
  if (!transparent) {
    context.fillStyle = "#fff";
    context.fillRect(0, 0, output.width, output.height);
  }
  return output;
}

async function renderSlice(document: Document, xml: string, width: number, totalHeight: number, slice: VisualSlice, scale: number, transparent = false): Promise<HTMLCanvasElement> {
  const output = makeOutputCanvas(document, width, slice.height, scale, transparent);
  const context = output.getContext("2d", { alpha: transparent })!;
  const url = sliceSvgDataUrl(xml, width, totalHeight, slice.top, slice.height, output.width, output.height);
  const image = await loadImage(document, url);
  context.drawImage(image, 0, 0, output.width, output.height);
  return output;
}

/** Render whole-page visual slices in tall chunks, decoding each SVG image once for many slices. */
async function renderVisualSlicesChunked(
  document: Document,
  xml: string,
  width: number,
  totalHeight: number,
  slices: VisualSlice[],
  scale: number,
): Promise<HTMLCanvasElement[]> {
  const result: HTMLCanvasElement[] = [];
  let index = 0;
  while (index < slices.length) {
    const chunkStart = index;
    const chunkTop = slices[index].top;
    let chunkEnd = slices[index].top + slices[index].height;
    index++;
    while (index < slices.length) {
      const nextEnd = slices[index].top + slices[index].height;
      if (nextEnd - chunkTop > MAX_RENDER_CHUNK_HEIGHT ||
        (nextEnd - chunkTop) * width * scale * scale > MAX_LOCAL_RASTER_PIXELS) break;
      chunkEnd = nextEnd;
      index++;
    }
    const chunkHeight = chunkEnd - chunkTop;
    const chunkW = Math.max(1, Math.round(width * scale));
    const chunkH = Math.max(1, Math.round(chunkHeight * scale));
    const url = sliceSvgDataUrl(xml, width, totalHeight, chunkTop, chunkHeight, chunkW, chunkH);
    const image = await loadImage(document, url);
    try {
      for (let s = chunkStart; s < index; s++) {
        const slice = slices[s];
        const canvas = makeOutputCanvas(document, width, slice.height, scale, false);
        const context = canvas.getContext("2d", { alpha: false })!;
        const scaleY = image.naturalHeight / chunkHeight;
        const sy = Math.max(0, (slice.top - chunkTop) * scaleY);
        const sh = Math.min(image.naturalHeight - sy, slice.height * scaleY);
        context.drawImage(image, 0, sy, image.naturalWidth, Math.max(1e-6, sh), 0, 0, canvas.width, canvas.height);
        result.push(canvas);
      }
    } finally {
      image.src = "";
    }
  }
  return result;
}

function encodedJpeg(canvas: HTMLCanvasElement): { mime: "image/jpeg"; data: string } {
  let data = "";
  for (const quality of [0.92, 0.84, 0.76, 0.66, 0.56]) {
    data = canvas.toDataURL("image/jpeg", quality).split(",", 2)[1] || "";
    if (data && data.length * 3 / 4 <= 5 * 1024 * 1024) return { mime: "image/jpeg", data };
  }
  throw new Error("TOO_LARGE");
}

function pngWithinLimit(canvas: HTMLCanvasElement): { mime: "image/png"; data: string } | null {
  const data = canvas.toDataURL("image/png").split(",", 2)[1] || "";
  if (data && data.length * 3 / 4 <= 5 * 1024 * 1024) return { mime: "image/png", data };
  return null;
}

function encodedPng(document: Document, canvas: HTMLCanvasElement): { mime: "image/png"; data: string } {
  const direct = pngWithinLimit(canvas);
  if (direct) return direct;
  // Per-element oversize PNG: retry modest downscales before skipping only this fallback.
  for (const factor of [0.75, 0.5]) {
    const scaled = document.createElement("canvas");
    scaled.width = Math.max(1, Math.round(canvas.width * factor));
    scaled.height = Math.max(1, Math.round(canvas.height * factor));
    try {
      const context = scaled.getContext("2d");
      if (!context) break;
      context.drawImage(canvas, 0, 0, scaled.width, scaled.height);
      const result = pngWithinLimit(scaled);
      if (result) return result;
    } finally {
      scaled.width = 1;
      scaled.height = 1;
    }
  }
  throw new Error("ELEMENT_TOO_LARGE");
}

/** Rasterize only one replaced element or one decoration layer, never the document. */
export async function rasterizeIndependentElement(
  document: Document,
  element: Element,
  options: CaptureOptions = {},
): Promise<{ mime: string; data: string; warnings?: string[] }> {
  const view = document.defaultView;
  if (!view) throw new Error("EMPTY_PAGE");
  checkpoint(options);
  const rect = element.getBoundingClientRect();
  const box = options.rootBox ?? { width: Math.ceil(rect.width), height: Math.ceil(rect.height) };
  const width = box.width;
  const height = box.height;
  if (width < 1 || height < 1) throw new Error("EMPTY_IMAGE");
  const scaleLimit = Math.min(2, 4096 / width, 8192 / height, Math.sqrt(MAX_LOCAL_RASTER_PIXELS / (width * height)));
  const scale = Math.min(Math.max(0.75, Math.min(view.devicePixelRatio || 1, 2)), scaleLimit);
  if (!Number.isFinite(scale) || scale < 0.75) throw new Error("ELEMENT_TOO_LARGE");
  const warnings: string[] = [];
  const localOptions = { ...options, transparentBackground: true };
  const externalUses = await resolveExternalUses(document, element, localOptions, warnings);
  const cloned = cloneVisual(document, width, height, localOptions, element, externalUses, warnings);
  await inlineResources(cloned, localOptions, warnings);
  if (!cloned.xml) throw new Error("VISUAL_RENDER_FAILED");
  const canvas = await renderSlice(document, cloned.xml, width, height, { top: 0, height }, scale, true);
  try {
    checkpoint(localOptions);
    if (mostlyBlank(document, canvas, true)) throw new Error("EMPTY_IMAGE");
    const resource = encodedPng(document, canvas);
    return warnings.length ? { ...resource, warnings } : resource;
  } finally { canvas.width = 1; canvas.height = 1; }
}

function mostlyBlank(document: Document, canvas: HTMLCanvasElement, transparent = false): boolean {
  const sample = document.createElement("canvas");
  sample.width = 96;
  sample.height = 96;
  const context = sample.getContext("2d", { alpha: transparent, willReadFrequently: true });
  if (!context) return true;
  if (!transparent) {
    context.fillStyle = "#fff";
    context.fillRect(0, 0, sample.width, sample.height);
  } else {
    context.clearRect(0, 0, sample.width, sample.height);
  }
  context.drawImage(canvas, 0, 0, sample.width, sample.height);
  const pixels = context.getImageData(0, 0, sample.width, sample.height).data;
  let nonWhite = 0;
  let opaque = 0;
  let samples = 0;
  for (let index = 0; index < pixels.length; index += 4) {
    samples++;
    if (pixels[index] < 245 || pixels[index + 1] < 245 || pixels[index + 2] < 245) nonWhite++;
    if (pixels[index + 3] > 16) opaque++;
  }
  // Transparent local icons (including white icons on transparent button backgrounds) use alpha.
  const blank = transparent ? opaque < 4 : (samples > 0 && nonWhite / samples < 0.001);
  sample.width = 1;
  sample.height = 1;
  return blank;
}

export async function captureVisualDocument(document: Document, options: CaptureOptions = {}): Promise<ExtractionResult> {
  // Legacy SVG/foreignObject visual-clone only captures one static document clone: it neither
  // scrolls per viewport nor expands <details>. Reject unsupported envelopes instead of labelling
  // the output with strategies that were never executed (comment #27).
  if (options.envelopeStrategy === "viewport-sequence") throw new Error("UNSUPPORTED_ENVELOPE");
  if (options.interactionState === "expand-all") throw new Error("UNSUPPORTED_INTERACTION");
  const width = capturePageWidth(document);
  return withExpandedPage(document, (expanded) => captureVisualDocumentExpanded(document, options, expanded, width));
}

async function captureVisualDocumentExpanded(document: Document, options: CaptureOptions = {}, expanded = false, width = capturePageWidth(document)): Promise<ExtractionResult> {
  const view = document.defaultView;
  if (!view || !document.body) throw new Error("EMPTY_PAGE");
  const bodyRect = document.body.getBoundingClientRect();
  const bodyHeight = expanded
    ? Math.max(document.documentElement.scrollHeight, bodyRect.bottom + view.scrollY)
    : Math.max(document.body.scrollHeight, bodyRect.bottom + view.scrollY);
  const height = Math.ceil(bodyHeight >= 1 ? bodyHeight : document.documentElement.scrollHeight);
  if (width < 16 || height < 1) throw new Error("EMPTY_PAGE");
  if (width > 8192 || height > 2_000_000) throw new Error("TOO_LARGE");
  checkpoint(options);
  const hCap = Number.isFinite(options.hCap) && (options.hCap as number) >= 64 ? Math.floor(options.hCap as number) : 20_000;
  const plan = planVisualSlices(width, height, boundariesOf(document, width, options.contentRatio, options), options.maxPages, options.contentRatio, hCap);
  if (!plan.slices.length) throw new Error("EMPTY_PAGE");
  const warnings: string[] = [];
  const collectedText = collectVisualText(document, options);
  const visualText = layoutVisualTextRuns(collectedText.runs, plan.slices, width);
  if (collectedText.truncated || visualText.truncated) {
    warnings.push("可见文字过多或坐标不受支持，可选择文本层已按上限截断；视觉页面不受影响");
  }
  if (collectedText.hasVisibleText && collectedText.runs.length === 0) {
    warnings.push("未能读取可见文字坐标，当前 PDF 可能没有可选择文本");
  }
  const externalUses = await resolveExternalUses(document, document.body, options, warnings);
  const cloned = cloneVisual(document, width, height, options, document.body, externalUses, warnings);
  await inlineResources(cloned, options, warnings);
  if (!cloned.xml) throw new Error("VISUAL_RENDER_FAILED");
  const maxSliceHeight = Math.max(...plan.slices.map((slice) => slice.height));
  const scaleLimit = Math.min(2, 4096 / width, 8192 / maxSliceHeight,
    Math.sqrt(16_000_000 / (width * maxSliceHeight)));
  const desiredScale = Math.max(0.75, Math.min(view.devicePixelRatio || 1, 2));
  const scale = Math.min(desiredScale, scaleLimit);
  if (!Number.isFinite(scale) || scale < 0.75) throw new Error("TOO_LARGE");
  const canvases = await renderVisualSlicesChunked(document, cloned.xml, width, height, plan.slices, scale);
  const pages: { blocks: Record<string, unknown>[] }[] = [];
  const resources: ExtractionResult["contract"]["resources"] = {};
  let totalCharacters = 0;
  let nonBlank = 0;
  const widthHint = Math.min(8192, Math.max(16, Math.round(options.contentWidth ?? 499)));
  try {
    for (let index = 0; index < canvases.length; index++) {
      checkpoint(options);
      const canvas = canvases[index];
      if (!mostlyBlank(document, canvas)) nonBlank++;
      const resource = encodedJpeg(canvas);
      totalCharacters += resource.data.length;
      if (totalCharacters > MAX_TOTAL_IMAGE_CHARS) throw new Error("TOO_LARGE");
      const ref = `img://visual-${index}`;
      resources[ref] = resource;
      pages.push({ blocks: [{
        type: "image",
        ref,
        widthHint,
        sourceWidth: width,
        sourceHeight: plan.slices[index].height,
        textRuns: visualText.slices[index],
      }] });
      options.onProgress?.(index + 1, plan.slices.length, "pages");
    }
  } finally {
    for (const canvas of canvases) { canvas.width = 1; canvas.height = 1; }
  }
  if (!nonBlank && (document.body.textContent || "").trim()) throw new Error("VISUAL_RENDER_FAILED");
  const lastSlice = plan.slices[plan.slices.length - 1];
  const capturedHeight = lastSlice ? Math.min(height, lastSlice.top + lastSlice.height) : 0;
  const hCapTruncated = height > hCap && capturedHeight >= Math.min(height, hCap) - 1;
  if (plan.truncated) {
    if (hCapTruncated) warnings.push(`页面已按 H_cap 截断（CONTENT_TRUNCATED）：仅捕获前 ${Math.round(capturedHeight)}px / ${Math.round(height)}px（H_cap=${hCap}px）`);
    else warnings.push("页面过长，视觉快照已达到页数上限");
  }
  const losses: import("./contract-v4").LossItem[] = [];
  if (plan.truncated) {
    losses.push({
      code: "CONTENT_TRUNCATED", count: 1, bbox: null, mechanism: "M5", severity: "warn",
      reason: hCapTruncated
        ? `Legacy visual-clone slice plan stopped at H_cap=${hCap}px (captured ${Math.round(capturedHeight)}px of ${Math.round(height)}px)`
        : "Legacy visual-clone slice plan reached page limit",
    });
  }
  return {
    contract: {
      contract: "pdf-blitzkrieg/page-content",
      version: 4,
      meta: {
        title: document.title.trim().slice(0, 300) || "Untitled",
        sourceUrl: (safeSourceUrl(document.location?.href || document.baseURI || "")),
        createdAt: new Date().toISOString(), layout: "visual",
        captureMode: "visual-clone", coverageClass: "U_cur",
        envelope: {
          // Actual executed policy for visual-clone: single document clone, visible state only.
          strategy: "document",
          interactionState: "visible",
          colorSpace: "srgb",
          scrollLazyLoad: true, lazyReturnToTop: true, animationFreeze: true,
          stickyMode: "in-flow",
          fixedMode: "once-ledger",
          hCap,
          pCap: options.maxPages && options.maxPages > 0 ? Math.min(200, Math.floor(options.maxPages)) : 200,
          finalHeightPx: capturedHeight,
          coverageRatio: height > 0 ? Math.min(1, capturedHeight / height) : 1,
          stopReason: plan.truncated ? (hCapTruncated ? "h-cap" : "p-cap") : "complete",
          frozen: true,
          snapshotId: `clone-${Math.round(width)}-${Math.round(capturedHeight)}-${plan.slices.length}`,
        },
        ...(options.riskRecord ? { risk: options.riskRecord } : {}),
      },
      pages,
      resources,
      losses,
      attestation: {
        status: losses.length ? "PARTIAL" : "NOT_RUN", scope: "contract-geometry",
        referenceRasterizer: "", dpi: 0, mad: null, deltaGt8Ratio: null, blankFallbacksAccepted: 0,
        notes: ["SVG/foreignObject visual-clone is NOT a trusted raster surface and is never labelled U_ref."],
      },
    },
    images: [],
    warnings,
  };
}

