// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import { imageSource } from "./extractor";
import { revealAnimatedContent } from "./readiness";
import type { ExtractionResult, PendingImage } from "./extractor";
import {
  boundariesOf,
  capturePageWidth,
  contentClipBox,
  appendScrollPanelContinuationsForCapture,
  expandScrollablePanelsForCapture,
  visibleAriaHiddenTickerText,
  detectAriaHiddenContentTrap,
  expandClosedDetailsForCapture,
  isHorizontalClipShell,
  linearizeHorizontalRailsForCapture,
  rasterizeIndependentElement,
  textNodeLines,
  visibleAncestorClipBox,
  visibleDecorationParent,
  visibleElementClipBox,
  visibleTextParent,
  withExpandedPage,
} from "./visual";
import type { CaptureOptions, ElementClipBox, ScrollPanelContinuation, ScrollablePanelExpansion, VisualSlice } from "./visual";
import {
  DEFAULT_H_CAP, DEFAULT_P_CAP, applyCssTextTransform, buildDefaultEnvelope,
  cleanSingleLine, finalizeLosses, fingerprintText, normalizeFontGlyphs, normalizeHttpUrl, normalizeLinkActionUri, safeSourceUrl,
} from "./contract-v4";
import type { LayoutFormField, LayoutHeading, LossItem } from "./contract-v4";

export { detectAriaHiddenContentTrap, normalizedFallbackRootCss, visibleTextParent } from "./visual";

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
// Final per-link fragment hard cap matches Kotlin Contract.kt (64) and is enforced after merge.
const MAX_LINK_FRAGMENTS_PER_LINK = 64;
// OP-1.6: pre-merge raw fragment cap widened 8x so overlapping/near-duplicate blocks are not
// truncated before mergeOverlapping gets a chance to union them. The merged result is still
// sliced to MAX_LINK_FRAGMENTS_PER_LINK (64), so the native 64-fragment rejection can never fire.
const MAX_RAW_LINK_FRAGMENTS_PER_LINK = MAX_LINK_FRAGMENTS_PER_LINK * 8;
const MAX_STRUCTURED_DESTINATIONS = 5_000;
export const MAX_STRUCTURED_DESTINATIONS_PER_PAGE = 500;
const MAX_LINK_URI_CHARS = 8_192;
const MAX_STRUCTURED_TEXT_LINE_CHARS = 2_000;
const OWN_UI = "#pdf-blitzkrieg-generate,#pdf-blitzkrieg-style,#pdf-blitzkrieg-limitations";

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

export interface SlicePlanOptions {
  shouldCancel?: () => void;
  /**
   * Preferred-keep (soft) spans: cards/tiles that should stay whole when a safe gap exists, but
   * unlike text lines may be split when even elastic stretch cannot keep them within page limits.
   */
  softSpans?: Array<{ top: number; bottom: number; atomic?: boolean }>;
  /** Max normal elastic height above idealHeight (fraction; default 0.30 -> up to 1.30x ideal height). */
  elasticOverflowRatio?: number;
  /** Max elastic height allowed to complete a large card bottom on one page (default 0.45 -> 1.45x). */
  cardElasticOverflowRatio?: number;
  /** Soft target minimum page fill ratio for interior cuts (default 0.62; elastic balances trade-offs). */
  minFillRatio?: number;
  /** Exact slice boundaries (document y) that must terminate a page, e.g. clip + continuation split. */
  forcedBreaks?: number[];
  /**
   * Hard slice-height ceiling (document px). When set, elastic overflow is disabled (every slice
   * must fit a page at the constant width scale), a forced-break bonus may not exceed the cap,
   * and any remaining over-cap slice is split before returning. Native `structuredTransform`
   * then uses one width scale across every page instead of min(widthScale, heightScale) per slice.
   */
  hardCapHeight?: number;
}

/** Tall cards may still be split only when even aggressive elastic stretch cannot keep them whole. */
const SPLITTABLE_SOFT_SPAN_RATIO = 0.42;

/** Default normal elastic stretch (+40% height -> native uniform scale >= 1/1.4 of width scale). */
export const DEFAULT_ELASTIC_OVERFLOW_RATIO = 0.40;
/** Default extra elastic stretch for completing a large card bottom (+45% max). */
export const DEFAULT_CARD_ELASTIC_OVERFLOW_RATIO = 0.45;
/** Hard ceiling on slice.height / idealHeight anywhere in elastic pagination. */
export const MAX_ELASTIC_SLICE_RATIO = 1.45;

interface ElasticPlanConfig {
  sourceHeight: number;
  idealHeight: number;
  limit: number;
  sorted: number[];
  sortedSet: Set<number>;
  tinySlice: number;
  normalCap: number;
  maxCap: number;
  minFill: number;
  softTops: number[];
  softEdges: number[];
  forcedBreaks: number[];
  softBottomRounds: Map<number, number>;
  hardCapHeight: number | null;
  check: () => void;
  cutsTextLine: (c: number) => boolean;
  softCutInfo: (c: number) => { cuts: boolean; hasShort: boolean; count: number };
  countCutSpans: (c: number) => number;
}

interface ElasticEval {
  end: number;
  cost: number;
  forced: boolean;
}

interface ElasticPlanNode {
  pos: number;
  cost: number;
  prev: ElasticPlanNode | null;
  forced: boolean;
}

function clampFinite(value: number | undefined, fallback: number, min: number, max: number): number {
  const v = value === undefined || !Number.isFinite(value) ? fallback : value;
  return Math.max(min, Math.min(max, v));
}

function buildMergedProtectedSpans(protectedSpans: Array<{ top: number; bottom: number }>, sourceHeight: number): Array<{ top: number; bottom: number }> {
  const raw = protectedSpans
    .filter(span => Number.isFinite(span.top) && Number.isFinite(span.bottom) && span.bottom > span.top)
    .map(span => ({ top: Math.max(0, span.top), bottom: Math.min(sourceHeight, span.bottom) }))
    .filter(span => span.bottom > span.top)
    .sort((a, b) => a.top - b.top || a.bottom - b.bottom);
  const merged: Array<{ top: number; bottom: number }> = [];
  for (const span of raw) {
    const last = merged[merged.length - 1];
    if (last && span.top < last.bottom - 1e-6) last.bottom = Math.max(last.bottom, span.bottom);
    else merged.push({ ...span });
  }
  return merged;
}

