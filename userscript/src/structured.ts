import { imageSource } from "./extractor";
import type { ExtractionResult, PendingImage } from "./extractor";
import {
  boundariesOf,
  rasterizeIndependentElement,
  textNodeLines,
  visibleTextParent,
} from "./visual";
import type { CaptureOptions, VisualSlice } from "./visual";

export { normalizedFallbackRootCss, visibleTextParent } from "./visual";

const MAX_STRUCTURED_PAGES = 200;
const MAX_DOM_NODES = 60_000;
const MAX_STRUCTURED_ELEMENTS = 30_000;
const MAX_STRUCTURED_ELEMENTS_PER_PAGE = 4_000;
const MAX_STRUCTURED_TEXT_CHARS = 600_000;
const MAX_STRUCTURED_JSON_BYTES = 6 * 1024 * 1024;
const MAX_LOCAL_FALLBACKS = 300;
const MAX_TOTAL_IMAGE_CHARS = 44 * 1024 * 1024;
const MAX_STRUCTURED_LINKS = 10_000;
export const MAX_STRUCTURED_LINKS_PER_PAGE = 1_000;
const MAX_STRUCTURED_FRAGMENTS = 30_000;
const MAX_LINK_FRAGMENTS_PER_LINK = 64;
const MAX_STRUCTURED_DESTINATIONS = 5_000;
export const MAX_STRUCTURED_DESTINATIONS_PER_PAGE = 500;
const MAX_LINK_URI_CHARS = 8_192;
const MAX_STRUCTURED_TEXT_LINE_CHARS = 2_000;
const OWN_UI = "#pdf-blitzkrieg-generate,#pdf-blitzkrieg-style";

/**
 * Structured-mode pagination: never exceed the A4-ideal slice height, keep at least a
 * 0.72 fill so short trailing slices do not inflate page count, and prefer boundaries
 * at text-line bottoms or card edges. Protected text-line spans are never split by a
 * slice boundary: a text line's centre may not be separated from its baseline/descenders.
 * Page count may vary, but the native renderer maps every slice with one constant scale,
 * so varying heights stay distortion-free.
 */
function truncateUtf16(value: string, max: number): string {
  if (value.length <= max) return value;
  const sliced = value.slice(0, max);
  return /[\uD800-\uDBFF]$/.test(sliced) ? sliced.slice(0, -1) : sliced;
}

export interface SlicePlanOptions { shouldCancel?: () => boolean }

/**
 * Protected spans are merged into disjoint intervals first so overlapping em-boxes cannot
 * mutually block every cut point. Interval membership queries use binary search O(log n).
 */
export function planStructuredSlices(
  sourceHeight: number,
  idealHeight: number,
  boundaries: number[],
  maxPages = MAX_STRUCTURED_PAGES,
  protectedSpans: Array<{ top: number; bottom: number }> = [],
  options: SlicePlanOptions = {},
): { slices: VisualSlice[]; truncated: boolean; linesCut: number } {
  if (!Number.isFinite(sourceHeight) || sourceHeight < 1) return { slices: [], truncated: false, linesCut: 0 };
  if (!Number.isFinite(idealHeight) || idealHeight <= 0) throw new Error("EMPTY_PAGE");
  const limit = Number.isFinite(maxPages) ? Math.max(1, Math.min(MAX_STRUCTURED_PAGES, Math.floor(maxPages))) : MAX_STRUCTURED_PAGES;
  const check = () => { if (options.shouldCancel?.()) throw new Error("CANCELLED"); };
  const rawSpans = protectedSpans
    .filter(span => Number.isFinite(span.top) && Number.isFinite(span.bottom) && span.bottom > span.top)
    .map(span => ({ top: Math.max(0, span.top), bottom: Math.min(sourceHeight, span.bottom) }))
    .filter(span => span.bottom > span.top)
    .sort((a, b) => a.top - b.top || a.bottom - b.bottom);
  const merged: Array<{ top: number; bottom: number }> = [];
  for (const span of rawSpans) {
    const last = merged[merged.length - 1];
    if (last && span.top <= last.bottom) last.bottom = Math.max(last.bottom, span.bottom);
    else merged.push({ ...span });
  }
  // Last interval index with interval.top < candidate.
  const upperBoundTop = (candidate: number): number => {
    let lo = 0, hi = merged.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (merged[mid].top < candidate) lo = mid + 1;
      else hi = mid;
    }
    return lo - 1;
  };
  const cutsTextLine = (candidate: number): boolean => {
    if (!merged.length) return false;
    const index = upperBoundTop(candidate);
    if (index < 0) return false;
    const interval = merged[index];
    return candidate > interval.top + 0.5 && candidate < interval.bottom - 0.5;
  };
  const lowerBoundSorted = (values: number[], target: number): number => {
    let lo = 0, hi = values.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (values[mid] < target) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const lineBottoms = merged.map(span => Math.ceil(span.bottom - 1e-6));
  const sorted = Array.from(new Set([...boundaries, ...lineBottoms]
    .filter(value => Number.isFinite(value) && value > 0 && value < sourceHeight)
    .map(value => Math.round(value)))).sort((a, b) => a - b);
  const slices: VisualSlice[] = [];
  let top = 0;
  let linesCut = 0;
  const countCutSpans = (cut: number) => rawSpans.reduce((count, span) =>
    count + (span.top < cut - 0.01 && span.bottom > cut + 0.01 ? 1 : 0), 0);
  while (top < sourceHeight - 0.001 && slices.length < limit) {
    check();
    const remaining = sourceHeight - top;
    const height = Math.min(idealHeight, remaining);
    const minimum = Math.min(idealHeight * 0.72, remaining);
    if (remaining <= idealHeight) {
      slices.push({ top, height: remaining });
      top = sourceHeight;
      break;
    }
    const startIndex = lowerBoundSorted(sorted, Math.max(top + minimum, top + 1.001));
    let best: number | null = null;
    for (let index = startIndex; index < sorted.length; index++) {
      if ((index - startIndex) % 64 === 0) check();
      const candidate = sorted[index];
      if (candidate > top + height) break;
      if (sourceHeight - candidate < 8) continue;
      if (cutsTextLine(candidate)) continue;
      if (best === null || candidate > best) best = candidate;
    }
    let end = best ?? (top + height);
    if (best === null && merged.length) {
      const ideal = top + height;
      const straddleIdx = upperBoundTop(ideal);
      const straddle = straddleIdx >= 0 && merged[straddleIdx].bottom > ideal ? merged[straddleIdx] : null;
      let fallback: number | null = null;
      if (straddle) {
        const safe = Math.floor(straddle.top);
        if (safe > top + 1 && !cutsTextLine(safe)) fallback = safe;
      }
      if (fallback === null) {
        // Search neighbouring merged intervals for a gap boundary inside the current page.
        const startSpan = Math.max(0, straddleIdx >= 0 ? straddleIdx : merged.length - 1);
        for (let offset = 0; offset < 128; offset++) {
          const candidates: number[] = [];
          const back = startSpan - offset;
          const fwd = startSpan + offset;
          if (back >= 0) candidates.push(Math.floor(merged[back].top), Math.ceil(merged[back].bottom));
          if (offset > 0 && fwd < merged.length) candidates.push(Math.floor(merged[fwd].top), Math.ceil(merged[fwd].bottom));
          let chosen: number | null = null;
          for (const candidate of candidates) {
            if (candidate <= top + Math.max(1, minimum * 0.5) || candidate > ideal) continue;
            if (cutsTextLine(candidate)) continue;
            if (chosen === null || candidate > chosen) chosen = candidate;
          }
          if (chosen !== null) { fallback = chosen; break; }
        }
      }
      if (fallback !== null) end = fallback;
    }
    // Never merge a tiny tail beyond idealHeight; a small tail may be its own final slice.
    end = Math.min(sourceHeight, end, top + idealHeight);
    if (end - top <= 1e-6) {
      end = Math.min(sourceHeight, top + Math.min(idealHeight, Math.max(1, idealHeight)));
      if (end - top <= 1e-6) break;
    }
    const cutSpans = countCutSpans(end);
    if (cutSpans > 0) linesCut += cutSpans;
    slices.push({ top, height: end - top });
    top = end;
  }
  if (sourceHeight - top <= 0.01) top = sourceHeight;
  return { slices, truncated: top < sourceHeight - 0.5, linesCut };
}

