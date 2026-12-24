import { imageSource } from "./extractor";
import type { ExtractionResult, PendingImage } from "./extractor";
import {
  boundariesOf,
  planVisualSlices,
  rasterizeIndependentElement,
  textNodeLines,
  visibleTextParent,
} from "./visual";
import type { CaptureOptions, VisualSlice } from "./visual";

const MAX_STRUCTURED_PAGES = 200;
const MAX_DOM_NODES = 60_000;
const MAX_STRUCTURED_ELEMENTS = 30_000;
const MAX_STRUCTURED_ELEMENTS_PER_PAGE = 4_000;
const MAX_STRUCTURED_TEXT_CHARS = 600_000;
const MAX_STRUCTURED_JSON_BYTES = 6 * 1024 * 1024;
const MAX_LOCAL_FALLBACKS = 300;
const MAX_TOTAL_IMAGE_CHARS = 44 * 1024 * 1024;
const MAX_STRUCTURED_LINKS = 10_000;
const MAX_STRUCTURED_FRAGMENTS = 30_000;
const MAX_LINK_FRAGMENTS_PER_LINK = 64;
const MAX_STRUCTURED_DESTINATIONS = 5_000;
const MAX_LINK_URI_CHARS = 8_192;
const OWN_UI = "#pdf-blitzkrieg-generate,#pdf-blitzkrieg-style";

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
  for (const element of elements) {
    if (![element.x, element.y, element.width, element.height].every(Number.isFinite) ||
      element.width <= 0 || element.height <= 0) { truncated = true; continue; }
    for (let index = 0; index < slices.length; index++) {
      const slice = slices[index];
      const isText = element.type === "text";
      const center = element.y + element.height / 2;
      if (isText ? !(center >= slice.top && center < slice.top + slice.height) : !intersects(element, slice)) continue;
      if (pages[index].length >= MAX_STRUCTURED_ELEMENTS_PER_PAGE || total >= MAX_STRUCTURED_ELEMENTS ||
        characters >= MAX_STRUCTURED_TEXT_CHARS) { truncated = true; break; }
      let placed = { ...element, y: rounded(element.y - slice.top) } as StructuredElement;
      if (placed.type === "text") {
        const left = Math.max(0, placed.x);
        const right = Math.min(sourceWidth, placed.x + placed.width);
        const top = Math.max(0, placed.y);
        const bottom = Math.min(slice.height, placed.y + placed.height);
        if (right - left <= 0 || bottom - top <= 0) { truncated = true; continue; }
        placed = { ...placed, x: rounded(left), y: rounded(top), width: rounded(right - left), height: rounded(bottom - top) };
        if (characters + placed.text.length > MAX_STRUCTURED_TEXT_CHARS) { truncated = true; break; }
      }
      const bytes = encoder.encode(JSON.stringify(placed)).length + 1;
      if (jsonBytes + bytes > MAX_STRUCTURED_JSON_BYTES) { truncated = true; break; }
      pages[index].push(placed);
      total++;
      jsonBytes += bytes;
      if (placed.type === "text") characters += placed.text.length;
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
): StructuredLinkPages {
  const links = slices.map(() => [] as StructuredLink[]);
  const destinations = slices.map(() => [] as StructuredDestination[]);
  let truncated = false;
  let linkCount = 0;
  let fragmentCount = 0;
  for (const link of captured) {
    const fragments = slices.map(() => [] as SourceRect[]);
    for (const fragment of link.fragments) {
      for (let index = 0; index < slices.length; index++) {
        const slice = slices[index];
        const left = Math.max(0, fragment.x);
        const right = Math.min(sourceWidth, fragment.x + fragment.width);
        const top = Math.max(slice.top, fragment.y);
        const bottom = Math.min(slice.top + slice.height, fragment.y + fragment.height);
        if (right - left <= 0 || bottom - top <= 0) continue;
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
    fragments.forEach((items, index) => {
      if (!items.length) return;
      if (linkCount >= MAX_STRUCTURED_LINKS) { truncated = true; return; }
      links[index].push({ fragments: items, action: link.action, description: link.description });
      linkCount++;
    });
  }
  for (const destination of capturedDestinations) {
    if (destinations.flat().length >= MAX_STRUCTURED_DESTINATIONS) { truncated = true; break; }
    let index = slices.findIndex(slice => destination.y >= slice.top && destination.y < slice.top + slice.height);
    if (index < 0) index = destination.y < 0 ? 0 : slices.length - 1;
    if (index < 0) continue;
    const y = Math.max(0, Math.min(slices[index].height, destination.y - slices[index].top));
    destinations[index].push({ id: destination.id, y: rounded(y) });
  }
  return { links, destinations, truncated };
}

interface CollectedLinks {
  links: CapturedDocumentLink[];
  destinations: CapturedDestination[];
  skipped: number;
  truncated: boolean;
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
    if (!visibleTextParent(anchor, view) || anchor.matches(OWN_UI) || anchor.closest(OWN_UI)) continue;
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
        if (!["http:", "https:"].includes(url.protocol) || url.href.length > MAX_LINK_URI_CHARS) {
          skipped++;
          continue;
        }
        action = { type: "uri", uri: url.href };
      }
      const clientRects = typeof anchor.getClientRects === "function" ? Array.from(anchor.getClientRects()) : [];
      const rectangles = clientRects.length ? clientRects : [anchor.getBoundingClientRect()];
      const lineFragments: SourceRect[] = [];
      for (const rectangle of rectangles) {
        const x = rectangle.left + view.scrollX;
        const y = rectangle.top + view.scrollY;
        if (![x, y, rectangle.width, rectangle.height].every(Number.isFinite) ||
          rectangle.width <= 0 || rectangle.height <= 0 || x >= sourceWidth || x + rectangle.width <= 0 ||
          y >= sourceHeight || y + rectangle.height <= 0) continue;
        if (lineFragments.length >= MAX_LINK_FRAGMENTS_PER_LINK || fragments >= MAX_STRUCTURED_FRAGMENTS) {
          truncated = true;
          break;
        }
        lineFragments.push({
          x: rounded(x), y: rounded(y), width: rounded(rectangle.width), height: rounded(rectangle.height),
        });
        fragments++;
      }
      if (!lineFragments.length) { skipped++; continue; }
      links.push({
        fragments: lineFragments,
        action,
        description: (anchor.getAttribute("aria-label") || anchor.textContent || "").trim().slice(0, 500),
      });
    } catch { skipped++; }
  }
  return { links, destinations, skipped, truncated };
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
  if (!rgb) return null;
  const parts = rgb[1].split(/[\s,\/]+/).filter(Boolean);
  if (parts.length < 3) return null;
  const channel = (part: string): number | null => {
    const number = Number.parseFloat(part);
    if (!Number.isFinite(number)) return null;
    return Math.round(Math.max(0, Math.min(255, part.endsWith("%") ? number * 2.55 : number)));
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

export async function captureStructuredDocument(document: Document, options: CaptureOptions = {}): Promise<ExtractionResult> {
  const view = document.defaultView;
  if (!view || !document.body) throw new Error("EMPTY_PAGE");
  checkpoint(options);
  const width = Math.ceil(Math.max(document.documentElement.scrollWidth, document.body.scrollWidth, view.innerWidth));
  const bodyRect = document.body.getBoundingClientRect();
  const height = Math.ceil(Math.max(document.body.scrollHeight, bodyRect.bottom + view.scrollY));
  if (width < 16 || height < 1) throw new Error("EMPTY_PAGE");
  if (width > 8192 || height > 2_000_000) throw new Error("TOO_LARGE");
  const plan = planVisualSlices(width, height, boundariesOf(document, width, options.contentRatio), options.maxPages || MAX_STRUCTURED_PAGES, options.contentRatio);
  if (!plan.slices.length) throw new Error("EMPTY_PAGE");
  const warnings: string[] = [];
  if (plan.truncated) warnings.push("页面过长，结构化元素已达到页数上限");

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

  const walker = document.createTreeWalker(document.body, 1 | 4 /* element and text nodes */);
  let current = walker.nextNode();
  while (current) {
    checkpoint(options);
    if (++nodes > MAX_DOM_NODES) { truncatedText = true; break; }
    if (current.nodeType === view.Node.TEXT_NODE) {
      const text = current as Text;
      const parent = text.parentElement;
      if (!parent || !(text.textContent || "").trim() || parent.closest("svg,canvas,script,style,noscript,iframe,object,embed") ||
        !visibleTextParent(parent, view)) { current = walker.nextNode(); continue; }
      const style = view.getComputedStyle(parent);
      if (style.writingMode && style.writingMode !== "horizontal-tb") { truncatedText = true; current = walker.nextNode(); continue; }
      const laidOut = textNodeLines(document, text, options);
      if (!laidOut.complete) truncatedText = true;
      const weight = Number.parseInt(style.fontWeight, 10);
      const bold = /bold/i.test(style.fontWeight) || (Number.isFinite(weight) && weight >= 600);
      const fontSize = Number.parseFloat(style.fontSize);
      const color = androidColor(style.color) || "#111111";
      for (const line of laidOut.lines) {
        if (!Number.isFinite(fontSize) || fontSize < 1 || fontSize > 512) { truncatedText = true; continue; }
        record({
          type: "text", text: line.text, x: rounded(line.rect.left + view.scrollX),
          y: rounded(line.rect.top + view.scrollY), width: rounded(line.rect.width), height: rounded(line.rect.height),
          fontSize, bold, italic: /italic|oblique/i.test(style.fontStyle), color,
        });
      }
      current = walker.nextNode();
      continue;
    }

    const element = current as Element;
    const tag = element.tagName.toUpperCase();
    if (element.matches(OWN_UI) || element.closest(OWN_UI) || element.parentElement?.closest("svg,canvas") ||
      element.closest("[hidden],[aria-hidden='true'],[inert],script,style,noscript,iframe,object,embed") ||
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
  const worker = async (): Promise<void> => {
    while (cursor < fallbackTasks.length) {
      checkpoint(options);
      const index = cursor++;
      const task = fallbackTasks[index];
      try {
        const resource = await rasterizeIndependentElement(document, task.element, {
          ...options, decorationOnly: task.decorationOnly,
        });
        totalCharacters += resource.data.length;
        if (totalCharacters > MAX_TOTAL_IMAGE_CHARS) throw new Error("TOO_LARGE");
        resources[task.ref] = resource;
        if (task.complex) complexFallbacks++;
      } catch (error) {
        if (error instanceof Error && ["CANCELLED", "TOO_LARGE"].includes(error.message)) throw error;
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
  const laidOut = layoutStructuredElements(finalElements, plan.slices, width);
  const collectedLinks = collectStructuredLinks(document, view, width, height, options);
  const linkLayout = layoutStructuredLinks(collectedLinks.links, collectedLinks.destinations, plan.slices, width);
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
