// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99

/** Shared Contract v4 types and pure helpers (no DOM side effects). */

export type CaptureMode = "semantic" | "visual-complete" | "article" | "visual-clone";
export type CoverageClass = "U_sem" | "U_ref" | "U_ref_sem" | "U_cur";
export type SelectedMode = "semantic" | "visual-complete" | "article";

export interface SnapshotEnvelope {
  strategy: "document" | "viewport-sequence";
  interactionState: "visible" | "expand-all";
  colorSpace: "srgb";
  scrollLazyLoad: boolean;
  lazyReturnToTop: boolean;
  animationFreeze: boolean;
  stickyMode: "in-flow" | "viewport";
  fixedMode: "once-ledger" | "per-viewport";
  hCap: number;
  pCap: number;
  finalHeightPx: number;
  coverageRatio: number;
  stopReason: "complete" | "h-cap" | "p-cap" | "viewport-end" | "budget" | "user";
  frozen: boolean;
  snapshotId: string;
}

export interface ModeRiskRecord {
  riskFeatures: string[];
  promptShown: boolean;
  selectedMode: SelectedMode;
  choiceSource: "user" | "explicit-menu" | "default-no-risk" | "benchmark-explicit" | "saved-preference";
  limitationsPresented: boolean;
  semanticLimitCodes: string[];
}

export interface LossItem {
  code: string;
  count: number;
  bbox?: { x: number; y: number; width: number; height: number } | null;
  mechanism: string;
  reason: string;
  severity?: "info" | "warn" | "degraded" | "opaque" | "refused";
  sliceIndex?: number | null;
  category?: "F1" | "F2" | "F3" | "F4" | "F5" | "F6" | "F7" | "F8" | null;
}

export interface ContractAttestation {
  status: "PASS" | "PARTIAL" | "NOT_RUN" | "REFUSED";
  scope: "contract-geometry" | "reference-raster";
  referenceRasterizer?: string;
  dpi?: number;
  mad?: number | null;
  deltaGt8Ratio?: number | null;
  textNodeRecall?: number | null;
  linkCoverage?: number | null;
  textBboxCrossings?: number | null;
  blankPages?: number | null;
  blankFallbacksAccepted?: number;
  notes?: string[];
}

export interface LayoutHeading { level: number; text: string; y: number }

export interface LayoutFormField {
  name: string;
  fieldType: "text" | "checkbox" | "radio" | "dropdown";
  value: string;
  options?: string[];
  rect: { x: number; y: number; width: number; height: number };
  label?: string;
  fontSize?: number;
  color?: string;
  align?: "left" | "center" | "right";
}

const MAX_URI_CHARS = 8192;
const URI_PATH_SAFE = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~!$&'()*+,;=:@/";
const URI_QUERY_SAFE = `${URI_PATH_SAFE}?`;
const URI_FRAGMENT_SAFE = URI_QUERY_SAFE;

function encodeUriComponentSafe(value: string, allowed: string): string | null {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === "%") {
      if (/^[0-9A-Fa-f]{2}$/.test(value.slice(i + 1, i + 3))) { out += value.slice(i, i + 3); i += 2; }
      else out += "%25";
      continue;
    }
    const code = value.charCodeAt(i);
    if (code < 128 && allowed.includes(ch)) { out += ch; continue; }
    const cp = value.codePointAt(i)!;
    if (cp > 0xffff) i++;
    if (cp >= 0xd800 && cp <= 0xdfff) return null; // lone surrogate
    try { out += encodeURIComponent(String.fromCodePoint(cp)); } catch { return null; }
  }
  return out;
}

/**
 * Normalize an http(s) URL per component into a string java.net.URI accepts. WHATWG URL.href
 * keeps characters Java's URI rejects: raw `[`/`]` in the path, a second `#` in the fragment,
 * malformed `%` escapes, and pipe/caret/backtick/braces/backslash in path/query/fragment. The authority (including
 * IPv6 host brackets) is kept untouched; each other component is encoded with its own safe set.
 */
export function normalizeHttpUrl(url: URL): string | null {
  if (!["http:", "https:"].includes(url.protocol) || !url.host || url.username || url.password) return null;
  const path = encodeUriComponentSafe(url.pathname || "/", URI_PATH_SAFE);
  if (path === null) return null;
  const query = url.search ? encodeUriComponentSafe(url.search.slice(1), URI_QUERY_SAFE) : "";
  if (query === null) return null;
  const fragment = url.hash ? encodeUriComponentSafe(url.hash.slice(1), URI_FRAGMENT_SAFE) : "";
  if (fragment === null) return null;
  const href = `${url.protocol}//${url.host}${path}${url.search ? `?${query}` : ""}${url.hash ? `#${fragment}` : ""}`;
  if (!href || href.length > MAX_URI_CHARS || /[\u0000-\u0020\u007f]/.test(href)) return null;
  return href;
}