export interface StructuredText {
  type: "text";
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
  bold: boolean;
  italic: boolean;
  color: string;
}
export interface StructuredImage {
  type: "image";
  ref: string;
  x: number;
  y: number;
  width: number;
  height: number;
  role: "image" | "icon" | "fallback";
  fit: "fill" | "cover" | "contain";
  radius: number;
}
export interface StructuredRect {
  type: "rect";
  x: number;
  y: number;
  width: number;
  height: number;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  radius: number;
}
export type StructuredElement = StructuredText | StructuredImage | StructuredRect;

export interface SourceRect { x: number; y: number; width: number; height: number }
export type StructuredAction = { type: "uri"; uri: string } | { type: "goto"; destination: string };
export interface StructuredLink {
  fragments: SourceRect[];
  action: StructuredAction;
  description: string;
}
export interface StructuredDestination { id: string; y: number }
export interface CapturedDocumentLink {
  fragments: SourceRect[];
  action: StructuredAction;
  description: string;
}
export interface CapturedDestination { id: string; y: number }
export interface StructuredLinkPages {
  links: StructuredLink[][];
  destinations: StructuredDestination[][];
  truncated: boolean;
}

interface OrderedElement { order: number; element: StructuredElement }
interface FallbackTask {
  element: Element;
  ref: string;
  decorationOnly: boolean;
  complex: boolean;
}

function rounded(value: number): number { return Math.round(value * 1000) / 1000; }
function checkpoint(options: CaptureOptions): void {
  if (options.shouldCancel?.()) throw new Error("CANCELLED");
}

function intersects(element: StructuredElement, slice: VisualSlice): boolean {
  return element.y < slice.top + slice.height && element.y + element.height > slice.top;
}

/**
 * Assign browser-space elements to A4-shaped slices. Text belongs to the slice containing
 * its line centre; images and decorations may continue across a boundary and are clipped
 * by the native renderer without rescaling or becoming a page screenshot.
 */
