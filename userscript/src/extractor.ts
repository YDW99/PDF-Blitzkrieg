import { rawRequest } from "./bridge";

export interface PendingImage { ref: string; url: string; widthHint: number }
export interface PrintMeta {
  paper: "a4" | "letter";
  orientation: "portrait" | "landscape";
  margins: { top: number; right: number; bottom: number; left: number };
  pageRange: string;
}

export interface ExtractionResult {
  contract: {
    contract: "pdf-blitzkrieg/page-content";
    version: 1 | 2 | 3;
    meta: { title: string; sourceUrl: string; createdAt: string; layout?: "structured" | "visual" | "article"; print?: PrintMeta };
    pages: { blocks: Record<string, unknown>[] }[];
    resources: Record<string, { mime: string; data: string }>;
  };
  images: PendingImage[];
  warnings: string[];
}

const ignored = "script,style,noscript,nav,form,aside,svg,canvas,iframe,footer,[role='navigation'],[role='contentinfo']";
const negativeMarker = /comment|sidebar|footer|nav|menu|related|recommend|cookie|consent|paywall|subscribe/i;
const blockSelector = "h1,h2,h3,h4,h5,h6,p,li,blockquote,pre,table,img,div,section";
const nestedTextBlocks = "p,li,blockquote,pre,h1,h2,h3,h4,h5,h6";

function hidden(element: Element): boolean {
  if (element.closest("[hidden],[aria-hidden='true'],[inert]")) return true;
  try {
    const style = element.ownerDocument.defaultView?.getComputedStyle(element);
    return style?.display === "none" || style?.visibility === "hidden" || style?.visibility === "collapse";
  } catch { return false; }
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
  const candidates = Array.from(document.querySelectorAll("article,main,section,div,body"));
  let best: Element = document.body;
  let bestScore = -Infinity;
  for (const element of candidates) {
    if (excluded(element, document.body)) continue;
    const text = (element.textContent || "").trim();
    if (text.length < 80 && element.tagName !== "BODY") continue;
    const paragraphs = Array.from(element.querySelectorAll("p")).filter((p) => !p.closest(ignored) && !hidden(p));
    const paragraphLength = paragraphs.reduce((sum, p) => sum + (p.textContent || "").trim().length, 0);
    const marker = `${element.id} ${String(element.className)}`;
    let score = paragraphLength + Math.min(text.length, 20_000) * 0.15;
    score += element.tagName === "ARTICLE" ? 500 : element.tagName === "MAIN" ? 250 : 0;
    score += Math.min(element.querySelectorAll("h1,h2,h3").length, 12) * 12;
    if (negativeMarker.test(marker)) score -= 1_000;
    if (/article|content|entry|post|story|main/i.test(marker)) score += 180;
    // Prefer the specific article over an ancestor containing unrelated navigation and lists.
    if (element.querySelectorAll("article,main").length > 0) score -= 120;
    if (score > bestScore) { best = element; bestScore = score; }
  }
  return best;
}

function runsFor(element: Element, directOnly = false): Record<string, unknown>[] {
  const document = element.ownerDocument;
  const walker = document.createTreeWalker(element, 4 /* NodeFilter.SHOW_TEXT */);
  const runs: Record<string, unknown>[] = [];
  let current = walker.nextNode();
  while (current) {
    const text = current.textContent || "";
    const parent = current.parentElement;
    const nearestTextBlock = parent?.closest(nestedTextBlocks);
    const nestedGeneric = parent?.closest("div,section");
    const ownedByDirectContainer = nearestTextBlock === element || (nearestTextBlock === null && nestedGeneric === element);
    if (text && parent && !parent.closest(ignored) && !hidden(parent) && (!directOnly || ownedByDirectContainer)) {
      runs.push({ text, bold: Boolean(parent.closest("strong,b")), size: 16, color: "#111111" });
    }
    current = walker.nextNode();
  }
  return runs;
}

function paragraph(element: Element, directOnly = false): Record<string, unknown> | null {
  const runs = runsFor(element, directOnly);
  return runs.reduce((sum, run) => sum + String(run.text).trim().length, 0) > 0
    ? { type: "paragraph", runs }
    : null;
}

function bestSrcset(value: string | null): string {
  if (!value) return "";
  let best = "";
  let bestDensity = -1;
  for (const item of value.split(",")) {
    const parts = item.trim().split(/\s+/);
    if (!parts[0]) continue;
    const density = Number.parseFloat(parts[1] || "1x") || 1;
    if (density > bestDensity) { best = parts[0]; bestDensity = density; }
  }
  return best;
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

function mimeOf(bytes: Uint8Array, declared: string): string {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 12 && String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" && String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP") return "image/webp";
  if (bytes.length >= 12 && String.fromCharCode(...bytes.subarray(4, 8)) === "ftyp") {
    const brand = String.fromCharCode(...bytes.subarray(8, 12));
    if (brand === "avif" || brand === "avis") return "image/avif";
  }
  return declared.split(";", 1)[0].toLowerCase();
}