function lowerBoundNum(values: number[], target: number): number {
  let lo = 0, hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (values[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function createTextLineCutTester(merged: Array<{ top: number; bottom: number }>): (candidate: number) => boolean {
  const mergedTops = merged.map(s => s.top);
  return (candidate: number): boolean => {
    if (!merged.length) return false;
    const index = lowerBoundNum(mergedTops, candidate) - 1;
    if (index < 0) return false;
    const interval = merged[index];
    return candidate > interval.top + 0.5 && candidate < interval.bottom - 0.5;
  };
}

function createSoftCutEvaluator(softRaw: Array<{ top: number; bottom: number; atomic?: boolean }>, softTops: number[], idealHeight: number) {
  return (candidate: number): { cuts: boolean; hasShort: boolean; count: number } => {
    let idx = lowerBoundNum(softTops, candidate - 0.5) - 1;
    let cuts = false, hasShort = false, count = 0, steps = 0;
    while (idx >= 0 && steps < 64) {
      const span = softRaw[idx];
      if (span.bottom - 0.5 <= candidate) {
        if (span.top + span.bottom < candidate - idealHeight) break;
        idx--; steps++;
        continue;
      }
      cuts = true;
      count++;
      if (span.atomic || span.bottom - span.top < idealHeight * SPLITTABLE_SOFT_SPAN_RATIO) hasShort = true;
      idx--; steps++;
    }
    return { cuts, hasShort, count };
  };
}

function capForSliceCut(top: number, end: number, cfg: ElasticPlanConfig): number {
  let capH = cfg.idealHeight * cfg.normalCap;
  const bottomSpanH = cfg.softBottomRounds.get(end);
  if (bottomSpanH !== undefined && bottomSpanH >= cfg.idealHeight * 0.35 && end > top + cfg.idealHeight - 1) {
    capH = cfg.idealHeight * cfg.maxCap;
  }
  if (cfg.hardCapHeight !== null) capH = Math.min(capH, cfg.hardCapHeight);
  return Math.min(cfg.sourceHeight, top + capH);
}

function evaluateSliceCandidate(top: number, rawEnd: number, isFinal: boolean, allowTextCut: boolean, cfg: ElasticPlanConfig): ElasticEval | null {
  const end = isFinal ? cfg.sourceHeight : Math.round(rawEnd);
  const h = end - top;
  if (h <= 0.5) return null;
  if (isFinal ? end !== cfg.sourceHeight : end >= cfg.sourceHeight - 0.5) return null;
  const nextBreak = cfg.forcedBreaks.find(breakY => breakY > top + 0.5);
  if (nextBreak !== undefined && end > nextBreak + 0.5) return null;
  const atForcedBreak = nextBreak !== undefined && Math.abs(end - nextBreak) <= 0.5;
  let capAllowance = atForcedBreak ? Math.max(capForSliceCut(top, end, cfg) - top, cfg.idealHeight * 2.5) : capForSliceCut(top, end, cfg) - top;
  if (cfg.hardCapHeight !== null) capAllowance = Math.min(capAllowance, cfg.hardCapHeight);
  if (h > capAllowance + 1e-6) return null;
  if (!isFinal && h < cfg.tinySlice) return null;
  const breakPenalty = nextBreak !== undefined && !atForcedBreak ? 200 : 0;
  const textCut = cfg.cutsTextLine(end);
  let textPenalty = 0;
  if (textCut) {
    if (!allowTextCut || h > cfg.idealHeight + 0.5) return null;
    textPenalty = 100_000 + cfg.countCutSpans(end) * 10_000;
  }
  const sc = cfg.softCutInfo(end);
  const softPenalty = !isFinal && sc.cuts ? (sc.hasShort ? 600 * sc.count : 8 * sc.count) : 0;
  const r = h / cfg.idealHeight;
  if (!isFinal && r < 0.45 && !atForcedBreak) return null; // interior sliver pages (<45% fill) are rejected outright
  const under = r < 1 ? (1 - r) * 4.6 : 0;
  const over = r > 1 ? (r - 1) * (isFinal ? 2.8 : 2.6) : 0;
  const minFillPen = r < cfg.minFill ? (cfg.minFill - r) * 26 : 0;
  const tinyPen = isFinal && h < cfg.tinySlice && top > 0 ? 0.8 : 0;
  const pagePen = isFinal ? 0.3 : 1.0;
  // OP-1.2: a candidate end that is not itself a sorted text boundary is a normal DP position
  // (e.g. an ideal-height grid edge), not a forced split. Only a protected soft span or a crossed
  // text line forces the cut; forcing every non-sorted end manufactured blank-page tails.
  const forced = !isFinal && (sc.cuts || textCut);
  return { end, cost: textPenalty + softPenalty + under + over + minFillPen + tinyPen + pagePen + breakPenalty, forced };
}

function collectPoolCandidates(top: number, cfg: ElasticPlanConfig): number[] {
  const pool = new Set<number>();
  const maxInterior = cfg.sourceHeight - 0.5;
  const add = (v: number) => { if (Number.isFinite(v) && v > top + 0.5 && v < maxInterior) pool.add(Math.round(v)); };
  add(top + cfg.idealHeight);
  add(top + cfg.idealHeight * cfg.normalCap);
  add(top + cfg.idealHeight * cfg.minFill);
  const nextForcedBreak = cfg.forcedBreaks.find(breakY => breakY > top + 0.5);
  if (nextForcedBreak !== undefined) add(nextForcedBreak);
  const hiY = Math.min(maxInterior, top + cfg.idealHeight * cfg.maxCap);
  const loIdx = lowerBoundNum(cfg.sorted, top + cfg.tinySlice);
  const hiIdx = lowerBoundNum(cfg.sorted, hiY);
  if (hiIdx > loIdx) {
    const idealIdx = lowerBoundNum(cfg.sorted, top + cfg.idealHeight);
    for (let d = -12; d <= 12; d++) {
      const idx = idealIdx + d;
      if (idx >= loIdx && idx < hiIdx) pool.add(cfg.sorted[idx]);
    }
    const spanCount = hiIdx - loIdx;
    for (let s = 0; s < 6; s++) {
      const idx = loIdx + Math.min(spanCount - 1, Math.floor((spanCount * s) / 6));
      pool.add(cfg.sorted[idx]);
    }
  }
  // Keep card/module keep-span edges in the candidate pool even when densely packed text-line
  // boundaries crowd them out of the ±12 sorted neighborhood (a skipped card/module boundary
  // forces the DP to retreat to an earlier cut and leaves a large blank page tail).
  const softLo = lowerBoundNum(cfg.softEdges, top + cfg.tinySlice);
  const softHi = lowerBoundNum(cfg.softEdges, hiY);
  const softCount = softHi - softLo;
  if (softCount > 0) {
    if (softCount <= 32) {
      for (let idx = softLo; idx < softHi; idx++) pool.add(cfg.softEdges[idx]);
    } else {
      const softIdeal = lowerBoundNum(cfg.softEdges, top + cfg.idealHeight);
      for (let d = -12; d <= 12; d++) {
        const idx = softIdeal + d;
        if (idx >= softLo && idx < softHi) pool.add(cfg.softEdges[idx]);
      }
      for (let s = 0; s < 4; s++) {
        const idx = softLo + Math.min(softCount - 1, Math.floor((softCount * s) / 4));
        pool.add(cfg.softEdges[idx]);
      }
    }
  }
  return Array.from(pool);
}

const BRANCH_LIMIT = 10;
const MAX_FRONTIER = 48;

function runLayeredElasticPlan(cfg: ElasticPlanConfig, allowTextCut: boolean): { chain: ElasticPlanNode[]; complete: boolean } {
  const root: ElasticPlanNode = { pos: 0, cost: 0, prev: null, forced: false };
  let layer = new Map<number, ElasticPlanNode>([[0, root]]);
  let bestEnd: { cost: number; node: ElasticPlanNode } | null = null;
  let lastNonEmpty: ElasticPlanNode[] = [root];

  for (let page = 0; page < cfg.limit; page++) {
    cfg.check();
    const current = Array.from(layer.values());
    const nextMap = new Map<number, ElasticPlanNode>();
    let stateIdx = 0;
    for (const node of current) {
      if (stateIdx++ % 16 === 0) cfg.check();
      const pool = collectPoolCandidates(node.pos, cfg);
      const scored: ElasticEval[] = [];
      for (const raw of pool) {
        const ev = evaluateSliceCandidate(node.pos, raw, false, allowTextCut, cfg);
        if (ev) scored.push(ev);
      }
      scored.sort((a, b) => (a.cost - b.cost) || (Math.abs(a.end - node.pos - cfg.idealHeight) - Math.abs(b.end - node.pos - cfg.idealHeight)));
      const branch = scored.slice(0, BRANCH_LIMIT);
      for (const cand of branch) {
        const nextNode: ElasticPlanNode = { pos: cand.end, cost: node.cost + cand.cost, prev: node, forced: cand.forced };
        const prev = nextMap.get(cand.end);
        if (!prev || nextNode.cost < prev.cost) nextMap.set(cand.end, nextNode);
      }
      const fin = evaluateCandidateFinal(node.pos, cfg, allowTextCut);
      if (fin && (!bestEnd || node.cost + fin.cost < bestEnd.cost)) {
        bestEnd = { cost: node.cost + fin.cost, node };
      }
    }
    const sortedNext = Array.from(nextMap.values()).sort((a, b) => (a.cost - b.cost) || (a.pos - b.pos));
    const keep = sortedNext.slice(0, MAX_FRONTIER);
    layer = new Map(keep.map(n => [n.pos, n] as [number, ElasticPlanNode]));
    if (layer.size === 0) break;
    lastNonEmpty = Array.from(layer.values());
  }

  if (bestEnd) {
    return { chain: collectNodeChain(bestEnd.node), complete: true };
  }
  // Page-cap truncation: keep the frontier node that covers the most source height (lowest cost tie-break).
  let bestNode = lastNonEmpty[0] || root;
  for (const n of lastNonEmpty) {
    if (n.pos > bestNode.pos + 0.01 || (Math.abs(n.pos - bestNode.pos) <= 0.01 && n.cost < bestNode.cost)) bestNode = n;
  }
  return { chain: collectNodeChain(bestNode), complete: false };
}

function evaluateCandidateFinal(top: number, cfg: ElasticPlanConfig, allowTextCut: boolean): ElasticEval | null {
  return evaluateSliceCandidate(top, cfg.sourceHeight, true, allowTextCut, cfg);
}

function collectNodeChain(terminal: ElasticPlanNode): ElasticPlanNode[] {
  const chain: ElasticPlanNode[] = [];
  for (let cur: ElasticPlanNode | null = terminal; cur && cur.prev; cur = cur.prev) chain.push(cur);
  chain.reverse();
  return chain;
}

function chainToSlices(chain: ElasticPlanNode[], complete: boolean, sourceHeight: number): { slices: VisualSlice[]; flags: boolean[] } {
  const slices: VisualSlice[] = [];
  const flags: boolean[] = [];
  let top = 0;
  for (const node of chain) {
    const end = Math.min(sourceHeight, node.pos);
    if (end - top > 0.01) {
      slices.push({ top, height: end - top });
      flags.push(node.forced);
      top = end;
    }
  }
  if (complete && sourceHeight - top > 0.001) {
    slices.push({ top, height: sourceHeight - top });
    flags.push(false);
    top = sourceHeight;
  }
  return { slices, flags };
}

/**
 * Splits any slice taller than [cap] at safe text-line bottoms (or the cap itself when no safe
 * bottom exists). Keeps slice order/coverage intact; the last piece inherits the original
 * forced flag so forcedCuts still points only at genuinely forced page boundaries.
 */
function splitSlicesToHardCap(
  slices: VisualSlice[],
  flags: boolean[],
  cap: number,
  safeBottoms: number[],
  sourceHeight: number,
): { slices: VisualSlice[]; flags: boolean[] } {
  const out: VisualSlice[] = [];
  const outFlags: boolean[] = [];
  for (let i = 0; i < slices.length; i++) {
    const start = slices[i].top;
    const end = Math.min(sourceHeight, start + slices[i].height);
    if (end - start <= cap + 1e-6) {
      if (end - start > 0.001) { out.push({ top: start, height: end - start }); outFlags.push(Boolean(flags[i])); }
      continue;
    }
    let cur = start;
    let guard = 0;
    while (end - cur > cap + 1e-6 && guard++ < 20_000) {
      const target = cur + cap;
      const lo = cur + Math.max(Math.min(1, cap), cap * 0.6);
      let cut = target;
      let idx = lowerBoundNum(safeBottoms, target + 1e-6) - 1;
      while (idx >= 0 && safeBottoms[idx] > target + 1e-6) idx--;
      if (idx >= 0 && safeBottoms[idx] >= lo) cut = safeBottoms[idx];
      if (cut <= cur + 0.5 || cut > end) cut = Math.min(end, target);
      if (cut <= cur + 0.5) break;
      out.push({ top: cur, height: cut - cur });
      outFlags.push(false);
      cur = cut;
    }
    if (end - cur > 0.001) {
      out.push({ top: cur, height: end - cur });
      outFlags.push(Boolean(flags[i]));
    }
  }
  return { slices: out, flags: outFlags };
}

/**
 * Elastic structured pagination: DP over candidate cut positions restores aggressive elastic
 * over-page height so cards/boards stay whole instead of being split into half-empty pages.
 * Native `structuredTransform` scales any over-tall slice uniformly via min(widthScale, heightScale)
 * and maps text, links, forms and outlines with the same transform.
 * Pass 1 never cuts a protected text line; Pass 2 is an emergency fallback for unbreakable giant spans.
 */
export function planStructuredSlices(
  sourceHeight: number,
  idealHeight: number,
  boundaries: number[],
  maxPages = MAX_STRUCTURED_PAGES,
  protectedSpans: Array<{ top: number; bottom: number }> = [],
  options: SlicePlanOptions = {},
): { slices: VisualSlice[]; truncated: boolean; linesCut: number; forcedCuts: Array<{ sliceIndex: number; y: number }> } {
  if (!Number.isFinite(sourceHeight) || sourceHeight < 1) return { slices: [], truncated: false, linesCut: 0, forcedCuts: [] };
  if (!Number.isFinite(idealHeight) || idealHeight <= 0) throw new Error("EMPTY_PAGE");
  const limit = Number.isFinite(maxPages) ? Math.max(1, Math.min(MAX_STRUCTURED_PAGES, Math.floor(maxPages))) : MAX_STRUCTURED_PAGES;
  const hardCap = options.hardCapHeight !== undefined && Number.isFinite(options.hardCapHeight) && options.hardCapHeight > 0
    ? Math.max(1, Math.floor(options.hardCapHeight * 1000) / 1000)
    : null;
  const normalOver = hardCap !== null ? 0 : clampFinite(options.elasticOverflowRatio, DEFAULT_ELASTIC_OVERFLOW_RATIO, 0, DEFAULT_CARD_ELASTIC_OVERFLOW_RATIO);
  const cardOver = hardCap !== null ? 0 : clampFinite(options.cardElasticOverflowRatio, DEFAULT_CARD_ELASTIC_OVERFLOW_RATIO, normalOver, DEFAULT_CARD_ELASTIC_OVERFLOW_RATIO);
  const minFill = clampFinite(options.minFillRatio, 0.78, 0.3, 0.9);
  const merged = buildMergedProtectedSpans(protectedSpans, sourceHeight);
  const rawSpans = protectedSpans
    .filter(span => Number.isFinite(span.top) && Number.isFinite(span.bottom) && span.bottom > span.top)
    .map(span => ({ top: Math.max(0, span.top), bottom: Math.min(sourceHeight, span.bottom) }))
    .filter(span => span.bottom > span.top);
  const softRaw = (options.softSpans ?? [])
    .filter(span => Number.isFinite(span.top) && Number.isFinite(span.bottom) && span.bottom > span.top)
    .map(span => ({ top: Math.max(0, span.top), bottom: Math.min(sourceHeight, span.bottom), ...(span.atomic ? { atomic: true } : {}) }))
    .filter(span => span.bottom > span.top)
    .sort((a, b) => a.top - b.top || a.bottom - b.bottom);
  const softTops = softRaw.map(s => s.top);
  const softBottomRounds = new Map<number, number>();
  for (const span of softRaw) softBottomRounds.set(Math.round(span.bottom), span.bottom - span.top);
  const lineBottoms = merged.map(span => Math.ceil(span.bottom - 1e-6));
  const softEdges = softRaw.flatMap(span => [Math.round(span.top), Math.round(span.bottom)]);
  const sortedSoftEdges = Array.from(new Set(softEdges
    .filter(value => Number.isFinite(value) && value > 0 && value < sourceHeight)
    .map(value => Math.round(value)))).sort((a, b) => a - b);
  const forcedBreaks = Array.from(new Set((options.forcedBreaks ?? [])
    .filter(value => Number.isFinite(value) && value > 0 && value < sourceHeight)
    .map(value => Math.round(value)))).sort((a, b) => a - b);
  const sorted = Array.from(new Set([...boundaries, ...lineBottoms, ...softEdges, ...forcedBreaks]
    .filter(value => Number.isFinite(value) && value > 0 && value < sourceHeight)
    .map(value => Math.round(value)))).sort((a, b) => a - b);

  const countCutSpans = (cut: number) => rawSpans.reduce((count, span) =>
    count + (span.top < cut - 0.01 && span.bottom > cut + 0.01 ? 1 : 0), 0);
  const cutsTextLine = createTextLineCutTester(merged);

  const cfg: ElasticPlanConfig = {
    sourceHeight, idealHeight, limit, sorted, sortedSet: new Set(sorted),
    tinySlice: Math.min(44, idealHeight * 0.08),
    normalCap: 1 + normalOver, maxCap: 1 + cardOver, minFill,
    softTops, softEdges: sortedSoftEdges, forcedBreaks, softBottomRounds, hardCapHeight: hardCap,
    check: () => { if (options.shouldCancel?.()) throw new Error("CANCELLED"); },
    cutsTextLine, softCutInfo: createSoftCutEvaluator(softRaw, softTops, idealHeight), countCutSpans,
  };

  const run1 = runLayeredElasticPlan(cfg, false);
  let chosen = chainToSlices(run1.chain, run1.complete, sourceHeight);
  if (!run1.complete) {
    const run2 = runLayeredElasticPlan(cfg, true);
    const alt = chainToSlices(run2.chain, run2.complete, sourceHeight);
    const end1 = chosen.slices.length ? chosen.slices[chosen.slices.length - 1].top + chosen.slices[chosen.slices.length - 1].height : 0;
    const end2 = alt.slices.length ? alt.slices[alt.slices.length - 1].top + alt.slices[alt.slices.length - 1].height : 0;
    if (end2 > end1 + 0.01) chosen = alt;
  }

  let { slices, flags } = chosen;
  if (hardCap !== null && slices.some(slice => slice.height > hardCap + 1e-6)) {
    // Keep the page-cap contract: split over-cap slices but never emit more than `limit` pages.
    const split = splitSlicesToHardCap(slices, flags, hardCap, merged.map(span => span.bottom), sourceHeight);
    slices = split.slices;
    flags = split.flags;
    if (slices.length > limit) {
      slices = slices.slice(0, limit);
      flags = flags.slice(0, limit);
    }
  }
  let linesCut = 0;
  const forcedCuts: Array<{ sliceIndex: number; y: number }> = [];
  for (let i = 0; i < slices.length; i++) {
    const cutY = slices[i].top + slices[i].height;
    linesCut += countCutSpans(cutY);
    if (flags[i] && cutY < sourceHeight - 0.5) forcedCuts.push({ sliceIndex: i, y: cutY });
  }
  const lastEnd = slices.length ? slices[slices.length - 1].top + slices[slices.length - 1].height : 0;
  const truncated = sourceHeight - lastEnd > 0.5;
  return { slices, truncated, linesCut, forcedCuts };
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
  /**
   * True when the browser clipped this line horizontally (CSS overflow / line-clamp). Native draw
   * then clips at the browser line box; otherwise the wider bundled fallback font may overhang the
   * browser-measured box and must not be cut (e.g. -0.04em tracking wordmarks).
   */
  clipX: boolean;
  /**
   * Optional CSS text-decoration-line tokens resolved for this line ("underline", "line-through",
   * possibly both). Omitted when the browser paints no decoration (v0.3.16).
   */
  textDecoration?: string;
  /** Optional CSS text-decoration-color (#RRGGBB/#AARRGGBB); omitted when it equals `color`. */
  textDecorationColor?: string;
  /** Optional CSS text-decoration-style ("solid"/"dotted"/"dashed"/"double"); omitted for solid. */
  textDecorationStyle?: string;
  /** Classified CSS font family so native/preview renderers can pick serif / mono / sans faces. */
  fontFamily?: "serif" | "sans-serif" | "monospace";
  opacity?: number;
  letterSpacing?: number;
  textTransform?: string;
  writingMode?: string;
  underlayText?: boolean;
}
export interface StructuredImage {
  type: "image";
  ref: string;
  x: number;
  y: number;
  width: number;
  height: number;
  role: "image" | "icon" | "fallback" | "raster";
  fit: "fill" | "cover" | "contain";
  radius: number;
  /** Optional vertical CSS mask on an ancestor (page-space CSS px): clipped to [maskTop, maskBottom]. */
  maskTop?: number;
  maskBottom?: number;
  /** Alpha is 1 above fadeStart, ramps linearly to 0 at fadeEnd, and is 0 below fadeEnd. */
  fadeStart?: number;
  fadeEnd?: number;
  /** Optional ancestor-overflow/viewport clip box in source coordinates (slice-space after layout). */
  clipLeft?: number;
  clipTop?: number;
  clipRight?: number;
  clipBottom?: number;
  opacity?: number;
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
  /** "solid"/"dotted"/"dashed" border or side-line pattern; omitted for solid fills/strokes. */
  strokeStyle?: string;
  radius: number;
  opacity?: number;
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
  /** Unique captured links that produced at least one emitted fragment (comment #18). */
  placedCount: number;
  /**
   * OP-1.6: input links not placed because of a global/per-page budget (remaining anchors after
   * the global link cap break, plus links blocked by fragment/page budget). Used by the main flow
   * to emit an exact-count summary LINK_SKIPPED; never double-counts placed links.
   */
  droppedByBudgetCount: number;
}

/**
 * One paint-order anchor on the path root -> element. `sc` marks a real CSS stacking context
 * (positioned with numeric z-index, opacity/transform/filter/etc); positioned z-index:auto
 * boxes are paint participants but do NOT isolate their descendants' z-index layers.
 */
interface PaintAnchor { tier: number; z: number; preorder: number; sc: boolean }
interface OrderedElement { order: number; anchors: PaintAnchor[]; element: StructuredElement }
interface FallbackTask {
  element: Element;
  ref: string;
  decorationOnly: boolean;
  complex: boolean;
  options?: CaptureOptions;
}

function rounded(value: number): number { return Math.round(value * 1000) / 1000; }

/** #111: Pure builder for open-shadow text truncation ledger entries (any non-empty entry forces PARTIAL attestation). */
export function shadowTextBudgetLedgerEntries(
  nodeCapOmitted: number,
  incompleteLayoutCount: number,
  charTruncatedCount: number,
): Array<{ code: "PAGE_BUDGET_REACHED"; count: number; reason: string; warning: string }> {
  const out: Array<{ code: "PAGE_BUDGET_REACHED"; count: number; reason: string; warning: string }> = [];
  if (nodeCapOmitted > 0) out.push({
    code: "PAGE_BUDGET_REACHED", count: nodeCapOmitted,
    reason: `${nodeCapOmitted} open shadow DOM text nodes omitted after 2000-per-shadow-root node cap`,
    warning: `open shadow 文本节点超出单根 2000 上限，已省略 ${nodeCapOmitted} 条并记 PAGE_BUDGET_REACHED（attestation=PARTIAL）`,
  });
  if (incompleteLayoutCount > 0) out.push({
    code: "PAGE_BUDGET_REACHED", count: incompleteLayoutCount,
    reason: `${incompleteLayoutCount} open shadow text nodes had incomplete line layout and may lose content`,
    warning: `open shadow 文本行布局不完整 ${incompleteLayoutCount} 处，已记 PAGE_BUDGET_REACHED（attestation=PARTIAL）`,
  });
  if (charTruncatedCount > 0) out.push({
    code: "PAGE_BUDGET_REACHED", count: charTruncatedCount,
    reason: `${charTruncatedCount} open shadow text lines exceeded 2000 UTF-16 char line cap and were truncated`,
    warning: `open shadow 文本行超出 2000 字符上限已截断 ${charTruncatedCount} 行（PAGE_BUDGET_REACHED，attestation=PARTIAL）`,
  });
  return out;
}

/** Unified half-open slice ownership [slice.top, nextSlice.top): every docY maps to at most one slice index. */
export function ownerSliceIndexInSlices(slices: Array<{ top: number; height: number }>, docY: number): number {
  if (!slices.length) return -1;
  let lo = 0, hi = slices.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (slices[mid].top <= docY) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (ans < 0) return 0;
  const upper = ans + 1 < slices.length ? slices[ans + 1].top : slices[ans].top + slices[ans].height;
  return docY < upper ? ans : -1;
}

interface VisibleBox { x: number; y: number; right: number; bottom: number }

function clampStructuredRect(rect: StructuredRect, clip: VisibleBox): StructuredRect | null {
  const left = Math.max(rect.x, clip.x);
  const top = Math.max(rect.y, clip.y);
  const right = Math.min(rect.x + rect.width, clip.right);
  const bottom = Math.min(rect.y + rect.height, clip.bottom);
  if (right - left < 0.5 || bottom - top < 0.5) return null;
  const width = rounded(right - left);
  const height = rounded(bottom - top);
  const radius = Math.min(rect.radius || 0, Math.min(width, height) / 2);
  return { ...rect, x: rounded(left), y: rounded(top), width, height, radius };
}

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
    // Images keep their full source rect: native rendering clips them at the page box, so a
    // partially off-canvas image is cropped instead of being squashed into the visible sliver.
    const rawLeft = element.x;
    const rawRight = element.x + element.width;
    if (rawRight <= 0.01 || rawLeft >= sourceWidth - 0.01) continue; // Fully off-canvas: never consumes budget.
    let baseX: number;
    let baseWidth: number;
    if (element.type === "image") {
      baseX = rounded(rawLeft);
      baseWidth = rounded(element.width);
    } else {
      const left = Math.max(0, rawLeft);
      const right = Math.min(sourceWidth, rawRight);
      if (right - left < 0.01) continue;
      baseX = rounded(left);
      baseWidth = rounded(right - left);
      if (baseWidth <= 0 || baseX >= sourceWidth) continue;
    }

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
      if (!isText && indices.length > 1) {
        // Never paint a hair-thin cross-page remnant (a few pixels of scrim/edge/border — e.g. a
        // button whose 52px box overhangs the slice by 0.125px, or a 40px pill straddling a cut by
        // 3px) as a stray bar at the top or bottom of an adjacent slice. Images keep their 8% rule
        // (capped at 16px); shapes (rects, buttons, fills) are dropped only when the visible part
        // is a hairline: below 25% of their height and at most 6px. Wider continuations (a section
        // background or card that genuinely continues onto the next page) are still drawn.
        const image = element.type === "image" ? element : null;
        const effTop = image && image.clipTop !== undefined ? Math.max(element.y, image.clipTop) : element.y;
        const effBottom = image && image.clipBottom !== undefined ? Math.min(element.y + element.height, image.clipBottom) : element.y + element.height;
        const effHeight = effBottom - effTop;
        const visibleH = Math.min(effBottom, slice.top + slice.height) - Math.max(effTop, slice.top);
        if (visibleH <= 0) continue;
        const minimumVisible = element.type === "image"
          ? Math.max(2, Math.min(16, effHeight * 0.08))
          : Math.max(2, Math.min(6, effHeight * 0.25));
        if (visibleH < minimumVisible) continue;
      }
      if (pages[index].length >= MAX_STRUCTURED_ELEMENTS_PER_PAGE) { truncated = true; continue; }
      if (total >= MAX_STRUCTURED_ELEMENTS || characters >= MAX_STRUCTURED_TEXT_CHARS) {
        truncated = true; budgetExhausted = true; break;
      }
      const placed = { ...template, y: rounded(element.y - slice.top) } as StructuredElement;
      if (placed.type === "image" && placed.maskTop !== undefined) {
        placed.maskTop = rounded(placed.maskTop - slice.top);
        placed.maskBottom = rounded((placed.maskBottom as number) - slice.top);
        placed.fadeStart = rounded((placed.fadeStart as number) - slice.top);
        placed.fadeEnd = rounded((placed.fadeEnd as number) - slice.top);
        const clipTop = Math.max(0, placed.y, placed.maskTop);
        const clipBottom = Math.min(slice.height, placed.y + placed.height, placed.maskBottom as number);
        if (clipBottom - clipTop < 0.5) continue;
      }
      if (placed.type === "image" && placed.clipTop !== undefined) {
        const clipTop = rounded((placed.clipTop as number) - slice.top);
        const clipBottom = rounded((placed.clipBottom as number) - slice.top);
        placed.clipTop = clipTop;
        placed.clipBottom = clipBottom;
        const top = Math.max(0, placed.y, clipTop);
        const bottom = Math.min(slice.height, placed.y + placed.height, clipBottom);
        const clipLeft = Math.max(0, placed.x, placed.clipLeft as number);
        const clipRight = Math.min(sourceWidth, placed.x + placed.width, placed.clipRight as number);
        if (bottom - top < 0.5 || clipRight - clipLeft < 0.5) continue;
      }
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
  if (!slices.length) return { links, destinations, truncated: captured.length > 0 || capturedDestinations.length > 0, placedCount: 0, droppedByBudgetCount: 0 };
  let truncated = false;
  let linkCount = 0;
  let fragmentCount = 0;
  let placedCount = 0;
  let droppedByBudgetCount = 0;
  const seenKeys = slices.map(() => new Set<string>());
  for (let li = 0; li < captured.length; li++) {
    if ((li & 63) === 0) check();
    const link = captured[li];
    if (linkCount >= MAX_STRUCTURED_LINKS) {
      truncated = true;
      // OP-1.6: remaining input links were never visited due to the global link cap.
      droppedByBudgetCount += captured.length - li;
      break;
    }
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
        // OP-1.6: only the per-link raw cap applies here. The global fragment budget is checked
        // after merge/dedup and only incremented for fragments actually pushed.
        if (fragments[index].length >= MAX_RAW_LINK_FRAGMENTS_PER_LINK) {
          truncated = true;
          continue;
        }
        fragments[index].push({
          x: rounded(left), y: rounded(top - slice.top),
          width: rounded(right - left), height: rounded(bottom - top),
        });
      }
    }
    let linkPlaced = false;
    let budgetBlocked = false;
    fragments.forEach((rawItems, index) => {
      if (!rawItems.length) return;
      const merged = mergeOverlapping(rawItems);
      if (merged.length > MAX_LINK_FRAGMENTS_PER_LINK) truncated = true;
      const items = merged.slice(0, MAX_LINK_FRAGMENTS_PER_LINK);
      if (!items.length) return;
      if (linkCount >= MAX_STRUCTURED_LINKS || links[index].length >= MAX_STRUCTURED_LINKS_PER_PAGE) {
        truncated = true;
        budgetBlocked = true;
        return;
      }
      const key = `${JSON.stringify(link.action)}\n${JSON.stringify(items)}`;
      if (seenKeys[index].has(key)) return;
      // OP-1.6: global fragment budget is enforced only for the deduped, final fragment set that
      // is actually pushed; duplicate/overlapping fragments no longer consume the budget.
      if (fragmentCount + items.length > MAX_STRUCTURED_FRAGMENTS) {
        truncated = true;
        budgetBlocked = true;
        return;
      }
      seenKeys[index].add(key);
      links[index].push({ fragments: items, action: link.action, description: link.description });
      linkPlaced = true;
      linkCount++;
      fragmentCount += items.length;
    });
    if (linkPlaced) placedCount++;
    else if (budgetBlocked) droppedByBudgetCount++;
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
  return { links, destinations, truncated, placedCount, droppedByBudgetCount };
}

interface CollectedLinks {
  links: CapturedDocumentLink[];
  destinations: CapturedDestination[];
  /** Total skipped link count (including overflow beyond skippedItems detail cap; counted once). */
  skipped: number;
  /** skipped beyond the detail cap, already included in `skipped` (do not add twice to linkCoverage). */
  overflowSkippedCount: number;
  truncated: boolean;
  skippedItems: Array<{ bbox: SourceRect; reason: string }>;
}

/** Percent-encode per URL component so java.net.URI accepts the href; never fail the page for one bad href. */
export function toNativeUri(url: URL): string | null {
  return normalizeLinkActionUri(url);
}

export function cleanLinkDescription(raw: string): string {
  // v0.3.33: keep only tab/LF among C0 controls; CR (U+000D) is rejected by Android's
  // Contract.validateLayout ("Invalid structured link"), so a stray \r in aria-label/text
  // aborted PDF generation on sites such as m.sohu.com.
  const cleaned = raw.replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, "").trim();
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
  const skippedItems: Array<{ bbox: SourceRect; reason: string }> = [];
  const detailCap = Number.isFinite(options.maxSkippedLinkDetails) && (options.maxSkippedLinkDetails as number) >= 0
    ? Math.floor(options.maxSkippedLinkDetails as number)
    : 2_000;
  const noteSkip = (reason: string, anchorEl: Element): void => {
    skipped++;
    if (skippedItems.length >= detailCap) return;
    try {
      const b = anchorEl.getBoundingClientRect();
      const rawLeft = b.left + view.scrollX, rawTop = b.top + view.scrollY;
      const left = Math.max(0, Math.min(Math.max(0, sourceWidth - 1), rawLeft));
      const top = Math.max(0, rawTop);
      const w = Math.min(Math.max(1, sourceWidth - left), Math.max(1, b.width || 1));
      skippedItems.push({ bbox: { x: rounded(left), y: rounded(top), width: rounded(w), height: Math.max(1, rounded(b.height || 1)) }, reason });
    } catch {
      skippedItems.push({ bbox: { x: 0, y: 0, width: 1, height: 1 }, reason });
    }
  };
  let fragments = 0;
  const documentUrl = new URL(document.location?.href || document.baseURI);
  // OP-1.5: lazy id->element map inside continuation clones. The clones keep their original ids
  // (cloneNode(true) does not strip them), so getElementById returns the off-screen original; for
  // semantic capture we resolve to the clone's geometry. Scan capped at 50,000 nodes.
  let continuationIdMap: Map<string, Element> | null = null;
  const getContinuationIdMap = (): Map<string, Element> => {
    if (continuationIdMap) return continuationIdMap;
    const map = new Map<string, Element>();
    if (options.preferContinuationTargets) {
      let scanned = 0;
      const clones = document.querySelectorAll('[data-pdf-blitzkrieg-continuation="1"]');
      for (const clone of Array.from(clones)) {
        if (scanned >= 50_000) break;
        const nodes: Element[] = [clone, ...Array.from(clone.querySelectorAll("[id]"))];
        for (const node of nodes) {
          if (scanned++ >= 50_000) break;
          const id = node.id;
          if (id && !map.has(id)) map.set(id, node);
        }
      }
    }
    continuationIdMap = map;
    return map;
  };
  const anchors = Array.from(document.querySelectorAll("a[href]"));
  for (let ai = 0; ai < anchors.length; ai++) {
    const item = anchors[ai];
    checkpoint(options);
    const anchor = item as HTMLAnchorElement;
    if (options.omitElements?.has(anchor)) { noteSkip("anchor omitted with overlapping fixed overlay", anchor); continue; }
    if (options.linkFilter && !options.linkFilter(anchor)) continue;
    const anchorVisible = visibleTextParent(anchor, view, { ignoreAriaHidden: options.ignoreAriaHidden }) ||
      (!options.ignoreAriaHidden && visibleAriaHiddenTickerText(anchor, view));
    if (!anchorVisible) { noteSkip("anchor not visible in captured state", anchor); continue; }
    // pointer-events:none only changes web hit-testing; the printed link glyphs are still visible,
    // so the PDF annotation must stay clickable. Explicit aria-disabled is still respected.
    if (anchor.getAttribute("aria-disabled") === "true") { noteSkip("anchor aria-disabled", anchor); continue; }
    if (links.length >= MAX_STRUCTURED_LINKS || fragments >= MAX_STRUCTURED_FRAGMENTS) {
      truncated = true;
      // OP-1.6: in the semantic ledger, every unvisited anchor past the collection budget is
      // accounted once (detail cap collapses to O(1) overflow count), so placed+skipped covers all.
      if (options.semanticLinkLedger) {
        for (let ri = ai + 1; ri < anchors.length; ri++) noteSkip("link collection budget reached", anchors[ri]);
      }
      break;
    }
    try {
      const raw = anchor.getAttribute("href")?.trim() || "";
      // Internal spaces are legal in HTML href values (e.g. Google Maps links such as
      // "https://www.google.com/maps/place/Bentonville, AR"): WHATWG URL + normalizeHttpUrl
      // percent-encode them into a java.net.URI-safe value. Only C0 controls/DEL are rejected.
      // WHATWG URL strips ASCII tab/LF/CR, so those pass to the parser; NUL, remaining C0 controls
      // and DEL are rejected, and the final URI still goes through the strict action normalizer.
      if (!raw || Array.from(raw).some(character => {
        const code = character.charCodeAt(0);
        return (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f;
      })) {
        noteSkip("empty or control-character href", anchor);
        continue;
      }
      const url = new URL(raw, document.baseURI);
      let action: StructuredAction;
      // Same-document fragments may omit the page's query string (e.g. ?utm_source=…): compare
      // origin + pathname. In semantic mode the raw "#" short-circuit is removed so a <base> that
      // points elsewhere makes "#sec" resolve to an external URI (p_link_base); legacy mode keeps
      // the raw fragment shortcut for backwards compatibility.
      const sameDocumentTarget = url.hash.length > 1 && (
        options.semanticLinkLedger
          ? (url.origin === documentUrl.origin && url.pathname === documentUrl.pathname)
          : (raw.startsWith("#") || (url.origin === documentUrl.origin && url.pathname === documentUrl.pathname))
      );
      if (sameDocumentTarget) {
        let id: string;
        try { id = decodeURIComponent(url.hash.slice(1)); } catch { noteSkip("malformed fragment percent-encoding", anchor); continue; }
        let target: Element | null = document.getElementById(id) || Array.from(document.getElementsByName(id))[0];
        // OP-1.5: semantic capture prefers a continuation clone carrying the same id when one exists,
        // so the destination y matches the continuation page instead of the off-screen original panel.
        if (options.preferContinuationTargets) {
          const cloned = getContinuationIdMap().get(id);
          if (cloned) target = cloned;
        }
        // Empty <a id="fn1"></a> markers have a zero-area box but a valid y coordinate; only a
        // missing target or non-finite destination is rejected (final bounds are filtered later).
        if (!target) { noteSkip("internal link target missing", anchor); continue; }
        let destination = destinationTargets.get(target);
        if (!destination) {
          if (destinations.length >= MAX_STRUCTURED_DESTINATIONS) { truncated = true; noteSkip("destination budget reached", anchor); continue; }
          const targetRect = target.getBoundingClientRect();
          if (!Number.isFinite(targetRect.top)) { noteSkip("invalid or invisible internal link destination", anchor); continue; }
          destination = `dest-${destinationTargets.size}`;
          destinationTargets.set(target, destination);
          // #143/#144: keep true document-space destination y (never clamp to current frame/page
          // sourceHeight here — callers filter destinations above their captured range explicitly).
          destinations.push({
            id: destination,
            y: rounded(Math.max(0, targetRect.top + view.scrollY)),
          });
        }
        action = { type: "goto", destination };
      } else {
        const uri = toNativeUri(url);
        if (!uri) { noteSkip("unsupported URL scheme, userinfo or unsafe URI", anchor); continue; }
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
        // Every bound below stays in the same DOMRect coordinate space as `rectangle`: borders
        // are layout px scaled by the ancestor's own rect/offset ratio (CSS zoom).
        // Page shells (BODY/HTML, the page scroll container we expanded, or any pinned shell)
        // never narrow the horizontal clip: on a narrow layout viewport (Android desktop-mode
        // tab: 535 CSS px viewport, 955 px page via min-width + body zoom:0.8) their rects end at
        // the viewport edge and clipping to them dropped every Ctrip hotspot beyond x=535px.
        // Same policy as visible text clipping (isHorizontalClipShell in visual.ts).
        let ancestor: Element | null = anchor.parentElement;
        while (ancestor) {
          const style = view.getComputedStyle(ancestor);
          const ox = style.overflowX || style.overflow || "";
          const oy = style.overflowY || style.overflow || "";
          const bounds = ancestor.getBoundingClientRect();
          if (bounds.width > 0 && bounds.height > 0) {
            const box = ancestor as HTMLElement;
            const layoutW = typeof box.offsetWidth === "number" && box.offsetWidth > 0 ? box.offsetWidth : 0;
            const layoutH = typeof box.offsetHeight === "number" && box.offsetHeight > 0 ? box.offsetHeight : 0;
            const zoomX = layoutW > 0 ? bounds.width / layoutW : 1;
            const zoomY = layoutH > 0 ? bounds.height / layoutH : 1;
            const borderLeft = (Number.parseFloat(style.borderLeftWidth) || 0) * zoomX;
            const borderRight = (Number.parseFloat(style.borderRightWidth) || 0) * zoomX;
            const borderTop = (Number.parseFloat(style.borderTopWidth) || 0) * zoomY;
            const borderBottom = (Number.parseFloat(style.borderBottomWidth) || 0) * zoomY;
            if (ox && ox !== "visible" && !isHorizontalClipShell(view, ancestor)) {
              left = Math.max(left, bounds.left + borderLeft + view.scrollX);
              right = Math.min(right, bounds.right - borderRight + view.scrollX);
            }
            if (oy && oy !== "visible") {
              top = Math.max(top, bounds.top + borderTop + view.scrollY);
              bottom = Math.min(bottom, bounds.bottom - borderBottom + view.scrollY);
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
      if (!lineFragments.length) { noteSkip("no clickable line rectangle inside visible canvas", anchor); continue; }
      links.push({
        fragments: lineFragments,
        action,
        description: cleanLinkDescription(anchor.getAttribute("aria-label") || anchor.textContent || ""),
      });
    } catch { noteSkip("link skipped by validation or parse guard", anchor); }
  }
  return { links, destinations, skipped, overflowSkippedCount: Math.max(0, skipped - skippedItems.length), truncated, skippedItems };
}

export function collectLayoutFormFields(
  document: Document,
  options: CaptureOptions = {},
): {
  items: Array<{ field: LayoutFormField; docY: number; heightCss: number }>;
  unsupported: Array<{ bbox: SourceRect; reason: string }>;
  /** HTML elements corresponding 1:1 (same order) with items whose fieldType is "text". */
  textFieldElements: HTMLElement[];
  /** DOM element parallel to items (non-null for every text field, null otherwise). */
  itemElements: Array<HTMLElement | null>;
  /** Visible eligible controls omitted after reaching the 2,000-item quota (exact count). */
  quotaOmittedControls: number;
} {
  const view = document.defaultView;
  const items: Array<{ field: LayoutFormField; docY: number; heightCss: number }> = [];
  const unsupported: Array<{ bbox: SourceRect; reason: string }> = [];
  const textFieldElements: HTMLElement[] = [];
  const itemElements: Array<HTMLElement | null> = [];
  let quotaOmittedControls = 0;
  if (!view) return { items, unsupported, textFieldElements, itemElements, quotaOmittedControls };
  const cleanVal = (raw: string): string => String(raw || "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, "")
    .slice(0, 2_000);
  const pushItem = (entry: { field: LayoutFormField; docY: number; heightCss: number }, textEl?: HTMLElement): void => {
    // #135: quota counts produced items only, after visibility/hidden/disabled filtering.
    if (items.length >= 2_000) { quotaOmittedControls++; return; }
    items.push(entry);
    itemElements.push(textEl || null);
    if (textEl) textFieldElements.push(textEl);
  };
  const radioGroups = new Map<string, { bbox: SourceRect; count: number }>();
  // #135: do NOT slice before visibility filtering — hidden controls must not consume the 2,000 quota.
  const controls = Array.from(document.querySelectorAll("input,textarea,select"));
  const canvasWidth = Math.max(64, Math.ceil(Math.max(document.documentElement?.scrollWidth || 0, document.body?.scrollWidth || 0, view.innerWidth || 390)));
  let index = 0;
  for (const el of controls) {
    checkpoint(options);
    index++;
    if (el.closest(OWN_UI) || (el as HTMLInputElement).disabled) continue;
    if (el.tagName === "INPUT" && ((el as HTMLInputElement).type || "text").toLowerCase() === "hidden") continue;
    if (!visibleTextParent(el, view, { ignoreAriaHidden: Boolean(options.ignoreAriaHidden) })) continue;
    const r = el.getBoundingClientRect();
    if (!(r.width >= 6 && r.height >= 6)) continue;
    // #160: intersect with every clipping ancestor's overflow padding box first. A control scrolled
    // outside an overflow:hidden/scroll/auto box must not emit a ghost interactive field, enter the
    // raster mask candidate set, or leave static fallback text. Do not clip a control by its own
    // overflow (an <input>'s `overflow: clip` clips its inner text, not the control box itself).
    const ancestorClip = visibleAncestorClipBox(document, el);
    const clipLeft = Math.max(r.left, ancestorClip.left);
    const clipRight = Math.min(r.right, ancestorClip.right);
    const clipTop = Math.max(r.top, ancestorClip.top);
    const clipBottom = Math.min(r.bottom, ancestorClip.bottom);
    const visBox = clipRight - clipLeft > 0.5 && clipBottom - clipTop > 0.5
      ? { left: clipLeft, top: clipTop, right: clipRight, bottom: clipBottom }
      : null;
    if (!visBox) {
      const safeX = rounded(Math.max(0, Math.min(Math.max(0, canvasWidth - 1), r.left + view.scrollX)));
      unsupported.push({
        bbox: { x: safeX, y: Math.max(0, rounded(r.top + view.scrollY)), width: 1, height: Math.max(1, rounded(r.height)) },
        reason: "Form control fully clipped by ancestor overflow area; omitted",
      });
      continue;
    }
    // #121: intersect original left/right with [0, canvasWidth) BEFORE clamping; an entirely off-canvas
    // control must not be shifted to x=0 with its full width and emitted as an interactive field.
    const rawLeft = visBox.left + view.scrollX;
    const rawRight = visBox.right + view.scrollX;
    const ix0 = Math.max(0, rawLeft);
    const ix1 = Math.min(canvasWidth, rawRight);
    // Keep page-top [0, ∞) intersection in the downstream slice assembly (#146) so out-of-page-top
    // omissions keep their PAGE_BUDGET_REACHED ledger contract; here docY/heightCss carry the exact
    // ancestor-overflow-clipped document interval (heightCss > 0.5 guaranteed by visibleElementClipBox).
    const docY = visBox.top + view.scrollY;
    const heightCss = Math.max(0, visBox.bottom - visBox.top);
    if (ix1 - ix0 < 0.5) {
      const safeX = rounded(Math.max(0, Math.min(Math.max(0, canvasWidth - 1), rawLeft)));
      unsupported.push({
        bbox: { x: safeX, y: Math.max(0, rounded(docY)), width: 1, height: Math.max(1, rounded(heightCss)) },
        reason: "Form control outside horizontal page bounds; omitted",
      });
      continue;
    }
    const boxX = rounded(ix0);
    const bbox: SourceRect = {
      x: boxX, y: Math.max(0, rounded(docY)),
      width: Math.min(Math.max(0.5, canvasWidth - boxX), Math.max(0.5, rounded(ix1 - ix0))),
      height: Math.max(1, Math.round(heightCss)),
    };
    const rawName = (el.getAttribute("name") || el.getAttribute("id") || "").replace(/[^A-Za-z0-9_.:-]/g, "_");
    const name = /^[A-Za-z0-9_.:-]{1,128}$/.test(rawName) ? rawName : `field_${index}`;
    const label = cleanSingleLine(el.getAttribute("aria-label") || (el as HTMLElement).title || "", 200, "");
    // Record DOM typography for exact initial AcroForm /AP appearance (instead of viewer Helvetica 10pt black).
    const cs = view.getComputedStyle(el);
    const parsedFs = Number.parseFloat(cs.fontSize || "");
    const fsOpt = Number.isFinite(parsedFs) && parsedFs >= 1 && parsedFs <= 512 ? { fontSize: Math.round(parsedFs * 10) / 10 } : {};
    const parsedColor = androidColor(cs.color || "#111111") || "#111111";
    const colorOpt = /^#[0-9a-fA-F]{6}$/.test(parsedColor) ? { color: parsedColor } : {};
    const alignRaw = (cs.textAlign || "").toLowerCase();
    const alignVal: "left" | "center" | "right" = alignRaw === "center" ? "center" : (alignRaw === "right" || alignRaw === "end" ? "right" : "left");
    const base = { name, rect: bbox, ...(label ? { label } : {}), ...fsOpt, ...colorOpt, align: alignVal };
    if (el.tagName === "SELECT") {
      const sel = el as HTMLSelectElement;
      if (sel.multiple) {
        unsupported.push({ bbox, reason: "Multi-select dropdown can hold multiple selected values; visual appearance retained, not exported as single-value dropdown field" });
        continue;
      }
      const opts: string[] = [];
      for (const o of Array.from(sel.options || [])) {
        const val = cleanVal(o.value || o.textContent || "").trim().slice(0, 500);
        if (val && !opts.includes(val) && opts.length < 200) opts.push(val);
      }
      const current = cleanVal(sel.value || "");
      if (opts.length > 0 && current && opts.includes(current)) {
        pushItem({ field: { ...base, fieldType: "dropdown", value: current, options: opts }, docY, heightCss });
      } else {
        unsupported.push({ bbox, reason: "Dropdown current value is not among safely exportable options; appearance kept, no partial form field emitted" });
      }
    } else if (el.tagName === "TEXTAREA") {
      pushItem({ field: { ...base, fieldType: "text", value: cleanVal((el as HTMLTextAreaElement).value || "") }, docY, heightCss }, el as HTMLElement);
    } else {
      const input = el as HTMLInputElement;
      const type = (input.type || "text").toLowerCase();
      if (type === "checkbox") {
        pushItem({ field: { ...base, fieldType: "checkbox", value: input.checked ? "true" : "false" }, docY, heightCss });
      } else if (type === "radio") {
        const key = input.name || name;
        const existing = radioGroups.get(key);
        if (existing) existing.count++;
        else radioGroups.set(key, { bbox, count: 1 });
      } else if (["text", "search", "email", "url", "tel", "number"].includes(type)) {
        pushItem({ field: { ...base, fieldType: "text", value: cleanVal(input.value || "") }, docY, heightCss }, el as HTMLElement);
      } else {
        const why = type === "password" ? "Password input value intentionally not exported (privacy)"
          : type === "file" ? "File picker cannot be reproduced inside PDF"
          : (type === "button" || type === "submit" || type === "reset") ? "Button actions rely on page JS and are not PDF form values"
          : `input[type=${type}] is outside the supported AcroForm subset`;
        unsupported.push({ bbox, reason: `${why}; visual appearance retained` });
      }
    }
  }
  for (const [key, group] of radioGroups) {
    unsupported.push({
      bbox: group.bbox,
      reason: `Radio group ${cleanSingleLine(key, 60)} (${group.count} options) requires multi-widget shared /V and mutual-exclusion appearance sync; v0.4.0 implements text/checkbox/dropdown AcroForm subset and retains radio visual appearance with explicit UNSUPPORTED_INTERACTION`,
    });
  }
  return { items, unsupported, textFieldElements, itemElements, quotaOmittedControls };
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
        // Reject inputs the canvas parser ignored (fillStyle stays at the sentinel):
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
function clipCoordinateFraction(token: string, axisSize: number): number | null {
  const value = token.trim().toLowerCase();
  if (!value) return null;
  if (value === "0") return 0;
  const percent = /^([+-]?[\d.]+)%$/.exec(value);
  if (percent) return Number.parseFloat(percent[1]) / 100;
  const pixels = /^([+-]?[\d.]+)px$/.exec(value);
  if (pixels) return axisSize > 0 ? Number.parseFloat(pixels[1]) / axisSize : null;
  return null;
}

/**
 * Reveal animations often leave `clip-path: polygon(0px 0px, 100% 0px, 100% 100%, 100% 100%,
 * 0px 100%, 0px 0px)` (or `inset(0)`) on fully visible elements. Treat only that full-box
 * no-op clip as non-clipping; any real inset/polygon still needs the complex fallback.
 */
export function clipPathIsFullRect(clipPath: string, width: number, height: number): boolean {
  const cp = (clipPath || "").trim().toLowerCase();
  if (!cp || cp === "none") return false;
  if (cp.startsWith("inset(") && cp.endsWith(")")) {
    const inner = cp.slice(6, -1).replace(/\s+/g, " ").trim().split(" round ")[0].trim();
    if (!inner) return true;
    const tokens = inner.split(/\s+/);
    return tokens.length >= 1 && tokens.length <= 4 &&
      tokens.every(token => /^[+-]?0(?:\.0+)?(?:px|%|em|rem|vw|vh)?$/.test(token));
  }
  if (cp.startsWith("polygon(") && cp.endsWith(")")) {
    let inner = cp.slice(8, -1).trim();
    if (/^(nonzero|evenodd)\s*,/.test(inner)) inner = inner.replace(/^(nonzero|evenodd)\s*,/, "").trim();
    const points = splitTopLevelCss(inner, ",");
    if (points.length < 4) return false;
    const corners = new Set<string>();
    for (const point of points) {
      const tokens = splitCssSpaceTokens(point.trim());
      if (tokens.length < 2) return false;
      const x = clipCoordinateFraction(tokens[0], width);
      const y = clipCoordinateFraction(tokens[1], height);
      if (x === null || y === null) return false;
      const nx = Math.abs(x) < 0.01 ? "0" : Math.abs(x - 1) < 0.01 ? "1" : null;
      const ny = Math.abs(y) < 0.01 ? "0" : Math.abs(y - 1) < 0.01 ? "1" : null;
      if (nx === null || ny === null) return false;
      corners.add(`${nx}${ny}`);
    }
    return corners.size === 4 && corners.has("00") && corners.has("10") && corners.has("01") && corners.has("11");
  }
  return false;
}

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

/**
 * Resolve the text decorations the browser actually paints for text inside `element`.
 * `text-decoration-line` is not inherited, but a decoration set on an ancestor propagates to
 * in-flow descendants (CSS Text Decoration); it does not cross atomic inline-level boxes or
 * out-of-flow boxes, so the walk stops there. Only underline / line-through are forwarded.
 */
function decorationTokens(style: CSSStyleDeclaration): string[] {
  // Chrome populates textDecorationLine; engines/devtools that only expand the shorthand are
  // covered by scanning textDecoration as well. Only underline / line-through are forwarded.
  const tokens = new Set<string>();
  for (const source of [`${style.textDecorationLine || ""}`, `${style.textDecoration || ""}`]) {
    for (const token of source.toLowerCase().split(/\s+/)) {
      if (token === "underline" || token === "line-through") tokens.add(token);
    }
  }
  return Array.from(tokens);
}

export function resolvedTextDecoration(element: Element, view: Window): { line: string; color: string | null; style: string } {
  const tokens = new Set<string>();
  let color: string | null = null;
  let lineStyle = "";
  let node: Element | null = element;
  for (let depth = 0; node && depth < 8; depth++, node = node.parentElement) {
    let style: CSSStyleDeclaration;
    try { style = view.getComputedStyle(node); } catch { break; }
    const found = decorationTokens(style);
    if (found.length) {
      for (const token of found) tokens.add(token);
      if (!color) {
        const candidate = `${style.textDecorationColor || ""}`.trim();
        if (candidate && candidate !== "currentcolor") color = candidate;
      }
      if (!lineStyle) {
        const candidate = `${style.textDecorationStyle || ""}`.trim().toLowerCase();
        if (["solid", "dotted", "dashed", "double"].includes(candidate)) lineStyle = candidate;
      }
    }
    // Decorations from ancestors do not propagate into atomic inline-level or out-of-flow boxes;
    // the box's own decoration still paints, so stop only after collecting it.
    const display = `${style.display || ""}`;
    const atomic = /inline-block|inline-flex|inline-grid|inline-table|table|flex|grid|flow-root/i.test(display);
    const outOfFlow = (style.float && style.float !== "none") || style.position === "absolute" || style.position === "fixed";
    if (atomic || outOfFlow) break;
  }
  return { line: Array.from(tokens).join(" "), color, style: lineStyle || "solid" };
}

function splitTopLevelCss(value: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === separator && depth === 0) {
      parts.push(value.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(value.slice(start).trim());
  return parts.filter(Boolean);
}

/** Upper tail probability P(Z > z) of a standard normal, used to shape blurred box-shadow rings. */
function normalTail(z: number): number {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  const cdf = 0.5 * (1 + erf);
  return z >= 0 ? 1 - cdf : cdf;
}

const SHADOW_RGB = (colorText: string): [number, number, number] | null => {
  const rgbMatch = /^rgba?\(\s*([^)]*)\)$/i.exec(colorText.trim());
  if (rgbMatch) {
    const parts = rgbMatch[1].split(/[\s,\/]+/).filter(Boolean);
    if (parts.length < 3) return null;
    const channels = parts.slice(0, 3).map(part => Math.max(0, Math.min(255, Math.round(Number.parseFloat(part)))));
    return channels.every(Number.isFinite) ? channels as [number, number, number] : null;
  }
  const hex = androidColor(colorText);
  if (hex && /^#[0-9a-f]{6}$/i.test(hex)) {
    return [Number.parseInt(hex.slice(1, 3), 16), Number.parseInt(hex.slice(3, 5), 16), Number.parseInt(hex.slice(5, 7), 16)];
  }
  if (hex && /^#[0-9a-f]{8}$/i.test(hex)) {
    return [Number.parseInt(hex.slice(3, 5), 16), Number.parseInt(hex.slice(5, 7), 16), Number.parseInt(hex.slice(7, 9), 16)];
  }
  return null;
};

/**
 * Approximate CSS outer box-shadows with concentric translucent stroked rounded rects
 * (the native renderer has solid/stroked rects but no blur). Real pages rely on faint card
 * shadows (e.g. Ctrip hotel cards: rgba(0,0,0,0.06) 0 4px 16px 1px) to define card boundaries;
 * dropping them makes prices look detached from their cards.
 */
function boxShadowRects(style: CSSStyleDeclaration, rect: DOMRect, radius: number, view: Window): StructuredRect[] {
  const raw = (style.boxShadow || "").trim();
  if (!raw || raw === "none") return [];
  const output: StructuredRect[] = [];
  let count = 0;
  for (const shadow of splitTopLevelCss(raw, ",")) {
    if (count >= 4) break;
    if (/\binset\b/i.test(shadow)) continue;
    const colorMatch = /(rgba?\([^)]*\)|oklch\([^)]*\)|oklab\([^)]*\)|color\([^)]*\)|#[0-9a-f]{3,8})/i.exec(shadow);
    if (!colorMatch) continue;
    const colorText = colorMatch[1];
    const alpha = shadowColorAlpha(colorText);
    if (!alpha || alpha <= 0) continue;
    const rgb = SHADOW_RGB(colorText);
    if (!rgb) continue;
    const numbers = (shadow.replace(colorText, " ").match(/-?(?:\d+\.?\d*|\.\d+)(?:px)?/g) || [])
      .map(value => Number.parseFloat(value)).filter(Number.isFinite);
    if (numbers.length < 2) continue;
    const offsetX = numbers[0] || 0;
    const offsetY = numbers[1] || 0;
    const blur = Math.max(0, Math.min(40, numbers[2] || 0));
    const spread = Math.max(-20, Math.min(24, numbers[3] || 0));
    if (Math.abs(offsetX) > 240 || Math.abs(offsetY) > 240) continue;
    count++;
    const baseX = rect.left + view.scrollX + offsetX;
    const baseY = rect.top + view.scrollY + offsetY;
    const sharp = blur < 0.5;
    if (sharp) {
      const fill = androidColor(`rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`);
      if (!fill) continue;
      output.push({
        type: "rect", x: rounded(baseX - spread), y: rounded(baseY - spread),
        width: rounded(rect.width + 2 * spread), height: rounded(rect.height + 2 * spread),
        fill, radius: Math.max(0, radius + spread),
      });
      continue;
    }
    const sigma = blur / 2;
    const extent = Math.max(0, spread) + blur * 0.9;
    const bands = Math.max(2, Math.min(8, Math.ceil(extent / 3)));
    const band = extent / bands;
    for (let k = 0; k < bands; k++) {
      const distance = (k + 0.5) * band;
      const tail = normalTail((distance - spread) / sigma);
      const alphaByte = Math.round(alpha * tail * 255);
      if (alphaByte < 1) continue;
      const stroke = androidColor(`rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alphaByte / 255})`);
      if (!stroke) continue;
      output.push({
        type: "rect", x: rounded(baseX - distance), y: rounded(baseY - distance),
        width: rounded(rect.width + 2 * distance), height: rounded(rect.height + 2 * distance),
        stroke, strokeWidth: rounded(band), radius: Math.max(0, radius + distance),
      });
    }
  }
  return output;
}

function decoration(element: Element, style: CSSStyleDeclaration, rect: DOMRect, view: Window, includeFill = true): StructuredRect[] {
  const x = rect.left + view.scrollX;
  const y = rect.top + view.scrollY;
  const base = { x: rounded(x), y: rounded(y), width: rounded(rect.width), height: rounded(rect.height) };
  const fill = includeFill ? androidColor(style.backgroundColor) : null;
  const radius = Math.max(0, Number.parseFloat(style.borderTopLeftRadius) || 0);
  const widths = [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth]
    .map(value => Math.max(0, Number.parseFloat(value) || 0));
  const colors = [style.borderTopColor, style.borderRightColor, style.borderBottomColor, style.borderLeftColor]
    .map(androidColor);
  const rawStyles = [style.borderTopStyle, style.borderRightStyle, style.borderBottomStyle, style.borderLeftStyle];
  const styles = rawStyles.map(value => ["solid", "dotted", "dashed", "double"].includes(`${value}`) ? `${value}`
    : (value === "none" || value === "hidden" ? `${value}` : "solid"));
  const visibleBorders = widths.map((width, index) => ({ width, color: colors[index], style: styles[index] }))
    .filter(border => border.width > 0 && border.color && border.style !== "none" && border.style !== "hidden");
  if (!visibleBorders.length) return fill ? [{ type: "rect", ...base, fill, radius }] : [];
  const uniform = visibleBorders.length === 4 && widths.every(width => width === widths[0]) &&
    colors.every(color => color === colors[0]) && styles.every(value => value === styles[0]);
  if (uniform) {
    return [{
      type: "rect", ...base, ...(fill ? { fill } : {}), stroke: colors[0]!, strokeWidth: widths[0],
      ...(styles[0] !== "solid" ? { strokeStyle: styles[0] } : {}), radius,
    }];
  }
  const output: StructuredRect[] = fill ? [{ type: "rect", ...base, fill, radius }] : [];
  const sides = [
    { x, y, width: rect.width, height: widths[0], horizontal: true },
    { x: x + rect.width - widths[1], y, width: widths[1], height: rect.height, horizontal: false },
    { x, y: y + rect.height - widths[2], width: rect.width, height: widths[2], horizontal: true },
    { x, y, width: widths[3], height: rect.height, horizontal: false },
  ];
  sides.forEach((side, index) => {
    if (widths[index] <= 0 || !colors[index] || styles[index] === "none" || styles[index] === "hidden") return;
    const color = colors[index]!;
    const lineWidth = widths[index];
    const style = styles[index];
    if (style === "solid") {
      output.push({
        type: "rect", x: rounded(side.x), y: rounded(side.y), width: rounded(side.width),
        height: rounded(side.height), fill: color, radius: 0,
      });
      return;
    }
    // Non-uniform dotted/dashed/double borders are emitted as explicit native segments so the
    // pattern survives regardless of renderer support for patterned strokes on single sides.
    if (style === "double") {
      const line = Math.max(lineWidth / 3, 0.4);
      if (side.horizontal) {
        output.push({ type: "rect", x: rounded(side.x), y: rounded(side.y), width: rounded(side.width), height: rounded(line), fill: color, radius: 0 });
        output.push({ type: "rect", x: rounded(side.x), y: rounded(side.y + side.height - line), width: rounded(side.width), height: rounded(line), fill: color, radius: 0 });
      } else {
        output.push({ type: "rect", x: rounded(side.x), y: rounded(side.y), width: rounded(line), height: rounded(side.height), fill: color, radius: 0 });
        output.push({ type: "rect", x: rounded(side.x + side.width - line), y: rounded(side.y), width: rounded(line), height: rounded(side.height), fill: color, radius: 0 });
      }
      return;
    }
    const extent = side.horizontal ? side.width : side.height;
    const dot = Math.max(lineWidth, 0.5);
    const dash = style === "dashed" ? Math.max(lineWidth * 3, 1) : dot;
    const gap = Math.max(lineWidth * 1.7, 0.8);
    const step = dash + gap;
    const maxSegments = 400;
    const count = Math.max(1, Math.min(maxSegments, Math.ceil(extent / step)));
    for (let segment = 0; segment < count; segment++) {
      const offset = segment * step;
      if (offset >= extent) break;
      const length = Math.min(dash, extent - offset);
      if (length <= 0) break;
      if (side.horizontal) {
        output.push({
          type: "rect", x: rounded(side.x + offset), y: rounded(side.y),
          width: rounded(length), height: rounded(side.height), fill: color,
          radius: style === "dotted" ? rounded(Math.min(side.height, length) / 2) : 0,
        });
      } else {
        output.push({
          type: "rect", x: rounded(side.x), y: rounded(side.y + offset),
          width: rounded(side.width), height: rounded(length), fill: color,
          radius: style === "dotted" ? rounded(Math.min(side.width, length) / 2) : 0,
        });
      }
    }
  });
  return output;
}

interface RgbaColor { r: number; g: number; b: number; a: number }
interface LinearGradientStop { pos: number; color: RgbaColor }
interface LinearGradientSpec { angleDeg: number; lineLength: number; stops: LinearGradientStop[] }

function parseCssColorRgba(raw: string): RgbaColor | null {
  const value = raw.trim();
  if (!value) return null;
  if (/^transparent$/i.test(value)) return { r: 0, g: 0, b: 0, a: 0 };
  const hex = /^#([0-9a-f]{3,8})$/i.exec(value);
  if (hex) {
    const h = hex[1];
    if (h.length === 3 || h.length === 4) {
      return {
        r: Number.parseInt(h[0] + h[0], 16), g: Number.parseInt(h[1] + h[1], 16), b: Number.parseInt(h[2] + h[2], 16),
        a: h.length === 4 ? Number.parseInt(h[3] + h[3], 16) / 255 : 1,
      };
    }
    if (h.length === 6 || h.length === 8) {
      return {
        r: Number.parseInt(h.slice(0, 2), 16), g: Number.parseInt(h.slice(2, 4), 16), b: Number.parseInt(h.slice(4, 6), 16),
        a: h.length === 8 ? Number.parseInt(h.slice(6, 8), 16) / 255 : 1,
      };
    }
    return null;
  }
  const rgb = /^rgba?\(([^)]*)\)$/i.exec(value);
  if (rgb) {
    const parts = rgb[1].split(/[\s,/]+/).filter(Boolean);
    if (parts.length < 3) return null;
    const channel = (part: string): number | null => {
      const number = Number.parseFloat(part);
      if (!Number.isFinite(number)) return null;
      return Math.max(0, Math.min(255, part.endsWith("%") ? number * 255 / 100 : number));
    };
    const channels = parts.slice(0, 3).map(channel);
    if (channels.some(channel => channel === null)) return null;
    let a = 1;
    if (parts.length >= 4) {
      const parsed = Number.parseFloat(parts[3]);
      if (!Number.isFinite(parsed)) return null;
      a = Math.max(0, Math.min(1, parts[3].endsWith("%") ? parsed / 100 : parsed));
    }
    return { r: channels[0]!, g: channels[1]!, b: channels[2]!, a };
  }
  const android = androidColor(value);
  if (!android) return null;
  if (android.length === 7) {
    return {
      r: Number.parseInt(android.slice(1, 3), 16), g: Number.parseInt(android.slice(3, 5), 16),
      b: Number.parseInt(android.slice(5, 7), 16), a: 1,
    };
  }
  if (android.length === 9) {
    return {
      r: Number.parseInt(android.slice(3, 5), 16), g: Number.parseInt(android.slice(5, 7), 16),
      b: Number.parseInt(android.slice(7, 9), 16), a: Number.parseInt(android.slice(1, 3), 16) / 255,
    };
  }
  return null;
}

function gradientColorHex(color: RgbaColor): string {
  const channel = (value: number): string => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, "0");
  const alphaByte = Math.round(Math.max(0, Math.min(1, color.a)) * 255);
  if (alphaByte <= 0) return "#00000000";
  if (alphaByte >= 255) return `#${channel(color.r)}${channel(color.g)}${channel(color.b)}`.toUpperCase();
  return `#${channel(alphaByte)}${channel(color.r)}${channel(color.g)}${channel(color.b)}`.toUpperCase();
}

function splitCssSpaceTokens(value: string): string[] {
  const tokens: string[] = [];
  let depth = 0;
  let start = -1;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    if (depth === 0 && /\s/.test(ch)) {
      if (start >= 0) { tokens.push(value.slice(start, i)); start = -1; }
    } else if (start < 0) start = i;
  }
  if (start >= 0) tokens.push(value.slice(start));
  return tokens;
}

function gradientStopPosition(token: string, lineLength: number): number | null {
  const t = token.trim();
  if (!t) return null;
  if (t === "0") return 0;
  let match = /^calc\(\s*([+-]?[\d.]+)%\s*([+-])\s*([\d.]+)px\s*\)$/i.exec(t);
  if (match) return lineLength * Number.parseFloat(match[1]) / 100 + (match[2] === "-" ? -1 : 1) * Number.parseFloat(match[3]);
  match = /^([+-]?[\d.]+)%$/.exec(t);
  if (match) return lineLength * Number.parseFloat(match[1]) / 100;
  match = /^([+-]?[\d.]+)px$/i.exec(t);
  if (match) return Number.parseFloat(match[1]);
  return null;
}

function parseLinearGradientDirection(token: string, boxWidth: number, boxHeight: number): number | null {
  const t = token.trim().toLowerCase();
  if (t.startsWith("to ")) {
    const sides = t.slice(3).split(/\s+/).filter(Boolean);
    if (sides.length === 0 || sides.length > 2) return null;
    const set = new Set(sides);
    if (set.size !== sides.length) return null;
    if (sides.some(side => !["top", "bottom", "left", "right"].includes(side))) return null;
    if (sides.length === 1) {
      if (set.has("top")) return 0;
      if (set.has("right")) return 90;
      if (set.has("bottom")) return 180;
      return 270;
    }
    const vertical = set.has("top") ? "top" : set.has("bottom") ? "bottom" : null;
    const horizontal = set.has("left") ? "left" : set.has("right") ? "right" : null;
    if (!vertical || !horizontal) return null;
    const width = Math.max(1e-6, boxWidth), height = Math.max(1e-6, boxHeight);
    const corner = Math.atan2(width, height) * 180 / Math.PI;
    if (vertical === "top" && horizontal === "right") return corner;
    if (vertical === "bottom" && horizontal === "right") return 180 - corner;
    if (vertical === "bottom" && horizontal === "left") return 180 + corner;
    return 360 - corner;
  }
  const angle = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(deg|rad|grad|turn)$/.exec(t);
  if (!angle) return null;
  const number = Number.parseFloat(angle[1]);
  let deg = number;
  if (angle[2] === "rad") deg = number * 180 / Math.PI;
  else if (angle[2] === "grad") deg = number * 0.9;
  else if (angle[2] === "turn") deg = number * 360;
  return ((deg % 360) + 360) % 360;
}

function parseGradientStopPart(part: string, lineLength: number): Array<{ pos: number | null; color: RgbaColor }> | null {
  const tokens = splitCssSpaceTokens(part.trim());
  if (!tokens.length) return null;
  const color = parseCssColorRgba(tokens[0]);
  if (!color) return null;
  const positions: number[] = [];
  for (const token of tokens.slice(1)) {
    const pos = gradientStopPosition(token, lineLength);
    if (pos === null || !Number.isFinite(pos)) return null;
    positions.push(pos);
  }
  if (positions.length > 2) return null;
  if (!positions.length) return [{ pos: null, color }];
  return positions.map(pos => ({ pos, color }));
}

function parseLinearGradientLayer(rawLayer: string, boxWidth: number, boxHeight: number): LinearGradientSpec | null {
  const layer = rawLayer.trim();
  if (!/^linear-gradient\(/i.test(layer)) return null;
  if (/\sin\s+[a-z0-9-]+/i.test(layer)) return null;
  let depth = 0;
  let closeAt = -1;
  for (let i = 0; i < layer.length; i++) {
    if (layer[i] === "(") depth++;
    else if (layer[i] === ")") {
      depth--;
      if (depth === 0) { closeAt = i; break; }
    }
    if (depth < 0) return null;
  }
  if (closeAt !== layer.length - 1) return null;
  const inner = layer.slice(layer.indexOf("(") + 1, closeAt);
  const args = splitTopLevelCss(inner, ",");
  if (args.length < 2) return null;
  let angleDeg = 180;
  let stopArgs = args;
  const first = args[0].trim();
  if (/^to\s+/i.test(first) || /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(deg|rad|grad|turn)$/i.test(first)) {
    const parsed = parseLinearGradientDirection(first, boxWidth, boxHeight);
    if (parsed === null) return null;
    angleDeg = parsed;
    stopArgs = args.slice(1);
  }
  if (!stopArgs.length) return null;
  const rad = angleDeg * Math.PI / 180;
  const dx = Math.sin(rad);
  const dy = -Math.cos(rad);
  const lineLength = Math.max(1e-6, Math.abs(boxWidth * dx) + Math.abs(boxHeight * dy));
  const rawStops: Array<{ pos: number | null; color: RgbaColor }> = [];
  for (const arg of stopArgs) {
    const parsed = parseGradientStopPart(arg, lineLength);
    if (!parsed) return null;
    rawStops.push(...parsed);
  }
  if (!rawStops.length) return null;
  if (rawStops.length === 1) {
    const color = rawStops[0].color;
    return { angleDeg, lineLength, stops: [{ pos: 0, color }, { pos: lineLength, color }] };
  }
  if (rawStops[0].pos === null) rawStops[0].pos = 0;
  if (rawStops[rawStops.length - 1].pos === null) rawStops[rawStops.length - 1].pos = lineLength;
  for (let i = 1; i < rawStops.length; i++) {
    if (rawStops[i].pos !== null) continue;
    let j = i;
    while (j < rawStops.length && rawStops[j].pos === null) j++;
    const left = rawStops[i - 1].pos!;
    const right = rawStops[j]?.pos ?? lineLength;
    const count = j - i + 1;
    for (let k = i; k < j; k++) rawStops[k].pos = left + (right - left) * (k - i + 1) / count;
  }
  const stops: LinearGradientStop[] = [];
  let previous = Number.NEGATIVE_INFINITY;
  for (const stop of rawStops) {
    const pos = Math.max(previous, stop.pos ?? 0);
    stops.push({ pos, color: stop.color });
    previous = pos;
  }
  return { angleDeg, lineLength, stops };
}

/** Parse a single pure computed `linear-gradient(...)`; stacked layers, url() or other functions return null. */
export function parsePureLinearGradient(backgroundImage: string, boxWidth: number, boxHeight: number): LinearGradientSpec | null {
  const raw = (backgroundImage || "").trim();
  if (!raw || raw === "none") return null;
  const layers = splitTopLevelCss(raw, ",");
  if (layers.length !== 1) return null;
  return parseLinearGradientLayer(layers[0], boxWidth, boxHeight);
}

function sampleLinearGradient(spec: LinearGradientSpec, position: number): RgbaColor {
  const stops = spec.stops;
  if (!stops.length) return { r: 0, g: 0, b: 0, a: 0 };
  if (position <= stops[0].pos) return stops[0].color;
  const last = stops[stops.length - 1];
  if (position >= last.pos) return last.color;
  for (let i = 1; i < stops.length; i++) {
    const right = stops[i];
    if (position > right.pos) continue;
    const left = stops[i - 1];
    if (right.pos <= left.pos + 1e-9) return right.color;
    const t = (position - left.pos) / (right.pos - left.pos);
    const aL = left.color.a, aR = right.color.a;
    const a = aL + (aR - aL) * t;
    if (a <= 1e-9) return { r: 0, g: 0, b: 0, a: 0 };
    const mix = (cl: number, cr: number): number => (cl * aL * (1 - t) + cr * aR * t) / a;
    return {
      r: mix(left.color.r, right.color.r), g: mix(left.color.g, right.color.g),
      b: mix(left.color.b, right.color.b), a,
    };
  }
  return last.color;
}

function splitStyleLayers(value: string | undefined | null): string[] {
  const raw = `${value || ""}`.trim();
  if (!raw) return [];
  return splitTopLevelCss(raw, ",").map(part => part.trim().toLowerCase());
}

function styleLayerValue(values: string[], index: number, fallback: string): string {
  if (!values.length) return fallback;
  return values[index % values.length] || fallback;
}

function gradientStopsAreSolid(spec: LinearGradientSpec): boolean {
  if (spec.stops.length < 2) return true;
  const first = spec.stops[0].color;
  return spec.stops.every(stop =>
    Math.abs(stop.color.r - first.r) < 0.01 && Math.abs(stop.color.g - first.g) < 0.01 &&
    Math.abs(stop.color.b - first.b) < 0.01 && Math.abs(stop.color.a - first.a) < 0.01);
}

/** Raster-free linear gradients: sample each pure linear-gradient layer (with its background-clip box) into vector rects. */
export function linearGradientRects(
  backgroundImage: string,
  rect: DOMRect,
  style: CSSStyleDeclaration,
  view: Window,
  clip: VisibleBox,
): StructuredRect[] | null {
  const raw = (backgroundImage || "").trim();
  if (!raw || raw === "none") return null;
  const layers = splitTopLevelCss(raw, ",");
  if (!layers.length || layers.length > 8) return null;
  if (layers.some(layer => !/^linear-gradient\(/i.test(layer.trim()))) return null;
  const width = rect.width, height = rect.height;
  if (!(width > 0 && height > 0)) return null;
  const styleAny = style as CSSStyleDeclaration & { backgroundBlendMode?: string };
  const clips = splitStyleLayers(style.backgroundClip);
  const sizes = splitStyleLayers(style.backgroundSize);
  const positions = splitStyleLayers(style.backgroundPosition);
  const blends = splitStyleLayers(styleAny.backgroundBlendMode);
  const borderTop = Math.max(0, Number.parseFloat(style.borderTopWidth) || 0);
  const borderRight = Math.max(0, Number.parseFloat(style.borderRightWidth) || 0);
  const borderBottom = Math.max(0, Number.parseFloat(style.borderBottomWidth) || 0);
  const borderLeft = Math.max(0, Number.parseFloat(style.borderLeftWidth) || 0);
  const paddingTop = Math.max(0, Number.parseFloat(style.paddingTop) || 0);
  const paddingRight = Math.max(0, Number.parseFloat(style.paddingRight) || 0);
  const paddingBottom = Math.max(0, Number.parseFloat(style.paddingBottom) || 0);
  const paddingLeft = Math.max(0, Number.parseFloat(style.paddingLeft) || 0);
  const x0 = rect.left + view.scrollX;
  const y0 = rect.top + view.scrollY;
  const outerRadius = Math.min(Math.max(0, Number.parseFloat(style.borderTopLeftRadius) || 0), Math.min(width, height) / 2);
  const output: StructuredRect[] = [];
  // CSS paints the last background layer first (bottom-most) and the first layer last (top-most).
  for (let layerIndex = layers.length - 1; layerIndex >= 0; layerIndex--) {
    const clipKind = styleLayerValue(clips, layerIndex, "border-box");
    const sizeValue = styleLayerValue(sizes, layerIndex, "auto");
    const positionValue = styleLayerValue(positions, layerIndex, "0% 0%");
    const blendValue = styleLayerValue(blends, layerIndex, "normal");
    if (!["border-box", "padding-box", "content-box"].includes(clipKind)) return null;
    if (sizeValue && !["auto", "auto auto", "100% 100%"].includes(sizeValue)) return null;
    if (positionValue && !["0% 0%", "0px 0px", "0% 0px", "0px 0%"].includes(positionValue)) return null;
    if (blendValue && blendValue !== "normal") return null;
    let insetLeft = 0, insetTop = 0, insetRight = 0, insetBottom = 0;
    if (clipKind !== "border-box") {
      insetLeft += borderLeft; insetTop += borderTop; insetRight += borderRight; insetBottom += borderBottom;
    }
    if (clipKind === "content-box") {
      insetLeft += paddingLeft; insetTop += paddingTop; insetRight += paddingRight; insetBottom += paddingBottom;
    }
    const bx0 = x0 + insetLeft;
    const by0 = y0 + insetTop;
    const bw = width - insetLeft - insetRight;
    const bh = height - insetTop - insetBottom;
    if (!(bw > 0 && bh > 0)) continue;
    const spec = parseLinearGradientLayer(layers[layerIndex], bw, bh);
    if (!spec) return null;
    const radius = Math.min(Math.max(0, outerRadius - Math.max(insetLeft, insetTop, insetRight, insetBottom)), Math.min(bw, bh) / 2);
    if (gradientStopsAreSolid(spec)) {
      const color = spec.stops[0]?.color;
      if (!color || color.a <= 1e-6) continue;
      const solid: StructuredRect = {
        type: "rect", x: rounded(bx0), y: rounded(by0), width: rounded(bw), height: rounded(bh),
        fill: gradientColorHex(color), radius,
      };
      const clipped = clampStructuredRect(solid, clip);
      if (clipped) output.push(clipped);
      continue;
    }
    const rad = spec.angleDeg * Math.PI / 180;
    const dx = Math.sin(rad), dy = -Math.cos(rad);
    const cx = bx0 + bw / 2, cy = by0 + bh / 2;
    const sample = (px: number, py: number): string => gradientColorHex(
      sampleLinearGradient(spec, spec.lineLength / 2 + (px - cx) * dx + (py - cy) * dy),
    );
    const cornerInset = (distance: number): number => {
      if (radius <= 0 || distance >= radius) return 0;
      const d = Math.max(0, radius - Math.max(0, distance));
      return radius - Math.sqrt(Math.max(0, radius * radius - d * d));
    };
    const pushBand = (x1: number, y1: number, x2: number, y2: number): void => {
      if (x2 - x1 < 0.05 || y2 - y1 < 0.05) return;
      const band: StructuredRect = {
        type: "rect", x: rounded(x1), y: rounded(y1),
        width: rounded(x2 - x1), height: rounded(y2 - y1),
        fill: sample((x1 + x2) / 2, (y1 + y2) / 2), radius: 0,
      };
      const clipped = clampStructuredRect(band, clip);
      if (clipped) output.push(clipped);
    };
    const axis = Math.abs(dx) <= 1e-6 ? "vertical" : (Math.abs(dy) <= 1e-6 ? "horizontal" : "diagonal");
    if (axis === "vertical") {
      const bands = Math.max(2, Math.min(64, Math.ceil(bh / 4)));
      const step = bh / bands;
      for (let i = 0; i < bands; i++) {
        const ry0 = i * step, ry1 = (i + 1) * step;
        const inset = radius > 0 ? Math.max(cornerInset(ry0), cornerInset(bh - ry1)) : 0;
        pushBand(bx0 + inset, by0 + ry0, bx0 + bw - inset, by0 + ry1);
      }
      continue;
    }
    if (axis === "horizontal") {
      const bands = Math.max(2, Math.min(64, Math.ceil(bw / 4)));
      const step = bw / bands;
      for (let i = 0; i < bands; i++) {
        const rx0 = i * step, rx1 = (i + 1) * step;
        const inset = radius > 0 ? Math.max(cornerInset(rx0), cornerInset(bw - rx1)) : 0;
        pushBand(bx0 + rx0, by0 + inset, bx0 + rx1, by0 + bh - inset);
      }
      continue;
    }
    const cellSize = Math.max(6, Math.sqrt((bw * bh) / 120));
    let cols = Math.max(1, Math.min(24, Math.ceil(bw / cellSize)));
    let rows = Math.max(1, Math.min(24, Math.ceil(bh / cellSize)));
    while (cols * rows > 144) {
      if (cols >= rows && cols > 1) cols--;
      else if (rows > 1) rows--;
      else break;
    }
    const cw = bw / cols, ch = bh / rows;
    for (let r = 0; r < rows; r++) {
      const ry0 = r * ch, ry1 = (r + 1) * ch;
      for (let c = 0; c < cols; c++) {
        const rx0 = c * cw, rx1 = (c + 1) * cw;
        let lx0 = rx0, lx1 = rx1, ly0 = ry0, ly1 = ry1;
        if (radius > 0) {
          if (rx0 < radius) lx0 = Math.max(lx0, Math.max(cornerInset(ry0), cornerInset(bh - ry1)));
          if (rx1 > bw - radius) lx1 = Math.min(lx1, bw - Math.max(cornerInset(ry0), cornerInset(bh - ry1)));
          if (ry0 < radius) ly0 = Math.max(ly0, Math.max(cornerInset(rx0), cornerInset(bw - rx1)));
          if (ry1 > bh - radius) ly1 = Math.min(ly1, bh - Math.max(cornerInset(rx0), cornerInset(bw - rx1)));
        }
        pushBand(bx0 + lx0, by0 + ly0, bx0 + lx1, by0 + ly1);
      }
    }
  }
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
): Array<{ top: number; bottom: number; atomic?: boolean }> {
  const spans: Array<{ top: number; bottom: number; atomic?: boolean }> = [];
  const add = (el: Element, rect: DOMRect, atomic = false): void => {
    const top = Math.max(0, Math.min(sourceHeight, rect.top + view.scrollY));
    const bottom = Math.max(0, Math.min(sourceHeight, rect.bottom + view.scrollY));
    if (bottom - top >= 44) spans.push({ top: rounded(top), bottom: rounded(bottom), ...(atomic ? { atomic: true } : {}) });
  };
  // Leg 1 (v0.3.5): anchors wrapping a real thumbnail plus text, and article/list-item cards.
  const thumbnailHosts = new Set<Element>();
  const candidates = Array.from(document.body.querySelectorAll("a[href], article, li")).slice(0, 4000);
  for (const el of candidates) {
    checkpoint(options);
    if (options.omitElements?.has(el) || el.matches(OWN_UI) || el.closest(OWN_UI)) continue;
    if (!visibleTextParent(el, view, { ignoreAriaHidden: options.ignoreAriaHidden }) || isInFixedTree(el, view)) continue;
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
    add(el, rect);
    thumbnailHosts.add(el);
  }
  // Leg 2 (v0.3.19): generic "card chrome" containers — rounded, filled, shadowed/bordered blocks
  // (Outlook's pricing cards, download tiles, resource/news cards are plain <div class="card">, not
  // links or list items). Only the innermost card of a nested wrapper is kept so a grid/carousel
  // wrapper never blocks every cut inside its own cards.
  const chromeCards: Array<{ el: Element; rect: DOMRect }> = [];
  const all = Array.from(document.body.querySelectorAll("*"));
  const limit = Math.min(all.length, 12000);
  for (let index = 0; index < limit; index++) {
    if (index % 100 === 0) checkpoint(options);
    const el = all[index];
    if (thumbnailHosts.has(el) || options.omitElements?.has(el) || el.matches(OWN_UI) || el.closest(OWN_UI)) continue;
    if (/^(IMG|VIDEO|SVG|CANVAS|IFRAME|OBJECT|EMBED|INPUT|TEXTAREA|SELECT|BUTTON|P|SPAN|A|LI|UL|OL|H[1-6]|BR|HR|TABLE|TR|TD|TH)$/.test(el.tagName)) continue;
    const rect = el.getBoundingClientRect();
    if (!(rect.width >= sourceWidth * 0.18 && rect.width <= sourceWidth + 1 && rect.height >= 44 && rect.height <= idealHeight * 0.85)) continue;
    if (isInFixedTree(el, view)) continue;
    const style = view.getComputedStyle(el);
    if (!style || style.display === "inline" || style.display === "contents" || style.display === "none") continue;
    if (style.position === "fixed" || style.position === "sticky") continue;
    const fill = androidColor(style.backgroundColor);
    const borderWidth = (["borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth"] as const)
      .reduce((sum, key) => sum + Math.max(0, Number.parseFloat(style[key]) || 0), 0);
    const shadow = Boolean(style.boxShadow && style.boxShadow !== "none");
    const radius = Math.max(0, Number.parseFloat(style.borderTopLeftRadius) || 0);
    const chrome = (fill ? 1 : 0) + (borderWidth > 0 ? 1 : 0) + (shadow ? 1 : 0) + (radius >= 4 ? 1 : 0);
    if (chrome < 2) continue;
    if (!visibleTextParent(el, view, { ignoreAriaHidden: options.ignoreAriaHidden })) continue;
    if ((el.textContent || "").replace(/\s+/g, "").length < 2) continue;
    chromeCards.push({ el, rect });
  }
  for (const outer of chromeCards) {
    if (chromeCards.some(inner => inner !== outer && outer.el.contains(inner.el))) continue;
    add(outer.el, outer.rect);
  }
  // Leg 3 (v0.3.19): short semantic list items (footnote entries, menu rows) stay atomic so a
  // footnote marker/label is never stranded on the previous page without its body text.
  const items = Array.from(document.body.querySelectorAll("li, dd, dt")).slice(0, 2000);
  for (const el of items) {
    checkpoint(options);
    if (options.omitElements?.has(el) || el.matches(OWN_UI) || el.closest(OWN_UI)) continue;
    if (el.querySelector("ul, ol")) continue;
    if (!visibleTextParent(el, view, { ignoreAriaHidden: options.ignoreAriaHidden }) || isInFixedTree(el, view)) continue;
    const rect = el.getBoundingClientRect();
    if (!(rect.width >= sourceWidth * 0.18 && rect.height >= 24 && rect.height <= idealHeight * 0.3)) continue;
    if ((el.textContent || "").replace(/\s+/g, "").length < 2) continue;
    add(el, rect);
  }
  // Leg 4 (v0.3.20): heading blocks stay together. A heading (h1–h6) may sit under an eyebrow
  // label and above a lead paragraph that live in wrapper divs (Outlook's "开始导览" eyebrow +
  // "查看 Outlook 的实际操作" H2 + paragraph are all inside one `.block-heading` box). Treat the
  // highest ancestor that still belongs to the heading block (<= 60% of an ideal page and starting
  // at most 140px above the heading, with <= 600 chars of text) as the atomic unit; when no such
  // wrapper exists, bind the heading (plus a short eyebrow directly above it) to the first text line
  // of the next sibling block so a bare title is never stranded at a page bottom.
  const firstTextLineBottom = (el: Element): number | null => {
    const textWalker = document.createTreeWalker(el, 4 /* text */);
    let node = textWalker.nextNode();
    for (let guard = 0; node && guard < 80; guard++, node = textWalker.nextNode()) {
      const textNode = node as Text;
      if (!(textNode.textContent || "").trim()) continue;
      try {
        const range = document.createRange();
        range.selectNodeContents(textNode);
        const box = Array.from(range.getClientRects()).filter(r => r.width > 0 && r.height > 0)[0];
        if (box) return box.bottom + view.scrollY;
      } catch { /* no Range support */ }
      return null;
    }
    return null;
  };
  const headingNodes = Array.from(document.body.querySelectorAll("h1, h2, h3, h4, h5, h6")).slice(0, 500);
  for (const heading of headingNodes) {
    checkpoint(options);
    if (options.omitElements?.has(heading) || heading.matches(OWN_UI) || heading.closest(OWN_UI)) continue;
    if (isInFixedTree(heading, view)) continue;
    const headingRect = heading.getBoundingClientRect();
    if (!(headingRect.width >= 40 && headingRect.height >= 12)) continue;
    let headingStyle: CSSStyleDeclaration | null = null;
    try { headingStyle = view.getComputedStyle(heading); } catch { headingStyle = null; }
    if (headingStyle && (headingStyle.display === "none" || headingStyle.visibility === "hidden")) continue;
    const headingTop = headingRect.top + view.scrollY;
    const headingBottom = headingRect.bottom + view.scrollY;
    let unit: Element = heading;
    let top = headingTop;
    let bottom = headingBottom;
    let node: Element | null = heading.parentElement;
    for (let depth = 0; node && node !== document.body && depth < 5; depth++, node = node.parentElement) {
      const rect = node.getBoundingClientRect();
      const nodeTop = rect.top + view.scrollY;
      const nodeBottom = rect.bottom + view.scrollY;
      const nodeHeight = nodeBottom - nodeTop;
      if (!(rect.width >= 40 && rect.width <= sourceWidth + 1)) break;
      if (nodeTop < headingTop - 140 || nodeHeight > Math.min(idealHeight * 0.6, 560)) break;
      if (nodeBottom < headingBottom - 1) break;
      if ((node.textContent || "").replace(/\s+/g, " ").trim().length > 600) break;
      const nodeStyle = view.getComputedStyle(node);
      if (nodeStyle.display === "inline" || nodeStyle.display === "contents") break;
      unit = node; top = nodeTop; bottom = nodeBottom;
    }
    const unitHeight = bottom - top;
    if (unit === heading || bottom - headingBottom < 12 || unitHeight < 44) {
      // No wrapper: bind the heading to a short eyebrow above and the next text block's first line.
      const prev = heading.previousElementSibling;
      if (prev) {
        const prevRect = prev.getBoundingClientRect();
        const gap = headingRect.top - prevRect.bottom;
        const label = (prev.textContent || "").replace(/\s+/g, "");
        if (prevRect.height >= 8 && prevRect.height <= 48 && label.length >= 1 && label.length <= 24 && gap >= -4 && gap <= 28) {
          top = Math.min(top, prevRect.top + view.scrollY);
        }
      }
      const anchorBottom = bottom - view.scrollY;
      let next: Element | null = unit.nextElementSibling;
      for (let guard = 0; next && guard < 6 && !(next.textContent || "").trim(); guard++) next = next.nextElementSibling;
      if (next) {
        const nextRect = next.getBoundingClientRect();
        const gap = nextRect.top - anchorBottom;
        const firstLine = firstTextLineBottom(next);
        if (nextRect.height > 0 && gap >= -4 && gap <= 40 && firstLine !== null) {
          bottom = Math.max(bottom, Math.min(firstLine, nextRect.bottom + view.scrollY));
        }
      }
    }
    if (bottom - top >= 44) {
      spans.push({ top: rounded(Math.max(0, top)), bottom: rounded(Math.min(sourceHeight, bottom)) });
    }
  }
  // Leg 5 (v0.3.20): a narrow link list (footer navigation column) is one atomic column — cutting
  // inside it leaves a single stray link (e.g. "面向学生的 Azure") alone at the top of the next
  // page without its column heading. Only narrow, short lists qualify; wide or tall lists
  // (FAQ question lists, tables of contents) must still be allowed to break across pages.
  const lists = Array.from(document.body.querySelectorAll("ul, ol")).slice(0, 600);
  for (const list of lists) {
    checkpoint(options);
    if (options.omitElements?.has(list) || list.matches(OWN_UI) || list.closest(OWN_UI)) continue;
    if (isInFixedTree(list, view)) continue;
    const listItems = Array.from(list.children).filter(child => /^(LI|DD|DT)$/.test(child.tagName.toUpperCase()) && (child.textContent || "").trim().length > 0);
    if (listItems.length < 3) continue;
    if (listItems.some(item => item.querySelector("ul, ol"))) continue;
    const rect = list.getBoundingClientRect();
    if (!(rect.width >= sourceWidth * 0.1 && rect.width <= sourceWidth * 0.45)) continue;
    if (!(rect.height >= 44 && rect.height <= idealHeight * 0.85)) continue;
    const listStyle = view.getComputedStyle(list);
    if (listStyle.display === "none" || listStyle.visibility === "hidden") continue;
    if ((list.textContent || "").replace(/\s+/g, "").length > 400) continue;
    let target: Element = list;
    const parent = list.parentElement;
    if (parent && parent !== document.body && parent !== document.documentElement && parent.children.length <= 3) {
      const parentRect = parent.getBoundingClientRect();
      const heading = Array.from(parent.children).find(child => child !== list && /^H[1-6]$/.test(child.tagName));
      if (heading && parentRect.width >= sourceWidth * 0.1 && parentRect.width <= sourceWidth * 0.45 &&
        parentRect.height >= 44 && parentRect.height <= idealHeight * 0.85 &&
        (parent.textContent || "").replace(/\s+/g, "").length <= 400) target = parent;
    }
    add(target, target.getBoundingClientRect());
  }
  // Leg 6 (v0.3.24): repeated feed/update rows (marker icon + timestamp + body) that are plain
  // <div>s, not links/articles/list items — e.g. lichess `.daily-feed__update` timeline entries.
  // Their icon/timestamp lived in one child and the body in another, so a page cut between them
  // stranded the marker and time on the previous page. Repeated siblings with the same class,
  // a visible icon/thumbnail and short-to-medium text become soft keep-together rows.
  const firstVisibleChild = (child: Element, parent: Element): boolean => {
    for (const sib of Array.from(parent.children)) {
      if (sib === child) return true;
      if (/^(SCRIPT|STYLE|TEMPLATE|LINK|META)$/i.test(sib.tagName)) continue;
      const style = view.getComputedStyle(sib);
      if (!style || style.display === "none" || style.visibility === "hidden" || Number.parseFloat(style.opacity || "1") === 0) continue;
      const box = sib.getBoundingClientRect();
      if (box.width < 1 || box.height < 1) continue;
      return false;
    }
    return false;
  };
  const expandRowBox = (el: Element, rect: DOMRect): { top: number; bottom: number } => {
    let boxTop = rect.top;
    let boxBottom = rect.bottom;
    // v0.3.27: feed markers use negative margins / floats and stick out above the row box.
    // Include visible media/icon descendants so a cut can never shave the marker onto the
    // previous page (the lichess globe sliver at the bottom of page 2).
    const visuals = Array.from(el.querySelectorAll("img, svg, canvas, video, picture, [class*='marker'], [class*='icon'], [class*='flair']")).slice(0, 24);
    for (const node of visuals) {
      const box = node.getBoundingClientRect();
      if (box.width < 2 || box.height < 2) continue;
      // Only icons anchored to this row (inside it, or protruding slightly above due to a
      // negative margin). Decorative sprites positioned far away are not part of the row box.
      if (box.bottom < rect.top || box.top > rect.bottom) continue;
      if (box.top < rect.top - 40) continue;
      boxTop = Math.min(boxTop, box.top);
      boxBottom = Math.max(boxBottom, box.bottom);
    }
    // If this row is the first visible content of an enclosing rounded/filled card, include the
    // card's top padding and rounded corner; cutting inside that padding leaves a 20px card-top
    // sliver (with the marker's negative margin peeking out) at the bottom of the previous page.
    let current: Element | null = el;
    for (let depth = 0; depth < 4 && current && current.parentElement; depth++) {
      const anc: Element | null = current.parentElement;
      if (!anc || anc === document.body || anc === document.documentElement) break;
      if (!firstVisibleChild(current, anc)) break;
      const ancRect = anc.getBoundingClientRect();
      if (ancRect.width < sourceWidth * 0.18 || ancRect.height < 44 || ancRect.height > sourceHeight) break;
      const style = view.getComputedStyle(anc);
      const hasFill = Boolean(androidColor(style.backgroundColor));
      const radius = Math.max(0, Number.parseFloat(style.borderTopLeftRadius) || 0);
      const shadow = Boolean(style.boxShadow && style.boxShadow !== "none");
      if (hasFill || radius >= 4 || shadow) {
        boxTop = Math.min(boxTop, ancRect.top);
        boxBottom = Math.max(boxBottom, ancRect.bottom);
        break;
      }
      current = anc;
    }
    if (boxTop < rect.top) boxTop -= 2;
    if (boxBottom > rect.bottom) boxBottom += 2;
    return { top: boxTop, bottom: boxBottom };
  };
  const rows = Array.from(document.body.querySelectorAll("div, section")).slice(0, 4000);
  for (const el of rows) {
    checkpoint(options);
    if (options.omitElements?.has(el) || el.matches(OWN_UI) || el.closest(OWN_UI)) continue;
    if (el.querySelector("article")) continue;
    if (!visibleTextParent(el, view, { ignoreAriaHidden: options.ignoreAriaHidden }) || isInFixedTree(el, view)) continue;
    const parent = el.parentElement;
    if (!parent) continue;
    const cls = typeof el.className === "string" ? el.className.trim() : "";
    if (!cls) continue;
    let sameSiblings = 0;
    for (const sib of Array.from(parent.children)) {
      if (sib === el || sib.tagName !== el.tagName) continue;
      if (typeof sib.className === "string" && sib.className.trim() === cls) sameSiblings++;
    }
    if (sameSiblings < 1) continue;
    const rect = el.getBoundingClientRect();
    if (!(rect.width >= sourceWidth * 0.18 && rect.width <= sourceWidth + 1 && rect.height >= 24 && rect.height <= idealHeight * 0.35)) continue;
    const textLength = (el.textContent || "").replace(/\s+/g, "").length;
    if (textLength < 2 || textLength > 600) continue;
    const media = Array.from(el.querySelectorAll("img, svg, canvas, video, picture")).slice(0, 8).some(node => {
      const box = node.getBoundingClientRect();
      return box.width >= 12 && box.height >= 12;
    });
    const iconMark = Boolean(el.querySelector("[data-icon], [class*='icon'], [class*='marker'], [class*='flair']"));
    if (!media && !iconMark) continue;
    const expanded = expandRowBox(el, rect);
    add(el, { top: expanded.top, bottom: expanded.bottom } as DOMRect);
  }
  // Leg 7 (v0.3.26): page footer navigation stays one block. When extra content pushes the
  // footer down, its link grid used to split across two pages (first row stranded at the bottom
  // of page N, remaining rows/social links alone on page N+1). Keep footers up to half a page
  // atomic so the whole footer moves to the next page instead of being sliced.
  const footers = Array.from(document.body.querySelectorAll("footer, [role='contentinfo']")).slice(0, 6);
  for (const footer of footers) {
    checkpoint(options);
    if (options.omitElements?.has(footer) || footer.matches(OWN_UI) || footer.closest(OWN_UI)) continue;
    if (!visibleTextParent(footer, view, { ignoreAriaHidden: options.ignoreAriaHidden }) || isInFixedTree(footer, view)) continue;
    const rect = footer.getBoundingClientRect();
    if (!(rect.width >= sourceWidth * 0.18 && rect.height >= 44 && rect.height <= idealHeight * 0.5)) continue;
    add(footer, rect);
  }
  // Leg 7b (v0.3.28): generic link-only footer grids. Sites do not always use <footer> /
  // role=contentinfo — lichess renders its footer as `div.lobby__about` (8 nav links +
  // `.connect-links` with 6 social links). Keep small, link-dominated, text-light link grids
  // (no images/headings/paragraphs) atomic so the footer never splits its first row from the
  // rest across two pages.
  const linkBlocks = Array.from(document.body.querySelectorAll("footer, [role='contentinfo'], div, nav, section, ul")).slice(0, 4000);
  const linkFooterTargets = new Set<Element>();
  for (const block of linkBlocks) {
    checkpoint(options);
    if (linkFooterTargets.has(block)) continue;
    if (options.omitElements?.has(block) || block.matches(OWN_UI) || block.closest(OWN_UI)) continue;
    if (isInFixedTree(block, view) || !visibleTextParent(block, view, { ignoreAriaHidden: options.ignoreAriaHidden })) continue;
    const rect = block.getBoundingClientRect();
    if (!(rect.width >= sourceWidth * 0.18 && rect.width <= sourceWidth + 1 && rect.height >= 44 && rect.height <= idealHeight * 0.5)) continue;
    if (block.querySelector("img, svg, canvas, video, picture, h1, h2, h3, h4, h5, h6, p")) continue;
    const anchors = Array.from(block.querySelectorAll("a")).slice(0, 48);
    if (anchors.length < 4 || anchors.length > 40) continue;
    const totalText = (block.textContent || "").replace(/\s+/g, "").length;
    if (totalText < 8 || totalText > 240) continue;
    const linkText = anchors.reduce((sum, anchor) => sum + (anchor.textContent || "").replace(/\s+/g, "").length, 0);
    if (linkText < totalText * 0.75) continue;
    linkFooterTargets.add(block);
    add(block, rect);
  }
  // Leg 8 (v0.3.27): compact vertical link lists whose trailing "more / 更多 »" link used to be
  // stranded alone at the top of the next page (lichess `.lobby__streams`: 3 streamer links +
  // a.more "主播 »"). Protect the trailing cluster (enough last rows to cover >=44px) so the
  // more-link always travels with at least one neighbouring row.
  const compactLinkLists = Array.from(document.body.querySelectorAll("section, div, nav, aside")).slice(0, 4000);
  for (const container of compactLinkLists) {
    checkpoint(options);
    if (options.omitElements?.has(container) || container.matches(OWN_UI) || container.closest(OWN_UI)) continue;
    if (isInFixedTree(container, view) || !visibleTextParent(container, view, { ignoreAriaHidden: options.ignoreAriaHidden })) continue;
    const containerRect = container.getBoundingClientRect();
    if (!(containerRect.width >= sourceWidth * 0.18 && containerRect.height >= 44 && containerRect.height <= idealHeight * 0.45)) continue;
    if ((container.textContent || "").replace(/\s+/g, "").length > 500) continue;
    const visibleKids = Array.from(container.children).filter(child => {
      if (/^(SCRIPT|STYLE|TEMPLATE|LINK|META)$/i.test(child.tagName)) return false;
      const style = view.getComputedStyle(child);
      if (!style || style.display === "none" || style.visibility === "hidden" || Number.parseFloat(style.opacity || "1") === 0) return false;
      const box = child.getBoundingClientRect();
      return box.width > 1 && box.height > 1;
    });
    if (visibleKids.length < 2 || visibleKids.length > 12) continue;
    const anchors = visibleKids.filter(child => child.tagName === "A");
    if (anchors.length < 2 || anchors.length < visibleKids.length * 0.6) continue;
    const last = visibleKids[visibleKids.length - 1];
    if (last.tagName !== "A") continue;
    const lastText = (last.textContent || "").replace(/\s+/g, "");
    if (lastText.length < 1 || lastText.length > 24) continue;
    let top = Number.POSITIVE_INFINITY;
    let bottom = Number.NEGATIVE_INFINITY;
    for (let i = visibleKids.length - 1, taken = 0; i >= 0 && taken < 4; i--, taken++) {
      const box = visibleKids[i].getBoundingClientRect();
      top = Math.min(top, box.top);
      bottom = Math.max(bottom, box.bottom);
      if (bottom - top >= 44) break;
    }
    if (bottom - top < 44) bottom = Math.max(bottom, containerRect.bottom);
    if (bottom - top >= 44) {
      spans.push({
        top: rounded(Math.max(0, Math.min(sourceHeight, top + view.scrollY))),
        bottom: rounded(Math.max(0, Math.min(sourceHeight, bottom + view.scrollY))),
      });
    }
  }
  // Leg 9 (v0.3.27): chess boards / large square media cards are atomic, not "tall soft cards"
  // that the page planner is allowed to split down the middle (lichess TV board was cut in half
  // across pages 4-5). Mark the enclosing card (players + board + status, up to ~0.92 page) as
  // atomic so the elastic fallback in planStructuredSlices moves/keeps it whole instead.
  const isLargeSquare = (box: DOMRect): boolean => {
    if (box.width < sourceWidth * 0.25 || box.width > sourceWidth + 1.5) return false;
    if (box.height < idealHeight * 0.30 || box.height > idealHeight * 0.85) return false;
    return Math.abs(box.width - box.height) <= Math.max(box.width, box.height) * 0.12;
  };
  const boardNodes = Array.from(document.body.querySelectorAll("img, svg, canvas, cg-board, [class*='board'], [class*='Board']")).slice(0, 3000);
  const atomicTargets = new Set<Element>();
  for (const node of boardNodes) {
    if (atomicTargets.size >= 12) break;
    checkpoint(options);
    if (options.omitElements?.has(node) || node.matches(OWN_UI) || node.closest(OWN_UI)) continue;
    if (isInFixedTree(node, view)) continue;
    const box = node.getBoundingClientRect();
    if (!isLargeSquare(box)) continue;
    let target: Element = node;
    let targetRect = box;
    let current: Element | null = node;
    for (let depth = 0; depth < 4 && current && current.parentElement; depth++) {
      const anc: Element | null = current.parentElement;
      if (!anc || anc === document.body || anc === document.documentElement) break;
      if (anc.matches(OWN_UI) || anc.closest(OWN_UI)) break;
      const ancRect = anc.getBoundingClientRect();
      if (ancRect.width < sourceWidth * 0.18 || ancRect.width > sourceWidth + 1.5) break;
      if (ancRect.height < targetRect.height || ancRect.height > idealHeight * 0.92) break;
      const bigMedia = Array.from(anc.querySelectorAll("img, svg, canvas, cg-board")).filter(candidate =>
        isLargeSquare(candidate.getBoundingClientRect())).length;
      if (bigMedia > 2) break;
      if ((anc.textContent || "").replace(/\s+/g, "").length > 260) break;
      target = anc;
      targetRect = ancRect;
      current = anc;
    }
    if (atomicTargets.has(target)) continue;
    atomicTargets.add(target);
    const top = rounded(Math.max(0, Math.min(sourceHeight, targetRect.top + view.scrollY)));
    const bottom = rounded(Math.max(0, Math.min(sourceHeight, targetRect.bottom + view.scrollY)));
    if (bottom - top >= 44) spans.push({ top, bottom, atomic: true });
  }
  // Leg 10 (v0.4.0-rc.6): transparent module sections. Some sites (e.g. Ctrip's 企业商旅 block) wrap
  // a short module title and its body in plain transparent divs with zero card chrome
  // (no fill/border/shadow/radius), so Leg 2's chrome >= 2 filter skipped them and a page cut could
  // land between the module title and its body. Keep such title+body modules atomic.
  const moduleNodes = Array.from(document.body.querySelectorAll("section, div, article, aside, main")).slice(0, 4000);
  const moduleSeen = new Set<string>();
  for (const el of moduleNodes) {
    checkpoint(options);
    if (el.matches(OWN_UI) || el.closest(OWN_UI) || options.omitElements?.has(el)) continue;
    if (el.matches("nav, header, footer, form")) continue;
    if (isInFixedTree(el, view)) continue;
    const rect = el.getBoundingClientRect();
    if (!(rect.width >= sourceWidth * 0.18 && rect.width <= sourceWidth + 1 &&
      rect.height >= 44 && rect.height <= idealHeight * 0.85)) continue;
    const style = view.getComputedStyle(el);
    if (!style || style.display === "inline" || style.display === "contents" || style.display === "none") continue;
    if (style.position === "fixed" || style.position === "sticky") continue;
    const fill = androidColor(style.backgroundColor);
    const borderWidth = (["borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth"] as const)
      .reduce((sum, key) => sum + Math.max(0, Number.parseFloat(style[key]) || 0), 0);
    const shadow = Boolean(style.boxShadow && style.boxShadow !== "none");
    const radius = Math.max(0, Number.parseFloat(style.borderTopLeftRadius) || 0);
    const hasBgImage = Boolean(style.backgroundImage && style.backgroundImage !== "none");
    if (fill || borderWidth > 0 || shadow || radius > 0 || hasBgImage) continue;
    if (!visibleTextParent(el, view, { ignoreAriaHidden: options.ignoreAriaHidden })) continue;
    const totalText = (el.textContent || "").replace(/\s+/g, "");
    if (totalText.length < 4 || totalText.length > 1500) continue;
    const visibleChildren = Array.from(el.children)
      .map(child => ({ child, box: child.getBoundingClientRect(), style: view.getComputedStyle(child) }))
      .filter(item => item.style && item.style.display !== "none" && item.style.visibility !== "hidden" &&
        Number.parseFloat(item.style.opacity || "1") !== 0 && item.box.width > 1 && item.box.height > 1);
    if (visibleChildren.length < 2) continue;
    const blockText = (node: Element): string => (node.textContent || "").replace(/\s+/g, "");
    let matched = false;
    for (let i = 0; i < Math.min(2, visibleChildren.length - 1) && !matched; i++) {
      const title = visibleChildren[i];
      const titleText = blockText(title.child);
      if (titleText.length < 1 || titleText.length > 40) continue;
      if (title.box.height < 12 || title.box.height > 80) continue;
      if (title.box.top < rect.top - 2 || title.box.top > rect.top + Math.max(48, rect.height * 0.35)) continue;
      if (title.child.querySelector("img, svg, video, canvas, a, button, input, textarea, select")) continue;
      for (let j = i + 1; j < visibleChildren.length; j++) {
        const body = visibleChildren[j];
        if (body.box.top < title.box.bottom - 8) continue;
        const bodyText = blockText(body.child);
        const hasMediaOrLink = Boolean(body.child.matches("a, img, video, canvas, ul, ol") ||
          body.child.querySelector("a, img, video, canvas, ul, ol"));
        if (bodyText.length < 8 && !hasMediaOrLink) continue;
        matched = true;
        break;
      }
    }
    if (!matched) continue;
    const top = Math.max(0, Math.min(sourceHeight, rect.top + view.scrollY));
    const bottom = Math.max(0, Math.min(sourceHeight, rect.bottom + view.scrollY));
    const key = `${rounded(top)}:${rounded(bottom)}`;
    if (moduleSeen.has(key)) continue;
    moduleSeen.add(key);
    add(el, rect, true);
  }
  // Leg 11 (v0.4.0-rc.6): protect embedded images/media from being sliced in half across pages.
  // Media already covered by a card/module keep span is skipped; tiny icons (<24px) and media
  // taller than a normal page stay in normal flow.
  const mediaNodes = Array.from(document.body.querySelectorAll("img, video, canvas")).slice(0, 1500);
  for (const node of mediaNodes) {
    checkpoint(options);
    if (options.omitElements?.has(node) || node.matches(OWN_UI) || node.closest(OWN_UI)) continue;
    if (isInFixedTree(node, view)) continue;
    const style = view.getComputedStyle(node);
    if (style && (style.display === "none" || style.visibility === "hidden" || Number.parseFloat(style.opacity || "1") === 0)) continue;
    const rect = node.getBoundingClientRect();
    if (!(rect.width >= 24 && rect.height >= 24 && rect.height <= idealHeight * 0.85)) continue;
    const top = Math.max(0, Math.min(sourceHeight, rect.top + view.scrollY));
    const bottom = Math.max(0, Math.min(sourceHeight, rect.bottom + view.scrollY));
    if (bottom - top < 24) continue;
    if (spans.some(span => span.top <= top + 0.5 && span.bottom >= bottom - 0.5)) continue;
    spans.push({ top: rounded(top), bottom: rounded(bottom), atomic: true });
  }
  return spans;
}

/**
 * `position: fixed` overlays anchored in the lower part of the viewport — small "Open in App"
 * pills as well as viewport-wide consent / bottom-sheet panels with buttons — permanently cover
 * in-flow cards/paragraphs in a static PDF. Identify only non-navigation, non-form floating
 * overlays that visibly overlap flow content; top headers, nav bars and toolbars are never removed.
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
    if (!(rect.width > 0 && rect.height > 0 && rect.top >= vh * 0.4 && rect.top < vh)) continue;
    if (el.matches("nav,header,footer,[role='navigation'],[role='search'],[role='toolbar'],form") ||
      el.querySelector("nav,[role='navigation'],form,input,textarea,select")) continue;
    // (a) small floating pill/bar anchored in the lower half, or
    // (b) consent / bottom-sheet panel: a viewport-wide fixed box carrying its own buttons
    //     (cookie banners, app-install sheets) — previously only height <= 96px qualified, so a
    //     145px translated consent panel was baked over the cards underneath.
    const compactBar = rect.height <= Math.min(96, vh * 0.16) && rect.top >= vh * 0.5 && rect.width <= vw * 0.95;
    const hasControls = el.matches("button,[role='button']") || Boolean(el.querySelector("button,[role='button']"));
    const actionPanel = hasControls && rect.height <= vh * 0.6 && rect.width >= vw * 0.25 && rect.width <= vw;
    if (!compactBar && !actionPanel) continue;
    if (overlapsFlowContent(el, rect)) found.push(el);
  }
  return found;
}

/**
 * v0.3.34: mobile sites sometimes keep a clone of a section header in a position:fixed
 * "suspend" bar after scrolling back to the top (m.sohu.com leaves "为你推荐 / 明日头条" at
 * top:-1 after returning from the recommendation feed). That clone is viewport chrome, not
 * document content, and painting it at y=0 duplicated the real header from page 13 at the top
 * of page 1. Identify a small top fixed root whose visible text exactly matches a non-fixed
 * element elsewhere in the document and omit only that fixed clone; unique fixed headers such
 * as site logos remain untouched.
 */
export function findDuplicateFixedOverlays(document: Document, view: Window): Element[] {
  const found: Element[] = [];
  if (!document.body) return found;
  const vh = view.innerHeight || 768;
  const vw = view.innerWidth || 1024;
  const all = Array.from(document.body.querySelectorAll("*"));
  if (!all.length) return found;
  const normalizedText = new Map<Element, string>();
  const LIMIT = 240;
  for (let i = all.length - 1; i >= 0; i--) {
    const el = all[i];
    let text = "";
    let tooLong = false;
    for (const node of Array.from(el.childNodes)) {
      if (node.nodeType === 3) {
        text += (node.nodeValue || "").replace(/\s+/g, "");
      } else if (node.nodeType === 1) {
        const child = normalizedText.get(node as Element) || "";
        if (child.startsWith("\u0000")) { tooLong = true; break; }
        text += child;
      }
      if (text.length > LIMIT) { tooLong = true; break; }
    }
    normalizedText.set(el, tooLong ? "\u0000" + text.slice(0, LIMIT) : text);
  }
  const fixedRoots: Element[] = [];
  for (const el of all) {
    if (el.matches(OWN_UI) || el.closest(OWN_UI)) continue;
    const style = view.getComputedStyle(el);
    if (style.position !== "fixed" || style.display === "none" || style.visibility === "hidden") continue;
    let parent: Element | null = el.parentElement;
    let nested = false;
    while (parent && parent !== document.body) {
      if (view.getComputedStyle(parent).position === "fixed") { nested = true; break; }
      parent = parent.parentElement;
    }
    if (!nested) fixedRoots.push(el);
  }
  for (const root of fixedRoots) {
    const rect = root.getBoundingClientRect();
    if (!(rect.width >= vw * 0.25 && rect.height > 0 && rect.height <= 180 && rect.top <= vh * 0.35)) continue;
    const target = normalizedText.get(root) || "";
    if (target.startsWith("\u0000") || target.length < 4 || target.length > 160) continue;
    let duplicate = false;
    for (const candidate of all) {
      if (candidate === root || root.contains(candidate) || candidate.contains(root) ||
        (normalizedText.get(candidate) || "") !== target) continue;
      if (isInFixedTree(candidate, view) || candidate.matches(OWN_UI) || candidate.closest(OWN_UI)) continue;
      if (!visibleTextParent(candidate, view, { ignoreAriaHidden: false })) continue;
      duplicate = true;
      break;
    }
    if (duplicate) found.push(root);
  }
  return found;
}

interface VerticalFadeMask { top: number; bottom: number; fadeStart: number; fadeEnd: number }

/** Parse rgb()/rgba() stop colour to alpha 0..1. */
function colorAlpha(color: string): number | null {
  const m = /^rgba?\(([^)]+)\)$/.exec(color.trim());
  if (!m) {
    if (/^transparent$/i.test(color.trim())) return 0;
    return null;
  }
  const parts = m[1].split(/[\s,/]+/).filter(Boolean);
  if (parts.length >= 4) {
    const a = parts[3].endsWith("%") ? Number.parseFloat(parts[3]) / 100 : Number.parseFloat(parts[3]);
    return Number.isFinite(a) ? Math.max(0, Math.min(1, a)) : null;
  }
  return 1;
}

/** Alpha for any CSS color the extractor can resolve (rgb/rgba, hex, or canvas-normalized modern syntax). */
function shadowColorAlpha(color: string): number | null {
  const direct = colorAlpha(color);
  if (direct !== null) return direct;
  const hex = androidColor(color);
  if (!hex) return null;
  return hex.length === 9 ? Number.parseInt(hex.slice(1, 3), 16) / 255 : 1;
}

/** Resolve one CSS gradient stop position (px / % / calc(100% ± Npx)) against box height. */
function stopPosition(token: string | undefined, boxHeight: number): number | null {
  if (!token) return null;
  const t = token.trim();
  let m = /^calc\(\s*100%\s*([+-])\s*([\d.]+)px\s*\)$/.exec(t);
  if (m) return boxHeight + (m[1] === "-" ? -1 : 1) * Number.parseFloat(m[2]);
  m = /^([\d.]+)%$/.exec(t);
  if (m) return boxHeight * Number.parseFloat(m[1]) / 100;
  m = /^([\d.]+)px$/.exec(t);
  if (m) return Number.parseFloat(m[1]);
  if (Math.abs(Number.parseFloat(t)) < 1e-9 && Number.parseFloat(t) === 0) return 0;
  return null;
}

/**
 * Resolve an effective vertical fade mask applied by an ancestor (or the element itself):
 * `mask-image: linear-gradient(to bottom, #000 0%, #000 calc(100% - 140px), transparent 100%)`.
 * The extractor paints pictures as plain rectangles, so without this the hero stage art keeps
 * its full opacity far below the hero (a solid blue slab behind the cards/research sections).
 * Only simple top-to-bottom alpha fades are modelled; anything else returns null.
 */
export function verticalFadeMask(element: Element, view: Window): VerticalFadeMask | null {
  for (let node: Element | null = element; node && node !== view.document.body; node = node.parentElement) {
    const style = view.getComputedStyle(node) as CSSStyleDeclaration & { webkitMaskImage?: string };
    const raw = style.maskImage && style.maskImage !== "none" ? style.maskImage : style.webkitMaskImage;
    if (!raw || raw === "none") continue;
    if (!raw.startsWith("linear-gradient(")) return null;
    // Extract the first gradient function with balanced parentheses; stacked layers bail out.
    let parenDepth = 0, closeAt = -1;
    for (let i = raw.indexOf("("); i < raw.length; i++) {
      if (raw[i] === "(") parenDepth++;
      else if (raw[i] === ")") { parenDepth--; if (parenDepth === 0) { closeAt = i; break; } }
    }
    if (closeAt < 0 || raw.slice(closeAt + 1).trim() !== "") return null;
    const inner = raw.slice(raw.indexOf("(") + 1, closeAt);
    const parts: string[] = [];
    let depth = 0, start = 0;
    for (let i = 0; i < inner.length; i++) {
      const ch = inner[i];
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
      else if (ch === "," && depth === 0) { parts.push(inner.slice(start, i).trim()); start = i + 1; }
    }
    parts.push(inner.slice(start).trim());
    let body = parts;
    const first = parts[0];
    if (/^to\s|^-?[\d.]+deg$/.test(first)) {
      let horizontal = /to\s+(left|right)/.test(first);
      let upward = /to\s+top/.test(first);
      const angle = /^(-?[\d.]+)deg$/.exec(first);
      if (angle) {
        const deg = ((Number(angle[1]) % 360) + 360) % 360;
        if (deg === 0) upward = true;
        else if (deg === 180) upward = false;
        else if (deg === 90 || deg === 270) horizontal = true;
        else return null;
      }
      // Only top-to-bottom fades are supported; horizontal/diagonal gradients affect single images too rarely.
      if (horizontal && !/to\s+(bottom|top)/.test(first)) return null;
      if (upward) return null;
      body = parts.slice(1);
    }
    const rect = node.getBoundingClientRect();
    const boxHeight = rect.height;
    if (!(boxHeight > 0)) continue;
    const stops: Array<{ pos: number; alpha: number }> = [];
    body.forEach((part, index) => {
      // stop = <color> [position]; colour may be rgb()/rgba()/transparent
      const colorMatch = /^(rgba?\([^)]*\)|transparent)\s*(.*)$/i.exec(part);
      if (!colorMatch) return;
      const alpha = colorAlpha(colorMatch[1]);
      if (alpha === null) return;
      const rest = colorMatch[2].trim();
      let pos = rest ? stopPosition(rest, boxHeight) : null;
      if (pos === null && !rest) pos = index === 0 ? 0 : (index === body.length - 1 ? boxHeight : null);
      if (pos === null) return;
      stops.push({ pos, alpha });
    });
    if (stops.length < 2) return null;
    // Fill missing intermediate positions by even spacing.
    for (let i = 0; i < stops.length; i++) {
      if (!Number.isFinite(stops[i].pos)) return null;
    }
    const ascending = stops.every((stop, i) => i === 0 || stop.pos >= stops[i - 1].pos);
    const monotonic = stops.every((stop, i) => i === 0 || stop.alpha <= stops[i - 1].alpha + 1e-6);
    if (!ascending || !monotonic || stops[0].alpha < 1 - 1e-6 || stops[stops.length - 1].alpha > 1e-6) return null;
    let fadeStart = boxHeight, fadeEnd = boxHeight;
    for (let i = 1; i < stops.length; i++) {
      if (stops[i].alpha < 1 - 1e-6) { fadeStart = stops[i - 1].pos; break; }
    }
    for (const stop of stops) { if (stop.alpha <= 1e-6) { fadeEnd = stop.pos; break; } }
    if (!(fadeEnd > fadeStart)) fadeEnd = boxHeight;
    const top = rect.top + view.scrollY;
    return { top: rounded(top), bottom: rounded(top + boxHeight), fadeStart: rounded(top + fadeStart), fadeEnd: rounded(top + fadeEnd) };
  }
  return null;
}

const ICON_FONT_PRELOAD_BUDGET_MS = 2_500;

export interface IconFontPreloadResult {
  /** Icon font families referenced by visible ::before/::after private-use glyphs. */
  families: string[];
  /** Families usable after the wait / self-fetch phases. */
  readyFamilies: string[];
  /** Faces downloaded and installed by the script itself. */
  fetched: number;
  /** Families installed by the self-fetch phase (fonts.check may still report false for them). */
  fetchedFamilies: string[];
  /** Families still unusable when the budget ran out. */
  failedFamilies: string[];
}

interface FontFaceLike {
  family: string;
  weight?: string;
  style?: string;
  status?: string;
  load?: () => Promise<unknown>;
}

interface CssFontFaceInfo { family: string; src: string; weight: string; style: string; base: string; }

function primaryFontFamily(families: string): string {
  const first = (families || "").split(",")[0] || "";
  return first.trim().replace(/^["']|["']$/g, "").trim();
}

function fontFamilyKey(family: string): string {
  return primaryFontFamily(family).toLowerCase();
}

export function classifyFontFamily(families: string): "serif" | "sans-serif" | "monospace" {
  const names = (families || "").split(",").map(name => name.trim().replace(/^["']|["']$/g, "").toLowerCase()).filter(Boolean);
  if (!names.length) return "sans-serif";
  const monoPattern = /(monospace|mono|courier|consolas|menlo|monaco|source code|fira code|inconsolata|andale|ocr)/;
  const serifPattern = /(^|\s)(serif|georgia|times|garamond|palatino|baskerville|cambria|didot|bodoni|minion|bookman|constantia|charter|utopia|liberation serif|dejavu serif|noto serif)/;
  const sansPattern = /(sans-serif|arial|helvetica|roboto|inter|segoe ui|system-ui|-apple-system|pingfang|yahei|noto sans|liberation sans|dejavu sans|verdana|tahoma|trebuchet|lato|open sans|source sans|montserrat|poppins|ubuntu|sf pro)/;
  // CSS font-family is an ordered fallback list: the first usable family decides the style.
  // Generic families (serif/sans-serif/monospace) match directly; known families match their
  // category; unknown webfonts are skipped so a later concrete fallback still decides.
  for (const name of names) {
    if (name === "serif" || name === "ui-serif") return "serif";
    if (name === "monospace" || name === "ui-monospace") return "monospace";
    if (name === "sans-serif" || name === "ui-sans-serif" || name === "system-ui") return "sans-serif";
    if (monoPattern.test(name)) return "monospace";
    if (!/sans-serif/.test(name) && serifPattern.test(name)) return "serif";
    if (sansPattern.test(name)) return "sans-serif";
  }
  return "sans-serif";
}

function cssFontUrls(src: string): string[] {
  const urls: string[] = [];
  const pattern = /url\(\s*(?:"([^"]+)"|'([^']+)'|([^)"']+))\s*\)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(src))) {
    const value = (match[1] || match[2] || match[3] || "").trim();
    if (value && !value.startsWith("data:")) urls.push(value);
  }
  return urls;
}

function collectCssFontFaces(document: Document): CssFontFaceInfo[] {
  const out: CssFontFaceInfo[] = [];
  const visit = (list: CSSRuleList | undefined, depth: number, base: string): void => {
    if (!list || depth > 4) return;
    for (let i = 0; i < list.length; i++) {
      const rule = list[i] as CSSRule & { cssRules?: CSSRuleList; selectorText?: string; style?: CSSStyleDeclaration };
      if (rule.selectorText === undefined && rule.cssRules) { visit(rule.cssRules, depth + 1, base); continue; }
      const style = rule.style;
      if (!style || rule.selectorText !== undefined || typeof style.getPropertyValue !== "function") continue;
      const family = style.getPropertyValue("font-family").trim().replace(/^["']|["']$/g, "");
      const src = style.getPropertyValue("src");
      if (!family || !src) continue;
      out.push({
        family,
        src,
        weight: style.getPropertyValue("font-weight") || "400",
        style: style.getPropertyValue("font-style") || "normal",
        // Relative `src: url(resources/fonts/...)` resolves against the stylesheet, not the page.
        base,
      });
    }
  };
  let sheets: StyleSheetList | StyleSheet[] | undefined;
  try { sheets = document.styleSheets; } catch { sheets = undefined; }
  if (!sheets) return out;
  for (let i = 0; i < sheets.length; i++) {
    const sheet = sheets[i] as CSSStyleSheet;
    let base = document.baseURI;
    try { if (sheet.href) base = sheet.href; } catch { /* use the document base */ }
    try { visit(sheet.cssRules, 0, base); } catch { /* cross-origin stylesheet: rules are unreadable */ }
  }
  return out;
}

/**
 * Families referenced by visible private-use `::before/::after` icon glyphs. Bounded scan so a
 * huge page cannot stall capture; keeps icon-font loading focused on what the capture will draw.
 */
export function collectPseudoIconFamilies(document: Document, budgetMs = 1_200): string[] {
  const view = document.defaultView;
  if (!view || !document.body) return [];
  const started = Date.now();
  const families = new Map<string, string>();
  let elements: Element[];
  try { elements = Array.from(document.querySelectorAll("*")); } catch { return []; }
  const limit = Math.min(elements.length, 40_000);
  for (let i = 0; i < limit; i++) {
    if ((i & 127) === 0 && Date.now() - started > budgetMs) break;
    const element = elements[i];
    for (const pseudo of ["::before", "::after"] as const) {
      let style: CSSStyleDeclaration | null = null;
      try { style = view.getComputedStyle(element, pseudo); } catch { style = null; }
      if (!style) continue;
      const content = (style.content || "").trim();
      const quoted = /^"(.*)"$/.exec(content) || /^'(.*)'$/.exec(content);
      if (!quoted) continue;
      const glyphs = Array.from(quoted[1]);
      if (glyphs.length !== 1) continue;
      const cp = glyphs[0].codePointAt(0) || 0;
      const privateUse = (cp >= 0xe000 && cp <= 0xf8ff) || (cp >= 0xf0000 && cp <= 0x10ffff);
      if (!privateUse) continue;
      const family = primaryFontFamily(style.fontFamily || "");
      if (!family) continue;
      const key = family.toLowerCase();
      if (!families.has(key)) families.set(key, family);
    }
  }
  return Array.from(families.values());
}

function isPrivateUseCodePoint(cp: number): boolean {
  return (cp >= 0xe000 && cp <= 0xf8ff) || (cp >= 0xf0000 && cp <= 0x10ffff);
}

const KNOWN_ICON_FONT_RE = /(material\s*(symbols|icons)|materialicons|font\s*awesome|fontawesome|icomoon|fontello|glyphicons|bootstrap[\s_-]*icons|remixicon|ionicons|phosphor(?:[\s_-]*icons)?|feather(?:[\s_-]*icons)?|codicon|octicon|fluent[\s_-]*icons|fabric[\s_-]*mdl2|segoe[\s_-]*mdl2|mwf[\s_-]*fluent|iconfont|icon[\s_-]?font)/i;

function isKnownIconFontFamily(family: string): boolean {
  return Boolean(family && KNOWN_ICON_FONT_RE.test(family));
}

function isLikelyIconTextHost(element: Element): boolean {
  try {
    const rect = element.getBoundingClientRect();
    if (!(rect.width >= 2 && rect.height >= 2 && rect.width <= 64 && rect.height <= 64)) return false;
    return rect.width >= rect.height * 0.5 && rect.height >= rect.width * 0.5;
  } catch { return false; }
}

/**
 * Families referenced by short visible text nodes rendered through icon fonts (PUA codepoints,
 * known icon families, or small square aria-hidden glyph spans using a non-body font). Kept
 * separate from collectPseudoIconFamilies so callers/tests of the pseudo scan stay unchanged.
 */
export function collectTextIconFamilies(document: Document, budgetMs = 1_200): string[] {
  const view = document.defaultView;
  if (!view || !document.body) return [];
  const started = Date.now();
  let bodyFamilyKey = "";
  try { bodyFamilyKey = fontFamilyKey(view.getComputedStyle(document.body).fontFamily || ""); } catch { bodyFamilyKey = ""; }
  const families = new Map<string, string>();
  let visited = 0;
  try {
    const walker = document.createTreeWalker(document.body, 4 /* text nodes */);
    let node = walker.nextNode();
    while (node) {
      if (++visited > 30_000) break;
      if ((visited & 255) === 0 && Date.now() - started > budgetMs) break;
      const textNode = node as Text;
      const parent = textNode.parentElement;
      const raw = (textNode.nodeValue || "").replace(/\s+/g, " ").trim();
      node = walker.nextNode();
      if (!raw || raw.length > 32 || !parent) continue;
      if (parent.closest("script,style,noscript,template,textarea,title,svg")) continue;
      let style: CSSStyleDeclaration | null = null;
      try { style = view.getComputedStyle(parent); } catch { style = null; }
      if (!style) continue;
      const family = primaryFontFamily(style.fontFamily || "");
      if (!family) continue;
      const chars = Array.from(raw);
      const allPua = chars.every(ch => isPrivateUseCodePoint(ch.codePointAt(0) || 0));
      const key = family.toLowerCase();
      let heuristic = false;
      if (!allPua && chars.length <= 2 && key !== bodyFamilyKey && isLikelyIconTextHost(parent)) {
        try { heuristic = Boolean(parent.closest("[aria-hidden='true']")); } catch { heuristic = false; }
      }
      if (allPua || isKnownIconFontFamily(family) || heuristic) families.set(key, family);
    }
  } catch { return Array.from(families.values()); }
  return Array.from(families.values());
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise<T | undefined>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => { if (!settled) { settled = true; resolve(undefined); } }, Math.max(1, ms));
    const finish = (value: T | undefined) => { if (!settled) { settled = true; clearTimeout(timer); resolve(value); } };
    promise.then(value => finish(value), () => finish(undefined));
  });
}

function pickFontFaceConstructor(document: Document): typeof FontFace | null {
  const view = document.defaultView as (Window & { FontFace?: typeof FontFace }) | null;
  if (view && typeof view.FontFace === "function") return view.FontFace;
  if (typeof FontFace !== "undefined") return FontFace;
  return null;
}

function defaultFontFetch(url: string): Promise<ArrayBuffer> {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const gm = (globalThis as unknown as { GM_xmlhttpRequest?: (options: Record<string, unknown>) => unknown }).GM_xmlhttpRequest;
    let settled = false;
    const settle = (ok: boolean, value: unknown): void => {
      if (settled) return;
      settled = true;
      if (ok) resolve(value as ArrayBuffer); else reject(value instanceof Error ? value : new Error("FONT_FETCH_FAILED"));
    };
    if (typeof gm === "function") {
      try {
        gm({
          method: "GET", url, responseType: "arraybuffer", timeout: 8_000,
          onload: (response: { status?: number; response?: unknown }) => {
            const status = Number(response?.status || 0);
            if (status >= 200 && status < 300 && response?.response) settle(true, response.response);
            else settle(false, new Error(`FONT_FETCH_${status}`));
          },
          onerror: () => settle(false, new Error("FONT_FETCH_ERROR")),
          ontimeout: () => settle(false, new Error("FONT_FETCH_TIMEOUT")),
        });
      } catch (error) { settle(false, error); }
      return;
    }
    if (typeof fetch === "function") {
      fetch(url, { credentials: "omit" }).then(async response => {
        if (!response.ok) throw new Error(`FONT_FETCH_${response.status}`);
        return response.arrayBuffer();
      }).then(arrayBuffer => settle(true, arrayBuffer), error => settle(false, error));
      return;
    }
    settle(false, new Error("FONT_FETCH_UNAVAILABLE"));
  });
}

/**
 * v0.3.21: icon fonts (Outlook's `MWF-FLUENT-ICONS`, `FabricMDL2Icons`, …) back hundreds of
 * `::before/::after` glyphs. When the page's own font load is slow, deferred or blocked,
 * `fonts.check()` reports false and every icon silently vanished. Wait (bounded) for the
 * document's faces to load, then self-fetch still-missing faces through GM_xmlhttpRequest / fetch
 * and register them with `document.fonts.add()`. Never throws; reports failed families for warnings.
 */
export async function preloadIconFonts(
  document: Document,
  options: { budgetMs?: number; shouldCancel?: () => boolean; fetchFont?: (url: string) => Promise<ArrayBuffer>; families?: string[] } = {},
): Promise<IconFontPreloadResult> {
  const budget = Math.max(0, options.budgetMs ?? ICON_FONT_PRELOAD_BUDGET_MS);
  const cancelled = (): boolean => { try { return Boolean(options.shouldCancel && options.shouldCancel()); } catch { return true; } };
  const families = options.families ?? Array.from(new Set([
    ...collectPseudoIconFamilies(document),
    ...collectTextIconFamilies(document),
  ]));
  const result: IconFontPreloadResult = { families, readyFamilies: [], fetched: 0, fetchedFamilies: [], failedFamilies: [] };
  if (!families.length || budget <= 0 || cancelled()) return result;
  const deadline = Date.now() + budget;
  const fontsSet = (document as unknown as { fonts?: { forEach?: (cb: (face: FontFaceLike) => void) => void; add?: (face: FontFace) => void } }).fonts;
  const faceList: FontFaceLike[] = [];
  if (fontsSet) {
    try {
      if (typeof fontsSet.forEach === "function") fontsSet.forEach((face) => { if (face) faceList.push(face); });
      else {
        const iterable = fontsSet as unknown as Iterable<FontFaceLike>;
        if (typeof iterable[Symbol.iterator] === "function") for (const face of iterable) if (face) faceList.push(face);
      }
    } catch { /* exotic FontFaceSet: no faces discoverable */ }
  }
  const wanted = new Map<string, string>();
  for (const family of families) wanted.set(family.toLowerCase(), family);
  const facesByFamily = new Map<string, FontFaceLike[]>();
  for (const face of faceList) {
    const key = fontFamilyKey(String(face.family || ""));
    if (!key || !wanted.has(key)) continue;
    const list = facesByFamily.get(key) || [];
    list.push(face);
    facesByFamily.set(key, list);
  }
  // Phase 1: let the document fetch its own icon faces (concurrent, bounded by the shared deadline).
  await Promise.all(Array.from(facesByFamily.values()).flat().map(async (face) => {
    if (face.status === "loaded" || typeof face.load !== "function" || cancelled()) return;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return;
    let loading: Promise<unknown>;
    try { loading = Promise.resolve(face.load()); } catch { return; }
    await withTimeout(loading, remaining);
  }));
  // Phase 2: self-fetch faces that are still unusable.
  const cssFaces = collectCssFontFaces(document);
  const fetchFont = options.fetchFont || defaultFontFetch;
  for (const [key, family] of wanted) {
    const faces = facesByFamily.get(key) || [];
    if (faces.some(face => face.status === "loaded")) { result.readyFamilies.push(family); continue; }
    const rules = cssFaces.filter(rule => fontFamilyKey(rule.family) === key);
    // A family with neither a FontFace nor an @font-face rule is a locally installed icon font.
    if (!faces.length && !rules.length) { result.readyFamilies.push(family); continue; }
    let installed = false;
    for (const rule of rules) {
      for (const url of cssFontUrls(rule.src)) {
        const left = deadline - Date.now();
        if (left <= 0 || cancelled()) break;
        try {
          const absolute = new URL(url, rule.base || document.baseURI || "https://example.invalid/").href;
          const buffer = await withTimeout(fetchFont(absolute), left);
          if (!buffer || cancelled()) continue;
          const Ctor = pickFontFaceConstructor(document);
          if (!Ctor) break;
          const face = new Ctor(family, buffer, { style: rule.style || "normal", weight: rule.weight || "400" });
          const loaded = await withTimeout(Promise.resolve(face.load()).then(() => face), Math.max(150, deadline - Date.now()));
          if (!loaded || (loaded.status && loaded.status !== "loaded")) continue;
          if (fontsSet && typeof fontsSet.add === "function") fontsSet.add(loaded);
          installed = true;
          result.fetched++;
          result.fetchedFamilies.push(family);
          break;
        } catch { /* try the next source URL */ }
      }
      if (installed) break;
    }
    if (installed || (facesByFamily.get(key) || []).some(face => face.status === "loaded")) {
      result.readyFamilies.push(family);
    } else {
      result.failedFamilies.push(family);
    }
  }
  return result;
}

/**
 * v0.3.24: mobile sites (lichess `#top.hide`) park their sticky header above the viewport with
 * `transform: translateY(-100%)` while scrolling. The sticky box still reserves its flow height at
 * the top of the document, so capture used to emit an empty band there and no header at all.
 * Temporarily cancel that transform (and convert sticky to relative so scroll offsets don't place
 * the header mid-document), returning a restore callback so the user's page is left untouched.
 */
export function restoreParkedStickyHeaders(document: Document, view: Window | null): () => void {
  const restores: Array<() => void> = [];
  if (!view || !document.body) return () => {};
  try {
    const candidates = Array.from(document.querySelectorAll("header, nav, [role='banner'], [role='navigation']")).slice(0, 24);
    for (const el of candidates) {
      if (el.matches(OWN_UI) || el.closest(OWN_UI)) continue;
      let style: CSSStyleDeclaration;
      try { style = view.getComputedStyle(el); } catch { continue; }
      if (!style) continue;
      const rect = el.getBoundingClientRect();
      if (!(rect.height >= 16 && rect.height <= 280)) continue;
      if (rect.bottom > 4) continue;
      const transform = style.transform || "none";
      if (transform === "none") continue;
      const htmlEl = el as HTMLElement;
      if (!htmlEl.style || typeof htmlEl.style.setProperty !== "function") continue;
      const previousTransform = htmlEl.style.getPropertyValue("transform");
      const previousTransformPriority = htmlEl.style.getPropertyPriority("transform");
      const previousTransition = htmlEl.style.getPropertyValue("transition");
      const previousTransitionPriority = htmlEl.style.getPropertyPriority("transition");
      // Kill the auto-hide slide transition first, otherwise the header starts animating from
      // translateY(-100%) and the synchronous capture still sees its negative (off-page) rect.
      htmlEl.style.setProperty("transition", "none", "important");
      htmlEl.style.setProperty("transform", "none", "important");
      let previousPosition: string | null = null;
      let previousPositionPriority = "";
      if (style.position === "sticky") {
        previousPosition = htmlEl.style.getPropertyValue("position");
        previousPositionPriority = htmlEl.style.getPropertyPriority("position");
        htmlEl.style.setProperty("position", "relative", "important");
      }
      restores.push(() => {
        try {
          if (previousTransform) htmlEl.style.setProperty("transform", previousTransform, previousTransformPriority);
          else htmlEl.style.removeProperty("transform");
          if (previousTransition) htmlEl.style.setProperty("transition", previousTransition, previousTransitionPriority);
          else htmlEl.style.removeProperty("transition");
          if (previousPosition !== null) {
            if (previousPosition) htmlEl.style.setProperty("position", previousPosition, previousPositionPriority);
            else htmlEl.style.removeProperty("position");
          }
        } catch { /* ignore restoration failures */ }
      });
    }
  } catch { /* best-effort */ }
  return () => {
    for (const restore of restores.splice(0)) {
      try { restore(); } catch { /* ignore */ }
    }
  };
}

export async function captureStructuredDocument(document: Document, options: CaptureOptions = {}): Promise<ExtractionResult> {
  const fetchFont = (options as CaptureOptions & { fetchFont?: (url: string) => Promise<ArrayBuffer> }).fetchFont;
  const fontPreload = await preloadIconFonts(document, {
    ...(options.shouldCancel ? { shouldCancel: options.shouldCancel } : {}),
    ...(fetchFont ? { fetchFont } : {}),
  }).catch(() => null);
  const restoreHeaders = restoreParkedStickyHeaders(document, document.defaultView);
  const detailsExpansion = options.interactionState === "expand-all" ? expandClosedDetailsForCapture(document, 500) : null;
  // #P1-2: structured layout measures rect.top + view.scrollY as document coordinates. preparePage
  // restores the user's original scroll, so a scrolled page would place fixed layers at
  // scrollY + viewportTop (and stuck sticky headers mid-document). Measure at scroll (0,0) and
  // restore the user's offset afterwards.
  const initialView = document.defaultView;
  const captureScrollX = initialView && Number.isFinite(initialView.scrollX) ? initialView.scrollX : 0;
  const captureScrollY = initialView && Number.isFinite(initialView.scrollY) ? initialView.scrollY : 0;
  let scrolledToOrigin = false;
  if (initialView && (captureScrollX !== 0 || captureScrollY !== 0)) {
    try { initialView.scrollTo(0, 0); scrolledToOrigin = true; } catch { /* detached view */ }
  }
  try {
    // Measure width AFTER <details> expand-all and scroll-container expansion settle so wide
    // tables/code blocks expanded by details use their real post-expansion width everywhere (#12).
    return await withExpandedPage(document, async (expanded) => {
      const railExpansion = expanded ? { count: 0, restore() {} } : linearizeHorizontalRailsForCapture(document);
      // OP-1.5: create both expansions inside the try so a throw still runs every restore in finally.
      let thoroughExpansion: ScrollablePanelExpansion | null = null;
      let panelContinuation: ScrollPanelContinuation | null = null;
      try {
        // Toggle: thorough in-place panel expansion vs screen-faithful continuation pages.
        thoroughExpansion = options.thoroughScrollContainerExpansion === true
          ? expandScrollablePanelsForCapture(document)
          : null;
        // OP-1.5: always run continuation append. Panels expanded in place are set to overflow-y:visible
        // and are skipped by append's own filter, so the two paths do not double-expand; panels that fail
        // in-place expansion (e.g. short text) still get ledger entries or continuation pages.
        panelContinuation = appendScrollPanelContinuationsForCapture(document);
        const width = capturePageWidth(document);
        const result = await captureStructuredDocumentExpanded(document, options, expanded, width, fontPreload, panelContinuation.forcedBreaks, panelContinuation.losses);
        if (thoroughExpansion && thoroughExpansion.count > 0) {
          result.warnings.push(`已按设置彻底展开 ${thoroughExpansion.count} 个内部滚动容器（原地展开到完整内容高度，底部绝对定位装饰按位移下移、背景壳同步拉高；采集后已还原 DOM）`);
        }
        return result;
      } finally {
        panelContinuation?.restore();
        thoroughExpansion?.restore();
        railExpansion.restore();
      }
    });
  } finally {
    detailsExpansion?.restore();
    restoreHeaders();
    if (scrolledToOrigin && initialView) {
      try { initialView.scrollTo(captureScrollX, captureScrollY); } catch { /* detached view */ }
    }
  }
}

async function captureStructuredDocumentExpanded(document: Document, options: CaptureOptions = {}, expanded = false, width = capturePageWidth(document), fontPreload: IconFontPreloadResult | null = null, forcedBreaks: number[] = [], continuationLosses: LossItem[] = []): Promise<ExtractionResult> {
  const view = document.defaultView;
  if (!view || !document.body) throw new Error("EMPTY_PAGE");
  checkpoint(options);
  // Capture is also called without preparePage() (tests, local harness): make sure scroll-reveal
  // sections are in their revealed state before measuring any opacity/visibility.
  revealAnimatedContent(document);
  const bodyRect = document.body.getBoundingClientRect();
  // Absolute-position-only designs (CSS Zen Garden 110: every visible block is position:absolute)
  // collapse body.scrollHeight/bodyRect to 0 while html.scrollHeight still reports the painted
  // overflow extent. Fall back to the root scroller, then to the union of descendant border boxes,
  // so such a page is not rejected as EMPTY_PAGE.
  let measuredHeight = expanded
    ? Math.max(document.documentElement.scrollHeight, bodyRect.bottom + view.scrollY)
    : Math.max(document.body.scrollHeight, bodyRect.bottom + view.scrollY);
  // OP-1.5: continuation clones are position:absolute and may not expand body.scrollHeight, so
  // always fold their document-space bottom into the measured height even when body already reports
  // a non-zero value. Scope to the dedicated continuation attribute; ordinary absolute layers are
  // intentionally not absorbed.
  for (const clone of document.querySelectorAll('[data-pdf-blitzkrieg-continuation="1"]')) {
    const cr = (clone as Element).getBoundingClientRect();
    if (cr.width > 0 || cr.height > 0) {
      measuredHeight = Math.max(measuredHeight, cr.bottom + view.scrollY);
    }
  }
  if (!(measuredHeight >= 1)) {
    measuredHeight = Math.max(document.documentElement.scrollHeight || 0, document.documentElement.getBoundingClientRect().height || 0);
  }
  if (!(measuredHeight >= 1)) {
    let contentBottom = 0;
    for (const element of Array.from(document.body.querySelectorAll("*")).slice(0, MAX_DOM_NODES)) {
      if (element.matches(OWN_UI) || element.closest(OWN_UI)) continue;
      const rect = element.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) contentBottom = Math.max(contentBottom, rect.bottom + view.scrollY);
    }
    measuredHeight = contentBottom;
  }
  const height = Math.ceil(measuredHeight);
  if (width < 16 || height < 1) throw new Error("EMPTY_PAGE");
  if (width > 8192 || height > 2_000_000) throw new Error("TOO_LARGE");
  const idealHeight = width * (options.contentRatio || 746 / 499);
  const boundaryHints = boundariesOf(document, width, options.contentRatio);
  const warnings: string[] = [];
  const losses: Array<LossItem | null | undefined> = [];
  const pushLoss = (entry: LossItem) => { losses.push(entry); };
  for (const entry of continuationLosses) pushLoss(entry);
  const sourceBbox = (el: Element): SourceRect => {
    const r = el.getBoundingClientRect();
    const x = Math.max(0, Math.min(Math.max(0, width - 1), r.left + view.scrollX));
    const y = Math.max(0, r.top + view.scrollY);
    const w = Math.max(1, Math.min(width - x, Math.max(1, r.width)));
    return { x: rounded(x), y: rounded(y), width: rounded(w), height: Math.max(1, rounded(r.height || 1)) };
  };
  // v0.3.22: newer aria-hidden text selection would silently empty the whole PDF when a modal /
  // focus trap / browser helper marks the page shell aria-hidden. Detect that state once and
  // ignore aria-hidden for text + link visibility in this capture.
  const ariaTrap = detectAriaHiddenContentTrap(document, view);
  const ignoreAriaHidden = Boolean(ariaTrap.active || options.ignoreAriaHidden);
  if (ariaTrap.active) {
    warnings.push(`检测到页面被 aria-hidden 标记（${ariaTrap.root || "页面容器"}），已忽略该无障碍隐藏标记并按可见文本继续提取`);
  }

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
  // CSS paints in stacking order, never plain DOM order: in-flow content first, then
  // positioned descendants (z-index auto/0) in tree order, negative z-index contexts below and
  // positive above. Flattening every ancestor into a [layer, z, index] triple ranked *any*
  // positioned element above all non-positioned content at every depth, so an absolutely
  // positioned section background image (z-index auto, e.g. Microsoft's
  // `section-master__image`) outranked the relatively positioned cards it sits behind and was
  // emitted last, covering every card/text painted before it.
  // Keep the chain of positioning anchors (root -> node instead): the deepest differing anchor
  // decides (tier: negative z < in-flow < positioned auto/z0 < positive z), ties break on
  // document (tree) order, and a chain that ends earlier is in-flow content of the shared
  // anchor, which paints below any positioned descendant (except negative z-index).
  const domPreorder = new WeakMap<Node, number>();
  let preorderReady = false;
  const preorderOf = (node: Node): number => {
    if (!preorderReady) {
      preorderReady = true;
      let index = 0;
      for (const element of Array.from(document.querySelectorAll("*"))) domPreorder.set(element, index++);
    }
    return domPreorder.get(node) ?? Number.MAX_SAFE_INTEGER;
  };
  const isStackingContext = (style: CSSStyleDeclaration): boolean => {
    const opacity = Number.parseFloat(style.opacity);
    return (Number.isFinite(opacity) && opacity < 1) ||
      Boolean((style.transform && style.transform !== "none") || (style.filter && style.filter !== "none") ||
        (style.perspective && style.perspective !== "none")) ||
      style.isolation === "isolate" || Boolean(style.mixBlendMode && style.mixBlendMode !== "normal") ||
      Boolean(style.contain && /\b(paint|layout|strict|content)\b/.test(style.contain));
  };
  const anchorCache = new WeakMap<Node, PaintAnchor[]>();
  const anchorParentOf = (node: Node): Node | null => {
    if (node.parentElement) return node.parentElement;
    let rootNode: Node | null = null;
    try { rootNode = node.getRootNode(); } catch { rootNode = null; }
    if (rootNode && rootNode.nodeType === 11) {
      const host = (rootNode as ShadowRoot).host;
      if (host && host !== node) return host;
    }
    return null;
  };
  const collectAnchors = (node: Node, depth: number): PaintAnchor[] => {
    const cached = anchorCache.get(node);
    if (cached) return cached;
    const parent = depth < 64 ? anchorParentOf(node) : null;
    const chain = parent ? collectAnchors(parent, depth + 1).slice() : [];
    if (node.nodeType === 1) {
      const element = node as Element;
      const style = view.getComputedStyle(element);
      // CSS z-index also applies to flex and grid items even when position:static (Apple's
      // fade-gallery stacks active/inactive cards as z-index 2/0 grid items; ignoring z-index
      // emitted the three hidden white cards in DOM order after the active photo and text).
      let flexGridItem = false;
      if ((!style.position || style.position === "static") && style.zIndex && style.zIndex !== "auto") {
        const parent = element.parentElement;
        try {
          const parentDisplay = parent ? view.getComputedStyle(parent).display || "" : "";
          flexGridItem = /flex|grid/.test(parentDisplay);
        } catch { flexGridItem = false; }
      }
      const positioned = Boolean(style.position && style.position !== "static") || flexGridItem;
      const stacked = isStackingContext(style);
      if (positioned || stacked) {
        const parsed = Number.parseInt(style.zIndex, 10);
        const hasZ = positioned && Number.isFinite(parsed);
        const z = hasZ ? parsed : 0;
        const tier = hasZ && parsed < 0 ? 0 : (!hasZ || parsed === 0) ? 2 : 3;
        chain.push({ tier, z, preorder: preorderOf(element), sc: stacked || hasZ });
      }
    }
    anchorCache.set(node, chain);
    return chain;
  };
  const anchorsFor = (node: Node): PaintAnchor[] => collectAnchors(node, 0);
  function effectiveOpacity(element: Element): number {
    let product = 1;
    let node: Element | null = element;
    for (let depth = 0; node && depth < 64; depth++) {
      let raw = Number.NaN;
      try { raw = Number.parseFloat(view!.getComputedStyle(node).opacity); } catch { raw = Number.NaN; }
      if (Number.isFinite(raw)) product *= Math.max(0, Math.min(1, raw));
      if (product <= 0.0005) return 0;
      if (node.parentElement) { node = node.parentElement; continue; }
      let rootNode: Node | null = null;
      try { rootNode = node.getRootNode(); } catch { rootNode = null; }
      const shadowHost: Element | null = rootNode && (rootNode as ShadowRoot).nodeType === 11 ? (rootNode as ShadowRoot).host : null;
      node = shadowHost && shadowHost !== node ? shadowHost : null;
    }
    return product;
  }
  const record = (element: StructuredElement, source?: Node): StructuredElement => {
    let out = element;
    const sourceEl = source ? (source.nodeType === 1 ? source as Element : source.parentElement) : null;
    const pseudoComposed = element.type === "image" &&
      (element.ref.startsWith("img://pseudo-icon-") || element.ref.startsWith("img://text-icon-"));
    if (sourceEl && !pseudoComposed) {
      const op = effectiveOpacity(sourceEl);
      if (op < 0.999) out = { ...element, opacity: Math.round(op * 10_000) / 10_000 } as StructuredElement;
    }
    records.push({ order: order++, anchors: source ? anchorsFor(source) : [], element: out });
    return out;
  };
  const sourceUrl = document.location?.href || document.baseURI || "";

  const htmlStyle = view.getComputedStyle(document.documentElement);
  const bodyStyle = view.getComputedStyle(document.body);
  const htmlFill = androidColor(htmlStyle.backgroundColor);
  const bodyFill = androidColor(bodyStyle.backgroundColor);
  const htmlHasBackground = Boolean(htmlFill) || Boolean(htmlStyle.backgroundImage && htmlStyle.backgroundImage !== "none");
  if (htmlFill) record({ type: "rect", x: 0, y: 0, width, height, fill: htmlFill, radius: 0 }, document.documentElement);
  if (bodyFill && bodyFill !== htmlFill) {
    if (!htmlHasBackground) {
      // CSS canvas propagation: a transparent root lets the body background paint the whole canvas.
      record({ type: "rect", x: 0, y: 0, width, height, fill: bodyFill, radius: 0 }, document.body);
    } else {
      const bodyRect = document.body.getBoundingClientRect();
      const bodyLeft = Math.max(0, bodyRect.left + view.scrollX);
      const bodyTop = Math.max(0, bodyRect.top + view.scrollY);
      const bodyRight = Math.min(width, bodyRect.right + view.scrollX);
      const bodyBottom = Math.min(height, bodyRect.bottom + view.scrollY);
      if (bodyRight - bodyLeft >= 0.5 && bodyBottom - bodyTop >= 0.5) {
        record({
          type: "rect", x: rounded(bodyLeft), y: rounded(bodyTop),
          width: rounded(bodyRight - bodyLeft), height: rounded(bodyBottom - bodyTop),
          fill: bodyFill, radius: 0,
        }, document.body);
      }
    }
  }

  const elementVisibleBox = (element: Element): VisibleBox | null => {
    const visible = visibleElementClipBox(document, element);
    if (!visible) return null;
    const x = Math.max(0, visible.left + view.scrollX);
    const y = Math.max(0, visible.top + view.scrollY);
    const right = Math.min(width, visible.right + view.scrollX);
    const bottom = Math.min(height, visible.bottom + view.scrollY);
    if (right - x < 0.5 || bottom - y < 0.5) return null;
    return { x, y, right, bottom };
  };
  // v0.3.30: an element's own overflow clips its descendants, never its own border/background.
  // elementVisibleBox starts at the element itself and therefore subtracts its own border
  // (padding box), which silently dropped 2px borders such as lichess's active tab underline on
  // buttons that also use overflow:hidden. Decoration is clipped only by ancestor overflow.
  const elementDecorationBox = (element: Element): VisibleBox | null => {
    const visible = visibleAncestorClipBox(document, element);
    if (!visible) return null;
    const x = Math.max(0, visible.left + view.scrollX);
    const y = Math.max(0, visible.top + view.scrollY);
    const right = Math.min(width, visible.right + view.scrollX);
    const bottom = Math.min(height, visible.bottom + view.scrollY);
    if (right - x < 0.5 || bottom - y < 0.5) return null;
    return { x, y, right, bottom };
  };
  const clipFieldsFor = (rect: DOMRect, visible: VisibleBox): Partial<StructuredImage> => {
    const fx = rect.left + view.scrollX, fy = rect.top + view.scrollY;
    const fr = fx + rect.width, fb = fy + rect.height;
    if (Math.abs(visible.x - fx) <= 0.5 && Math.abs(visible.y - fy) <= 0.5 &&
      Math.abs(visible.right - fr) <= 0.5 && Math.abs(visible.bottom - fb) <= 0.5) return {};
    return { clipLeft: rounded(visible.x), clipTop: rounded(visible.y), clipRight: rounded(visible.right), clipBottom: rounded(visible.bottom) };
  };

  const addImage = (element: Element, url: string, role: "image" | "icon" | "fallback", style: CSSStyleDeclaration): void => {
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const visible = elementVisibleBox(element);
    if (!visible) return;
    let ref = refsByUrl.get(url);
    if (!ref) {
      ref = `img://structured-${images.length}`;
      refsByUrl.set(url, ref);
      const natural = element instanceof view.HTMLImageElement ? element.naturalWidth : rect.width;
      images.push({ ref, url, widthHint: Math.min(8192, Math.max(16, Math.round(natural || rect.width || 800))) });
    }
    const fade = role === "image" ? verticalFadeMask(element, view) : null;
    record({
      type: "image", ref, x: rounded(rect.left + view.scrollX), y: rounded(rect.top + view.scrollY),
      width: rounded(rect.width), height: rounded(rect.height), role, fit: imageFit(style),
      radius: Math.max(0, Number.parseFloat(style.borderTopLeftRadius) || 0),
      ...clipFieldsFor(rect, visible),
      ...(fade ? { maskTop: fade.top, maskBottom: fade.bottom, fadeStart: fade.fadeStart, fadeEnd: fade.fadeEnd } : {}),
    }, element);
  };

  // v0.3.23: absolutely positioned pseudo layers that paint a url() background-image (lichess's
  // `cg-board::before` board squares, theme/custom board textures) are invisible to the host's own
  // computed backgroundImage. Record them as ordinary image elements painted at the host's
  // preorder position, so they sit below the host's children (chess pieces, last-move squares).
  const hasPseudoBackgroundLayer = (element: Element): boolean => {
    for (const pseudo of ["::before", "::after"] as const) {
      const ps = view.getComputedStyle(element, pseudo);
      if (!ps) continue;
      const position = ps.position || "";
      if (position !== "absolute" && position !== "fixed") continue;
      const content = (ps.content || "").trim();
      if (!content || content === "none" || content === "normal") continue;
      if (ps.display === "none" || ps.visibility === "hidden") continue;
      if (/^url\((["']?)(.+?)\1\)$/i.test((ps.backgroundImage || "").trim())) return true;
      if (androidColor(ps.backgroundColor || "")) return true;
    }
    return false;
  };
  const addPseudoBackground = (element: Element, rect: DOMRect, visible: VisibleBox): void => {
    for (const pseudo of ["::before", "::after"] as const) {
      const ps = view.getComputedStyle(element, pseudo);
      if (!ps) continue;
      const position = ps.position || "";
      if (position !== "absolute" && position !== "fixed") continue;
      const content = (ps.content || "").trim();
      if (!content || content === "none" || content === "normal") continue;
      if (ps.display === "none" || ps.visibility === "hidden") continue;
      const bg = (ps.backgroundImage || "").trim();
      const match = /^url\((["']?)(.+?)\1\)$/i.exec(bg);
      const px = (raw: string | undefined): number => {
        if (!raw || raw === "auto") return Number.NaN;
        const value = Number.parseFloat(raw);
        return Number.isFinite(value) ? value : Number.NaN;
      };
      const width = px(ps.width), height = px(ps.height);
      if (!(width >= 2 && height >= 2) || width > 4096 || height > 4096) continue;
      const leftRaw = px(ps.left), rightRaw = px(ps.right), topRaw = px(ps.top), bottomRaw = px(ps.bottom);
      // v0.3.31: absolutely positioned pseudo boxes obey their margins. lichess's hamburger bars
      // use margin-top:-1.5px together with ::before{top:-9px} / ::after{bottom:-10px}; ignoring
      // the margin left the top bar 1.5px low and made the three bars visibly uneven.
      const marginValue = (raw: string | undefined): number => { const value = px(raw); return Number.isFinite(value) ? value : 0; };
      const marginLeftRaw = marginValue(ps.marginLeft), marginRightRaw = marginValue(ps.marginRight);
      const marginTopRaw = marginValue(ps.marginTop), marginBottomRaw = marginValue(ps.marginBottom);
      let x = rect.left;
      if (Number.isFinite(leftRaw)) x = rect.left + leftRaw + marginLeftRaw;
      else if (Number.isFinite(rightRaw)) x = rect.right - rightRaw - marginRightRaw - width;
      let y = rect.top;
      if (Number.isFinite(topRaw)) y = rect.top + topRaw + marginTopRaw;
      else if (Number.isFinite(bottomRaw)) y = rect.bottom - bottomRaw - marginBottomRaw - height;
      if (!match) {
        // v0.3.26: solid-color pseudo boxes (CSS hamburger bars: .hbg__in::before/::after have
        // content:"" + background-color only). Draw them as vector rects; the host's own bar was
        // already recorded, so the three-bar menu icon now matches the page.
        const pseudoFill = androidColor(ps.backgroundColor || "");
        if (!pseudoFill) continue;
        const box = { left: x, right: x + width, top: y, bottom: y + height, width, height, x, y } as DOMRect;
        record({
          type: "rect", x: rounded(x + view.scrollX), y: rounded(y + view.scrollY),
          width: rounded(width), height: rounded(height), fill: pseudoFill,
          radius: Math.max(0, Number.parseFloat(ps.borderTopLeftRadius) || 0),
        }, element);
        continue;
      }
      let url: string;
      try { url = new URL(match[2], sourceUrl).href; } catch { continue; }
      let ref = refsByUrl.get(url);
      if (!ref) {
        ref = `img://structured-${images.length}`;
        refsByUrl.set(url, ref);
        images.push({ ref, url, widthHint: Math.min(8192, Math.max(16, Math.round(width * 2))) });
      }
      const size = (ps.backgroundSize || "").toLowerCase();
      const fit: "cover" | "contain" | "fill" = /cover/.test(size) ? "cover" : /contain/.test(size) ? "contain" : "fill";
      const box = { left: x, right: x + width, top: y, bottom: y + height, width, height, x, y } as DOMRect;
      record({
        type: "image", ref, x: rounded(x + view.scrollX), y: rounded(y + view.scrollY),
        width: rounded(width), height: rounded(height), role: "image", fit,
        radius: Math.max(0, Number.parseFloat(ps.borderTopLeftRadius) || 0),
        ...clipFieldsFor(box, visible),
      }, element);
    }
  };

  const addFallback = (
    element: Element,
    role: "icon" | "fallback",
    decorationOnly: boolean,
    complex: boolean,
    extra: { options?: CaptureOptions; fullCanvas?: boolean } = {},
  ): void => {
    const rect = element.getBoundingClientRect();
    // A full-canvas root background image must survive a collapsed body box (absolute-only
    // pages report body height 0 while the canvas still paints body { background-image }).
    if (!extra.fullCanvas && (rect.width <= 0 || rect.height <= 0)) return;
    const visible = extra.fullCanvas
      ? { x: 0, y: 0, right: width, bottom: height }
      : elementVisibleBox(element);
    if (!visible) return;
    if (fallbackTasks.length >= MAX_LOCAL_FALLBACKS) { fallbackOverflow++; return; }
    const style = view.getComputedStyle(element);
    const ref = `img://${role}-${fallbackTasks.length}`;
    fallbackTasks.push({
      element, ref, decorationOnly, complex,
      options: { ...(extra.options || {}), omitRootOpacity: true },
    });
    if (extra.fullCanvas) {
      record({ type: "image", ref, x: 0, y: 0, width, height, role, fit: "fill", radius: 0 }, element);
    } else {
      record({
        type: "image", ref, x: rounded(rect.left + view.scrollX), y: rounded(rect.top + view.scrollY),
        width: rounded(rect.width), height: rounded(rect.height), role, fit: "fill",
        radius: Math.max(0, Number.parseFloat(style.borderTopLeftRadius) || 0),
        ...clipFieldsFor(rect, visible),
      }, element);
    }
  };

  // html/body background images are painted by the canvas (or body box) but never visited by the
  // body-scoped walker below; rasterize only that image layer (the color layer was recorded above).
  if (bodyStyle.backgroundImage && bodyStyle.backgroundImage !== "none") {
    if (!htmlHasBackground) {
      addFallback(document.body, "fallback", true, true, {
        options: { rootBox: { width, height }, omitRootBackgroundColor: true }, fullCanvas: true,
      });
    } else {
      // Body background paints its border box (not the margin area): normalize the cloned root to
      // the body box so margins do not offset or clip the rasterized background.
      const bodyBox = document.body.getBoundingClientRect();
      addFallback(document.body, "fallback", true, true, {
        options: {
          rootBox: { width: Math.ceil(bodyBox.width), height: Math.ceil(bodyBox.height) },
          omitRootBackgroundColor: true,
        },
      });
    }
  }
  if (htmlStyle.backgroundImage && htmlStyle.backgroundImage !== "none") {
    addFallback(document.documentElement, "fallback", true, true, {
      options: { rootBox: { width, height }, omitRootBackgroundColor: true }, fullCanvas: true,
    });
  }

  // Native form controls paint their value/placeholder on a canvas, not in DOM text nodes.
  // Capture the visible text (input value or placeholder, textarea lines, selected option)
  // with control-derived geometry so search boxes and filters do not print blank.
  const measureCanvas = document.createElement("canvas");
  const measureContext = typeof measureCanvas.getContext === "function" ? measureCanvas.getContext("2d") : null;
  const estimateControlTextWidth = (text: string, fontSize: number, fontFamily: string, bold: boolean, italic: boolean): number => {
    if (measureContext) {
      try {
        measureContext.font = `${italic ? "italic " : ""}${bold ? "700 " : "400 "}${fontSize}px ${fontFamily || "sans-serif"}`;
        const measured = measureContext.measureText(text).width;
        if (Number.isFinite(measured) && measured > 0) return measured;
      } catch { /* fall through to the glyph-width estimate */ }
    }
    let units = 0;
    for (const character of text) units += (character.codePointAt(0) || 0) > 0x2e7f ? 1 : 0.56;
    return units * fontSize;
  };
  // Icon fonts (e.g. Ctrip's `pc_home`) paint private-use glyphs through ::before/::after.
  // Those glyphs are not DOM text and the bundled PDF font has no PUA coverage, so rasterize
  // just the glyph with the page's own loaded icon font into a small transparent PNG.
  let pseudoIcons = 0;
  let pseudoIconFailures = 0;
  /** v0.3.21: icon font families that were not usable when a pseudo glyph was drawn. */
  const missingFontFamilies = new Set<string>();
  // Families installed by preloadIconFonts: Chrome keeps reporting fonts.check() === false for a
  // family whose original FontFace errored even after a loaded face was added, yet canvas paints
  // the recovered glyph correctly, so those must not raise the "not ready" warning.
  const recoveredFontFamilies = new Set((fontPreload?.fetchedFamilies || []).map(family => fontFamilyKey(family)));
  let pseudoIconCharacters = 0;
  let pseudoIconDropped = 0;
  // v0.3.20: the old hard cap of 64 silently dropped every icon-font pseudo element after the
  // first 64 (Outlook's long FAQ/carousel pages paint 77). 256 keeps whole pages intact while
  // still bounding the canvas/PNG work; anything beyond the cap is reported as a warning.
  const MAX_PSEUDO_ICONS = 256;
  const MAX_PSEUDO_ICON_SIDE = 512;
  const MAX_PSEUDO_ICON_PIXELS = MAX_PSEUDO_ICON_SIDE * MAX_PSEUDO_ICON_SIDE;
  const MAX_PSEUDO_ICON_BYTES = 5 * 1024 * 1024;
  // Effective opacity of the host box: CSS `opacity` multiplies down the ancestor chain and the
  // browser composites ::before/::after with it (Outlook's disabled carousel arrow is
  // `opacity: 0.2`, so its glyph must fade with the ring instead of staying solid).
  const composedOpacity = (element: Element): number => {
    let product = 1;
    let node: Element | null = element;
    for (let depth = 0; node && depth < 64; depth++, node = node.parentElement) {
      let raw = Number.NaN;
      try { raw = Number.parseFloat(view.getComputedStyle(node).opacity); } catch { raw = Number.NaN; }
      if (Number.isFinite(raw)) product *= Math.max(0, Math.min(1, raw));
      if (product <= 0.0005) return 0;
    }
    return product;
  };
  // Compose a computed CSS colour with an extra alpha factor into a canvas-ready rgba() string.
  const cssRgba = (color: string | undefined, alpha: number): string | null => {
    const trimmed = (color || "").trim();
    if (!trimmed || /^transparent$/i.test(trimmed)) return null;
    const rgbMatch = /^rgba?\(([^)]+)\)$/.exec(trimmed);
    if (rgbMatch) {
      const parts = rgbMatch[1].split(/[\s,/]+/).filter(Boolean);
      const r = Number.parseFloat(parts[0] || ""), g = Number.parseFloat(parts[1] || ""), b = Number.parseFloat(parts[2] || "");
      if (![r, g, b].every(Number.isFinite)) return null;
      const ownRaw = parts.length >= 4
        ? (parts[3].trim().endsWith("%") ? Number.parseFloat(parts[3]) / 100 : Number.parseFloat(parts[3]))
        : 1;
      const own = Number.isFinite(ownRaw) ? Math.max(0, Math.min(1, ownRaw)) : 1;
      const a = Math.max(0, Math.min(1, own * alpha));
      if (a <= 0.002) return null;
      return `rgba(${r}, ${g}, ${b}, ${Math.round(a * 1000) / 1000})`;
    }
    const hexMatch = /^#([0-9a-f]{3,8})$/i.exec(trimmed);
    if (hexMatch) {
      let digits = hexMatch[1];
      if (digits.length === 3 || digits.length === 4) digits = digits.split("").map(c => c + c).join("");
      if (digits.length === 6 || digits.length === 8) {
        const r = Number.parseInt(digits.slice(0, 2), 16);
        const g = Number.parseInt(digits.slice(2, 4), 16);
        const b = Number.parseInt(digits.slice(4, 6), 16);
        const own = digits.length === 8 ? Number.parseInt(digits.slice(6, 8), 16) / 255 : 1;
        const a = Math.max(0, Math.min(1, own * alpha));
        if (a <= 0.002) return null;
        return `rgba(${r}, ${g}, ${b}, ${Math.round(a * 1000) / 1000})`;
      }
    }
    // Modern colour syntax (color(srgb …), oklch(), color-mix()) — let the canvas normalise it.
    if (measureContext) {
      try {
        measureContext.fillStyle = "#000000";
        measureContext.fillStyle = trimmed;
        const normalized = String(measureContext.fillStyle);
        if (normalized && normalized !== trimmed && !/^#/.test(normalized)) return cssRgba(normalized, alpha);
      } catch { /* ignore */ }
    }
    return null;
  };
  const elementZoom = (element: Element): number => {
    let zoom = 1;
    for (let node: Element | null = element; node; node = node.parentElement) {
      const raw = (view.getComputedStyle(node) as CSSStyleDeclaration & { zoom?: string }).zoom;
      const value = raw ? Number.parseFloat(raw) : 1;
      if (Number.isFinite(value) && value > 0 && value < 1) zoom *= value;
    }
    return zoom;
  };
  type FontChecker = { check?: (font: string, text?: string) => boolean };
  const pseudoFont = (
    element: Element,
    ps: CSSStyleDeclaration,
    maxSide: number,
  ): { fontPx: number; fontSpec: string } => {
    const rawSize = Number.parseFloat(ps.fontSize) || Math.max(2, maxSide * 0.6);
    const fontPx = Math.round(Math.max(1, Math.min(rawSize * elementZoom(element), Math.max(2, maxSide) * 1.25)) * 100) / 100;
    const families = ps.fontFamily || "sans-serif";
    return { fontPx, fontSpec: `${ps.fontStyle || "normal"} ${ps.fontWeight || "400"} ${fontPx}px ${families}` };
  };
  const pseudoBox = (
    element: Element,
    style: CSSStyleDeclaration,
    ps: CSSStyleDeclaration,
    pseudo: "::before" | "::after",
    rect: DOMRect,
    glyph: string,
  ): { x: number; y: number; width: number; height: number } => {
    const px = (raw: string | undefined): number => {
      if (!raw) return 0;
      const value = Number.parseFloat(raw);
      return Number.isFinite(value) ? value : 0;
    };
    // Flex/grid items report their used box through computed width/height; plain inline pseudo
    // boxes report `auto`.
    const gw = px(ps.width), gh = px(ps.height);
    const usedBox = gw >= 2 && gh >= 2 && gw <= MAX_PSEUDO_ICON_SIDE && gh <= MAX_PSEUDO_ICON_SIDE && gw * gh <= MAX_PSEUDO_ICON_PIXELS;
    const hostDisplay = style.display || "";
    const pseudoDisplay = ps.display || "";
    if (!usedBox) {
      const flexBox = /flex|grid/.test(hostDisplay) || /flex|grid/.test(pseudoDisplay);
      if (flexBox || ps.position === "absolute" || ps.position === "fixed") {
        return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
      }
      // v0.3.23: inline pseudo boxes (e.g. lichess `[data-icon]::before` on inline/block links) have
      // `auto` width. Painting over the whole host box centred the glyph on top of the host text
      // ("NM FischyVishy" / "公开锦标赛"). Measure the glyph advance with the icon font and place
      // it at the inline start (::before) or end (::after), just like the browser lays it out.
      const maxSide = Math.max(2, Math.min(MAX_PSEUDO_ICON_SIDE, Math.max(rect.width, rect.height)));
      const { fontPx, fontSpec } = pseudoFont(element, ps, maxSide);
      let advance = 0;
      if (measureContext && typeof measureContext.measureText === "function") {
        try {
          measureContext.font = fontSpec;
          advance = Number(measureContext.measureText(glyph).width) || 0;
        } catch { advance = 0; }
      }
      if (!Number.isFinite(advance) || advance < 2) advance = Math.max(2, fontPx * 0.75);
      advance = Math.min(MAX_PSEUDO_ICON_SIDE, advance);
      const borderLeft = Math.max(0, px(style.borderLeftWidth)), borderRight = Math.max(0, px(style.borderRightWidth));
      const contentLeft = rect.left + borderLeft + Math.max(0, px(style.paddingLeft));
      const contentRight = rect.right - borderRight - Math.max(0, px(style.paddingRight));
      // v0.3.31: icon-only hosts (e.g. lichess header search/gear anchors with no text and
      // height/line-height 60px) are still a single line box. The old height heuristic
      // (rect.height <= 2.6 * fontPx) misclassified them as multi-line and pinned the glyph
      // to the top of the header. A host whose own line-height spans its whole box is also a
      // single (possibly tall) line box.
      const hostText = (element.textContent || "").trim();
      const hostLineHeight = Number.parseFloat(style.lineHeight);
      const generousLine = Number.isFinite(hostLineHeight) && hostLineHeight >= rect.height - 1;
      const singleLine = hostText.length === 0 || generousLine || rect.height <= fontPx * 2.6;
      const baseHeight = singleLine ? rect.height : fontPx * 1.25;
      // Keep enough vertical room for the 1.2em icon glyph even when the inline host line box is
      // shorter than the pseudo font size; centre it on the host line box.
      const height = Math.min(MAX_PSEUDO_ICON_SIDE, Math.max(2, Math.max(baseHeight, fontPx * 1.05)));
      const lineHeight = singleLine ? Math.max(rect.height, height) : Math.min(rect.height, fontPx * 1.4);
      const y = rect.top + (lineHeight - height) / 2;
      const x = pseudo === "::after" ? contentRight - advance : contentLeft;
      return { x, y, width: advance, height };
    }
    if (ps.position === "absolute") {
      const left = ps.left && ps.left !== "auto" ? rect.left + px(ps.left) : rect.left + (rect.width - gw) / 2;
      const top = ps.top && ps.top !== "auto" ? rect.top + px(ps.top) : rect.top + (rect.height - gh) / 2;
      return { x: left, y: top, width: gw, height: gh };
    }
    const display = style.display || "";
    if (/flex/.test(display)) {
      const direction = style.flexDirection || "row";
      const reverse = /-reverse$/.test(direction);
      const column = /^column/.test(direction);
      const before = pseudo === "::before";
      // In a row the pseudo box sits before/after the host's own children; row-reverse flips
      // which visual side `::before` and `::after` land on (Outlook's accordion chevron).
      const leftSide = reverse ? !before : before;
      const gap = Math.max(0, px(column ? style.rowGap : (style.columnGap || style.gap)) || px(style.gap));
      const borderLeft = Math.max(0, px(style.borderLeftWidth)), borderRight = Math.max(0, px(style.borderRightWidth));
      const borderTop = Math.max(0, px(style.borderTopWidth)), borderBottom = Math.max(0, px(style.borderBottomWidth));
      const contentLeft = rect.left + borderLeft + Math.max(0, px(style.paddingLeft));
      const contentRight = rect.right - borderRight - Math.max(0, px(style.paddingRight));
      const contentTop = rect.top + borderTop + Math.max(0, px(style.paddingTop));
      const contentBottom = rect.bottom - borderBottom - Math.max(0, px(style.paddingBottom));
      let kidLeft = Number.POSITIVE_INFINITY, kidRight = Number.NEGATIVE_INFINITY;
      let kidTop = Number.POSITIVE_INFINITY, kidBottom = Number.NEGATIVE_INFINITY;
      const considerKid = (childRect: DOMRect): void => {
        if (childRect.width < 2 || childRect.height < 2) return;
        if (childRect.right <= rect.left + 0.5 || childRect.left >= rect.right - 0.5) return;
        kidLeft = Math.min(kidLeft, childRect.left); kidRight = Math.max(kidRight, childRect.right);
        kidTop = Math.min(kidTop, childRect.top); kidBottom = Math.max(kidBottom, childRect.bottom);
      };
      for (const child of Array.from(element.children)) considerKid(child.getBoundingClientRect());
      // v0.3.32: bare text nodes are anonymous flex items too (lichess's flex `.site-title-nav__donate`
      // has only a text node plus its ::before wing icon). Ignoring the text made justify-content:center
      // centre the icon alone and paint it on top of the label ("赞助").
      for (const node of Array.from(element.childNodes)) {
        if (node.nodeType !== 3 || !(node.textContent || "").trim()) continue;
        try {
          const textRange = document.createRange();
          textRange.selectNodeContents(node);
          considerKid(textRange.getBoundingClientRect());
        } catch { /* minimal Range mocks */ }
      }
      const hasKids = kidRight > kidLeft;
      const justify = style.justifyContent || "normal";
      let x: number;
      if (hasKids) {
        x = leftSide ? kidLeft - gap - gw : kidRight + gap;
        if (leftSide && x < contentLeft - 0.5) x = contentLeft;
        if (!leftSide && x + gw > contentRight + 0.5) x = contentRight - gw;
      } else if (/center/.test(justify)) {
        x = contentLeft + (contentRight - contentLeft - gw) / 2;
      } else if (/flex-end|end|right/.test(justify)) {
        x = (reverse ? contentLeft : contentRight) - gw;
      } else {
        x = reverse ? contentRight - gw : contentLeft;
      }
      const align = style.alignItems || "";
      const kidCenter = hasKids ? (kidTop + kidBottom) / 2 : (contentTop + contentBottom) / 2;
      let y = kidCenter - gh / 2;
      if (/flex-start|start/.test(align)) y = hasKids ? kidTop : contentTop;
      else if (/flex-end|end/.test(align)) y = (hasKids ? kidBottom : contentBottom) - gh;
      if (ps.position === "relative") {
        const relative = (raw: string | undefined): number => {
          if (!raw || raw === "auto") return Number.NaN;
          const value = Number.parseFloat(raw);
          return Number.isFinite(value) ? value : Number.NaN;
        };
        const relLeft = relative(ps.left), relRight = relative(ps.right);
        const relTop = relative(ps.top), relBottom = relative(ps.bottom);
        if (Number.isFinite(relLeft)) x += relLeft;
        else if (Number.isFinite(relRight)) x -= relRight;
        if (Number.isFinite(relTop)) y += relTop;
        else if (Number.isFinite(relBottom)) y -= relBottom;
      }
      return { x, y, width: gw, height: gh };
    }
    if (/grid/.test(display)) return { x: rect.left, y: rect.top, width: gw, height: gh };
    // Block/inline host: centre the glyph box inside the host box.
    return { x: (rect.left + rect.right) / 2 - gw / 2, y: (rect.top + rect.bottom) / 2 - gh / 2, width: gw, height: gh };
  };
  // v0.3.21: when an icon font is not usable, check whether the fallback actually paints pixels
  // before emitting the glyph image; without verification keep the legacy attempt-and-draw path.
  const glyphPaintsPixels = (fontSpec: string, glyph: string, width: number, height: number, color: string): boolean => {
    try {
      const probe = document.createElement("canvas");
      probe.width = Math.max(1, Math.ceil(width));
      probe.height = Math.max(1, Math.ceil(height));
      const ctx = typeof probe.getContext === "function" ? probe.getContext("2d") : null;
      if (!ctx || typeof ctx.fillText !== "function" || typeof ctx.getImageData !== "function") return true;
      const fontPx = Number.parseFloat(/(\d+(?:\.\d+)?)px/.exec(fontSpec)?.[1] || "") || height;
      ctx.font = fontSpec;
      ctx.fillStyle = color;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(glyph, width / 2, height / 2 + fontPx * 0.02);
      const data = ctx.getImageData(0, 0, probe.width, probe.height).data;
      for (let i = 3; i < data.length; i += 4) { if (data[i] > 8) return true; }
      return false;
    } catch { return true; }
  };
  const drawPseudoIcons = (element: Element, rect: DOMRect, visible: VisibleBox): void => {
    if (pseudoIcons >= MAX_PSEUDO_ICONS) { pseudoIconDropped++; return; }
    const tag = element.tagName.toUpperCase();
    if (["IMG", "VIDEO", "SVG", "CANVAS", "IFRAME", "OBJECT", "EMBED"].includes(tag)) return;
    const hostStyle = view.getComputedStyle(element);
    const hostOpacity = composedOpacity(element);
    for (const pseudo of ["::before", "::after"] as const) {
      if (pseudoIcons >= MAX_PSEUDO_ICONS) { pseudoIconDropped++; return; }
      const ps = view.getComputedStyle(element, pseudo);
      if (!ps) continue;
      const content = (ps.content || "").trim();
      const quoted = /^"(.*)"$/.exec(content) || /^'(.*)'$/.exec(content);
      if (!quoted) continue;
      const glyphs = Array.from(quoted[1]);
      if (glyphs.length !== 1) continue;
      const cp = glyphs[0].codePointAt(0) || 0;
      const isPrivateUse = (cp >= 0xe000 && cp <= 0xf8ff) || (cp >= 0xf0000 && cp <= 0x10ffff);
      if (!isPrivateUse) continue;
      if (ps.visibility === "hidden" || ps.display === "none") continue;
      if (ps.color && colorAlpha(ps.color) === 0) continue;
      const psOpacityRaw = Number.parseFloat(ps.opacity);
      const glyphAlpha = hostOpacity * (Number.isFinite(psOpacityRaw) ? Math.max(0, Math.min(1, psOpacityRaw)) : 1);
      if (glyphAlpha <= 0.002) continue;
      const box = pseudoBox(element, hostStyle, ps, pseudo, rect, glyphs[0]);
      const width = box.width;
      const height = box.height;
      if (!(width >= 2 && height >= 2)) continue;
      if (width > MAX_PSEUDO_ICON_SIDE || height > MAX_PSEUDO_ICON_SIDE || width * height > MAX_PSEUDO_ICON_PIXELS) {
        pseudoIconFailures++;
        continue;
      }
      const canvas = document.createElement("canvas");
      const scale = 2;
      canvas.width = Math.max(1, Math.ceil(width * scale));
      canvas.height = Math.max(1, Math.ceil(height * scale));
      const context = typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
      if (!context || typeof context.fillText !== "function") continue;
      const rawSize = Number.parseFloat(ps.fontSize) || Math.min(width, height);
      const fontPx = Math.round(Math.max(1, Math.min(rawSize * elementZoom(element), Math.max(width, height) * 1.25)) * 100) / 100;
      const families = ps.fontFamily || "sans-serif";
      const fontSpec = `${ps.fontStyle || "normal"} ${ps.fontWeight || "400"} ${fontPx}px ${families}`;
      const fonts = (document as unknown as { fonts?: FontChecker }).fonts;
      if (fonts && typeof fonts.check === "function") {
        let loaded = true;
        try { loaded = fonts.check(`${fontPx}px ${families}`, glyphs[0]); } catch { loaded = true; }
        if (!loaded) {
          // v0.3.21: icon font still unusable after the preload/self-fetch phase. Record the
          // family for the warning, then only keep the glyph when something is actually painted.
          const key = primaryFontFamily(families).toLowerCase();
          if (!recoveredFontFamilies.has(key)) missingFontFamilies.add(primaryFontFamily(families) || families);
          if (!glyphPaintsPixels(fontSpec, glyphs[0], width, height, ps.color || "#000000")) {
            pseudoIconFailures++;
            continue;
          }
        }
      }
      try {
        if (typeof context.scale === "function") context.scale(scale, scale);
        if (typeof context.clearRect === "function") context.clearRect(0, 0, width, height);
        // The ::before/::after box can paint its own rounded background and border (Outlook's FAQ
        // "+/−" toggles are a 40x40 #091F2C rounded-8 box behind a white glyph). Previously only the
        // glyph was drawn, leaving white "+" signs on a white page with no visible button.
        if (typeof context.beginPath === "function") {
          const radiusRaw = Number.parseFloat(ps.borderTopLeftRadius) || 0;
          const radius = Math.max(0, Math.min(Math.min(width, height) / 2, radiusRaw));
          const boxPath = (): void => {
            context.beginPath();
            if (radius > 0.5 && typeof context.roundRect === "function") {
              context.roundRect(0, 0, width, height, radius);
            } else if (radius > 0.5 && typeof context.arcTo === "function") {
              context.moveTo(radius, 0);
              context.arcTo(width, 0, width, height, radius);
              context.arcTo(width, height, 0, height, radius);
              context.arcTo(0, height, 0, 0, radius);
              context.arcTo(0, 0, width, 0, radius);
              context.closePath();
            } else if (typeof context.rect === "function") {
              context.rect(0, 0, width, height);
            }
          };
          const background = cssRgba(ps.backgroundColor, glyphAlpha);
          if (background && typeof context.fill === "function") {
            boxPath();
            context.fillStyle = background;
            context.fill();
          }
          const borderWidth = Math.max(
            Number.parseFloat(ps.borderTopWidth || "0") || 0,
            Number.parseFloat(ps.borderRightWidth || "0") || 0,
            Number.parseFloat(ps.borderBottomWidth || "0") || 0,
            Number.parseFloat(ps.borderLeftWidth || "0") || 0,
          );
          const borderColor = cssRgba(ps.borderTopColor, glyphAlpha);
          if (borderWidth > 0.25 && borderColor && typeof context.stroke === "function") {
            boxPath();
            context.lineWidth = borderWidth;
            context.strokeStyle = borderColor;
            context.stroke();
          }
        }
        context.font = fontSpec;
        // Only rewrite the glyph colour when it actually needs alpha (disabled arrows at 0.2);
        // an opaque computed colour is handed to the canvas unchanged.
        const glyphColor = cssRgba(ps.color || "#000000", glyphAlpha);
        context.fillStyle = glyphAlpha >= 0.999 ? (ps.color || "#000000") : (glyphColor || ps.color || "#000000");
        context.textAlign = "center";
        context.textBaseline = "middle";
        context.fillText(glyphs[0], width / 2, height / 2 + fontPx * 0.02);
      } catch { pseudoIconFailures++; continue; }
      let dataUrl = "";
      try { dataUrl = typeof canvas.toDataURL === "function" ? canvas.toDataURL("image/png") : ""; } catch { dataUrl = ""; }
      if (!dataUrl.startsWith("data:image/png;base64,")) { pseudoIconFailures++; continue; }
      const iconData = dataUrl.slice(dataUrl.indexOf(",") + 1);
      if (!iconData || iconData.length * 3 / 4 > MAX_PSEUDO_ICON_BYTES ||
        pseudoIconCharacters + iconData.length > MAX_TOTAL_IMAGE_CHARS) {
        pseudoIconFailures++;
        continue;
      }
      pseudoIconCharacters += iconData.length;
      const ref = `img://pseudo-icon-${pseudoIcons++}`;
      resources[ref] = { mime: "image/png", data: iconData };
      record({
        type: "image", ref, x: rounded(box.x + view.scrollX), y: rounded(box.y + view.scrollY),
        width: rounded(width), height: rounded(height), role: "icon", fit: "fill",
        radius: Math.max(0, Number.parseFloat(ps.borderTopLeftRadius) || 0),
        ...clipFieldsFor(rect, visible),
      }, element);
    }
  };
  // v0.4.0-rc.10: icon fonts also paint through ordinary text nodes (SonarCloud's Material Symbols
  // Rounded / Echoes spans, often marked aria-hidden). Those glyphs are not readable DOM text and
  // the bundled PDF font has no PUA/icon coverage, so rasterize the glyph box with the page's own
  // icon font into a transparent PNG just like pseudo-element icons.
  let textIcons = 0;
  let textIconFailures = 0;
  let textIconDropped = 0;
  let textIconCharacters = 0;
  const MAX_TEXT_ICONS = 512;
  const drawnTextIconHosts = new WeakSet<Element>();
  let bodyFontKeyCache: string | null = null;
  const bodyFontKey = (): string => {
    if (bodyFontKeyCache === null) {
      try { bodyFontKeyCache = fontFamilyKey(view.getComputedStyle(document.body).fontFamily || ""); } catch { bodyFontKeyCache = ""; }
    }
    return bodyFontKeyCache;
  };
  const isIconTextNode = (host: Element, text: string, style: CSSStyleDeclaration, textVisible: boolean): boolean => {
    const chars = Array.from(text);
    if (!chars.length || chars.length > 8) return false;
    if (chars.every(ch => isPrivateUseCodePoint(ch.codePointAt(0) || 0))) return true;
    const family = style.fontFamily || "";
    if (isKnownIconFontFamily(primaryFontFamily(family))) return true;
    if (chars.length <= 2 && !textVisible && isLikelyIconTextHost(host)) {
      const key = fontFamilyKey(family);
      return Boolean(key && key !== bodyFontKey());
    }
    return false;
  };
  const drawTextIcon = (host: Element, rawText: string, style: CSSStyleDeclaration): void => {
    if (drawnTextIconHosts.has(host)) return;
    drawnTextIconHosts.add(host);
    if (textIcons >= MAX_TEXT_ICONS) { textIconDropped++; return; }
    const hostRect = host.getBoundingClientRect();
    if (!(hostRect.width >= 2 && hostRect.height >= 2)) return;
    let rect = hostRect;
    try {
      const range = document.createRange();
      range.selectNodeContents(host);
      const boxes = Array.from(range.getClientRects()).filter(r => r.width >= 2 && r.height >= 2);
      if (boxes.length) {
        const first = boxes[0];
        if (first.width <= hostRect.width + 0.5 && first.height <= hostRect.height + 0.5) rect = first as DOMRect;
      }
    } catch { /* keep host rect */ }
    if (!(rect.width >= 2 && rect.height >= 2) || rect.width > MAX_PSEUDO_ICON_SIDE || rect.height > MAX_PSEUDO_ICON_SIDE ||
      rect.width * rect.height > MAX_PSEUDO_ICON_PIXELS) {
      textIconFailures++;
      return;
    }
    const hostVisible = elementVisibleBox(host);
    if (!hostVisible) return;
    const rx = rect.left + view.scrollX, ry = rect.top + view.scrollY;
    const visible: VisibleBox = {
      x: Math.max(hostVisible.x, rx), y: Math.max(hostVisible.y, ry),
      right: Math.min(hostVisible.right, rx + rect.width), bottom: Math.min(hostVisible.bottom, ry + rect.height),
    };
    if (visible.right - visible.x < 0.5 || visible.bottom - visible.y < 0.5) return;
    const alpha = composedOpacity(host);
    if (alpha <= 0.002) return;
    const glyphColor = cssRgba(style.color, alpha);
    if (!glyphColor) return;
    const canvas = document.createElement("canvas");
    const scale = 2;
    canvas.width = Math.max(1, Math.ceil(rect.width * scale));
    canvas.height = Math.max(1, Math.ceil(rect.height * scale));
    const ctx = typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
    if (!ctx || typeof ctx.fillText !== "function") { textIconFailures++; return; }
    const rawSize = Number.parseFloat(style.fontSize) || Math.min(rect.width, rect.height);
    const fontPx = Math.round(Math.max(1, Math.min(rawSize * elementZoom(host), Math.max(rect.width, rect.height) * 1.25)) * 100) / 100;
    const families = style.fontFamily || "sans-serif";
    const fontSpec = `${style.fontStyle || "normal"} ${style.fontWeight || "400"} ${fontPx}px ${families}`;
    const glyph = rawText.replace(/\s+/g, " ").trim();
    const fonts = (document as unknown as { fonts?: FontChecker }).fonts;
    if (fonts && typeof fonts.check === "function") {
      let loaded = true;
      try { loaded = fonts.check(`${fontPx}px ${families}`, glyph); } catch { loaded = true; }
      if (!loaded) {
        const key = fontFamilyKey(families);
        if (!recoveredFontFamilies.has(key)) missingFontFamilies.add(primaryFontFamily(families) || families);
        if (!glyphPaintsPixels(fontSpec, glyph, rect.width, rect.height, style.color || "#000000")) {
          textIconFailures++;
          return;
        }
      }
    }
    try {
      if (typeof ctx.scale === "function") ctx.scale(scale, scale);
      if (typeof ctx.clearRect === "function") ctx.clearRect(0, 0, rect.width, rect.height);
      ctx.font = fontSpec;
      ctx.fillStyle = alpha >= 0.999 ? (style.color || "#000000") : (glyphColor || style.color || "#000000");
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(glyph, rect.width / 2, rect.height / 2 + fontPx * 0.02);
    } catch { textIconFailures++; return; }
    let dataUrl = "";
    try { dataUrl = typeof canvas.toDataURL === "function" ? canvas.toDataURL("image/png") : ""; } catch { dataUrl = ""; }
    if (!dataUrl.startsWith("data:image/png;base64,")) { textIconFailures++; return; }
    const iconData = dataUrl.slice(dataUrl.indexOf(",") + 1);
    if (!iconData || iconData.length * 3 / 4 > MAX_PSEUDO_ICON_BYTES ||
      pseudoIconCharacters + textIconCharacters + iconData.length > MAX_TOTAL_IMAGE_CHARS) {
      textIconFailures++;
      return;
    }
    textIconCharacters += iconData.length;
    const ref = `img://text-icon-${textIcons++}`;
    resources[ref] = { mime: "image/png", data: iconData };
    record({
      type: "image", ref, x: rounded(rect.left + view.scrollX), y: rounded(rect.top + view.scrollY),
      width: rounded(rect.width), height: rounded(rect.height), role: "icon", fit: "fill", radius: 0,
      ...clipFieldsFor(rect, visible),
    }, host);
  };
  const isPunctuationOrSymbol = (ch: string): boolean => {
    const cp = ch.codePointAt(0) || 0;
    if ((cp >= 0x21 && cp <= 0x2f) || (cp >= 0x3a && cp <= 0x40) || (cp >= 0x5b && cp <= 0x60) || (cp >= 0x7b && cp <= 0x7e)) return true;
    return (cp >= 0x00a1 && cp <= 0x00bf) || (cp >= 0x2000 && cp <= 0x206f) ||
      (cp >= 0x2190 && cp <= 0x21ff) || (cp >= 0x2200 && cp <= 0x22ff) ||
      (cp >= 0x2500 && cp <= 0x257f) || (cp >= 0x25a0 && cp <= 0x25ff) ||
      (cp >= 0x2600 && cp <= 0x26ff) || (cp >= 0x2700 && cp <= 0x27bf) ||
      (cp >= 0x3000 && cp <= 0x303f) || (cp >= 0xff00 && cp <= 0xff0f) ||
      (cp >= 0xff1a && cp <= 0xff20) || (cp >= 0xff3b && cp <= 0xff40) || (cp >= 0xff5b && cp <= 0xff65) ||
      cp === 0xfe0e || cp === 0xfe0f || cp === 0x200d;
  };
  // Visible aria-hidden punctuation ("...", "×", "→") is painted on screen even though assistive
  // tech already reads the surrounding aria-label; keep it as text while ordinary aria-hidden
  // words/labels stay excluded.
  const visibleAriaHiddenPunctuationText = (parent: Element, viewArg: Window): boolean => {
    if (visibleTextParent(parent, viewArg)) return false;
    if (!visibleDecorationParent(parent, viewArg)) return false;
    const raw = (parent.textContent || "").trim();
    if (!raw || raw.length > 12) return false;
    let sawPunct = false;
    for (const ch of raw) {
      if (/\s/.test(ch)) continue;
      if (!isPunctuationOrSymbol(ch)) return false;
      sawPunct = true;
    }
    if (!sawPunct) return false;
    const rect = parent.getBoundingClientRect();
    return rect.width >= 2 && rect.height >= 2;
  };
  // #147: index each control's static value text elements so any element whose AcroForm field is
  // actually emitted can drop its static value text (mutual exclusion), while dropped fields keep it.
  const controlStaticTextOwners: Element[] = [];
  const controlStaticTextIndex = new Map<Element, number>();
  const ctlOwnerIdx = (el: Element): number => {
    let idx = controlStaticTextIndex.get(el);
    if (idx === undefined) { idx = controlStaticTextOwners.length; controlStaticTextIndex.set(el, idx); controlStaticTextOwners.push(el); }
    return idx;
  };
  const addControlText = (element: Element, tag: string, style: CSSStyleDeclaration, rect: DOMRect, textVisible: boolean, clipBox?: ElementClipBox | null): void => {
    if (!textVisible || rect.width < 2 || rect.height < 2 || clipBox === null) return;
    let raw = "";
    let placeholder = false;
    if (tag === "INPUT") {
      const input = element as HTMLInputElement;
      const type = (input.type || "text").toLowerCase();
      if (!["text", "search", "email", "url", "tel", "number", "button", "submit", "reset"].includes(type)) return;
      raw = input.value || "";
      if (!raw && input.placeholder && !["button", "submit", "reset"].includes(type)) {
        raw = input.placeholder;
        placeholder = true;
      }
    } else if (tag === "TEXTAREA") {
      const area = element as HTMLTextAreaElement;
      raw = area.value || area.placeholder || "";
      placeholder = !area.value && Boolean(raw);
    } else if (tag === "SELECT") {
      const select = element as HTMLSelectElement;
      raw = select.options[select.selectedIndex]?.textContent || "";
    } else return;
    raw = raw.replace(/\u00a0/g, " ");
    const lines = (tag === "TEXTAREA" ? raw.split(/\r?\n/) : [raw.replace(/\s+/g, " ")])
      .map(line => line.trim()).filter(Boolean);
    if (!lines.length) return;
    const px = (value: string): number => { const n = Number.parseFloat(value); return Number.isFinite(n) ? n : 0; };
    // #160: lay out lines in the original content box (browser text does not re-center into a clip
    // strip), then emit only the visible intersection with ancestor overflow clip bounds.
    const origLeft = rect.left + px(style.borderLeftWidth) + px(style.paddingLeft);
    const origRight = rect.right - px(style.borderRightWidth) - px(style.paddingRight);
    const origTop = rect.top + px(style.borderTopWidth) + px(style.paddingTop);
    const origBottom = rect.bottom - px(style.borderBottomWidth) - px(style.paddingBottom);
    const left = clipBox ? Math.max(origLeft, clipBox.left) : origLeft;
    const right = clipBox ? Math.min(origRight, clipBox.right) : origRight;
    const top = clipBox ? Math.max(origTop, clipBox.top) : origTop;
    const bottom = clipBox ? Math.min(origBottom, clipBox.bottom) : origBottom;
    if (right - left < 2 || bottom - top < 2) return;
    let fontSize = Number.parseFloat(style.fontSize);
    if (!Number.isFinite(fontSize) || fontSize < 1 || fontSize > 512) return;
    let fontWeight = style.fontWeight;
    let fontStyleValue = style.fontStyle;
    const baseAlpha = style.color ? colorAlpha(style.color) : 1;
    let color: string | null = baseAlpha === 0 ? null : (androidColor(style.color) || "#111111");
    let placeholderOpacity = 1;
    if (placeholder) {
      let ps: CSSStyleDeclaration | null = null;
      try { ps = view.getComputedStyle(element, "::placeholder"); } catch { ps = null; }
      const psColor = ps?.color || "";
      if (psColor) {
        const alpha = colorAlpha(psColor);
        if (alpha === 0) return;
        const parsedColor = androidColor(psColor);
        if (parsedColor) color = parsedColor;
      }
      const psSize = ps ? Number.parseFloat(ps.fontSize) : Number.NaN;
      if (Number.isFinite(psSize) && psSize >= 1 && psSize <= 512) fontSize = psSize;
      if (ps?.fontWeight) fontWeight = ps.fontWeight;
      if (ps?.fontStyle) fontStyleValue = ps.fontStyle;
      if (ps?.opacity) {
        placeholderOpacity = Number.parseFloat(ps.opacity);
        if (Number.isFinite(placeholderOpacity) && placeholderOpacity <= 0) return;
      }
      if (!color) color = "#757575";
      if (Number.isFinite(placeholderOpacity) && placeholderOpacity < 1) {
        // color is already an Android #RRGGBB/#AARRGGBB value; do not parse it as CSS #RRGGBBAA.
        const baseAlpha = color.length === 9 ? Number.parseInt(color.slice(1, 3), 16) / 255 : 1;
        const alpha = Math.round(Math.max(0, Math.min(1, baseAlpha * placeholderOpacity)) * 255);
        if (alpha <= 0) return;
        color = `#${alpha.toString(16).padStart(2, "0")}${color.slice(-6)}`.toUpperCase();
      }
    } else if (!color) return;
    const weight = Number.parseInt(fontWeight, 10);
    const bold = /bold/i.test(fontWeight) || (Number.isFinite(weight) && weight >= 600);
    const italic = /italic|oblique/i.test(fontStyleValue || "");
    const lineHeightCss = Number.parseFloat(style.lineHeight);
    const lineHeight = Number.isFinite(lineHeightCss) && lineHeightCss > 0
      ? lineHeightCss
      : fontSize * 1.25;
    const contentWidth = right - left;
    const origContentHeight = origBottom - origTop;
    // Single-line controls center their text inside the original content box; textarea lines start at original top.
    const startY = tag === "TEXTAREA" ? origTop : origTop + Math.max(0, (origContentHeight - lineHeight) / 2);
    let align = style.textAlign || "left";
    if (align === "start") align = style.direction === "rtl" ? "right" : "left";
    for (let index = 0; index < lines.length && index < 20; index++) {
      const lineTop = startY + index * lineHeight;
      const lineBot = lineTop + lineHeight;
      if (lineTop >= bottom) break;
      const visLineTop = Math.max(lineTop, top);
      const visLineBot = Math.min(lineBot, bottom);
      if (visLineBot - visLineTop < 2) continue;
      const lineText = truncateUtf16(lines[index], MAX_STRUCTURED_TEXT_LINE_CHARS);
      if (!lineText.trim()) continue;
      const measured = estimateControlTextWidth(lineText, fontSize, style.fontFamily, bold, italic);
      const width = Math.min(contentWidth, Math.max(fontSize, measured + fontSize * 0.12));
      // CSS text-indent shifts the first line (e.g. Ctrip's header search input uses 15px).
      const indent = index === 0 ? Math.max(0, px(style.textIndent)) : 0;
      let x = left + indent;
      if (align === "center") x = left + (contentWidth - width) / 2 + indent;
      else if (align === "right" || align === "end") x = right - width;
      if (x + width > right + 0.5) x = Math.max(left, right - width);
      record({
        type: "text", text: lineText,
        x: rounded(x + view.scrollX), y: rounded(visLineTop + view.scrollY),
        width: rounded(Math.min(width, right - x)), height: rounded(visLineBot - visLineTop),
        fontSize, bold, italic, color, clipX: true,
        __ctlIdx: ctlOwnerIdx(element),
      } as unknown as StructuredElement, element);
    }
  };

  // Media players built as custom elements (e.g. Microsoft's <universal-media-player>) keep their
  // <video> inside an open shadow root that the body-scoped TreeWalker never enters. Extract only
  // the shadow root's rendered media; report `true` when a poster/img was recorded so the host's
  // own dark backdrop is not painted as an opaque slab underneath it.
  const addShadowMedia = (host: Element): boolean => {
    const root = (host as Element & { shadowRoot?: ShadowRoot | null }).shadowRoot;
    if (!root || typeof root.querySelectorAll !== "function") return false;
    let added = false;
    let sawMedia = false;
    const candidates = Array.from(root.querySelectorAll("video, img, svg, canvas")).slice(0, 16);
    for (const node of candidates) {
      const mediaTag = node.tagName.toUpperCase();
      const mediaRect = node.getBoundingClientRect();
      if (!(mediaRect.width >= 8 && mediaRect.height >= 8)) continue;
      const mediaStyle = view.getComputedStyle(node);
      if (mediaStyle.display === "none" || mediaStyle.visibility === "hidden") continue;
      // A media shell host is handled even when nothing could be rasterized (unstarted video,
      // tainted canvas): its backdrop must never be painted as a black block.
      sawMedia = true;
      if (mediaTag === "VIDEO") {
        const video = node as HTMLVideoElement;
        const poster = (video.poster || "").trim();
        if (poster) {
          try { addImage(node, new URL(poster, sourceUrl).href, "image", mediaStyle); added = true; }
          catch { /* invalid poster URL */ }
        } else if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
          // No poster: snapshot the current frame; never fall back to the player's black backdrop.
          try {
            const frame = document.createElement("canvas");
            frame.width = Math.min(1024, video.videoWidth);
            frame.height = Math.max(1, Math.round(frame.width * video.videoHeight / video.videoWidth));
            const context = typeof frame.getContext === "function" ? frame.getContext("2d") : null;
            if (context) {
              context.drawImage(video, 0, 0, frame.width, frame.height);
              const dataUrl = typeof frame.toDataURL === "function" ? frame.toDataURL("image/png") : "";
              if (dataUrl.startsWith("data:image/png;base64,")) {
                addImage(node, dataUrl, "image", mediaStyle);
                added = true;
              }
            }
          } catch { /* tainted or unstarted video: skip rather than paint a black block */ }
        }
      } else if (mediaTag === "IMG") {
        const imageUrl = imageSource(node as HTMLImageElement);
        if (imageUrl) {
          try { addImage(node, new URL(imageUrl, sourceUrl).href, "image", mediaStyle); added = true; }
          catch { /* invalid image URL */ }
        }
      } else if (mediaTag === "SVG") addFallback(node, "icon", false, false);
      else if (mediaTag === "CANVAS") addFallback(node, "fallback", false, true);
    }
    return added || sawMedia;
  };

  const omittedFixedOverlays = findOverlappingFixedOverlays(document, view);
  const duplicateFixedOverlays = findDuplicateFixedOverlays(document, view);
  const omittedNodes = new WeakSet<Element>();
  let omittedNodeBudget = 5000;
  for (const root of [...omittedFixedOverlays, ...duplicateFixedOverlays]) {
    omittedNodes.add(root);
    for (const sub of root.querySelectorAll("*")) {
      if (omittedNodeBudget-- <= 0) break;
      omittedNodes.add(sub);
    }
  }

  // Text lines are grouped by their nearest block container so the slice planner can keep the
  // first/last two lines of every multi-line paragraph together (no orphan or widow lines).
  const blockContainerCache = new WeakMap<Element, Element>();
  const blockContainerOf = (element: Element): Element => {
    const cached = blockContainerCache.get(element);
    if (cached) return cached;
    let result = element;
    let node: Element | null = element;
    for (let depth = 0; node && depth < 10; depth++) {
      let display = "";
      try { display = view.getComputedStyle(node).display || ""; } catch { display = ""; }
      if (display && display !== "inline" && display !== "contents" && !/^inline-/.test(display)) { result = node; break; }
      node = node.parentElement;
    }
    blockContainerCache.set(element, result);
    return result;
  };
  const containerLines = new Map<Element, Array<{ top: number; bottom: number }>>();
  // v0.3.20: when SSR splits one visual phrase across text siblings ("© Microsoft <!-- -->2026"),
  // the next sibling's first line is merged into the previous run instead of emitting a separate
  // run. The merged run spans the browser's own start-to-end extent, so the space between the two
  // fragments is laid out at its true width instead of being absorbed by the native glyph spreader.
  let pendingJoin: { target: Text; element: StructuredText } | null = null;

  const shadowTextCollected = new WeakSet<ShadowRoot>();
  const verticalLossHosts = new WeakSet<Element>();
  const transformLossHosts = new WeakSet<Element>();
  const trackLossHosts = new WeakSet<Element>();
  let shadowTextNodeCapOmitted = 0;
  let shadowIncompleteLayoutCount = 0;
  let shadowCharTruncatedCount = 0;
  // #122/#123: recurse into nested open shadow roots sharing shadowTextCollected dedup, per-root 2,000
  // text-node budget and truncation ledgers. Include element nodes in the walker so nested shadow hosts
  // are discovered, and handle direct ShadowRoot text children via their shadow host as context element.
  const collectOpenShadowText = (shadowRoot: ShadowRoot, host: Element, depth = 0): void => {
    if (depth > 32 || shadowTextCollected.has(shadowRoot)) return;
    shadowTextCollected.add(shadowRoot);
    const innerWalker = document.createTreeWalker(shadowRoot, 1 | 4 /* element and text */);
    let current = innerWalker.nextNode();
    let localCount = 0;
    // #111: after the 2,000 text-node cap keep counting non-empty nodes so omitted count is exact and ledgered.
    while (current) {
      checkpoint(options);
      const nextNode = innerWalker.nextNode();
      if (current.nodeType === view.Node.ELEMENT_NODE) {
        const el = current as Element;
        const nested = (el as Element & { shadowRoot?: ShadowRoot | null }).shadowRoot;
        if (nested) collectOpenShadowText(nested, el, depth + 1);
        current = nextNode;
        continue;
      }
      const tn = current as Text;
      current = nextNode;
      if (localCount >= 2_000) {
        if ((tn.textContent || "").trim()) shadowTextNodeCapOmitted++;
        continue;
      }
      localCount++;
      const p = tn.parentElement || host;
      if (!(tn.textContent || "").trim()) continue;
      if (p.closest("script,style,noscript,svg,canvas") || !visibleTextParent(p, view, { ignoreAriaHidden })) continue;
      const st = view.getComputedStyle(p);
      const fs = Number.parseFloat(st.fontSize);
      if (!Number.isFinite(fs) || fs < 1 || fs > 512) continue;
      const lsParsed = !st.letterSpacing || st.letterSpacing === "normal" ? 0 : Number.parseFloat(st.letterSpacing);
      const lsValue = Number.isFinite(lsParsed) ? rounded(Math.max(-100, Math.min(100, lsParsed))) : 0;
      const tt = (st.textTransform || "").trim();
      const laid = textNodeLines(document, tn, { ...options, contextElement: p });
      if (!laid.complete) shadowIncompleteLayoutCount++;
      for (const ln of laid.lines) {
        const lr = ln.rect;
        if (lr.width <= 0 || lr.height <= 0) continue;
        // #136: shadow DOM letter-spacing clamping is ledgered exactly like the main light-DOM path.
        if (Number.isFinite(lsParsed) && Math.abs(lsParsed) > 100 && !trackLossHosts.has(p)) {
          trackLossHosts.add(p);
          pushLoss({ code: "UNSUPPORTED_TEXT", count: 1, bbox: { x: rounded(lr.left + view.scrollX), y: rounded(lr.top + view.scrollY), width: Math.max(1, rounded(lr.width)), height: Math.max(1, rounded(lr.height)) }, mechanism: "M8", severity: "warn", category: "F6", reason: `letter-spacing ${lsParsed}px clamped to ${lsValue}px contract bound` });
        }
        const transformedFull = normalizeFontGlyphs(applyCssTextTransform(ln.text, ["uppercase", "lowercase", "capitalize"].includes(tt) ? tt : ""));
        const txt = truncateUtf16(transformedFull, MAX_STRUCTURED_TEXT_LINE_CHARS);
        if (txt.length !== transformedFull.length || ln.text.length > MAX_STRUCTURED_TEXT_LINE_CHARS) shadowCharTruncatedCount++;
        if (!txt.trim()) continue;
        const out: StructuredText = {
          type: "text", text: txt, x: rounded(lr.left + view.scrollX), y: rounded(lr.top + view.scrollY),
          width: rounded(lr.width), height: rounded(lr.height), fontSize: fs,
          bold: /bold/.test(st.fontWeight) || Number.parseInt(st.fontWeight, 10) >= 600,
          italic: /italic|oblique/.test(st.fontStyle), color: androidColor(st.color) || "#111111",
          fontFamily: classifyFontFamily(st.fontFamily || ""),
          clipX: ln.clipX === true,
          ...(lsValue !== 0 ? { letterSpacing: lsValue } : {}),
          ...(tt && ["uppercase", "lowercase", "capitalize"].includes(tt) ? { textTransform: tt } : {}),
        };
        record(out, p);
      }
    }
  };

  if (options.interactionState !== "expand-all") {
    const closedDetails = Array.from(document.querySelectorAll("details:not([open])")).slice(0, 500);
    if (closedDetails.length) {
      pushLoss({ code: "INTERACTION_LIMIT_DOC", count: closedDetails.length, bbox: null, mechanism: "M2", severity: "info", reason: `Natural visible-state envelope keeps ${closedDetails.length} <details> collapsed (no hover/focus or click simulation); select expand-all to open static details` });
      warnings.push(`${closedDetails.length} 个折叠 <details> 按当前自然可见态保留关闭状态（未自动展开；可在包络菜单选择展开全部）`);
    }
  } else {
    pushLoss({ code: "INTERACTION_LIMIT_DOC", count: 1, bbox: null, mechanism: "M2", severity: "info", reason: "expand-all envelope statically opened <details> only; JS-driven tabs/accordions/hover states are not simulated" });
  }

  let wideGamutDetected = false;
  try {
    wideGamutDetected = Array.from(document.querySelectorAll("[style]")).slice(0, 2_000)
      .some(el => /display-p3|rec2020/i.test(el.getAttribute("style") || ""));
    if (!wideGamutDetected) {
      for (const sheet of Array.from(document.styleSheets || []).slice(0, 20)) {
        try {
          const text = sheet.cssRules ? Array.from(sheet.cssRules).slice(0, 300).map(r => r.cssText).join("\n") : "";
          if (/display-p3|rec2020/i.test(text)) { wideGamutDetected = true; break; }
        } catch { /* cross-origin stylesheet */ }
      }
    }
  } catch { /* non-DOM test harness */ }
  if (wideGamutDetected) {
    pushLoss({ code: "WIDE_GAMUT_L2", count: 1, bbox: null, mechanism: "M9", severity: "warn", category: "F5", reason: "Page uses display-p3/rec2020 wide-gamut colours; captured under default sRGB reference with gamut mapping/clipping (L2). Wide-gamut ICC capture remains gated on device+viewer verification." });
  }

  const walker = document.createTreeWalker(document.body, 1 | 4 /* element and text nodes */);
  let current = walker.nextNode();
  while (current) {
    checkpoint(options);
    if (++nodes > MAX_DOM_NODES) { truncatedText = true; break; }
    if (current.nodeType === view.Node.TEXT_NODE) {
      const text = current as Text;
      const parent = text.parentElement;
      const rawTrim = (text.textContent || "").trim();
      if (!parent || omittedNodes.has(parent) || !rawTrim || parent.closest("svg,canvas,script,style,noscript,iframe,object,embed")) { current = walker.nextNode(); continue; }
      const style = view.getComputedStyle(parent);
      const baseTextVisible = visibleTextParent(parent, view, { ignoreAriaHidden });
      if (isIconTextNode(parent, rawTrim, style, baseTextVisible)) {
        if (visibleDecorationParent(parent, view)) drawTextIcon(parent, rawTrim, style);
        current = walker.nextNode();
        continue;
      }
      const textVisible = baseTextVisible ||
        (!ignoreAriaHidden && (visibleAriaHiddenTickerText(parent, view) || visibleAriaHiddenPunctuationText(parent, view)));
      if (!textVisible) { current = walker.nextNode(); continue; }
      if (style.writingMode && style.writingMode !== "horizontal-tb" && !verticalLossHosts.has(parent)) {
        verticalLossHosts.add(parent);
        pushLoss({ code: "UNSUPPORTED_TEXT", count: 1, bbox: sourceBbox(parent), mechanism: "M11", severity: "warn", category: "F6", reason: `vertical writing-mode=${style.writingMode} kept as selectable text with horizontal approximated glyph direction (not pixel-identical)` });
      }
      const fontSize = Number.parseFloat(style.fontSize);
      if (!Number.isFinite(fontSize) || fontSize < 1) { current = walker.nextNode(); continue; }
      if (fontSize > 512) { truncatedText = true; current = walker.nextNode(); continue; }
      const laidOut = textNodeLines(document, text, options);
      if (!laidOut.complete) truncatedText = true;
      if (pendingJoin && pendingJoin.target !== text) pendingJoin = null;
      // SSR frameworks split one visual phrase into several text nodes ("© Microsoft <!-- -->2026").
      // normalizedText trims each node's trailing whitespace, so when the node ends with a space and
      // the next text sibling resumes the same line right after it, the sibling's first line is
      // merged into this run (same parent element = same computed style) so the phrase is laid out
      // as one string with the browser's own start-to-end width.
      let joinNextSpace = false;
      let joinSibling: Text | null = null;
      if (/\s$/.test(text.textContent || "") && laidOut.lines.length) {
        let sibling: Node | null = text.nextSibling;
        while (sibling && sibling.nodeType !== 3 && (sibling.nodeType === 8 || !(sibling.textContent || "").trim())) sibling = sibling.nextSibling;
        if (sibling && sibling.nodeType === 3 && (sibling.textContent || "").trim()) {
          const rawNext = sibling.textContent || "";
          let firstIndex = 0;
          while (firstIndex < rawNext.length && /\s/.test(rawNext[firstIndex])) firstIndex++;
          try {
            const probe = document.createRange();
            probe.setStart(sibling as Text, firstIndex);
            probe.setEnd(sibling as Text, Math.min(rawNext.length, firstIndex + 1));
            const nextBox = Array.from(probe.getClientRects()).filter(r => r.width > 0 && r.height > 0)[0];
            const lastLine = laidOut.lines[laidOut.lines.length - 1];
            const lastCenter = (lastLine.rect.top + lastLine.rect.bottom) / 2;
            const nextCenter = nextBox ? (nextBox.top + nextBox.bottom) / 2 : Number.NaN;
            if (nextBox && Math.abs(nextCenter - lastCenter) <= Math.max(3, lastLine.rect.height * 0.6) &&
              nextBox.left >= lastLine.rect.right - 2 && nextBox.left <= lastLine.rect.right + fontSize * 0.75 &&
              (sibling as Text).parentElement === parent) {
              joinNextSpace = true;
              joinSibling = sibling as Text;
            }
          } catch { /* minimal Range mocks: no sibling probe */ }
        }
      }
      // v0.3.32: text nodes must honour ancestor overflow clipping. On lichess/tablet the lobby
      // feed card is a fixed-height overflow-y:auto box; entries below its fold remain in the DOM
      // but are not visible in the browser, and previously printed on top of later sections.
      const textClip = contentClipBox(document, parent);
      const weight = Number.parseInt(style.fontWeight, 10);
      const bold = /bold/i.test(style.fontWeight) || (Number.isFinite(weight) && weight >= 600);
      const color = androidColor(style.color) || "#111111";
      const decoration = resolvedTextDecoration(parent, view);
      const decorationColor = decoration.line && decoration.color ? androidColor(decoration.color) : null;
      for (let lineIndex = 0; lineIndex < laidOut.lines.length; lineIndex++) {
        const line = laidOut.lines[lineIndex];
        const lr = line.rect;
        if (lr.right <= textClip.left + 0.5 || lr.left >= textClip.right - 0.5 ||
          lr.bottom <= textClip.top + 0.5 || lr.top >= textClip.bottom - 0.5) continue;
        const ttRaw = (style.textTransform || "").trim();
        const ttSupported = Boolean(ttRaw && ["uppercase", "lowercase", "capitalize"].includes(ttRaw));
        const transformedFull = normalizeFontGlyphs(applyCssTextTransform(line.text, ttSupported ? ttRaw : ""));
        const lineText = truncateUtf16(transformedFull, MAX_STRUCTURED_TEXT_LINE_CHARS);
        if (lineText.length !== transformedFull.length || line.text.length > MAX_STRUCTURED_TEXT_LINE_CHARS) truncatedText = true;
        if (ttRaw && !ttSupported && ttRaw !== "none" && !transformLossHosts.has(parent)) {
          transformLossHosts.add(parent);
          pushLoss({ code: "UNSUPPORTED_TEXT", count: 1, bbox: { x: rounded(lr.left + view.scrollX), y: rounded(lr.top + view.scrollY), width: Math.max(1, rounded(lr.width)), height: Math.max(1, rounded(lr.height)) }, mechanism: "M8", severity: "warn", category: "F6", reason: `Unsupported CSS text-transform=${cleanSingleLine(ttRaw, 40)}; original text kept` });
        }
        const lsParsed = !style.letterSpacing || style.letterSpacing === "normal" ? 0 : Number.parseFloat(style.letterSpacing);
        const lsValue = Number.isFinite(lsParsed) ? rounded(Math.max(-100, Math.min(100, lsParsed))) : 0;
        if (Number.isFinite(lsParsed) && Math.abs(lsParsed) > 100 && !trackLossHosts.has(parent)) {
          trackLossHosts.add(parent);
          pushLoss({ code: "UNSUPPORTED_TEXT", count: 1, bbox: { x: rounded(lr.left + view.scrollX), y: rounded(lr.top + view.scrollY), width: Math.max(1, rounded(lr.width)), height: Math.max(1, rounded(lr.height)) }, mechanism: "M8", severity: "warn", category: "F6", reason: `letter-spacing ${lsParsed}px clamped to ${lsValue}px contract bound` });
        }
        if (!lineText.trim()) continue;
        const container = blockContainerOf(parent);
        if (lineIndex === 0 && pendingJoin && pendingJoin.target === text) {
          const merged = pendingJoin.element;
          pendingJoin = null;
          merged.text = `${merged.text}${lineText}`;
          merged.width = rounded(line.rect.right + view.scrollX - merged.x);
          const bucket = containerLines.get(container);
          const lineBand = { top: merged.y, bottom: merged.y + merged.height };
          if (bucket) bucket.push(lineBand); else containerLines.set(container, [lineBand]);
          continue;
        }
        const joinSpace = joinNextSpace && lineIndex === laidOut.lines.length - 1 && !/\s$/.test(lineText);
        const elementOut: StructuredText = {
          type: "text", text: joinSpace ? `${lineText} ` : lineText, x: rounded(line.rect.left + view.scrollX),
          y: rounded(line.rect.top + view.scrollY),
          // The browser's line box width already includes a trailing space that was stripped from
          // `line.text`; padding it further made native's exact-glyph spreader stretch the visible
          // glyphs into the gap ("© Microsoft2026" on v0.3.19).
          width: rounded(line.rect.width), height: rounded(line.rect.height),
          fontSize, bold, italic: /italic|oblique/i.test(style.fontStyle), color,
          fontFamily: classifyFontFamily(style.fontFamily || ""),
          clipX: line.clipX === true,
          ...(lsValue !== 0 ? { letterSpacing: lsValue } : {}),
          ...(ttSupported ? { textTransform: ttRaw } : {}),
          ...(style.writingMode && style.writingMode !== "horizontal-tb" && ["horizontal-tb", "vertical-rl", "vertical-lr"].includes(style.writingMode) ? { writingMode: style.writingMode } : {}),
        };
        if (decoration.line) {
          elementOut.textDecoration = decoration.line;
          if (decorationColor && decorationColor !== color) elementOut.textDecorationColor = decorationColor;
          if (decoration.style && decoration.style !== "solid") elementOut.textDecorationStyle = decoration.style;
        }
        const bucket = containerLines.get(container);
        const lineBand = { top: elementOut.y, bottom: elementOut.y + elementOut.height };
        if (bucket) bucket.push(lineBand); else containerLines.set(container, [lineBand]);
        const recordedText = record(elementOut, text) as StructuredText;
        if (joinSpace && joinSibling) pendingJoin = { target: joinSibling, element: recordedText };
      }
      current = walker.nextNode();
      continue;
    }

    const element = current as Element;
    const tag = element.tagName.toUpperCase();
    // aria-hidden suppresses text only: decorative layers (hero gradients, background posters,
    // scrims) are still painted on screen and must reach the printed page as pixels.
    const textVisible = visibleTextParent(element, view, { ignoreAriaHidden });
    const decorationOnly = !textVisible && visibleDecorationParent(element, view);
    const isOpaqueEmbed = tag === "IFRAME" || tag === "OBJECT" || tag === "EMBED";
    if (omittedNodes.has(element) || element.matches(OWN_UI) || element.closest(OWN_UI) || element.parentElement?.closest("svg,canvas,iframe,object,embed") ||
      element.closest("[hidden],[inert],script,style,noscript") ||
      (!textVisible && !decorationOnly && !hasPseudoBackgroundLayer(element) && !isOpaqueEmbed)) { current = walker.nextNode(); continue; }
    const rect = element.getBoundingClientRect();
    const style = view.getComputedStyle(element);
    // Custom elements may render their content inside an open shadow root (invisible to the
    // body-scoped TreeWalker). Extract shadow media before treating the host as a plain box.
    const shadow = (element as Element & { shadowRoot?: ShadowRoot | null }).shadowRoot;
    if (shadow) collectOpenShadowText(shadow, element);
    if (!shadow && tag.includes("-") && element.childElementCount === 0 && !(element.textContent || "").trim() && rect.width >= 8 && rect.height >= 8 && elementVisibleBox(element)) {
      pushLoss({ code: "OPAQUE_REGION", count: 1, bbox: sourceBbox(element), mechanism: "M1", severity: "opaque", category: "F1", reason: "Custom element without open shadow or child DOM may be a closed-shadow host: internal text is not enumerable" });
    }
    if (shadow && tag.includes("-") && typeof shadow.querySelectorAll === "function" && addShadowMedia(element)) {
      current = walker.nextNode();
      continue;
    }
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
      } else {
        unsupported++;
        pushLoss({ code: "OPAQUE_REGION", count: 1, bbox: sourceBbox(element), mechanism: "M4", severity: "opaque", category: "F2", reason: "Video without poster cannot be represented statically in semantic contract; appearance region not captured and ledgered" });
      }
    } else if (tag === "SVG") addFallback(element, "icon", false, false);
    else if (tag === "CANVAS") {
      addFallback(element, "fallback", false, true);
      pushLoss({ code: "OPAQUE_TEXT", count: 1, bbox: sourceBbox(element), mechanism: "M1", severity: "opaque", category: "F2", reason: "Canvas/WebGL internal text is painted in pixel buffer and not enumerable as DOM text" });
    }
    else if (["IFRAME", "OBJECT", "EMBED"].includes(tag)) {
      unsupported++;
      pushLoss({ code: "OPAQUE_REGION", count: 1, bbox: sourceBbox(element), mechanism: "M1", severity: "opaque", category: "F1", reason: `<${tag.toLowerCase()}> embedded region cannot be enumerated into DOM text (cross-origin or opaque plugin); ledgered explicitly` });
    }
    else if (rect.width > 0 && rect.height > 0) {
      const visible = elementVisibleBox(element);
      if (visible) addPseudoBackground(element, rect, visible);
      const hasClipPath = Boolean(style.clipPath && style.clipPath !== "none" &&
        !clipPathIsFullRect(style.clipPath, rect.width, rect.height));
      const hasMaskImage = Boolean(style.maskImage && style.maskImage !== "none");
      const hasBlend = Boolean(style.mixBlendMode && style.mixBlendMode !== "normal");
      // Pure linear-gradient backgrounds are emitted as interpolated vector color bands instead
      // of an SVG-clone bitmap fallback (which faded to the base color when composites went wrong).
      let gradientBands: StructuredRect[] | null = null;
      if (!hasClipPath && !hasMaskImage && !hasBlend && visible &&
        style.backgroundImage && style.backgroundImage !== "none") {
        const gradientClip = elementDecorationBox(element) ?? visible;
        gradientBands = linearGradientRects(style.backgroundImage, rect, style, view, gradientClip);
      }
      const complex = Boolean((style.backgroundImage && style.backgroundImage !== "none" && !gradientBands) ||
        hasClipPath || hasMaskImage);
      let emittedBaseFill = false;
      if (complex || hasBlend) {
        // A transparent decorative image (e.g. CSS Zen Garden 189's transparent GIF / complex
        // background) must not erase the element's opaque background-color: Skia's fallback
        // bitmap carries an SMask, and the dark base below the transparent pixels is lost.
        // Record the solid fill as its own vector rect underneath before stacking the fallback.
        if (visible && style.backgroundImage && style.backgroundImage !== "none" &&
          !gradientBands && !hasClipPath && !hasMaskImage && !hasBlend) {
          const fill = androidColor(style.backgroundColor);
          if (fill) {
            const fillBox = elementDecorationBox(element) ?? visible;
            const baseFill: StructuredRect = {
              type: "rect", x: rounded(rect.left + view.scrollX), y: rounded(rect.top + view.scrollY),
              width: rounded(rect.width), height: rounded(rect.height), fill,
              radius: Math.max(0, Number.parseFloat(style.borderTopLeftRadius) || 0),
            };
            const clippedFill = clampStructuredRect(baseFill, fillBox);
            if (clippedFill) { record(clippedFill, element); emittedBaseFill = true; }
          }
        }
        // The vector baseFill already paints the root background-color; asking the clone to paint it
        // again doubled translucent colors into a darker band under the fallback bitmap.
        addFallback(element, "fallback", true, true, emittedBaseFill ? { options: { omitRootBackgroundColor: true } } : {});
        if (hasBlend) {
          pushLoss({ code: "BLEND_RASTERIZED", count: 1, bbox: sourceBbox(element), mechanism: "M9", severity: "degraded", category: "F5", reason: `mix-blend-mode=${style.mixBlendMode} has no PDF display-list state here; decoration rasterized locally and ledgered` });
        }
        // The local snapshot is decoration-only (no children/pseudo boxes), so icon-font pseudo
        // glyphs painted by ::before/::after (e.g. Outlook's carousel arrows) are rasterized on top.
        if (visible) drawPseudoIcons(element, rect, visible);
      } else {
        if (visible) {
          // Shadows extend beyond the element's own border box, so clip them to ancestor overflow
          // and the printable canvas instead of the element's visible box.
          const ancestorClip = visibleAncestorClipBox(document, element);
          const shadowClip = {
            x: Math.max(0, ancestorClip.left + view.scrollX),
            y: Math.max(0, ancestorClip.top + view.scrollY),
            right: Math.min(width, ancestorClip.right + view.scrollX),
            bottom: Math.min(height, ancestorClip.bottom + view.scrollY),
          };
          for (const item of boxShadowRects(style, rect, Math.max(0, Number.parseFloat(style.borderTopLeftRadius) || 0), view)) {
            const clipped = clampStructuredRect(item, shadowClip);
            if (clipped) record(clipped, element);
          }
          const decorationBox = elementDecorationBox(element) ?? visible;
          if (gradientBands) {
            const fill = androidColor(style.backgroundColor);
            if (fill) {
              const baseFill: StructuredRect = {
                type: "rect", x: rounded(rect.left + view.scrollX), y: rounded(rect.top + view.scrollY),
                width: rounded(rect.width), height: rounded(rect.height), fill,
                radius: Math.max(0, Number.parseFloat(style.borderTopLeftRadius) || 0),
              };
              const clippedFill = clampStructuredRect(baseFill, decorationBox);
              if (clippedFill) record(clippedFill, element);
            }
            for (const band of gradientBands) record(band, element);
            for (const item of decoration(element, style, rect, view, false)) {
              const clipped = clampStructuredRect(item, decorationBox);
              if (clipped) record(clipped, element);
            }
          } else {
            for (const item of decoration(element, style, rect, view)) {
              const clipped = clampStructuredRect(item, decorationBox);
              if (clipped) record(clipped, element);
            }
          }
          drawPseudoIcons(element, rect, visible);
        }
      }
    }
    if (textVisible && (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT")) {
      addControlText(element, tag, style, rect, textVisible, visibleElementClipBox(document, element));
    }
    current = walker.nextNode();
  }

  // W4/M4 blank/near-black fallback criterion: meanAlpha < 6 OR (meanLuma < 12 AND stdLuma < 12).
  // If image decoding is unavailable (e.g. minimal jsdom mock), returns false (not proven blank).
  let rejectedBlankFallbacks = 0;
  const checkFallbackBlank = async (data: string, hasOwnSolidBackdrop = false): Promise<boolean> => {
    if (!data || data.length <= 32) return false;
    try {
      const ImageCtor = (view as unknown as { Image: new () => HTMLImageElement }).Image;
      const img = await new Promise<HTMLImageElement | null>((resolve) => {
        const image = new ImageCtor();
        let done = false;
        const finish = (v: HTMLImageElement | null) => { if (!done) { done = true; resolve(v); } };
        // Keep the fallback timeout referenced: Node callers await this promise, and an unref'd
        // timer lets the event loop exit with the promise still pending (browser has no unref).
        const timer = setTimeout(() => finish(null), 4_000);
        image.onload = () => { clearTimeout(timer); finish(image); };
        image.onerror = () => { clearTimeout(timer); finish(null); };
        image.src = `data:image/png;base64,${data}`;
      });
      if (!img || !img.naturalWidth || !img.naturalHeight) return false;
      const probe = document.createElement("canvas");
      const pw = Math.min(64, img.naturalWidth), ph = Math.min(64, img.naturalHeight);
      probe.width = pw; probe.height = ph;
      const ctx = probe.getContext("2d");
      if (!ctx) return false;
      ctx.drawImage(img, 0, 0, pw, ph);
      const pixels = ctx.getImageData(0, 0, pw, ph).data;
      probe.width = 1; probe.height = 1;
      let sumL = 0, sumL2 = 0, sumA = 0, n = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        const a = pixels[i + 3];
        sumA += a;
        // Alpha-composite onto white (#FFFFFF) before computing luma/variance (SPEC §2.1): on a cleared
        // transparent canvas both transparent pixels and black glyph pixels have RGB=(0,0,0), so skipping
        // compositing makes black-on-transparent icons look like zero-variance near-black frames.
        const af = a / 255;
        const r = pixels[i] * af + 255 * (1 - af);
        const g = pixels[i + 1] * af + 255 * (1 - af);
        const b = pixels[i + 2] * af + 255 * (1 - af);
        const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        sumL += l; sumL2 += l * l; n++;
      }
      if (!n) return false;
      const meanA = sumA / n, meanL = sumL / n, stdL = Math.sqrt(Math.max(0, sumL2 / n - meanL * meanL));
      // An element whose own background-color is an opaque/near-opaque solid paints dark frames by
      // design (e.g. an opaque black card backdrop); only a fully transparent frame is blank there.
      if (hasOwnSolidBackdrop) return meanA < 6;
      return meanA < 6 || (meanL < 12 && stdL < 12);
    } catch { return false; }
  };

  // Materialize only the marked icons/fallback regions with bounded concurrency.
  let cursor = 0;
  let failedFallbacks = 0;
  let rasterizeFailedFallbacks = 0;
  let budgetRejectedInFlight = 0;
  let complexFallbacks = 0;
  let totalCharacters = pseudoIconCharacters + textIconCharacters;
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
          ...options, ...(task.options || {}), decorationOnly: task.decorationOnly,
        });
        const taskBgColor = androidColor(view.getComputedStyle(task.element).backgroundColor || "");
        const hasOwnSolidBackdrop = Boolean(taskBgColor && (taskBgColor.length === 7 || Number.parseInt(taskBgColor.slice(1, 3), 16) >= 8));
        if (await checkFallbackBlank(resource.data, hasOwnSolidBackdrop)) {
          failedRefs.add(task.ref);
          failedFallbacks++;
          rejectedBlankFallbacks++;
          pushLoss({ code: "FALLBACK_BLANK_REJECTED", count: 1, bbox: sourceBbox(task.element), mechanism: "M4", severity: "degraded", category: "F2", reason: "Local fallback rejected by pixel alpha/variance check (blank or near-black frame); not accepted as preserved appearance" });
          continue;
        }
        // #44: budget check and commit must happen in ONE synchronous block AFTER the final await.
        if (totalCharacters + resource.data.length > MAX_TOTAL_IMAGE_CHARS) {
          // Stop starting new fallbacks but keep layout, text and already completed images.
          budgetStopped = true;
          budgetRejectedInFlight++;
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
        rasterizeFailedFallbacks++;
      } finally {
        options.onProgress?.(index + 1, fallbackTasks.length, "resources");
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, fallbackTasks.length) }, worker));
  // cursor counts tasks pulled by workers; unstarted tasks remain only because budgetStopped halted workers.
  // #82: every unstarted fallback task must also mark its ref failed so its layout image element is removed
  // (otherwise it dangles and Android Contract.kt rejects the whole contract with Missing image resource).
  if (budgetStopped) {
    for (let i = cursor; i < fallbackTasks.length; i++) failedRefs.add(fallbackTasks[i].ref);
  }
  const budgetSkippedTotal = budgetStopped ? budgetRejectedInFlight + Math.max(0, fallbackTasks.length - cursor) : 0;
  const compareAnchors = (a: PaintAnchor | null, b: PaintAnchor | null): number => {
    // A missing anchor is plain in-flow content of the shared anchor (block/inline tier 1).
    const ta = a ? a.tier : 1;
    const tb = b ? b.tier : 1;
    if (ta !== tb) return ta - tb;
    if (a && b) {
      if ((ta === 0 || ta === 3) && a.z !== b.z) return a.z - b.z;
      if (a.preorder !== b.preorder) return a.preorder - b.preorder;
    }
    return 0;
  };
  // CSS 2.1 Appendix E paint order as a real stacking-context tree. Each anchor chain is reduced
  // to the sequence of stacking contexts from root to the innermost one; positioned z-index:auto
  // wrappers do not isolate children, so only the innermost positioned leaf descriptor survives
  // when no real context nested inside it. Records are then globally sorted by that tree (z-order
  // first, DOM order within a layer) instead of DOM order + overlap-only hoisting: an arbitrary
  // overlap heuristic let .extra1 (z-index:2 girl) stay before .extra3 (z-index:0 paper) when
  // their overlap fraction was below 0.3, hiding her legs; global sorting also keeps prose in
  // DOM reading order within one stacking context.
  const paintHierarchy = (anchors: PaintAnchor[]): PaintAnchor[] => {
    const steps: PaintAnchor[] = [];
    for (const anchor of anchors) if (anchor.sc) steps.push(anchor);
    const last = anchors[anchors.length - 1];
    if (last && !last.sc) steps.push({ tier: last.tier, z: last.z, preorder: last.preorder, sc: false });
    return steps;
  };
  const comparePaintOrder = (a: OrderedElement, b: OrderedElement): number => {
    const leftHierarchy = paintHierarchy(a.anchors);
    const rightHierarchy = paintHierarchy(b.anchors);
    const shared = Math.min(leftHierarchy.length, rightHierarchy.length);
    for (let index = 0; index < shared; index++) {
      const left = leftHierarchy[index];
      const right = rightHierarchy[index];
      if (left.preorder === right.preorder && left.tier === right.tier && left.z === right.z) continue;
      const compared = compareAnchors(left, right);
      if (compared !== 0) return compared;
    }
    if (leftHierarchy.length !== rightHierarchy.length) {
      const compared = compareAnchors(
        leftHierarchy.length > shared ? leftHierarchy[shared] : null,
        rightHierarchy.length > shared ? rightHierarchy[shared] : null,
      );
      if (compared !== 0) return compared;
    }
    return a.order - b.order;
  };
  // Defensive closure: an image element is only kept when its ref is backed by an already-committed
  // fallback/pseudo resource or by a pending image in `images` (loaded later by loadImages()).
  const pendingImageRefs = new Set(images.map(im => im.ref));
  const domOrdered = records.filter(item => !(item.element.type === "image" && (failedRefs.has(item.element.ref) || (!(item.element.ref in resources) && !pendingImageRefs.has(item.element.ref)))))
    .sort((a, b) => a.order - b.order);
  // Inline boundaries between sibling elements (e.g. "of <abbr>CSS</abbr>") have a geometric
  // word-space but each text node's Range rect is trimmed, so the PDF text stream glued words
  // ("ofCSS", "ByDAVE SHEA"). Append a real trailing space to the run on the left of any same-line
  // gap that matches a word space; renderers paint it inside the existing gap and keep the
  // whitespace in the PDF text layer for copy/search.
  const gapRuns = domOrdered
    .filter(item => item.element.type === "text" && !item.element.underlayText)
    .map(item => {
      const element = item.element as StructuredText;
      return { element, center: element.y + element.height / 2, top: element.y, bottom: element.y + element.height };
    })
    .sort((a, b) => a.center - b.center || a.element.x - b.element.x);
  for (let i = 0; i < gapRuns.length; i++) {
    const left = gapRuns[i];
    if (/\s$/.test(left.element.text)) continue;
    const fontSize = left.element.fontSize || 16;
    // Pick the nearest right-hand run on the same line. Scanning past an adjacent run (for
    // example the comma directly after <abbr>W3C</abbr>) invented a trailing space whose glyph
    // then overlapped the comma and the following word in the PDF text layer.
    let right: (typeof gapRuns)[number] | null = null;
    for (let j = 0; j < gapRuns.length; j++) {
      if (j === i) continue;
      const candidate = gapRuns[j];
      if (candidate.element.x <= left.element.x + 0.5) continue;
      const overlap = Math.min(left.bottom, candidate.bottom) - Math.max(left.top, candidate.top);
      const minHeight = Math.min(left.element.height, candidate.element.height);
      if (overlap < minHeight * 0.45) continue;
      if (!right || candidate.element.x < right.element.x) right = candidate;
    }
    if (!right) continue;
    if (/^\s/.test(right.element.text)) continue;
    const gap = right.element.x - (left.element.x + left.element.width);
    const maxGap = Math.max(fontSize, right.element.fontSize || 16) * 0.95;
    if (gap > Math.max(0.8, fontSize * 0.04) && gap <= maxGap) {
      left.element.text = `${left.element.text} `;
    }
  }
  const paintOrdered: OrderedElement[] = domOrdered.slice().sort(comparePaintOrder);
  const finalElements = paintOrdered.map(item => item.element);
  if (!finalElements.length) throw new Error("EMPTY_PAGE");
  const textLineSpans = finalElements
    .filter((element): element is StructuredText => element.type === "text")
    .map(element => ({ top: element.y, bottom: element.y + element.height }));
  const cardKeepSpans = collectCardKeepSpans(document, view, width, height, idealHeight, { ...options, omitElements: omittedNodes, ignoreAriaHidden });
  // Orphan/widow protection: for each block container with >= 2 text rows, protect [row0.top,
  // row1.bottom] (never leave a single first line at a page bottom) and, for >= 3 rows,
  // [row(n-2).top, row(n-1).bottom] (never strand the last line alone on the next page). A 3-row
  // paragraph therefore becomes one interval; longer paragraphs still split after row 2.
  const paragraphKeepSpans: Array<{ top: number; bottom: number }> = [];
  for (const lines of Array.from(containerLines.values())) {
    if (lines.length < 2) continue;
    const rows: Array<{ top: number; bottom: number }> = [];
    for (const line of [...lines].sort((a, b) => a.top - b.top || a.bottom - b.bottom)) {
      const last = rows[rows.length - 1];
      if (last && line.top < last.bottom - 2 && Math.abs(line.top - last.top) < Math.max(4, (last.bottom - last.top) * 0.5)) {
        last.bottom = Math.max(last.bottom, line.bottom);
      } else rows.push({ top: line.top, bottom: line.bottom });
    }
    if (rows.length < 2) continue;
    paragraphKeepSpans.push({ top: rows[0].top, bottom: rows[1].bottom });
    if (rows.length >= 3) paragraphKeepSpans.push({ top: rows[rows.length - 2].top, bottom: rows[rows.length - 1].bottom });
  }
  // Compute form data before slicing so input/select boxes participate as atomic soft keep spans
  // (slice cuts no longer slice through an input box or separate its label text onto another page).
  const formData = collectLayoutFormFields(document, { ...options, ignoreAriaHidden });
  // True text-line em-boxes remain hard protected (Pass 1 never cuts them). Paragraph first/last 2-line
  // anti-widow spans become ATOMIC SOFT spans: heavily penalized when cut, instead of blocking cuts so
  // broadly that the planner produces half-empty pages or emergency hard cuts.
  const keepSpans = textLineSpans;
  // #15: semantic display-list capture always executes a static document flow. Report the real
  // strategy/stickyMode/fixedMode set; ledger explicitly when viewport-sequence was requested.
  const requestedEnvelopeStrategy = options.envelopeStrategy === "viewport-sequence" ? "viewport-sequence" : "document";
  const envelopeStrategy = "document" as const;
  if (requestedEnvelopeStrategy !== envelopeStrategy) {
    pushLoss({
      code: "ENVELOPE_POLICY_APPLIED", count: 1, bbox: null, mechanism: "M7", severity: "info",
      reason: "Semantic display-list capture executes static document flow (strategy=document, stickyMode=in-flow, fixedMode=once-ledger); requested viewport-sequence envelope is only executed by visual-complete raster capture",
    });
    warnings.push("语义显示列表按静态文档流捕获（envelope.strategy=document, stickyMode=in-flow, fixedMode=once-ledger）；请求的 viewport-sequence 包络仅由视觉完备栅格模式执行（ENVELOPE_POLICY_APPLIED）");
  }
  const interactionState = options.interactionState === "expand-all" ? "expand-all" : "visible";
  // Long pages get an automatic envelope bump up to 50,000px when the caller did not specify hCap
  // explicitly (2,000 pages remain capped by pCap); ordinary pages keep the documented 20,000px.
  const MAX_AUTO_HCAP = 50_000;
  const autoHCap = Math.min(MAX_AUTO_HCAP, Math.max(DEFAULT_H_CAP, Math.ceil(height / 1000) * 1000));
  const hCap = Number.isFinite(options.hCap) && (options.hCap as number) >= 64
    ? Math.floor(options.hCap as number)
    : autoHCap;
  const pCap = Number.isFinite(options.maxPages) ? Math.max(1, Math.min(MAX_STRUCTURED_PAGES, Math.floor(options.maxPages as number))) : DEFAULT_P_CAP;
  const plannedSourceHeight = Math.min(height, hCap);
  // Hard upper bound for every structured slice: native structuredTransform draws all normal slices
  // at the constant width scale, so a slice taller than this would either shrink that page or clip.
  // Keep a 0.5px bottom margin for Float32 conversions and pt/CSS rounding.
  const sliceIdealHeight = Math.max(1, Math.floor((idealHeight - 0.5) * 1000) / 1000);
  // OP-1.7: keep visible table rows atomic so a cell/row never splits across a slice boundary.
  // Scan up to 10,000 <tr>, collect at most 5,000, accept heights 10px .. 60% of the ideal slice
  // height, and drop hidden rows, OWN_UI chrome, fixed-position rows and omitted overlays.
  const tableRowKeepSpans: Array<{ top: number; bottom: number; atomic?: boolean }> = [];
  const trCandidates = Array.from(document.body.querySelectorAll("tr")).slice(0, 10_000);
  for (const el of trCandidates) {
    if (tableRowKeepSpans.length >= 5_000) break;
    if (options.omitElements?.has(el) || el.matches(OWN_UI) || el.closest(OWN_UI)) continue;
    if (isInFixedTree(el, view)) continue;
    const rowStyle = view.getComputedStyle(el);
    if (!rowStyle || rowStyle.display === "none" || rowStyle.visibility === "hidden" || Number.parseFloat(rowStyle.opacity || "1") === 0) continue;
    const rect = el.getBoundingClientRect();
    if (rect.height < 10 || rect.height > sliceIdealHeight * 0.6) continue;
    const top = Math.max(0, Math.min(plannedSourceHeight, rect.top + view.scrollY));
    const bottom = Math.max(0, Math.min(plannedSourceHeight, rect.bottom + view.scrollY));
    if (bottom - top < 10) continue;
    tableRowKeepSpans.push({ top: rounded(top), bottom: rounded(bottom), atomic: true });
  }
  const plan = planStructuredSlices(plannedSourceHeight, sliceIdealHeight, boundaryHints.filter(b => b > 0 && b < plannedSourceHeight), pCap, keepSpans, {
    hardCapHeight: sliceIdealHeight,
    ...(options.shouldCancel ? { shouldCancel: options.shouldCancel } : {}),
    ...(forcedBreaks.length ? { forcedBreaks } : {}),
    softSpans: [
      ...cardKeepSpans.filter(span => span.top < plannedSourceHeight),
      ...paragraphKeepSpans.filter(span => span.top < plannedSourceHeight && span.bottom - span.top <= sliceIdealHeight * 1.5).map(span => ({ ...span, atomic: true })),
      ...tableRowKeepSpans.filter(span => span.top < plannedSourceHeight),
      ...formData.items
        .map(item => ({ top: Math.max(0, Math.min(plannedSourceHeight, item.docY)), bottom: Math.max(0, Math.min(plannedSourceHeight, item.docY + item.heightCss)), atomic: true as const }))
        .filter(span => span.bottom - span.top >= 6),
    ],
  });
  if (!plan.slices.length) throw new Error("EMPTY_PAGE");
  const lastSlice = plan.slices[plan.slices.length - 1];
  const finalHeight = Math.min(plannedSourceHeight, height, lastSlice.top + lastSlice.height);
  const truncatedEnvelope = height > hCap + 0.5 || finalHeight < height - 0.5 || plan.truncated;
  const stopReason: "complete" | "h-cap" | "p-cap" = !truncatedEnvelope ? "complete" : (finalHeight >= hCap - 0.5 ? "h-cap" : "p-cap");
  if (plan.truncated) warnings.push("页面过长，结构化元素已达到页数上限");
  if (truncatedEnvelope) {
    const coverage = Math.min(1, finalHeight / Math.max(1, height));
    pushLoss({ code: "CONTENT_TRUNCATED", count: 1, bbox: null, mechanism: "M5", severity: "warn", category: "F4", reason: `Envelope stopped at ${Math.round(finalHeight)}px of ${height}px (coverage=${(coverage * 100).toFixed(2)}%, H_cap=${hCap}, pCap=${pCap}, stopReason=${stopReason})` });
    warnings.push(`页面已按包络截断（CONTENT_TRUNCATED）：覆盖率 ${(coverage * 100).toFixed(2)}%，原因 ${stopReason}（H_cap=${hCap}px，pCap=${pCap}）`);
  }
  if (plan.linesCut) warnings.push(`${plan.linesCut} 处受保护文本行或卡片区间因缺少安全分页间隙被切分`);
  if (omittedFixedOverlays.length) warnings.push("已省略遮挡正文的悬浮固定引导条或弹窗（如 App 下载悬浮按钮、Cookie 同意弹窗）");
  if (duplicateFixedOverlays.length) warnings.push("已忽略与正文重复的吸顶悬浮导航（滚动后残留在视口顶部的克隆栏）");
  if (budgetStopped) warnings.push("局部图像资源达到总预算上限，已保留文本与已完成图像并跳过后续局部降级图");
  if (pseudoIconFailures) warnings.push(`${pseudoIconFailures} 个图标字体伪元素无法栅格化，已跳过`);
  if (pseudoIconDropped) warnings.push(`${pseudoIconDropped} 个图标字体伪元素超出数量上限（${MAX_PSEUDO_ICONS}），已跳过`);
  if (textIconFailures) warnings.push(`${textIconFailures} 个图标字体文本无法栅格化，已跳过`);
  if (textIconDropped) warnings.push(`${textIconDropped} 个图标字体文本超出数量上限（${MAX_TEXT_ICONS}），已跳过`);
  if (fontPreload && fontPreload.fetched > 0) warnings.push(`已自动补取 ${fontPreload.fetched} 个图标字体文件`);
  if (fontPreload && fontPreload.failedFamilies.length) {
    warnings.push(`图标字体未能加载（${fontPreload.failedFamilies.join("、")}），页面图标可能缺失；请刷新网页后重新生成`);
  }
  if (missingFontFamilies.size) {
    warnings.push(`图标字体未就绪（${Array.from(missingFontFamilies).join("、")}），已尝试直接绘制字形；若图标仍缺失请刷新网页后重新生成`);
  }
  for (const warning of fallbackWarnings) warnings.push(warning);
  const laidOut = layoutStructuredElements(finalElements, plan.slices, width);
  const collectedLinks = collectStructuredLinks(document, view, width, height, { ...options, omitElements: omittedNodes, ignoreAriaHidden });
  // #16: internal targets beyond the final captured height are not emitted as destinations, and goto
  // links pointing to them are removed (never leave a goto dangling or pointing past finalHeight).
  const inBoundsDestinations = collectedLinks.destinations.filter(d => d.y <= finalHeight);
  const inBoundsDestIds = new Set(inBoundsDestinations.map(d => d.id));
  const keptCapturedLinks: CapturedDocumentLink[] = [];
  const outOfRangeGotos: CapturedDocumentLink[] = [];
  for (const link of collectedLinks.links) {
    if (link.action.type === "goto" && !inBoundsDestIds.has(link.action.destination)) outOfRangeGotos.push(link);
    else keptCapturedLinks.push(link);
  }
  // OP-1.6: native StructuredLink fragments must be >=2pt wide and >=3pt tall. In semantic mode
  // pre-filter sub-threshold links before layout. They remain in keptCapturedLinks so the
  // eligibleLinks denominator stays based on original candidates; each is recorded as a
  // non-empty-bbox LINK_SKIPPED loss below.
  const ptScale = (options.contentWidth && options.contentWidth > 0 ? options.contentWidth : 499) / Math.max(1, width);
  const ptSkippedLinks: CapturedDocumentLink[] = [];
  const layoutInput: CapturedDocumentLink[] = [];
  for (const link of keptCapturedLinks) {
    const passesPt = !options.semanticLinkLedger || link.fragments.some(
      f => f.width * ptScale >= 2 && f.height * ptScale >= 3,
    );
    if (passesPt) layoutInput.push(link);
    else ptSkippedLinks.push(link);
  }
  const linkLayout = layoutStructuredLinks(layoutInput, inBoundsDestinations, plan.slices, width, options);
  if (truncatedText || laidOut.truncated) warnings.push("可见元素过多或坐标不受支持，结构化内容已按安全上限截断");
  const totalSkippedLinks = collectedLinks.skipped + outOfRangeGotos.length;
  if (totalSkippedLinks) warnings.push(`${totalSkippedLinks} 个无效、不可见、不安全或目标超出捕获范围的链接已跳过`);
  if (collectedLinks.truncated || linkLayout.truncated) warnings.push("链接或内部目标超过安全上限，已按顺序截断");
  if (failedFallbacks) warnings.push(`${failedFallbacks} 个独立图标或局部降级区域无法读取，已跳过`);
  if (complexFallbacks) warnings.push(`${complexFallbacks} 处画布或复杂背景已按独立局部图像保留，未生成整页截图`);
  if (fallbackOverflow) warnings.push(`${fallbackOverflow} 处局部降级内容超过数量上限，已跳过`);
  if (unsupported) warnings.push(`${unsupported} 处嵌入内容无法安全拆分，已跳过（均已逐项记入 losses 账本）`);

  if (budgetSkippedTotal > 0) pushLoss({ code: "PAGE_BUDGET_REACHED", count: budgetSkippedTotal, bbox: null, mechanism: "M5", reason: `44MiB total image budget reached; ${budgetSkippedTotal} local fallback images skipped` });
  if (fallbackOverflow > 0) pushLoss({ code: "PAGE_BUDGET_REACHED", count: fallbackOverflow, bbox: null, mechanism: "M5", reason: `${fallbackOverflow} local fallbacks exceeded MAX_LOCAL_FALLBACKS cap` });
  if (pseudoIconDropped > 0) pushLoss({ code: "PAGE_BUDGET_REACHED", count: pseudoIconDropped, bbox: null, mechanism: "M5", reason: `${pseudoIconDropped} pseudo icons exceeded icon cap` });
  if (rasterizeFailedFallbacks > 0) {
    pushLoss({ code: "PAGE_BUDGET_REACHED", count: rasterizeFailedFallbacks, bbox: null, mechanism: "M5", reason: `${rasterizeFailedFallbacks} local fallbacks could not be rasterized or exceeded per-image limits` });
  }
  if (laidOut.truncated || truncatedText) pushLoss({ code: "PAGE_BUDGET_REACHED", count: 1, bbox: null, mechanism: "M5", reason: "Structured element/text/JSON budget limit reached during slice layout" });
  for (const entry of shadowTextBudgetLedgerEntries(shadowTextNodeCapOmitted, shadowIncompleteLayoutCount, shadowCharTruncatedCount)) {
    pushLoss({ code: entry.code, count: entry.count, bbox: null, mechanism: "M5", severity: "warn", reason: entry.reason });
    warnings.push(entry.warning);
  }
  if (plan.linesCut > 0) pushLoss({ code: "PROTECTED_SPAN_CUT", count: plan.linesCut, bbox: { x: 0, y: 0, width, height: Math.max(1, Math.round(finalHeight)) }, mechanism: "M6", severity: "warn", category: "F4", reason: `${plan.linesCut} protected line/card spans crossed slice boundaries (protected-span warning, distinct from placed text bbox crossings)` });
  for (const cut of plan.forcedCuts) {
    pushLoss({
      code: "FORCED_SPLIT", count: 1,
      bbox: { x: 0, y: Math.max(0, Math.min(Math.max(0, finalHeight - 0.5), rounded(cut.y))), width: Math.max(1, width), height: 1 },
      mechanism: "M6", severity: "warn", category: "F4", sliceIndex: cut.sliceIndex,
      reason: `Forced structured slice cut at document y=${rounded(cut.y)}px (protected span unavoidable within elastic page limit; native uniform min-scale fit preserves aspect ratio)`,
    });
  }
  for (const item of collectedLinks.skippedItems) {
    pushLoss({ code: "LINK_SKIPPED", count: 1, bbox: item.bbox, mechanism: "M12", severity: "warn", reason: item.reason });
  }
  if (collectedLinks.overflowSkippedCount > 0) {
    // Summary count for skipped links beyond per-item detail cap; already counted once in collectedLinks.skipped.
    pushLoss({
      code: "LINK_SKIPPED", count: collectedLinks.overflowSkippedCount,
      bbox: { x: 0, y: 0, width: Math.max(1, width), height: Math.max(1, Math.round(Math.min(height, finalHeight))) },
      mechanism: "M12", severity: "warn",
      reason: `Summary entry (per-item LINK_SKIPPED detail cap reached): ${collectedLinks.overflowSkippedCount} additional links skipped for unsafe/invalid/disabled href or missing target; overflow counted once`,
    });
  }
  for (const link of outOfRangeGotos.slice(0, 2_000)) {
    pushLoss({
      code: "LINK_SKIPPED", count: 1, bbox: link.fragments[0] || { x: 0, y: 0, width: 1, height: 1 },
      mechanism: "M12", severity: "warn",
      reason: "Internal anchor target is outside the final captured height; goto link omitted to preserve destination closure",
    });
  }
  if (outOfRangeGotos.length > 2_000) {
    const rest = outOfRangeGotos.slice(2_000);
    pushLoss({
      code: "LINK_SKIPPED", count: rest.length, bbox: rest[0].fragments[0] || { x: 0, y: 0, width: 1, height: 1 },
      mechanism: "M12", severity: "warn",
      reason: `Summary entry: ${rest.length} additional goto links omitted because targets lie outside final captured height`,
    });
  }
  for (const link of ptSkippedLinks.slice(0, 2_000)) {
    pushLoss({
      code: "LINK_SKIPPED", count: 1, bbox: link.fragments[0] || { x: 0, y: 0, width: 1, height: 1 },
      mechanism: "M12", severity: "warn",
      reason: `Link fragment below native pt minimum (>=2pt wide, >=3pt tall; ptScale=${ptScale.toFixed(3)}); omitted before layout`,
    });
  }
  if (ptSkippedLinks.length > 2_000) {
    const rest = ptSkippedLinks.slice(2_000);
    pushLoss({
      code: "LINK_SKIPPED", count: rest.length, bbox: rest[0].fragments[0] || { x: 0, y: 0, width: 1, height: 1 },
      mechanism: "M12", severity: "warn",
      reason: `Summary entry: ${rest.length} additional links omitted because every fragment is below native pt minimum`,
    });
  }
  if (linkLayout.droppedByBudgetCount > 0) {
    pushLoss({
      code: "LINK_SKIPPED", count: linkLayout.droppedByBudgetCount,
      bbox: { x: 0, y: 0, width: Math.max(1, width), height: Math.max(1, Math.round(Math.min(height, finalHeight))) },
      mechanism: "M12", severity: "warn",
      reason: `${linkLayout.droppedByBudgetCount} links could not be placed due to structured link/fragment/page budget (counted once)`,
    });
  }
  if (collectedLinks.truncated || linkLayout.truncated) {
    pushLoss({ code: "PAGE_BUDGET_REACHED", count: 1, bbox: null, mechanism: "M12", reason: "Link/destination budget or cross-slice link layout limit reached" });
  }

  for (const item of formData.unsupported) {
    pushLoss({ code: "UNSUPPORTED_INTERACTION", count: 1, bbox: item.bbox, mechanism: "M3", severity: "warn", category: "F5", reason: item.reason });
  }
  if (formData.quotaOmittedControls > 0) {
    pushLoss({
      code: "PAGE_BUDGET_REACHED", count: formData.quotaOmittedControls, bbox: null, mechanism: "M5", severity: "warn",
      reason: `${formData.quotaOmittedControls} visible form controls omitted after reaching the 2,000-item form collection quota`,
    });
    warnings.push(`可见表单控件超出 2,000 项收集配额，已省略 ${formData.quotaOmittedControls} 项（PAGE_BUDGET_REACHED）`);
  }

  const docHeadings: LayoutHeading[] = [];
  // OP-1.4: scan up to 20,000 heading nodes and filter visibility per node; only visible headings
  // consume the 2,000-entry quota (hidden headings no longer crowd it). Prefer innerText (rendered
  // visible text) and fall back to textContent when innerText is empty.
  for (const hEl of Array.from(document.querySelectorAll("h1,h2,h3,h4,h5,h6")).slice(0, 20_000)) {
    if (docHeadings.length >= 2_000) break;
    const r = hEl.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0 || !visibleTextParent(hEl, view, { ignoreAriaHidden })) continue;
    const inner = (hEl as HTMLElement).innerText || "";
    const rawText = inner.trim() ? inner : (hEl.textContent || "");
    const text = cleanSingleLine(rawText, 300, "");
    if (text) docHeadings.push({ level: Number(hEl.tagName[1]), text, y: Math.max(0, r.top + view.scrollY) });
  }

  let textBboxCrossings = 0;
  laidOut.pages.forEach((pageEls, idx) => {
    const sh = plan.slices[idx].height;
    for (const el of pageEls) {
      if (el.type === "text" && (el.y < -0.5 || el.y + el.height > sh + 0.5)) textBboxCrossings++;
    }
  });
  if (textBboxCrossings > 0) {
    pushLoss({ code: "TEXT_BBOX_CROSSING", count: textBboxCrossings, bbox: { x: 0, y: 0, width, height: Math.max(1, Math.round(finalHeight)) }, mechanism: "M6", severity: "warn", reason: `${textBboxCrossings} placed text elements cross their slice bbox bounds` });
  }

  // Build pages before finalizeLosses so page-level heading/form field cap accounting enters the ledger.
  let cappedHeadingForms = 0;
  // #73: headings/formFields are appended AFTER layoutStructuredElements' element-only JSON budget,
  // so meter their UTF-8 JSON bytes into MAX_STRUCTURED_JSON_BYTES and total Bridge request budget.
  const pageJsonEncoder = new TextEncoder();
  const pageJsonBytes = (v: unknown): number => pageJsonEncoder.encode(JSON.stringify(v)).length;
  // Strip internal tracking tag from contract JSON (and meter bytes on clean output objects).
  const stripCtlTag = (el: StructuredElement): StructuredElement => {
    if (!("__ctlIdx" in el)) return el;
    const copy = { ...(el as unknown as Record<string, unknown>) };
    delete copy.__ctlIdx;
    return copy as unknown as StructuredElement;
  };
  const elementsJsonBytes = laidOut.pages.reduce((sum, els) => sum + pageJsonBytes(els.map(stripCtlTag)), 0);
  let linksDestsBytes = 0;
  for (let i = 0; i < laidOut.pages.length; i++) {
    linksDestsBytes += pageJsonBytes(linkLayout.links[i] || []) + pageJsonBytes(linkLayout.destinations[i] || []) + 96;
  }
  const resourceJsonBytes = pageJsonBytes(resources);
  const STRUCTURED_REQUEST_SAFE_BYTES = 46 * 1024 * 1024;
  const remainingBridgeRoom = Math.max(
    0,
    STRUCTURED_REQUEST_SAFE_BYTES - resourceJsonBytes - elementsJsonBytes - linksDestsBytes - 2 * 1024 * 1024,
  );
  let extrasBudgetLeft = Math.max(0, Math.min(MAX_STRUCTURED_JSON_BYTES - elementsJsonBytes, remainingBridgeRoom));
  let budgetDroppedForms = 0;
  let budgetDroppedHeadings = 0;
  let outOfBoundsFormFields = 0;
  // #84: unified half-open page ownership [slice.top, nextSlice.top) for every docY (no 0.5px overlap).
  const ownerSliceIndex = (docY: number): number => ownerSliceIndexInSlices(plan.slices, docY);
  // OP-1.8: collect visible single-select geometry once (document coordinates) and match an
  // emitted dropdown field to its owning <select> by x/y within 1.5px. Dropdowns are collected
  // without a parallel element, so this recovers the owner for static-option-text mutual
  // exclusion. Buckets are keyed by rounded y (±2 rows to absorb 1.5px rounding); each select is
  // consumed once, giving linear-ish matching instead of an O(D²) full scan per dropdown.
  const selectGeometry: Array<{ el: HTMLSelectElement; x: number; y: number; consumed: boolean }> = [];
  for (const sel of Array.from(document.querySelectorAll("select"))) {
    if (sel.multiple || sel.disabled || sel.closest(OWN_UI)) continue;
    const r = sel.getBoundingClientRect();
    if (r.width < 6 || r.height < 6) continue;
    selectGeometry.push({ el: sel, x: r.left + view.scrollX, y: r.top + view.scrollY, consumed: false });
  }
  const selectByYBucket = new Map<number, Array<{ el: HTMLSelectElement; x: number; y: number; consumed: boolean }>>();
  for (const s of selectGeometry) {
    const key = Math.round(s.y);
    const bucket = selectByYBucket.get(key) ?? [];
    bucket.push(s);
    selectByYBucket.set(key, bucket);
  }
  const matchSelectOwner = (tx: number, ty: number): HTMLSelectElement | null => {
    const base = Math.round(ty);
    for (let k = base - 2; k <= base + 2; k++) {
      const bucket = selectByYBucket.get(k);
      if (!bucket) continue;
      for (const s of bucket) {
        if (s.consumed) continue;
        if (Math.abs(s.y - ty) <= 1.5 && Math.abs(s.x - tx) <= 1.5) {
          s.consumed = true;
          return s.el;
        }
      }
    }
    return null;
  };
  const pageBlocks = laidOut.pages.map((rawElements, index) => {
    const slice = plan.slices[index];
    const sliceTop = slice.top, sliceH = slice.height;
    const candidateHeadings: LayoutHeading[] = [];
    for (const h of docHeadings) {
      if (ownerSliceIndex(h.y) !== index) continue;
      if (candidateHeadings.length >= 200) { cappedHeadingForms++; continue; }
      candidateHeadings.push({ level: h.level, text: h.text, y: rounded(Math.max(0, Math.min(sliceH, h.y - sliceTop))) });
    }
    const candidateForms: LayoutFormField[] = [];
    const candidateFormEls: Array<HTMLElement | null> = [];
    // OP-1.8: document-space top-left of each candidate (parallel to candidateForms), used to recover
    // the owning <select> for dropdowns which are collected without a parallel element.
    const candidateFormDoc: Array<{ x: number; y: number } | null> = [];
    const namesInSlice = new Set<string>();
    for (let itemIdx = 0; itemIdx < formData.items.length; itemIdx++) {
      const item = formData.items[itemIdx];
      // Match text ownership (layoutStructuredElements uses vertical center): label text and widget box stay on same page.
      if (ownerSliceIndex(item.docY + item.heightCss / 2) !== index) continue;
      const rawX = item.field.rect.x;
      const rawW = item.field.rect.width;
      const ix0 = Math.max(0, rawX);
      const ix1 = Math.min(width, rawX + rawW);
      // #146: intersect raw vertical interval [docY, docY+heightCss) with slice [sliceTop, sliceTop+sliceH)
      // so off-top/bottom controls never create phantom hit areas clamped to page top/bottom.
      const vTop = Math.max(sliceTop, item.docY);
      const vBot = Math.min(sliceTop + sliceH, item.docY + item.heightCss);
      if (ix1 <= ix0 || vBot <= vTop + 1e-6) { outOfBoundsFormFields++; continue; }
      if (candidateForms.length >= 200) { cappedHeadingForms++; continue; }
      let fname = item.field.name;
      let suffix = 2;
      while (namesInSlice.has(fname)) fname = `${item.field.name.slice(0, 110)}__${suffix++}`;
      namesInSlice.add(fname);
      const localY = Math.max(0, Math.min(sliceH - 0.5, vTop - sliceTop));
      const localH = Math.max(0.5, Math.min(vBot - vTop, sliceH - localY));
      const fx = Math.max(0, Math.min(rounded(ix0), Math.max(0, Math.round((width - 0.5) * 1000) / 1000)));
      const fw = Math.min(Math.max(0.5, width - fx), Math.max(0.5, rounded(ix1 - ix0)));
      candidateForms.push({ ...item.field, name: fname, rect: { x: rounded(fx), y: rounded(localY), width: rounded(fw), height: rounded(localH) } });
      candidateFormEls.push(formData.itemElements[itemIdx] || null);
      candidateFormDoc.push({ x: rawX, y: item.docY });
    }
    const pageHeadings: LayoutHeading[] = [];
    for (const h of candidateHeadings) {
      const entryBytes = pageJsonBytes(h) + 1;
      if (extrasBudgetLeft < entryBytes) { budgetDroppedHeadings++; continue; }
      extrasBudgetLeft -= entryBytes;
      pageHeadings.push(h);
    }
    const pageForms: LayoutFormField[] = [];
    const emittedFieldEls = new Set<Element>();
    for (let ci = 0; ci < candidateForms.length; ci++) {
      const entryBytes = pageJsonBytes(candidateForms[ci]) + 1;
      if (extrasBudgetLeft < entryBytes) { budgetDroppedForms++; continue; }
      extrasBudgetLeft -= entryBytes;
      pageForms.push(candidateForms[ci]);
      const el = candidateFormEls[ci];
      let ownerEl: Element | null = el;
      let fieldValue = "";
      // #147 mutual exclusion removes static text only when it duplicates the emitted field's
      // value. An empty text field/textarea has an empty native /AP; its static text is the
      // placeholder (e.g. Font Awesome "Search 65,928 icons..."), which must remain visible.
      if (el) {
        const tagName = el.tagName;
        fieldValue = tagName === "INPUT" || tagName === "TEXTAREA"
          ? ((el as HTMLInputElement | HTMLTextAreaElement).value || "")
          : tagName === "SELECT" ? ((el as HTMLSelectElement).value || "") : "";
      }
      // OP-1.8: dropdowns are collected without a parallel element, so recover the owning
      // <select> by document x/y proximity and prefer the exported field value (candidateForms[].value
      // is the selected option value) over the live DOM value. Only a non-empty value marks the
      // owner as emitted; the static option text then drops via the existing mutual-exclusion pass.
      if (!ownerEl && candidateForms[ci].fieldType === "dropdown") {
        const coords = candidateFormDoc[ci];
        if (coords) ownerEl = matchSelectOwner(coords.x, coords.y);
        if (!fieldValue) fieldValue = candidateForms[ci].value || "";
      }
      if (ownerEl && fieldValue.trim()) emittedFieldEls.add(ownerEl);
    }
    // #147: mutual exclusion — static control value text is omitted only when this control's field
    // was actually emitted on this page; dropped fields retain their static text on the page.
    const cleanElements: StructuredElement[] = [];
    for (const rawEl of rawElements) {
      const ctlIdx = (rawEl as unknown as { __ctlIdx?: number }).__ctlIdx;
      const ownerEl = typeof ctlIdx === "number" ? controlStaticTextOwners[ctlIdx] : undefined;
      if (ownerEl && emittedFieldEls.has(ownerEl)) continue;
      cleanElements.push(stripCtlTag(rawEl));
    }
    return { blocks: [{
      type: "layout" as const, sourceWidth: width, sourceHeight: slice.height, elements: cleanElements,
      links: linkLayout.links[index], destinations: linkLayout.destinations[index],
      headings: pageHeadings, formFields: pageForms,
    }] };
  });
  if (cappedHeadingForms > 0) {
    pushLoss({ code: "PAGE_BUDGET_REACHED", count: cappedHeadingForms, bbox: null, mechanism: "M5", severity: "warn", reason: `${cappedHeadingForms} headings/form fields exceeded the 200-per-page layout limit and were omitted` });
    warnings.push(`部分标题/表单字段超出单页 200 上限已省略 ${cappedHeadingForms} 项（PAGE_BUDGET_REACHED）`);
  }
  if (budgetDroppedForms > 0) {
    pushLoss({
      code: "PAGE_BUDGET_REACHED", count: budgetDroppedForms, bbox: null, mechanism: "M5", severity: "warn",
      reason: `${budgetDroppedForms} form fields omitted because headings/formFields JSON exceeded the structured request budget`,
    });
  }
  if (budgetDroppedHeadings > 0) {
    pushLoss({
      code: "PAGE_BUDGET_REACHED", count: budgetDroppedHeadings, bbox: null, mechanism: "M5", severity: "warn",
      reason: `${budgetDroppedHeadings} headings omitted because headings/formFields JSON exceeded the structured request budget`,
    });
  }
  if (outOfBoundsFormFields > 0) {
    pushLoss({
      code: "PAGE_BUDGET_REACHED", count: outOfBoundsFormFields, bbox: null, mechanism: "M5", severity: "warn",
      reason: `${outOfBoundsFormFields} form fields outside page horizontal bounds [0, ${rounded(width)}) or vertical slice bounds omitted (empty horizontal or vertical intersection)`,
    });
    warnings.push(`超出页面水平边界的表单字段已省略 ${outOfBoundsFormFields} 项（PAGE_BUDGET_REACHED）`);
  }
  if (budgetDroppedForms > 0 || budgetDroppedHeadings > 0) {
    warnings.push(`表单/标题 JSON 超出结构化请求预算，已按确定顺序裁剪省略（表单字段 ${budgetDroppedForms} 项、标题 ${budgetDroppedHeadings} 项，PAGE_BUDGET_REACHED，attestation 非 PASS）`);
  }

  // OP-1.3: count zero-element layout pages BEFORE finalizeLosses so each blank slice enters the
  // loss ledger and attStatus can gate on emptyPages. Per-page detail cap bounds entries; the
  // remainder is one count-conserving BLANK_PAGE summary with a non-empty document bbox.
  const BLANK_PAGE_DETAIL_CAP = 2_000;
  let blankPageDetailCount = 0;
  const blankPageOverflow: number[] = [];
  for (let i = 0; i < pageBlocks.length; i++) {
    const block = pageBlocks[i].blocks[0];
    if (block.type !== "layout" || block.elements.length !== 0) continue;
    const slice = plan.slices[i];
    if (blankPageDetailCount < BLANK_PAGE_DETAIL_CAP) {
      blankPageDetailCount++;
      pushLoss({
        code: "BLANK_PAGE", count: 1,
        bbox: { x: 0, y: Math.max(0, rounded(slice.top)), width: Math.max(1, rounded(width)), height: Math.max(0.5, rounded(slice.height)) },
        mechanism: "M6", severity: "warn", sliceIndex: i,
        reason: "Planned slice contains no display-list elements (blank PDF page)",
      });
    } else {
      blankPageOverflow.push(i);
    }
  }
  const emptyPages = blankPageDetailCount + blankPageOverflow.length;
  if (blankPageOverflow.length > 0) {
    const firstOverflow = plan.slices[blankPageOverflow[0]];
    pushLoss({
      code: "BLANK_PAGE", count: blankPageOverflow.length,
      bbox: { x: 0, y: Math.max(0, rounded(firstOverflow.top)), width: Math.max(1, rounded(width)), height: Math.max(0.5, rounded(firstOverflow.height)) },
      mechanism: "M6", severity: "warn",
      reason: `Summary: ${blankPageOverflow.length} additional planned slices contain no display-list elements (blank PDF page); per-page BLANK_PAGE detail cap reached`,
    });
  }

  const finalLosses = finalizeLosses(losses);
  const coverageRatio = height > 0 ? Math.min(1, finalHeight / height) : 1;
  const envelope = buildDefaultEnvelope({
    strategy: envelopeStrategy,
    stickyMode: "in-flow",
    fixedMode: "once-ledger",
    interactionState,
    hCap, pCap,
    finalHeightPx: Math.round(finalHeight * 1000) / 1000,
    coverageRatio: Math.round(coverageRatio * 1_000_000) / 1_000_000,
    stopReason,
    frozen: true,
    snapshotId: fingerprintText(`v4|${envelopeStrategy}|${interactionState}|${width}|${hCap}|${pCap}|${Math.round(finalHeight)}|${document.title}`),
  });
  const eligibleLinks = keptCapturedLinks.length + totalSkippedLinks;
  // Comment #18: numerator is unique captured links actually emitted by linkLayout (after page/total
  // caps and destination closure), not pre-layout kept links and not per-page duplicate entries.
  const linkCoverage = eligibleLinks > 0 ? Math.min(1, linkLayout.placedCount / eligibleLinks) : null;
  // OP-1.3: emptyPages was computed before finalizeLosses and already emitted BLANK_PAGE losses.
  // Gate PASS on it as a double insurance even though finalLosses would already be non-empty.
  const attStatus = finalLosses.length === 0 && textBboxCrossings === 0 && emptyPages === 0 ? "PASS" : "PARTIAL";

  return {
    contract: {
      contract: "pdf-blitzkrieg/page-content",
      version: 4,
      meta: {
        title: document.title.trim().slice(0, 300) || "Untitled",
        sourceUrl: safeSourceUrl(sourceUrl),
        createdAt: new Date().toISOString(),
        layout: "structured",
        captureMode: "semantic",
        coverageClass: "U_sem",
        envelope,
        ...(options.riskRecord ? { risk: options.riskRecord } : {}),
      },
      pages: pageBlocks,
      resources,
      losses: finalLosses,
      attestation: {
        status: attStatus,
        scope: "contract-geometry",
        referenceRasterizer: "",
        dpi: 0,
        mad: null,
        deltaGt8Ratio: null,
        linkCoverage,
        textBboxCrossings,
        blankPages: emptyPages,
        blankFallbacksAccepted: 0,
        notes: [
          "Contract-geometry attestation only (placed text bbox + link ledger + budget closure). Pixel MAD/delta>8 and Android Skia PDF bytes require external/device render-back.",
          `linesCut (protected-span warnings) = ${plan.linesCut}; rejectedBlankFallbacks = ${rejectedBlankFallbacks}; acceptedBlankFallbacks = 0`,
        ],
      },
    },
    images,
    warnings,
  };
}