export function layoutStructuredElements(
  elements: StructuredElement[],
  slices: VisualSlice[],
  sourceWidth = Number.POSITIVE_INFINITY,
): { pages: StructuredElement[][]; truncated: boolean } {
  const pages = slices.map(() => [] as StructuredElement[]);
  const encoder = new TextEncoder();
  let truncated = false;
  let total = 0;
  let characters = 0;
  let jsonBytes = 0;
  let budgetExhausted = false;
  if (!slices.length) return { pages, truncated: elements.length > 0 };

  const firstSliceAfterBottom = (bottomExclusive: number): number => {
    let lo = 0, hi = slices.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (slices[mid].top + slices[mid].height <= bottomExclusive) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const sliceForCenter = (center: number): number => {
    const index = firstSliceAfterBottom(center);
    return index;
  };

  for (const element of elements) {
    if (budgetExhausted) break;
    if (![element.x, element.y, element.width, element.height].every(Number.isFinite) ||
      element.width <= 0 || element.height <= 0) { truncated = true; continue; }
    // Horizontal canvas intersection applies to every element type and precedes all quotas.
    const left = Math.max(0, element.x);
    const right = Math.min(sourceWidth, element.x + element.width);
    if (right - left < 0.01) continue; // Fully off-canvas: not visible and never consumes budget.
    const baseX = rounded(left);
    const baseWidth = rounded(right - left);
    if (baseWidth <= 0 || baseX >= sourceWidth) continue;

    const isText = element.type === "text";
    let textValue = "";
    if (isText) {
      textValue = truncateUtf16(element.type === "text" ? element.text : "", MAX_STRUCTURED_TEXT_LINE_CHARS);
      if (element.type === "text" && element.text.length > MAX_STRUCTURED_TEXT_LINE_CHARS) truncated = true;
      if (!textValue.trim()) { truncated = true; continue; }
    }

    let indices: number[] = [];
    if (isText) {
      const center = element.y + element.height / 2;
      const index = sliceForCenter(center);
      const slice = slices[index];
      if (slice && center >= slice.top && center < slice.top + slice.height) indices = [index];
    } else {
      const startIndex = firstSliceAfterBottom(element.y);
      for (let index = startIndex; index < slices.length; index++) {
        const slice = slices[index];
        if (!intersects(element, slice)) continue;
        indices.push(index);
      }
    }
    if (!indices.length) continue;
    const template: StructuredElement = isText
      ? { ...element, text: textValue, x: baseX, width: baseWidth, y: 0 } as StructuredElement
      : { ...element, x: baseX, width: baseWidth, y: 0 } as StructuredElement;
    const templateBytes = encoder.encode(JSON.stringify(template)).length + 1;

    for (const index of indices) {
      if (budgetExhausted) break;
      const slice = slices[index];
      if (element.type === "image" && indices.length > 1) {
        // Never paint a hair-thin cross-page image remnant (a few pixels of scrim/edge) as a stray
        // bar at the top or bottom of an adjacent slice.
        const visibleH = Math.min(element.y + element.height, slice.top + slice.height) - Math.max(element.y, slice.top);
        if (visibleH < Math.max(2, Math.min(16, element.height * 0.08))) continue;
      }
      if (pages[index].length >= MAX_STRUCTURED_ELEMENTS_PER_PAGE) { truncated = true; continue; }
      if (total >= MAX_STRUCTURED_ELEMENTS || characters >= MAX_STRUCTURED_TEXT_CHARS) {
        truncated = true; budgetExhausted = true; break;
      }
      const placed = { ...template, y: rounded(element.y - slice.top) } as StructuredElement;
      const textLen = placed.type === "text" ? placed.text.length : 0;
      const bytes = templateBytes - 1 + String(placed.y).length;
      if ((placed.type === "text" && characters + textLen > MAX_STRUCTURED_TEXT_CHARS) ||
        jsonBytes + bytes > MAX_STRUCTURED_JSON_BYTES) {
        truncated = true; budgetExhausted = true; break;
      }
      pages[index].push(placed);
      total++;
      jsonBytes += bytes;
      characters += textLen;
    }
  }
  return { pages, truncated };
}

/** Clip each real anchor line box to its A4 source slice; never emit one giant bounding box. */
export function layoutStructuredLinks(
  captured: CapturedDocumentLink[],
  capturedDestinations: CapturedDestination[],
  slices: VisualSlice[],
  sourceWidth: number,
  options?: SlicePlanOptions,
): StructuredLinkPages {
  const links = slices.map(() => [] as StructuredLink[]);
  const destinations = slices.map(() => [] as StructuredDestination[]);
  const check = () => { if (options?.shouldCancel?.()) throw new Error("CANCELLED"); };
  const mergeOverlapping = (items: SourceRect[]): SourceRect[] => {
    const result: SourceRect[] = [];
    for (const item of items) {
      let cur = { ...item };
      let merged = true;
      while (merged) {
        merged = false;
        for (let i = result.length - 1; i >= 0; i--) {
          const kept = result[i];
          const iw = Math.min(kept.x + kept.width, cur.x + cur.width) - Math.max(kept.x, cur.x);
          const ih = Math.min(kept.y + kept.height, cur.y + cur.height) - Math.max(kept.y, cur.y);
          const curArea = cur.width * cur.height;
          const keptArea = kept.width * kept.height;
          const curCenter = cur.x + cur.width / 2;
          const keptCenter = kept.x + kept.width / 2;
          const centerInside = (curCenter >= kept.x && curCenter <= kept.x + kept.width) ||
            (keptCenter >= cur.x && keptCenter <= cur.x + cur.width);
          const nearDuplicate = iw > 0.5 && ih > 0.5 &&
            (iw * ih >= 0.8 * Math.min(keptArea, curArea) ||
              (ih >= 0.75 * Math.min(kept.height, cur.height) && centerInside));
          if (nearDuplicate) {
            const left = Math.min(kept.x, cur.x);
            const top = Math.min(kept.y, cur.y);
            const right = Math.max(kept.x + kept.width, cur.x + cur.width);
            const bottom = Math.max(kept.y + kept.height, cur.y + cur.height);
            cur = { x: rounded(left), y: rounded(top), width: rounded(right - left), height: rounded(bottom - top) };
            result.splice(i, 1);
            merged = true;
          }
        }
      }
      result.push(cur);
    }
    return result;
  };
  if (!slices.length) return { links, destinations, truncated: captured.length > 0 || capturedDestinations.length > 0 };
  let truncated = false;
  let linkCount = 0;
  let fragmentCount = 0;
  const seenKeys = slices.map(() => new Set<string>());
  for (let li = 0; li < captured.length; li++) {
    if ((li & 63) === 0) check();
    const link = captured[li];
    if (linkCount >= MAX_STRUCTURED_LINKS) { truncated = true; break; }
    const fragments = slices.map(() => [] as SourceRect[]);
    for (const fragment of link.fragments) {
      if (![fragment.x, fragment.y, fragment.width, fragment.height].every(Number.isFinite) || fragment.width <= 0 || fragment.height <= 0) continue;
      for (let index = 0; index < slices.length; index++) {
        const slice = slices[index];
        const left = Math.max(0, fragment.x);
        const right = Math.min(sourceWidth, fragment.x + fragment.width);
        const top = Math.max(slice.top, fragment.y);
        const bottom = Math.min(slice.top + slice.height, fragment.y + fragment.height);
        // Drop sub-pixel boundary slivers created by slicing; native also enforces pt thresholds.
        if (right - left < 1 || bottom - top < 1) continue;
        if (fragments[index].length >= MAX_LINK_FRAGMENTS_PER_LINK || fragmentCount >= MAX_STRUCTURED_FRAGMENTS) {
          truncated = true;
          continue;
        }
        fragments[index].push({
          x: rounded(left), y: rounded(top - slice.top),
          width: rounded(right - left), height: rounded(bottom - top),
        });
        fragmentCount++;
      }
    }
    fragments.forEach((rawItems, index) => {
      if (!rawItems.length) return;
      const merged = mergeOverlapping(rawItems);
      if (merged.length > MAX_LINK_FRAGMENTS_PER_LINK) truncated = true;
      const items = merged.slice(0, MAX_LINK_FRAGMENTS_PER_LINK);
      if (!items.length) return;
      if (linkCount >= MAX_STRUCTURED_LINKS || links[index].length >= MAX_STRUCTURED_LINKS_PER_PAGE) { truncated = true; return; }
      const key = `${JSON.stringify(link.action)}\n${JSON.stringify(items)}`;
      if (seenKeys[index].has(key)) return;
      seenKeys[index].add(key);
      links[index].push({ fragments: items, action: link.action, description: link.description });
      linkCount++;
    });
  }

  let placedDestinations = 0;
  const seenDestinationIds = new Set<string>();
  for (let di = 0; di < capturedDestinations.length; di++) {
    if ((di & 63) === 0) check();
    const destination = capturedDestinations[di];
    if (placedDestinations >= MAX_STRUCTURED_DESTINATIONS) { truncated = true; break; }
    if (!destination || typeof destination.id !== "string" || !Number.isFinite(destination.y)) { truncated = true; continue; }
    if (seenDestinationIds.has(destination.id)) continue; // Native requires globally unique destination ids.
    let index = slices.findIndex(slice => destination.y >= slice.top && destination.y < slice.top + slice.height);
    if (index < 0) index = destination.y < 0 ? 0 : slices.length - 1;
    if (destinations[index].length >= MAX_STRUCTURED_DESTINATIONS_PER_PAGE) { truncated = true; continue; }
    seenDestinationIds.add(destination.id);
    const y = Math.max(0, Math.min(slices[index].height, destination.y - slices[index].top));
    destinations[index].push({ id: destination.id, y: rounded(y) });
    placedDestinations++;
  }

  // Final destination set is authoritative: never leave a goto pointing at a dropped target.
  const keptDestinationIds = new Set(destinations.flat().map(destination => destination.id));
  for (let index = 0; index < links.length; index++) {
    const before = links[index].length;
    links[index] = links[index].filter(link => link.action.type !== "goto" || keptDestinationIds.has(link.action.destination));
    if (links[index].length !== before) truncated = true;
  }
  return { links, destinations, truncated };
}

interface CollectedLinks {
  links: CapturedDocumentLink[];
  destinations: CapturedDestination[];
  skipped: number;
  truncated: boolean;
}

/** Percent-encode anything outside java.net.URI's accepted ASCII grammar; never fail the page for one bad href. */
const URI_ALLOWED_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~:/?#@!$&'()*+,;=[]";
export function toNativeUri(url: URL): string | null {
  if (!["http:", "https:"].includes(url.protocol) || !url.host || url.username || url.password) return null;
  let href = url.href;
  try {
    let out = "";
    for (let i = 0; i < href.length; i++) {
      const code = href.charCodeAt(i);
      const ch = href[i];
      if (ch === "%") {
        if (/^[0-9A-Fa-f]{2}$/.test(href.slice(i + 1, i + 3))) { out += href.slice(i, i + 3); i += 2; }
        else out += "%25";
        continue;
      }
      if (code < 128 && URI_ALLOWED_CHARS.includes(ch)) { out += ch; continue; }
      const cp = href.codePointAt(i)!;
      if (cp > 0xffff) i++;
      if (cp >= 0xd800 && cp <= 0xdfff) return null; // lone surrogate
      out += encodeURIComponent(String.fromCodePoint(cp));
    }
    href = out;
  } catch { return null; }
  if (!href || href.length > MAX_LINK_URI_CHARS || /[\u0000-\u0020\u007f]/.test(href)) return null;
  return href;
}

export function cleanLinkDescription(raw: string): string {
  const cleaned = raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
  let out = "";
  for (const ch of cleaned) {
    if (out.length + ch.length > 500) break;
    out += ch;
  }
  return out;
}

function withoutHash(url: URL): string {
  const copy = new URL(url.href);
  copy.hash = "";
  return copy.href;
}

/** Resolve anchors in the browser, but never dereference their targets. */
export function collectStructuredLinks(
  document: Document,
  view: Window,
  sourceWidth: number,
  sourceHeight: number,
  options: CaptureOptions = {},
): CollectedLinks {
  const links: CapturedDocumentLink[] = [];
  const destinations: CapturedDestination[] = [];
  const destinationTargets = new Map<Element, string>();
  let skipped = 0;
  let truncated = false;
  let fragments = 0;
  const documentUrl = new URL(document.location?.href || document.baseURI);
  const anchors = Array.from(document.querySelectorAll("a[href]"));
  for (const item of anchors) {
    checkpoint(options);
    const anchor = item as HTMLAnchorElement;
    if (options.omitElements?.has(anchor)) { skipped++; continue; }
    if (!visibleTextParent(anchor, view)) continue;
    const anchorStyle = view.getComputedStyle(anchor);
    if (anchorStyle.pointerEvents === "none" || anchor.getAttribute("aria-disabled") === "true") { skipped++; continue; }
    if (links.length >= MAX_STRUCTURED_LINKS || fragments >= MAX_STRUCTURED_FRAGMENTS) { truncated = true; break; }
    try {
      const raw = anchor.getAttribute("href")?.trim() || "";
      if (!raw || Array.from(raw).some(character => character.charCodeAt(0) <= 0x20 || character.charCodeAt(0) === 0x7f)) {
        skipped++;
        continue;
      }
      const url = new URL(raw, document.baseURI);
      let action: StructuredAction;
      if (url.hash.length > 1 && withoutHash(url) === withoutHash(documentUrl)) {
        let id: string;
        try { id = decodeURIComponent(url.hash.slice(1)); } catch { skipped++; continue; }
        const target = document.getElementById(id) || Array.from(document.getElementsByName(id))[0];
        if (!target || !visibleTextParent(target, view)) { skipped++; continue; }
        let destination = destinationTargets.get(target);
        if (!destination) {
          if (destinations.length >= MAX_STRUCTURED_DESTINATIONS) { truncated = true; skipped++; continue; }
          const targetRect = target.getBoundingClientRect();
          if (!Number.isFinite(targetRect.top)) { skipped++; continue; }
          destination = `dest-${destinationTargets.size}`;
          destinationTargets.set(target, destination);
          destinations.push({
            id: destination,
            y: rounded(Math.max(0, Math.min(sourceHeight, targetRect.top + view.scrollY))),
          });
        }
        action = { type: "goto", destination };
      } else {
        const uri = toNativeUri(url);
        if (!uri) { skipped++; continue; }
        action = { type: "uri", uri };
      }
      const clientRects = typeof anchor.getClientRects === "function" ? Array.from(anchor.getClientRects()) : [];
      const rectangles = clientRects.length ? clientRects : [anchor.getBoundingClientRect()];
      const lineFragments: SourceRect[] = [];
      const addFragment = (fragment: SourceRect): void => {
        // Browsers may report nested duplicate line boxes for one anchor (inline splits);
        // keep the outermost fragment and drop ones fully contained in it.
        for (const kept of lineFragments) {
          const contained = fragment.x >= kept.x - 0.5 && fragment.y >= kept.y - 0.5 &&
            fragment.x + fragment.width <= kept.x + kept.width + 0.5 &&
            fragment.y + fragment.height <= kept.y + kept.height + 0.5;
          if (contained) return;
        }
        for (let i = lineFragments.length - 1; i >= 0; i--) {
          const kept = lineFragments[i];
          const keptInside = kept.x >= fragment.x - 0.5 && kept.y >= fragment.y - 0.5 &&
            kept.x + kept.width <= fragment.x + fragment.width + 0.5 &&
            kept.y + kept.height <= fragment.y + fragment.height + 0.5;
          if (keptInside) lineFragments.splice(i, 1);
        }
        lineFragments.push(fragment);
        fragments++;
      };
      for (const rectangle of rectangles) {
        if (![rectangle.left, rectangle.top, rectangle.width, rectangle.height].every(Number.isFinite) ||
          rectangle.width <= 0 || rectangle.height <= 0) continue;
        let left = rectangle.left + view.scrollX;
        let top = rectangle.top + view.scrollY;
        let right = left + rectangle.width;
        let bottom = top + rectangle.height;
        // Match browser hit testing: an anchor's clickable region never exceeds an
        // overflow-clipped ancestor's box (off-canvas tabs/badges outside it are not clickable).
        let ancestor: Element | null = anchor.parentElement;
        while (ancestor) {
          const style = view.getComputedStyle(ancestor);
          const ox = style.overflowX || style.overflow || "";
          const oy = style.overflowY || style.overflow || "";
          const bounds = ancestor.getBoundingClientRect();
          if (bounds.width > 0 && bounds.height > 0) {
            const padLeft = bounds.left + (ancestor.clientLeft || 0);
            const padTop = bounds.top + (ancestor.clientTop || 0);
            const clientW = ancestor.clientWidth > 0 ? ancestor.clientWidth : bounds.width;
            const clientH = ancestor.clientHeight > 0 ? ancestor.clientHeight : bounds.height;
            if (ox && ox !== "visible") {
              left = Math.max(left, padLeft + view.scrollX);
              right = Math.min(right, padLeft + clientW + view.scrollX);
            }
            if (oy && oy !== "visible") {
              top = Math.max(top, padTop + view.scrollY);
              bottom = Math.min(bottom, padTop + clientH + view.scrollY);
            }
          }
          if (ancestor === document.body) break;
          ancestor = ancestor.parentElement;
        }
        left = Math.max(0, left);
        top = Math.max(0, top);
        right = Math.min(sourceWidth, right);
        bottom = Math.min(sourceHeight, bottom);
        const width = right - left;
        const height = bottom - top;
        if (width < 2 || height < 4) continue;
        if (lineFragments.length >= MAX_LINK_FRAGMENTS_PER_LINK || fragments >= MAX_STRUCTURED_FRAGMENTS) {
          truncated = true;
          break;
        }
        addFragment({ x: rounded(left), y: rounded(top), width: rounded(width), height: rounded(height) });
      }
      if (!lineFragments.length) { skipped++; continue; }
      links.push({
        fragments: lineFragments,
        action,
        description: cleanLinkDescription(anchor.getAttribute("aria-label") || anchor.textContent || ""),
      });
    } catch { skipped++; }
  }
  return { links, destinations, skipped, truncated };
}

/** Parse computed CSS colors into Android's #RRGGBB or #AARRGGBB notation. */
let sharedColorContext: CanvasRenderingContext2D | null | undefined;
const modernColorCache = new Map<string, string | null>();

function modernCssColorFallback(input: string): string | null {
  if (modernColorCache.has(input)) return modernColorCache.get(input) ?? null;
  let result: string | null = null;
  try {
    const doc = (globalThis as { document?: Document }).document;
    if (doc) {
      if (sharedColorContext === undefined) {
        const canvas = doc.createElement("canvas");
        canvas.width = 1;
        canvas.height = 1;
        sharedColorContext = canvas.getContext("2d", { willReadFrequently: true });
      }
      const ctx = sharedColorContext;
      if (ctx) {
        ctx.fillStyle = "#000000";
        ctx.fillStyle = input;
        // Reject inputs the canvas parser ignored (fillStyle stays #000000 or prior value):
        // set a sentinel first to distinguish invalid strings from valid black.
        ctx.fillStyle = "#010203";
        ctx.fillStyle = input;
        if (ctx.fillStyle === "#010203" && input.replace(/\s+/g, "").toLowerCase() !== "#010203") {
          modernColorCache.set(input, null);
          return null;
        }
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillRect(0, 0, 1, 1);
        const pixels = ctx.getImageData(0, 0, 1, 1).data;
        const alpha = pixels[3];
        if (alpha !== 0) {
          const hex = (n: number) => n.toString(16).padStart(2, "0");
          const rgb = `${hex(pixels[0])}${hex(pixels[1])}${hex(pixels[2])}`;
          result = (alpha === 255 ? `#${rgb}` : `#${hex(alpha)}${rgb}`).toUpperCase();
        }
      }
    }
  } catch { result = null; }
  if (modernColorCache.size >= 2048) modernColorCache.clear();
  modernColorCache.set(input, result);
  return result;
}

/** Parse computed CSS colors into Android's #RRGGBB or #AARRGGBB notation. */
export function androidColor(value: string): string | null {
  const input = value.trim().toLowerCase();
  if (!input || input === "transparent") return null;
  const short = /^#([0-9a-f]{3,4})$/i.exec(input);
  if (short) {
    const digits = short[1].split("").map(character => character + character).join("");
    return androidColor(`#${digits}`);
  }
  const hex = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(input);
  if (hex) return hex[2] ? `#${hex[2]}${hex[1]}`.toUpperCase() : `#${hex[1]}`.toUpperCase();
  const rgb = /^rgba?\(\s*([^)]*)\)$/.exec(input);
  if (!rgb) return modernCssColorFallback(value.trim());
  const parts = rgb[1].split(/[\s,\/]+/).filter(Boolean);
  if (parts.length < 3) return null;
  const channel = (part: string): number | null => {
    const number = Number.parseFloat(part);
    if (!Number.isFinite(number)) return null;
    return Math.round(Math.max(0, Math.min(255, part.endsWith("%") ? number * 255 / 100 : number)));
  };
  const channels = parts.slice(0, 3).map(channel);
  if (channels.some(channel => channel === null)) return null;
  let alpha = 255;
  if (parts.length >= 4) {
    const parsed = Number.parseFloat(parts[3]);
    if (!Number.isFinite(parsed)) return null;
    alpha = Math.round(Math.max(0, Math.min(1, parts[3].endsWith("%") ? parsed / 100 : parsed)) * 255);
  }
  if (alpha === 0) return null;
  const hexChannel = (number: number): string => number.toString(16).padStart(2, "0");
  const color = (channels as number[]).map(hexChannel).join("");
  return alpha === 255 ? `#${color}`.toUpperCase() : `#${hexChannel(alpha)}${color}`.toUpperCase();
}

