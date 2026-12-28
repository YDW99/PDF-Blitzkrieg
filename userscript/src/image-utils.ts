// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
/** Shared srcset and placeholder-image helpers for readiness and extraction. */

export function bestSrcset(value: string | null): string {
  if (!value) return "";
  interface Candidate { url: string; kind: "x" | "w"; score: number }
  const candidates: Candidate[] = [];
  const length = value.length;
  let index = 0;
  const isSpace = (ch: string) => /\s/.test(ch);
  while (index < length) {
    while (index < length && (isSpace(value[index]) || value[index] === ",")) index++;
    if (index >= length) break;
    const start = index;
    while (index < length && !isSpace(value[index])) index++;
    let url = value.slice(start, index);
    if (!url) continue;
    // HTML srcset: a URL token ending in commas carries no descriptors and its trailing
    // commas are stripped; internal commas (data:, signed query strings) stay in the URL.
    if (url.endsWith(",")) {
      url = url.replace(/,+$/, "");
      if (url) candidates.push({ url, kind: "x", score: 1 });
      continue;
    }
    const descStart = index;
    let parens = 0;
    while (index < length) {
      const ch = value[index];
      if (ch === "(") parens++;
      else if (ch === ")" && parens > 0) parens--;
      else if (ch === "," && parens === 0) break;
      index++;
    }
    const descriptor = value.slice(descStart, index).trim();
    let kind: "x" | "w" = "x";
    let score = 1;
    if (descriptor) {
      const match = /^(\d+(?:\.\d+)?)([wx])$/.exec(descriptor);
      if (!match) continue; // Invalid descriptor: skip candidate per spec.
      score = Number(match[1]);
      if (!(score > 0) || (match[2] === "w" && !Number.isInteger(score))) continue;
      kind = match[2] as "x" | "w";
    }
    candidates.push({ url, kind, score });
  }
  // Never mix x and w units: choose the declared unit group (density first when present).
  const pool = candidates.some(candidate => candidate.kind === "x")
    ? candidates.filter(candidate => candidate.kind === "x")
    : candidates;
  let best = "";
  let bestScore = -1;
  for (const candidate of pool) {
    if (candidate.score > bestScore) { best = candidate.url; bestScore = candidate.score; }
  }
  return best;
}

function decodeBase64Prefix(source: string, maxChars = 64): Uint8Array | null {
  const match = /^data:image\/[a-z0-9.+-]+;base64,([\s\S]+)$/i.exec(source);
  if (!match) return null;
  try {
    const clean = match[1].replace(/\s+/g, "");
    const binary = atob(clean.slice(0, Math.min(clean.length - (clean.length % 4), maxChars)));
    return Uint8Array.from(binary, ch => ch.charCodeAt(0));
  } catch { return null; }
}

export function isPlaceholderSource(source: string): boolean {
  if (!source || source === "about:blank" || /^data:image\/gif;base64,R0lGODlhAQAB/i.test(source)) return true;
  if (!/^data:image\/(?:png|webp);base64,/i.test(source)) return false;
  const bytes = decodeBase64Prefix(source, 64);
  if (bytes && bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return view.getUint32(16) === 1 && view.getUint32(20) === 1;
  }
  // WebP VP8X canvas dimensions (24-bit little-endian stored minus one) at bytes 24..29.
  if (bytes && bytes.length >= 30 && String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]) === "VP8X") {
    const w = (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16)) + 1;
    const h = (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16)) + 1;
    if (w === 1 && h === 1) return true;
  }
  return false;
}