export interface ImageResourceOptions { allowBrowserFormats?: boolean }

function validateImage(bytes: Uint8Array, declared: string, allowBrowserFormats = false): { mime: string; data: string } {
  if (bytes.length === 0) throw new Error("EMPTY_IMAGE");
  if (bytes.length > 5 * 1024 * 1024) throw new Error("IMAGE_TOO_LARGE");
  const mime = mimeOf(bytes, declared);
  const supported = ["image/png", "image/jpeg", "image/webp"];
  if (allowBrowserFormats) supported.push("image/avif");
  if (!supported.includes(mime)) throw new Error("UNSUPPORTED_IMAGE");
  return { mime, data: base64(bytes) };
}

export async function imageResource(image: PendingImage, options: ImageResourceOptions = {}): Promise<{ mime: string; data: string }> {
  if (image.url.startsWith("data:")) {
    const match = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(image.url);
    if (!match) throw new Error("INVALID_IMAGE");
    let bytes: Uint8Array;
    if (match[2]) {
      const binary = atob(match[3]);
      bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    } else bytes = new TextEncoder().encode(decodeURIComponent(match[3]));
    return validateImage(bytes, match[1] || "", options.allowBrowserFormats === true);
  }
  if (!/^https?:\/\//i.test(image.url)) throw new Error("UNSUPPORTED_IMAGE_URL");
  let lastError: unknown = new Error("NETWORK");
  // One bounded retry covers transient mobile-network and CDN failures without allowing a
  // permanent failure to stall the whole capture. Contract-invalid images are never retried.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await rawRequest({
        method: "GET", url: image.url, responseType: "arraybuffer", timeout: 10_000 + attempt * 2_000,
        headers: { Accept: options.allowBrowserFormats
          ? "image/avif,image/webp,image/png,image/jpeg,*/*;q=0.8"
          : "image/webp,image/png,image/jpeg,*/*;q=0.8" },
      });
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
      return validateImage(bytes, declared, options.allowBrowserFormats === true);
    } catch (error) {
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

export function extractDocument(document: Document, sourceUrl = document.location?.href || ""): ExtractionResult {
  const root = selectArticle(document);
  const blocks: Record<string, unknown>[] = [];
  const images: PendingImage[] = [];
  const warnings: string[] = [];
  const refsByUrl = new Map<string, string>();
  const nodes = [root, ...Array.from(root.querySelectorAll(blockSelector))];
  for (const element of nodes) {
    if (excluded(element, root)) continue;
    if (element !== root && element.closest("table") && element.tagName !== "TABLE") continue;
    const ancestor = element.parentElement?.closest(nestedTextBlocks);
    if (ancestor && root.contains(ancestor) && ["P", "LI", "BLOCKQUOTE", "PRE"].includes(element.tagName)) continue;
    if (/^H[1-6]$/.test(element.tagName)) {
      const text = (element.textContent || "").trim();
      if (text) blocks.push({ type: "heading", level: Number(element.tagName[1]), text });
    } else if (["P", "LI", "BLOCKQUOTE", "PRE"].includes(element.tagName)) {
      const block = paragraph(element);
      if (block) blocks.push(block);
    } else if (element.tagName === "DIV" || element.tagName === "SECTION") {
      const block = paragraph(element, true);
      if (block) blocks.push(block);
    } else if (element.tagName === "TABLE") {
      const rows = Array.from(element.querySelectorAll("tr")).filter((row) => row.closest("table") === element).map((row) =>
        Array.from(row.querySelectorAll("th,td")).filter((cell) => cell.closest("tr") === row).map((cell) => (cell.textContent || "").trim()),
      ).filter((row) => row.length > 0);
      const width = rows[0]?.length || 0;
      const rectangular = rows.filter((row) => row.length === width);
      if (width > 0 && width <= 24 && rectangular.length > 0) {
        blocks.push({ type: "table", rows: rectangular, headerRow: element.querySelector("th") !== null });
      }
    } else if (element.tagName === "IMG") {
      const image = element as HTMLImageElement;
      const source = imageSource(image);
      if (!source) { warnings.push("已跳过无有效地址的占位图片"); continue; }
      let url = source;
      try { url = new URL(source, sourceUrl || document.baseURI).href; } catch { warnings.push("已跳过地址无效的图片"); continue; }
      const widthHint = Math.min(Math.max(image.naturalWidth || image.width || 800, 16), 8192);
      let ref = refsByUrl.get(url);
      if (!ref) {
        ref = `img://${images.length}`;
        refsByUrl.set(url, ref);
        images.push({ ref, url, widthHint });
      }
      blocks.push({ type: "image", ref, widthHint });
    }
  }
  const title = root.querySelector("h1")?.textContent?.trim() || document.title.trim() || "Untitled";
  return {
    contract: {
      contract: "pdf-blitzkrieg/page-content",
      version: 1,
      meta: { title: title.slice(0, 300), sourceUrl, createdAt: new Date().toISOString(), layout: "article" },
      pages: [{ blocks }],
      resources: {},
    },
    images,
    warnings,
  };
}