function decoration(element: Element, style: CSSStyleDeclaration, rect: DOMRect, view: Window): StructuredRect[] {
  const x = rect.left + view.scrollX;
  const y = rect.top + view.scrollY;
  const base = { x: rounded(x), y: rounded(y), width: rounded(rect.width), height: rounded(rect.height) };
  const fill = androidColor(style.backgroundColor);
  const radius = Math.max(0, Number.parseFloat(style.borderTopLeftRadius) || 0);
  const widths = [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth]
    .map(value => Math.max(0, Number.parseFloat(value) || 0));
  const colors = [style.borderTopColor, style.borderRightColor, style.borderBottomColor, style.borderLeftColor]
    .map(androidColor);
  const styles = [style.borderTopStyle, style.borderRightStyle, style.borderBottomStyle, style.borderLeftStyle];
  const visibleBorders = widths.map((width, index) => ({ width, color: colors[index], style: styles[index] }))
    .filter(border => border.width > 0 && border.color && border.style !== "none" && border.style !== "hidden");
  if (!visibleBorders.length) return fill ? [{ type: "rect", ...base, fill, radius }] : [];
  const uniform = visibleBorders.length === 4 && widths.every(width => width === widths[0]) &&
    colors.every(color => color === colors[0]) && styles.every(value => value === "solid");
  if (uniform) {
    return [{ type: "rect", ...base, ...(fill ? { fill } : {}), stroke: colors[0]!, strokeWidth: widths[0], radius }];
  }
  const output: StructuredRect[] = fill ? [{ type: "rect", ...base, fill, radius }] : [];
  const sides = [
    { x, y, width: rect.width, height: widths[0], color: colors[0] },
    { x: x + rect.width - widths[1], y, width: widths[1], height: rect.height, color: colors[1] },
    { x, y: y + rect.height - widths[2], width: rect.width, height: widths[2], color: colors[2] },
    { x, y, width: widths[3], height: rect.height, color: colors[3] },
  ];
  sides.forEach((side, index) => {
    if (widths[index] <= 0 || !side.color || styles[index] === "none" || styles[index] === "hidden") return;
    output.push({
      type: "rect", x: rounded(side.x), y: rounded(side.y), width: rounded(side.width),
      height: rounded(side.height), fill: side.color, radius: 0,
    });
  });
  return output;
}

