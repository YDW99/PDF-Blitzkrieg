import { imageResource, imageSource } from "./extractor";
import type { ExtractionResult } from "./extractor";

const PDF_CONTENT_RATIO = 746 / 499;
const MAX_VISUAL_PAGES = 200;
const MAX_INLINE_RESOURCES = 1500;
const MAX_INLINE_RESOURCE_CHARS = 44 * 1024 * 1024;
const MAX_TOTAL_IMAGE_CHARS = 44 * 1024 * 1024;
const MAX_VISUAL_TEXT_NODES = 30_000;
const MAX_VISUAL_TEXT_RUNS = 30_000;
const MAX_VISUAL_TEXT_RUNS_PER_SLICE = 2_000;
const MAX_VISUAL_TEXT_CHARS = 600_000;
const MAX_VISUAL_TEXT_RUN_CHARS = 2_000;
const MAX_VISUAL_TEXT_NODE_CHARS = 200_000;
// Leave room inside the bridge's 50 MiB request limit after the 44 MiB JPEG budget.
const MAX_VISUAL_TEXT_JSON_BYTES = 2 * 1024 * 1024;
const XHTML_NS = "http://www.w3.org/1999/xhtml";
const SVG_NS = "http://www.w3.org/2000/svg";
// Valid, independently decoded 1×1 transparent PNG. The previous placeholder had a broken
// IDAT stream and itself produced a broken-image icon with alt text in Chromium.
export const TRANSPARENT_PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNgYGBgAAAABQABeqhXUAAAAABJRU5ErkJggg==";
const OWN_UI = "#pdf-blitzkrieg-generate,#pdf-blitzkrieg-style";

export interface VisualSlice { top: number; height: number }
export interface VisualPlan { slices: VisualSlice[]; truncated: boolean }
export type VisualProgressPhase = "resources" | "pages";
export interface CaptureOptions {
  shouldCancel?: () => boolean;
  onProgress?: (completed: number, total: number, phase: VisualProgressPhase) => void;
  maxPages?: number;
  /** Internal standalone-element capture controls; never used for the legacy whole-page mode. */
  transparentBackground?: boolean;
  decorationOnly?: boolean;
  contentRatio?: number;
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

export interface TextLine { text: string; rect: DOMRect }
interface VisualTextCollection { runs: VisualTextRun[]; truncated: boolean; hasVisibleText: boolean }
export interface VisualTextLayout { slices: VisualTextRun[][]; truncated: boolean }

function normalizedText(value: string): string { return value.replace(/\s+/g, " ").trim(); }
function rounded(value: number): number { return Math.round(value * 1000) / 1000; }

export function visibleTextParent(element: Element, view: Window): boolean {
  let current: Element | null = element;
  while (current) {
    if (current.matches(OWN_UI) || current.closest(OWN_UI) ||
      current.closest("[hidden],[aria-hidden='true'],[inert],script,style,noscript,iframe,object,embed")) return false;
    const style = view.getComputedStyle(current);
    if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" ||
      style.contentVisibility === "hidden" || Number.parseFloat(style.opacity || "1") === 0) return false;
    if (current === element.ownerDocument.body) break;
    current = current.parentElement;
  }
  return true;
}

/** Split a text node at the browser's actual line boxes without measuring every character. */
export function textNodeLines(document: Document, node: Text, options: CaptureOptions): { lines: TextLine[]; complete: boolean } {
  const value = node.textContent || "";
  const range = document.createRange();
  const rectangles = (): DOMRect[] => Array.from(range.getClientRects()).filter(rect => rect.width > 0 && rect.height > 0);
  const lines: TextLine[] = [];
  if (!value.trim()) return { lines, complete: true };
  range.selectNodeContents(node);
  const initial = rectangles();
  if (!initial.length) return { lines, complete: true };
  if (initial.length === 1) {
    const text = normalizedText(value);
    if (text) lines.push({ text, rect: initial[0] });
    return { lines, complete: true };
  }

  let start = 0;
  let complete = true;
  let iterations = 0;
  while (start < value.length) {
    checkpoint(options);
    while (start < value.length && /\s/.test(value[start])) start++;
    if (start >= value.length) break;
    if (++iterations > initial.length + 8) { complete = false; break; }
    range.setStart(node, start);
    range.setEnd(node, value.length);
    const remaining = rectangles();
    if (!remaining.length) {
      if (normalizedText(value.slice(start))) complete = false;
      break;
    }
    if (remaining.length === 1) {
      const text = normalizedText(value.slice(start));
      if (text) lines.push({ text, rect: remaining[0] });
      break;
    }

    // Find the first exclusive end offset whose range reaches the next line.
    let low = start + 1;
    let high = value.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      range.setEnd(node, middle);
      if (rectangles().length > 1) high = middle;
      else low = middle + 1;
    }
    const split = low;
    const lineEnd = Math.max(start + 1, split - 1);
    range.setEnd(node, lineEnd);
    const lineRect = rectangles()[0];
    const text = normalizedText(value.slice(start, lineEnd));
    if (text && lineRect) lines.push({ text, rect: lineRect });
    const next = split - 1;
    start = next > start ? next : start + 1;
  }
  return { lines, complete };
}