/**
 * Normalize a link ACTION uri (not meta.sourceUrl): http(s) keep the full component encoding,
 * mailto:/tel: are accepted as opaque URIs with strict, injection-resistant forms, every other
 * scheme (javascript:, data:, file:, intent:, content:…) is rejected.
 */
export function normalizeLinkActionUri(url: URL): string | null {
  if (url.protocol === "http:" || url.protocol === "https:") return normalizeHttpUrl(url);
  if (url.username || url.password || url.hash) return null;
  if (url.protocol === "mailto:") {
    const cleanPath = encodeUriComponentSafe(url.pathname, URI_PATH_SAFE);
    if (!cleanPath || !cleanPath.includes("@") || cleanPath.includes("/")) return null;
    const query = url.search ? encodeUriComponentSafe(url.search.slice(1), URI_QUERY_SAFE) : "";
    if (query === null) return null;
    const out = `mailto:${cleanPath}${url.search ? `?${query}` : ""}`;
    // Refuse encoded CR/LF/NUL and raw controls/spaces: blocks SMTP header injection such as
    // mailto:x@y.com?subject=a%0d%0aBcc:attacker@evil.com.
    if (/[\u0000-\u0020\u007f]/i.test(out) || /%0d|%0a|%00/i.test(out)) return null;
    return out.length <= MAX_URI_CHARS ? out : null;
  }
  if (url.protocol === "tel:") {
    const rawNumber = url.pathname;
    if (!/^[+0-9()*#.\-]{3,40}$/.test(rawNumber)) return null;
    const out = `tel:${rawNumber}`;
    return out.length <= MAX_URI_CHARS ? out : null;
  }
  return null;
}

export function safeSourceUrl(value: string): string {
  try {
    const u = new URL(value || "");
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    if (!u.hostname || u.username || u.password) return "";
    return normalizeHttpUrl(u) || "";
  } catch {
    return "";
  }
}

export const CONTRACT_VERSION = 4 as const;
export const DEFAULT_H_CAP = 20_000;
export const DEFAULT_P_CAP = 200;
/** v4 PDF single-page hard limit 14400pt with margin (matches v4 prototype 13999.5pt). */
export const MAX_PAGE_PT = 13_999.5;

export function cleanSingleLine(value: string, maxLen = 500, fallback = "unspecified"): string {
  const cleaned = String(value || "")
    .replace(/[\u0000-\u001F\u007F\r\n]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
  // OP-1.1: slice() counts UTF-16 code units; a cut right after a high surrogate leaves a lone
  // \uD800-\uDBFF lead, which downstream PDF/JSON consumers reject as an unpaired surrogate.
  // Back off one code unit before trimming so the returned string is always valid UTF-16.
  let sliced = (cleaned || fallback).slice(0, maxLen);
  if (/[\uD800-\uDBFF]$/.test(sliced)) sliced = sliced.slice(0, -1);
  const result = sliced.trim();
  return result || fallback;
}

/**
 * The bundled visual-text font keeps a strictly injective cmap (one code point per glyph) so
 * Skia's PDF reverse-cmap ToUnicode stays exact. Upstream Noto Sans CJK aliases non-breaking
 * hyphens (U+2011), figure dashes and NBSP to the plain hyphen/space glyphs, so deduplication
 * drops those aliases: drawing them would emit .notdef boxes (Apple's page uses 140 U+2011).
 * Fold those aliases to glyphs the font actually contains before the contract is emitted.
 */
export function normalizeFontGlyphs(value: string): string {
  return String(value || "")
    .replace(/[\u2010-\u2012]/g, "-")
    .replace(/[\u00A0\u2007\u2009\u202F]/g, " ")
    .replace(/\u00AD/g, "")
    .replace(/\u25CA/g, "*");
}

export function buildDefaultEnvelope(partial: Partial<SnapshotEnvelope> = {}): SnapshotEnvelope {
  const strategy = partial.strategy === "viewport-sequence" ? "viewport-sequence" : "document";
  return {
    strategy,
    interactionState: partial.interactionState === "expand-all" ? "expand-all" : "visible",
    colorSpace: "srgb",
    scrollLazyLoad: partial.scrollLazyLoad !== undefined ? partial.scrollLazyLoad : true,
    lazyReturnToTop: partial.lazyReturnToTop !== undefined ? partial.lazyReturnToTop : true,
    animationFreeze: partial.animationFreeze !== undefined ? partial.animationFreeze : true,
    stickyMode: partial.stickyMode || (strategy === "document" ? "in-flow" : "viewport"),
    fixedMode: partial.fixedMode || (strategy === "document" ? "once-ledger" : "per-viewport"),
    hCap: Number.isFinite(partial.hCap) && (partial.hCap as number) >= 64 ? (partial.hCap as number) : DEFAULT_H_CAP,
    pCap: Number.isFinite(partial.pCap) ? Math.max(1, Math.min(DEFAULT_P_CAP, Math.floor(partial.pCap as number))) : DEFAULT_P_CAP,
    finalHeightPx: Number.isFinite(partial.finalHeightPx) && (partial.finalHeightPx as number) >= 0 ? partial.finalHeightPx as number : 0,
    coverageRatio: Number.isFinite(partial.coverageRatio) ? Math.max(0, Math.min(1, partial.coverageRatio as number)) : 1,
    stopReason: partial.stopReason || "complete",
    frozen: partial.frozen !== undefined ? partial.frozen : true,
    snapshotId: partial.snapshotId && /^[A-Za-z0-9_-]{1,128}$/.test(partial.snapshotId) ? partial.snapshotId : "default",
  };
}

/** Deterministic non-cryptographic 128-bit fingerprint (four FNV-1a 32-bit streams, hex alphabet). */
export function fingerprintText(input: string): string {
  const seeds = [0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35];
  let hex = "";
  for (let s = 0; s < seeds.length; s++) {
    let hash = seeds[s] >>> 0;
    for (let i = 0; i < input.length; i++) {
      hash ^= input.charCodeAt(i) & 0xffff;
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    hex += ("00000000" + hash.toString(16)).slice(-8);
  }
  return hex;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter(k => obj[k] !== undefined).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return "{" + keys.map(k => JSON.stringify(k) + ":" + canonicalJson(obj[k])).join(",") + "}";
}

/** Deterministic hash of captured content (pages/resources/losses) independent of field insertion order. */
export function computeContentFingerprint(contract: {
  pages?: unknown;
  resources?: unknown;
  losses?: unknown;
}): string {
  return fingerprintText(canonicalJson({
    pages: contract.pages || [],
    resources: contract.resources || {},
    losses: contract.losses || [],
  }));
}

const LOSS_CODE_RE = /^[A-Z][A-Z0-9_]{2,63}$/;
const MECHANISM_RE = /^M([0-9]|1[0-3])$/;

export function makeLoss(entry: LossItem): LossItem | null {
  if (!LOSS_CODE_RE.test(entry.code) || !MECHANISM_RE.test(entry.mechanism)) return null;
  const count = Math.floor(Number(entry.count));
  if (!Number.isFinite(count) || count < 1) return null;
  const out: LossItem = {
    code: entry.code,
    count: Math.min(10_000_000, count),
    mechanism: entry.mechanism,
    reason: cleanSingleLine(entry.reason, 500),
    severity: entry.severity || "warn",
  };
  if (entry.bbox) {
    const b = entry.bbox;
    if ([b.x, b.y, b.width, b.height].every(Number.isFinite) && b.width > 0 && b.height > 0) {
      out.bbox = { x: Math.round(b.x * 1000) / 1000, y: Math.round(b.y * 1000) / 1000, width: Math.max(0.5, Math.round(b.width * 1000) / 1000), height: Math.max(0.5, Math.round(b.height * 1000) / 1000) };
    }
  } else {
    out.bbox = null;
  }
  if (entry.category) out.category = entry.category;
  if (entry.sliceIndex !== undefined && entry.sliceIndex !== null && entry.sliceIndex >= 0) out.sliceIndex = Math.floor(entry.sliceIndex);
  return out;
}

/** Enforce Limits.MAX_LOSS_ENTRIES while conserving total count via a budget summary entry. */
export function finalizeLosses(entries: Array<LossItem | null | undefined>, maxEntries = 10_000): LossItem[] {
  const valid: LossItem[] = [];
  for (const item of entries) {
    if (!item) continue;
    const clean = makeLoss(item);
    if (clean) valid.push(clean);
  }
  if (valid.length <= maxEntries) return valid;
  const kept = valid.slice(0, maxEntries - 1);
  const rest = valid.slice(maxEntries - 1);
  const overflowCount = rest.reduce((sum, item) => sum + item.count, 0);
  kept.push({
    code: "PAGE_BUDGET_REACHED",
    count: Math.max(1, overflowCount),
    bbox: null,
    mechanism: "M5",
    reason: cleanSingleLine(`Loss ledger capped at ${maxEntries} entries; ${rest.length} distinct entries aggregated (${overflowCount} items)`),
    severity: "warn",
  });
  return kept;
}

export function applyCssTextTransform(text: string, transform: string): string {
  if (transform === "uppercase") return text.toUpperCase();
  if (transform === "lowercase") return text.toLowerCase();
  if (transform === "capitalize") {
    return text.replace(/(^|\s)(\S)/g, (_m, space: string, ch: string) => space + ch.toUpperCase());
  }
  return text;
}