function imageFit(style: CSSStyleDeclaration): "fill" | "cover" | "contain" {
  return style.objectFit === "cover" || style.objectFit === "contain" ? style.objectFit : "fill";
}

function isInFixedTree(element: Element, view: Window): boolean {
  let current: Element | null = element;
  while (current) {
    if (view.getComputedStyle(current).position === "fixed") return true;
    if (current === element.ownerDocument.body) break;
    current = current.parentElement;
  }
  return false;
}

/**
 * Keep image+text cards atomic across page slices so a cover thumbnail is never separated from
 * its title on the next page. Anchors wrapping a real thumbnail plus text, and article/list-item
 * cards of similar shape, become vertical keep-together intervals merged by the slice planner.
 * Overlay text line bottoms (e.g. play counts inside a cover) can therefore no longer drag a cut
 * into the bottom few pixels of a card's cover image.
 */
export function collectCardKeepSpans(
  document: Document,
  view: Window,
  sourceWidth: number,
  sourceHeight: number,
  idealHeight: number,
  options: CaptureOptions = {},
): Array<{ top: number; bottom: number }> {
  const spans: Array<{ top: number; bottom: number }> = [];
  const candidates = Array.from(document.body.querySelectorAll("a[href], article, li")).slice(0, 4000);
  for (const el of candidates) {
    checkpoint(options);
    if (options.omitElements?.has(el) || el.matches(OWN_UI) || el.closest(OWN_UI)) continue;
    if (!visibleTextParent(el, view) || isInFixedTree(el, view)) continue;
    const rect = el.getBoundingClientRect();
    if (!(rect.width >= sourceWidth * 0.18 && rect.height >= 44 && rect.height <= idealHeight * 0.85)) continue;
    if (el.querySelector("article") || (el.tagName === "LI" && el.querySelector("ul, ol"))) continue;
    if (el.querySelectorAll("img").length > 12) continue;
    const imgs = Array.from(el.querySelectorAll("img, video")).slice(0, 16);
    const hasThumbnail = imgs.some(img => {
      const ir = img.getBoundingClientRect();
      return ir.width >= 32 && ir.height >= 32 && ir.width * ir.height >= 4096;
    });
    if (!hasThumbnail) continue;
    if ((el.textContent || "").replace(/\s+/g, "").length < 2) continue;
    const top = Math.max(0, Math.min(sourceHeight, rect.top + view.scrollY));
    const bottom = Math.max(0, Math.min(sourceHeight, rect.bottom + view.scrollY));
    if (bottom - top >= 44) spans.push({ top: rounded(top), bottom: rounded(bottom) });
  }
  return spans;
}