function collectVisualText(document: Document, options: CaptureOptions): VisualTextCollection {
  const view = document.defaultView;
  if (!view || !document.body) return { runs: [], truncated: false, hasVisibleText: false };
  const runs: VisualTextRun[] = [];
  const walker = document.createTreeWalker(document.body, 4 /* NodeFilter.SHOW_TEXT */);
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
    const weight = Number.parseInt(style.fontWeight, 10);
    const bold = /bold/i.test(style.fontWeight) || (Number.isFinite(weight) && weight >= 600);
    const laidOut = textNodeLines(document, current, options);
    if (!laidOut.complete) truncated = true;
    for (const line of laidOut.lines) {
      if (runs.length >= MAX_VISUAL_TEXT_RUNS || characters >= MAX_VISUAL_TEXT_CHARS) { truncated = true; break; }
      let text = line.text.slice(0, MAX_VISUAL_TEXT_RUN_CHARS);
      if (text.length !== line.text.length) truncated = true;
      if (characters + text.length > MAX_VISUAL_TEXT_CHARS) { truncated = true; break; }
      if (!Number.isFinite(fontSize) || fontSize < 1 || fontSize > 512) { truncated = true; continue; }
      runs.push({
        text,
        x: line.rect.left + view.scrollX,
        y: line.rect.top + view.scrollY,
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
    if (output[index].length >= MAX_VISUAL_TEXT_RUNS_PER_SLICE || totalRuns >= MAX_VISUAL_TEXT_RUNS ||
      totalCharacters >= MAX_VISUAL_TEXT_CHARS) { truncated = true; break; }
    const text = run.text.slice(0, MAX_VISUAL_TEXT_RUN_CHARS);
    if (text.length !== run.text.length || totalCharacters + text.length > MAX_VISUAL_TEXT_CHARS) {
      truncated = true;
      if (totalCharacters + text.length > MAX_VISUAL_TEXT_CHARS) break;
    }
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

/** Plan continuous A4-content-shaped slices, preferring real element boundaries. */
export function planVisualSlices(width: number, height: number, boundaries: number[], maxPages = MAX_VISUAL_PAGES, ratio = PDF_CONTENT_RATIO): VisualPlan {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 16 || height < 1) throw new Error("EMPTY_PAGE");
  if (!Number.isFinite(ratio) || ratio <= 0) throw new Error("EMPTY_PAGE");
  const numericLimit = Number.isFinite(maxPages) ? Math.floor(maxPages) : MAX_VISUAL_PAGES;
  const limit = Math.max(1, Math.min(MAX_VISUAL_PAGES, numericLimit));
  const idealHeight = width * ratio;
  const sorted = Array.from(new Set(boundaries.filter((value) => Number.isFinite(value) && value > 0 && value < height)
    .map((value) => Math.round(value)))).sort((a, b) => a - b);
  const slices: VisualSlice[] = [];
  let top = 0;
  let cursor = 0;
  while (top < height - 1 && slices.length < limit) {
    const remaining = height - top;
    let end = height;
    if (remaining > idealHeight * 1.08) {
      const ideal = top + idealHeight;
      const minimum = top + idealHeight * 0.55;
      while (cursor < sorted.length && sorted[cursor] <= top + 1) cursor++;
      let best: number | null = null;
      let bestDistance = Number.POSITIVE_INFINITY;
      for (let index = cursor; index < sorted.length && sorted[index] <= ideal; index++) {
        const candidate = sorted[index];
        if (candidate < minimum || height - candidate < 8) continue;
        const distance = ideal - candidate;
        if (distance < bestDistance) { best = candidate; bestDistance = distance; }
      }
      end = best ?? ideal;
      if (height - end < 8) end = height;
    }
    if (end > top) slices.push({ top, height: end - top });
    top = end;
  }
  return { slices, truncated: top < height - 1 };
}

function checkpoint(options: CaptureOptions): void {
  if (options.shouldCancel?.()) throw new Error("CANCELLED");
}

export function boundariesOf(document: Document, width: number, ratio = PDF_CONTENT_RATIO): number[] {
  const view = document.defaultView;
  if (!view || !document.body) return [];
  const scrollY = view.scrollY || 0;
  const result: number[] = [];
  const maximumElementHeight = width * ratio * 1.1;
  for (const element of Array.from(document.body.querySelectorAll("*"))) {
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

function cssText(style: CSSStyleDeclaration): string {
  const declarations: string[] = [];
  for (let index = 0; index < style.length; index++) {
    const property = style.item(index);
    if (!property || /^(animation|transition|scroll-behavior|caret-color)/.test(property)) continue;
    const value = style.getPropertyValue(property);
    if (value) declarations.push(`${property}:${value}`);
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

interface CloneResult { clone: Element; resources: Map<string, string>; xml?: string }

/** Clone the browser's resolved layout; no JavaScript from the page is copied. */
function cloneVisual(document: Document, width: number, height: number, options: CaptureOptions, root: Element = document.body): CloneResult {
  const view = document.defaultView;
  if (!view || !root) throw new Error("EMPTY_PAGE");
  const resources = new Map<string, string>();
  const tokensByUrl = new Map<string, string>();
  let resourceCount = 0;
  const tokenFor = (url: string): string => {
    const existing = tokensByUrl.get(url);
    if (existing) return existing;
    if (resourceCount >= MAX_INLINE_RESOURCES) throw new Error("TOO_LARGE");
    // A non-network data token prevents detached clones from requesting relative placeholder URLs.
    const token = `data:application/x-pdf-blitzkrieg,${resourceCount++}`;
    resources.set(token, url);
    tokensByUrl.set(url, token);
    return token;
  };
  const absoluteUrl = (raw: string): string => raw.startsWith("data:") ? raw : new URL(raw, document.baseURI).href;
  const replaceUrls = (css: string): string => css.replace(/url\(\s*(["']?)(.*?)\1\s*\)/gi, (match, _quote, raw: string) => {
    if (!raw || raw.startsWith("#")) return match;
    try { return `url("${tokenFor(absoluteUrl(raw))}")`; }
    catch { return "none"; }
  });
  const applyStyle = (source: Element, target: Element, pseudo?: string): void => {
    const computed = view.getComputedStyle(source, pseudo || null);
    if (computed.display === "none") {
      target.setAttribute("style", "display:none");
      return;
    }
    let css = replaceUrls(cssText(computed));
    if (computed.position === "fixed" || computed.position === "sticky") {
      const rect = source.getBoundingClientRect();
      css += `;position:absolute;left:${rect.left + view.scrollX}px;top:${rect.top + view.scrollY}px;right:auto;bottom:auto`;
    }
    target.setAttribute("style", css);
  };
  const cloneNode = (source: Node): Node | null => {
    checkpoint(options);
    if (source.nodeType === view.Node.TEXT_NODE) return document.createTextNode(source.textContent || "");
    if (source.nodeType !== view.Node.ELEMENT_NODE) return null;
    const element = source as Element;
    const tag = element.tagName.toLowerCase();
    if (["script", "style", "noscript", "link", "meta", "base", "iframe", "object", "embed", "source"].includes(tag)) return null;
    if (element.matches(OWN_UI) || element.closest(OWN_UI) || element.hasAttribute("hidden") || element.getAttribute("aria-hidden") === "true") return null;

    let target: Element;
    if (tag === "canvas") {
      target = document.createElementNS(XHTML_NS, "img");
      try { target.setAttribute("src", (element as HTMLCanvasElement).toDataURL("image/png")); }
      catch { target.setAttribute("src", TRANSPARENT_PIXEL); }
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
    applyStyle(element, target);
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
    if (tag === "use") {
      for (const name of ["href", "xlink:href"]) {
        const raw = target.getAttribute(name) || "";
        if (raw && !raw.startsWith("#")) target.removeAttribute(name);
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

    const before = (() => {
      const style = view.getComputedStyle(element, "::before");
      const text = pseudoText(style.content);
      if (text === null || style.display === "none") return null;
      const span = document.createElementNS(XHTML_NS, "span");
      span.textContent = text;
      applyStyle(element, span, "::before");
      return span;
    })();
    if (before) target.append(before);
    for (const child of Array.from(element.childNodes)) {
      const cloned = cloneNode(child);
      if (cloned) target.append(cloned);
    }
    const afterStyle = view.getComputedStyle(element, "::after");
    const afterText = pseudoText(afterStyle.content);
    if (afterText !== null && afterStyle.display !== "none") {
      const after = document.createElementNS(XHTML_NS, "span");
      after.textContent = afterText;
      applyStyle(element, after, "::after");
      target.append(after);
    }
    return target;
  };

  const body = cloneNode(root) as HTMLElement | null;
  if (!body) throw new Error("EMPTY_PAGE");
  if (options.decorationOnly) while (body.firstChild) body.removeChild(body.firstChild);
  const wrapper = document.createElementNS(XHTML_NS, "div");
  const bodyBackground = view.getComputedStyle(document.body).backgroundColor;
  const htmlBackground = view.getComputedStyle(document.documentElement).backgroundColor;
  const background = bodyBackground && bodyBackground !== "transparent" && bodyBackground !== "rgba(0, 0, 0, 0)" ? bodyBackground : htmlBackground;
  wrapper.setAttribute("style", `box-sizing:border-box;width:${width}px;min-height:${height}px;margin:0;padding:0;background-color:${options.transparentBackground ? "transparent" : (background || "#fff")}`);
  wrapper.append(body);
  return { clone: wrapper, resources };
}

/** Normalize browser-only image formats before they enter either PDF contract. */
export async function normalizeImageResource(document: Document, resource: { mime: string; data: string }): Promise<{ mime: string; data: string }> {
  if (resource.mime !== "image/avif") return resource;
  // Bilibili may negotiate AVIF. Decode in the browser and normalize to JPEG instead of
  // rejecting an otherwise valid cover; the bridge still receives only PNG/JPEG/WebP.
  const image = await loadImage(document, `data:${resource.mime};base64,${resource.data}`);
  const sourceWidth = image.naturalWidth;
  const sourceHeight = image.naturalHeight;
  if (!(sourceWidth > 0 && sourceHeight > 0)) throw new Error("INVALID_IMAGE");
  const scale = Math.min(1, 4096 / sourceWidth, 4096 / sourceHeight,
    Math.sqrt(16_000_000 / (sourceWidth * sourceHeight)));
  if (!Number.isFinite(scale) || scale <= 0) throw new Error("IMAGE_TOO_LARGE");
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(sourceWidth * scale));
  canvas.height = Math.max(1, Math.floor(sourceHeight * scale));
  try {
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

async function browserImageData(document: Document, url: string): Promise<string> {
  const resource = await imageResource({ ref: "img://visual-source", url, widthHint: 800 }, { allowBrowserFormats: true });
  const normalized = await normalizeImageResource(document, resource);
  return `data:${normalized.mime};base64,${normalized.data}`;
}

async function inlineResources(clone: CloneResult, options: CaptureOptions, warnings: string[]): Promise<void> {
  const entries = Array.from(clone.resources.entries());
  const cache = new Map<string, Promise<string>>();
  let cursor = 0;
  let completed = 0;
  let failures = 0;
  let totalCharacters = 0;
  const fetchOne = (url: string): Promise<string> => {
    const cached = cache.get(url);
    if (cached) return cached;
    const promise = browserImageData(clone.clone.ownerDocument, url)
      .catch((error: unknown) => {
        if (error instanceof Error && error.message === "CANCELLED") throw error;
        failures++;
        return TRANSPARENT_PIXEL;
      });
    cache.set(url, promise);
    return promise;
  };
  const replacements = new Map<string, string>();
  const worker = async (): Promise<void> => {
    while (cursor < entries.length) {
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
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, entries.length) }, worker));
  if (failures) warnings.push(`${failures} 个视觉资源地址不可用，已保留其布局位置`);
  let xml = new XMLSerializer().serializeToString(clone.clone);
  for (const [token, data] of replacements) xml = xml.split(token).join(data);
  clone.resources.clear();
  clone.xml = xml;
}

function loadImage(document: Document, url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const ImageConstructor = document.defaultView?.Image;
    if (!ImageConstructor) { reject(new Error("VISUAL_RENDER_FAILED")); return; }
    const image = new ImageConstructor();
    let settled = false;
    const timer = setTimeout(() => finish(new Error("VISUAL_RENDER_FAILED")), 20_000);
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      image.onload = null;
      image.onerror = null;
      if (error) reject(error);
      else resolve(image);
    };
    image.onload = () => finish();
    image.onerror = () => finish(new Error("VISUAL_RENDER_FAILED"));
    image.src = url;
  });
}

async function renderSlice(document: Document, xml: string, width: number, totalHeight: number, slice: VisualSlice, scale: number, transparent = false): Promise<HTMLCanvasElement> {
  const output = document.createElement("canvas");
  output.width = Math.max(1, Math.floor(width * scale));
  output.height = Math.max(1, Math.floor(slice.height * scale));
  const context = output.getContext("2d", { alpha: transparent });
  if (!context) throw new Error("VISUAL_RENDER_FAILED");
  if (!transparent) {
    context.fillStyle = "#fff";
    context.fillRect(0, 0, output.width, output.height);
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${output.width}" height="${output.height}" viewBox="0 ${slice.top} ${width} ${slice.height}"><foreignObject x="0" y="0" width="${width}" height="${totalHeight}">${xml}</foreignObject></svg>`;
  // Chromium taints foreignObject canvases loaded through blob: URLs, while an
  // equivalent data: URL remains origin-clean. All subresources are already data URLs.
  const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  const image = await loadImage(document, url);
  context.drawImage(image, 0, 0, output.width, output.height);
  return output;
}

function encodedJpeg(canvas: HTMLCanvasElement): { mime: "image/jpeg"; data: string } {
  let data = "";
  for (const quality of [0.92, 0.84, 0.76, 0.66, 0.56]) {
    data = canvas.toDataURL("image/jpeg", quality).split(",", 2)[1] || "";
    if (data && data.length * 3 / 4 <= 5 * 1024 * 1024) return { mime: "image/jpeg", data };
  }
  throw new Error("TOO_LARGE");
}

function encodedPng(canvas: HTMLCanvasElement): { mime: "image/png"; data: string } {
  const data = canvas.toDataURL("image/png").split(",", 2)[1] || "";
  if (!data || data.length * 3 / 4 > 5 * 1024 * 1024) throw new Error("TOO_LARGE");
  return { mime: "image/png", data };
}

/** Rasterize only one replaced element or one decoration layer, never the document. */
export async function rasterizeIndependentElement(
  document: Document,
  element: Element,
  options: CaptureOptions = {},
): Promise<{ mime: string; data: string }> {
  const view = document.defaultView;
  if (!view) throw new Error("EMPTY_PAGE");
  const rect = element.getBoundingClientRect();
  const width = Math.ceil(rect.width);
  const height = Math.ceil(rect.height);
  if (width < 1 || height < 1) throw new Error("EMPTY_IMAGE");
  const scaleLimit = Math.min(2, 4096 / width, 8192 / height, Math.sqrt(16_000_000 / (width * height)));
  const scale = Math.min(Math.max(0.75, Math.min(view.devicePixelRatio || 1, 2)), scaleLimit);
  if (!Number.isFinite(scale) || scale < 0.75) throw new Error("TOO_LARGE");
  const localOptions = { ...options, transparentBackground: true };
  const cloned = cloneVisual(document, width, height, localOptions, element);
  const warnings: string[] = [];
  await inlineResources(cloned, localOptions, warnings);
  if (!cloned.xml) throw new Error("VISUAL_RENDER_FAILED");
  const canvas = await renderSlice(document, cloned.xml, width, height, { top: 0, height }, scale, true);
  try { return encodedPng(canvas); }
  finally { canvas.width = 1; canvas.height = 1; }
}

function mostlyBlank(document: Document, canvas: HTMLCanvasElement): boolean {
  const sample = document.createElement("canvas");
  sample.width = 96;
  sample.height = 96;
  const context = sample.getContext("2d", { alpha: false, willReadFrequently: true });
  if (!context) return true;
  context.fillStyle = "#fff";
  context.fillRect(0, 0, sample.width, sample.height);
  context.drawImage(canvas, 0, 0, sample.width, sample.height);
  const pixels = context.getImageData(0, 0, sample.width, sample.height).data;
  let nonWhite = 0;
  let samples = 0;
  for (let index = 0; index < pixels.length; index += 4) {
    samples++;
    if (pixels[index] < 245 || pixels[index + 1] < 245 || pixels[index + 2] < 245) nonWhite++;
  }
  const blank = samples > 0 && nonWhite / samples < 0.001;
  sample.width = 1;
  sample.height = 1;
  return blank;
}

export async function captureVisualDocument(document: Document, options: CaptureOptions = {}): Promise<ExtractionResult> {
  const view = document.defaultView;
  if (!view || !document.body) throw new Error("EMPTY_PAGE");
  const width = Math.ceil(Math.max(document.documentElement.scrollWidth, document.body.scrollWidth, view.innerWidth));
  // documentElement.scrollHeight is at least the viewport height in Chromium. Using it for a
  // short page creates a trailing blank region and a false max-pages truncation warning.
  const bodyRect = document.body.getBoundingClientRect();
  const height = Math.ceil(Math.max(document.body.scrollHeight, bodyRect.bottom + view.scrollY));
  if (width < 16 || height < 1) throw new Error("EMPTY_PAGE");
  if (width > 8192 || height > 2_000_000) throw new Error("TOO_LARGE");
  checkpoint(options);
  const plan = planVisualSlices(width, height, boundariesOf(document, width), options.maxPages, options.contentRatio);
  if (!plan.slices.length) throw new Error("EMPTY_PAGE");
  const warnings: string[] = [];
  if (plan.truncated) warnings.push("页面过长，视觉快照已达到页数上限");
  const collectedText = collectVisualText(document, options);
  const visualText = layoutVisualTextRuns(collectedText.runs, plan.slices, width);
  if (collectedText.truncated || visualText.truncated) {
    warnings.push("可见文字过多或坐标不受支持，可选择文本层已按上限截断；视觉页面不受影响");
  }
  if (collectedText.hasVisibleText && collectedText.runs.length === 0) {
    warnings.push("未能读取可见文字坐标，当前 PDF 可能没有可选择文本");
  }
  const cloned = cloneVisual(document, width, height, options);
  await inlineResources(cloned, options, warnings);
  if (!cloned.xml) throw new Error("VISUAL_RENDER_FAILED");
  const maxSliceHeight = Math.max(...plan.slices.map((slice) => slice.height));
  const scaleLimit = Math.min(2, 4096 / width, 8192 / maxSliceHeight,
    Math.sqrt(16_000_000 / (width * maxSliceHeight)));
  const desiredScale = Math.max(0.75, Math.min(view.devicePixelRatio || 1, 2));
  const scale = Math.min(desiredScale, scaleLimit);
  if (!Number.isFinite(scale) || scale < 0.75) throw new Error("TOO_LARGE");
  const pages: { blocks: Record<string, unknown>[] }[] = [];
  const resources: ExtractionResult["contract"]["resources"] = {};
  let totalCharacters = 0;
  let nonBlank = 0;
  for (let index = 0; index < plan.slices.length; index++) {
    checkpoint(options);
    const canvas = await renderSlice(document, cloned.xml, width, height, plan.slices[index], scale);
    try {
      checkpoint(options);
      if (!mostlyBlank(document, canvas)) nonBlank++;
      const resource = encodedJpeg(canvas);
      totalCharacters += resource.data.length;
      if (totalCharacters > MAX_TOTAL_IMAGE_CHARS) throw new Error("TOO_LARGE");
      const ref = `img://visual-${index}`;
      resources[ref] = resource;
      pages.push({ blocks: [{
        type: "image",
        ref,
        widthHint: 499,
        sourceWidth: width,
        sourceHeight: plan.slices[index].height,
        textRuns: visualText.slices[index],
      }] });
      options.onProgress?.(index + 1, plan.slices.length, "pages");
    } finally {
      canvas.width = 1;
      canvas.height = 1;
    }
  }
  if (!nonBlank && (document.body.textContent || "").trim()) throw new Error("VISUAL_RENDER_FAILED");
  return {
    contract: {
      contract: "pdf-blitzkrieg/page-content",
      version: 1,
      meta: { title: document.title.trim().slice(0, 300) || "Untitled", sourceUrl: document.location?.href || "", createdAt: new Date().toISOString(), layout: "visual" },
      pages,
      resources,
    },
    images: [],
    warnings,
  };
}