/**
 * Small `position: fixed` pills/bars anchored in the lower half of the viewport (such as an
 * "Open in App" download nag) permanently cover in-flow cards/paragraphs in a static PDF.
 * Identify only narrow, non-navigation, non-form floating overlays that visibly overlap flow
 * content; top headers, nav bars and toolbars are never removed.
 */
export function findOverlappingFixedOverlays(
  document: Document,
  view: Window,
  maxCandidates = 40,
): Element[] {
  const found: Element[] = [];
  if (!document.body) return found;
  const vh = view.innerHeight || 768;
  const vw = view.innerWidth || 1024;
  const fixedRoots: Element[] = [];
  const all = Array.from(document.body.querySelectorAll("*"));
  for (let i = 0; i < all.length && fixedRoots.length < 400; i++) {
    const el = all[i];
    if (el.matches(OWN_UI) || el.closest(OWN_UI)) continue;
    if (view.getComputedStyle(el).position !== "fixed") continue;
    let parent: Element | null = el.parentElement;
    let nested = false;
    while (parent && parent !== document.body) {
      if (view.getComputedStyle(parent).position === "fixed") { nested = true; break; }
      parent = parent.parentElement;
    }
    if (!nested) fixedRoots.push(el);
  }

  const overlapsFlowContent = (el: Element, rect: DOMRect): boolean => {
    if (typeof document.elementsFromPoint === "function") {
      for (const fraction of [0.2, 0.5, 0.8]) {
        const x = rect.left + rect.width * fraction;
        const y = rect.top + rect.height / 2;
        if (x < 0 || x > vw || y < 0 || y > vh) continue;
        const stack = document.elementsFromPoint(x, y);
        for (const hit of stack) {
          if (hit === el || el.contains(hit)) continue;
          if (hit.closest && hit.closest(OWN_UI)) continue;
          if (isInFixedTree(hit, view)) continue; // another floating fixed layer above us
          return Boolean((hit.textContent || "").trim().length > 0 ||
            hit.tagName === "IMG" || hit.tagName === "VIDEO" || hit.querySelector("img, video"));
        }
      }
    }
    // Geometric fallback (test DOMs without layout hit-testing, or empty hit stacks).
    const imgs = Array.from(document.querySelectorAll("img")).slice(0, 400);
    const area = Math.max(1, rect.width * rect.height);
    for (const img of imgs) {
      if (el.contains(img) || isInFixedTree(img, view)) continue;
      const ir = img.getBoundingClientRect();
      const iw = Math.min(rect.right, ir.right) - Math.max(rect.left, ir.left);
      const ih = Math.min(rect.bottom, ir.bottom) - Math.max(rect.top, ir.top);
      if (iw > 0 && ih > 0 && iw * ih >= 0.15 * area) return true;
    }
    return false;
  };

  for (const el of fixedRoots.slice(0, Math.max(0, maxCandidates))) {
    const rect = el.getBoundingClientRect();
    if (!(rect.width > 0 && rect.height > 0 && rect.height <= Math.min(96, vh * 0.16) &&
      rect.top >= vh * 0.5 && rect.width <= vw * 0.95)) continue;
    if (el.matches("nav,header,footer,[role='navigation'],[role='search'],[role='toolbar'],form") ||
      el.querySelector("nav,[role='navigation'],form,input,textarea,select")) continue;
    if (overlapsFlowContent(el, rect)) found.push(el);
  }
  return found;
}

export async function captureStructuredDocument(document: Document, options: CaptureOptions = {}): Promise<ExtractionResult> {
  const view = document.defaultView;
  if (!view || !document.body) throw new Error("EMPTY_PAGE");
  checkpoint(options);
  const width = Math.ceil(Math.max(document.documentElement.scrollWidth, document.body.scrollWidth, view.innerWidth));
  const bodyRect = document.body.getBoundingClientRect();
  const height = Math.ceil(Math.max(document.body.scrollHeight, bodyRect.bottom + view.scrollY));
  if (width < 16 || height < 1) throw new Error("EMPTY_PAGE");
  if (width > 8192 || height > 2_000_000) throw new Error("TOO_LARGE");
  const idealHeight = width * (options.contentRatio || 746 / 499);
  const boundaryHints = boundariesOf(document, width, options.contentRatio);
  const warnings: string[] = [];

  const records: OrderedElement[] = [];
  const images: PendingImage[] = [];
  const refsByUrl = new Map<string, string>();
  const resources: ExtractionResult["contract"]["resources"] = {};
  const fallbackTasks: FallbackTask[] = [];
  let order = 0;
  let nodes = 0;
  let truncatedText = false;
  let unsupported = 0;
  let fallbackOverflow = 0;
  const record = (element: StructuredElement): void => { records.push({ order: order++, element }); };
  const sourceUrl = document.location?.href || document.baseURI || "";

  const htmlFill = androidColor(view.getComputedStyle(document.documentElement).backgroundColor);
  if (htmlFill) record({ type: "rect", x: 0, y: 0, width, height, fill: htmlFill, radius: 0 });

  const addImage = (element: Element, url: string, role: "image" | "icon" | "fallback", style: CSSStyleDeclaration): void => {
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
      type: "image", ref, x: rounded(rect.left + view.scrollX), y: rounded(rect.top + view.scrollY),
      width: rounded(rect.width), height: rounded(rect.height), role, fit: imageFit(style),
      radius: Math.max(0, Number.parseFloat(style.borderTopLeftRadius) || 0),
    });
  };

  const addFallback = (element: Element, role: "icon" | "fallback", decorationOnly: boolean, complex: boolean): void => {
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    if (fallbackTasks.length >= MAX_LOCAL_FALLBACKS) { fallbackOverflow++; return; }
    const style = view.getComputedStyle(element);
    const ref = `img://${role}-${fallbackTasks.length}`;
    fallbackTasks.push({ element, ref, decorationOnly, complex });
    record({
      type: "image", ref, x: rounded(rect.left + view.scrollX), y: rounded(rect.top + view.scrollY),
      width: rounded(rect.width), height: rounded(rect.height), role, fit: "fill",
      radius: Math.max(0, Number.parseFloat(style.borderTopLeftRadius) || 0),
    });
  };

  const omittedFixedOverlays = findOverlappingFixedOverlays(document, view);
  const omittedNodes = new WeakSet<Element>();
  let omittedNodeBudget = 5000;
  for (const root of omittedFixedOverlays) {
    omittedNodes.add(root);
    for (const sub of root.querySelectorAll("*")) {
      if (omittedNodeBudget-- <= 0) break;
      omittedNodes.add(sub);
    }
  }

  const walker = document.createTreeWalker(document.body, 1 | 4 /* element and text nodes */);
  let current = walker.nextNode();
  while (current) {
    checkpoint(options);
    if (++nodes > MAX_DOM_NODES) { truncatedText = true; break; }
    if (current.nodeType === view.Node.TEXT_NODE) {
      const text = current as Text;
      const parent = text.parentElement;
      if (!parent || omittedNodes.has(parent) || !(text.textContent || "").trim() || parent.closest("svg,canvas,script,style,noscript,iframe,object,embed") ||
        !visibleTextParent(parent, view)) { current = walker.nextNode(); continue; }
      const style = view.getComputedStyle(parent);
      if (style.writingMode && style.writingMode !== "horizontal-tb") { truncatedText = true; current = walker.nextNode(); continue; }
      const fontSize = Number.parseFloat(style.fontSize);
      if (!Number.isFinite(fontSize) || fontSize < 1) { current = walker.nextNode(); continue; }
      if (fontSize > 512) { truncatedText = true; current = walker.nextNode(); continue; }
      const laidOut = textNodeLines(document, text, options);
      if (!laidOut.complete) truncatedText = true;
      const weight = Number.parseInt(style.fontWeight, 10);
      const bold = /bold/i.test(style.fontWeight) || (Number.isFinite(weight) && weight >= 600);
      const color = androidColor(style.color) || "#111111";
      for (const line of laidOut.lines) {
        const lineText = truncateUtf16(line.text, MAX_STRUCTURED_TEXT_LINE_CHARS);
        if (lineText.length !== line.text.length) truncatedText = true;
        if (!lineText.trim()) continue;
        record({
          type: "text", text: lineText, x: rounded(line.rect.left + view.scrollX),
          y: rounded(line.rect.top + view.scrollY), width: rounded(line.rect.width), height: rounded(line.rect.height),
          fontSize, bold, italic: /italic|oblique/i.test(style.fontStyle), color,
        });
      }
      current = walker.nextNode();
      continue;
    }

    const element = current as Element;
    const tag = element.tagName.toUpperCase();
    if (omittedNodes.has(element) || element.matches(OWN_UI) || element.closest(OWN_UI) || element.parentElement?.closest("svg,canvas") ||
      element.closest("[hidden],[inert],script,style,noscript,iframe,object,embed") ||
      !visibleTextParent(element, view)) { current = walker.nextNode(); continue; }
    const rect = element.getBoundingClientRect();
    const style = view.getComputedStyle(element);
    if (tag === "IMG") {
      const source = imageSource(element as HTMLImageElement);
      if (!source) warnings.push("已跳过无有效地址的占位图片");
      else {
        try { addImage(element, new URL(source, sourceUrl).href, "image", style); }
        catch { warnings.push("已跳过地址无效的图片"); }
      }
    } else if (tag === "VIDEO") {
      const poster = (element as HTMLVideoElement).poster;
      if (poster) {
        try { addImage(element, new URL(poster, sourceUrl).href, "image", style); }
        catch { unsupported++; }
      } else unsupported++;
    } else if (tag === "SVG") addFallback(element, "icon", false, false);
    else if (tag === "CANVAS") addFallback(element, "fallback", false, true);
    else if (["IFRAME", "OBJECT", "EMBED"].includes(tag)) unsupported++;
    else if (rect.width > 0 && rect.height > 0) {
      const complex = Boolean((style.backgroundImage && style.backgroundImage !== "none") ||
        (style.clipPath && style.clipPath !== "none") || (style.maskImage && style.maskImage !== "none"));
      if (complex) addFallback(element, "fallback", true, true);
      else decoration(element, style, rect, view).forEach(record);
    }
    current = walker.nextNode();
  }

  // Materialize only the marked icons/fallback regions with bounded concurrency.
  let cursor = 0;
  let failedFallbacks = 0;
  let complexFallbacks = 0;
  let totalCharacters = 0;
  const failedRefs = new Set<string>();
  const fallbackWarnings: string[] = [];
  let fatal = false;
  let budgetStopped = false;
  const worker = async (): Promise<void> => {
    while (!fatal && !budgetStopped && cursor < fallbackTasks.length) {
      checkpoint(options);
      const index = cursor++;
      const task = fallbackTasks[index];
      try {
        const resource = await rasterizeIndependentElement(document, task.element, {
          ...options, decorationOnly: task.decorationOnly,
        });
        if (totalCharacters + resource.data.length > MAX_TOTAL_IMAGE_CHARS) {
          // Stop starting new fallbacks but keep layout, text and already completed images.
          budgetStopped = true;
          failedRefs.add(task.ref);
          failedFallbacks++;
          break;
        }
        totalCharacters += resource.data.length;
        resources[task.ref] = resource;
        if (resource.warnings) for (const warning of resource.warnings) if (!fallbackWarnings.includes(warning)) fallbackWarnings.push(warning);
        if (task.complex) complexFallbacks++;
      } catch (error) {
        const code = error instanceof Error ? error.message : "UNKNOWN";
        // Only external cancellation is fatal; ELEMENT_TOO_LARGE and EMPTY_IMAGE skip just this element.
        if (code === "CANCELLED") { fatal = true; throw error; }
        failedRefs.add(task.ref);
        failedFallbacks++;
      } finally {
        options.onProgress?.(index + 1, fallbackTasks.length, "resources");
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, fallbackTasks.length) }, worker));
  const finalElements = records.filter(item => !(item.element.type === "image" && failedRefs.has(item.element.ref)))
    .sort((a, b) => a.order - b.order).map(item => item.element);
  if (!finalElements.length) throw new Error("EMPTY_PAGE");
  const textLineSpans = finalElements
    .filter((element): element is StructuredText => element.type === "text")
    .map(element => ({ top: element.y, bottom: element.y + element.height }));
  const cardKeepSpans = collectCardKeepSpans(document, view, width, height, idealHeight, { ...options, omitElements: omittedNodes });
  const keepSpans = [...textLineSpans, ...cardKeepSpans];
  const plan = planStructuredSlices(height, idealHeight, boundaryHints, options.maxPages ?? MAX_STRUCTURED_PAGES, keepSpans, options);
  if (!plan.slices.length) throw new Error("EMPTY_PAGE");
  if (plan.truncated) warnings.push("页面过长，结构化元素已达到页数上限");
  if (plan.linesCut) warnings.push(`${plan.linesCut} 处受保护文本行或卡片区间因缺少安全分页间隙被切分`);
  if (omittedFixedOverlays.length) warnings.push("已省略遮挡正文的悬浮固定引导条（如 App 下载悬浮按钮）");
  if (budgetStopped) warnings.push("局部图像资源达到总预算上限，已保留文本与已完成图像并跳过后续局部降级图");
  for (const warning of fallbackWarnings) warnings.push(warning);
  const laidOut = layoutStructuredElements(finalElements, plan.slices, width);
  const collectedLinks = collectStructuredLinks(document, view, width, height, { ...options, omitElements: omittedNodes });
  const linkLayout = layoutStructuredLinks(collectedLinks.links, collectedLinks.destinations, plan.slices, width, options);
  if (truncatedText || laidOut.truncated) warnings.push("可见元素过多或坐标不受支持，结构化内容已按安全上限截断");
  if (collectedLinks.skipped) warnings.push(`${collectedLinks.skipped} 个无效、不可见或不安全的链接已跳过`);
  if (collectedLinks.truncated || linkLayout.truncated) warnings.push("链接或内部目标超过安全上限，已按顺序截断");
  if (failedFallbacks) warnings.push(`${failedFallbacks} 个独立图标或局部降级区域无法读取，已跳过`);
  if (complexFallbacks) warnings.push(`${complexFallbacks} 处画布或复杂背景已按独立局部图像保留，未生成整页截图`);
  if (fallbackOverflow) warnings.push(`${fallbackOverflow} 处局部降级内容超过数量上限，已跳过`);
  if (unsupported) warnings.push(`${unsupported} 处嵌入内容无法安全拆分，已跳过`);

  return {
    contract: {
      contract: "pdf-blitzkrieg/page-content",
      version: 3,
      meta: {
        title: document.title.trim().slice(0, 300) || "Untitled",
        sourceUrl,
        createdAt: new Date().toISOString(),
        layout: "structured",
      },
      pages: laidOut.pages.map((elements, index) => ({ blocks: [{
        type: "layout", sourceWidth: width, sourceHeight: plan.slices[index].height, elements,
        links: linkLayout.links[index], destinations: linkLayout.destinations[index],
      }] })),
      resources,
    },
    images,
    warnings,
  };
}
