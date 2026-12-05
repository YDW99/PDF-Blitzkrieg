import { imageResource, imageSource } from "./extractor";
import type { ExtractionResult } from "./extractor";

const PDF_CONTENT_RATIO = 746 / 499;
const MAX_VISUAL_PAGES = 200;
const MAX_INLINE_RESOURCES = 1500;
const MAX_INLINE_RESOURCE_CHARS = 44 * 1024 * 1024;
const MAX_TOTAL_IMAGE_CHARS = 44 * 1024 * 1024;
const XHTML_NS = "http://www.w3.org/1999/xhtml";
const SVG_NS = "http://www.w3.org/2000/svg";
const TRANSPARENT_PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL9WQAAAABJRU5ErkJggg==";
const OWN_UI = "#pdf-blitzkrieg-generate,#pdf-blitzkrieg-style";

export interface VisualSlice { top: number; height: number }
export interface VisualPlan { slices: VisualSlice[]; truncated: boolean }
export type VisualProgressPhase = "resources" | "pages";
export interface CaptureOptions {
  shouldCancel?: () => boolean;
  onProgress?: (completed: number, total: number, phase: VisualProgressPhase) => void;
  maxPages?: number;
}

/** Plan continuous A4-content-shaped slices, preferring real element boundaries. */
export function planVisualSlices(width: number, height: number, boundaries: number[], maxPages = MAX_VISUAL_PAGES): VisualPlan {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 16 || height < 1) throw new Error("EMPTY_PAGE");
  const numericLimit = Number.isFinite(maxPages) ? Math.floor(maxPages) : MAX_VISUAL_PAGES;
  const limit = Math.max(1, Math.min(MAX_VISUAL_PAGES, numericLimit));
  const idealHeight = width * PDF_CONTENT_RATIO;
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

function boundariesOf(document: Document, width: number): number[] {
  const view = document.defaultView;
  if (!view || !document.body) return [];
  const scrollY = view.scrollY || 0;
  const result: number[] = [];
  const maximumElementHeight = width * PDF_CONTENT_RATIO * 1.1;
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
function cloneVisual(document: Document, width: number, height: number, options: CaptureOptions): CloneResult {
  const view = document.defaultView;
  if (!view || !document.body) throw new Error("EMPTY_PAGE");
  const resources = new Map<string, string>();
  let resourceCount = 0;
  const tokenFor = (url: string): string => {
    if (resourceCount >= MAX_INLINE_RESOURCES) throw new Error("TOO_LARGE");
    // A non-network data token prevents detached clones from requesting relative placeholder URLs.
    const token = `data:application/x-pdf-blitzkrieg,${resourceCount++}`;
    resources.set(token, url);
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

  const body = cloneNode(document.body) as HTMLElement | null;
  if (!body) throw new Error("EMPTY_PAGE");
  const wrapper = document.createElementNS(XHTML_NS, "div");
  const bodyBackground = view.getComputedStyle(document.body).backgroundColor;
  const htmlBackground = view.getComputedStyle(document.documentElement).backgroundColor;
  const background = bodyBackground && bodyBackground !== "transparent" && bodyBackground !== "rgba(0, 0, 0, 0)" ? bodyBackground : htmlBackground;
  wrapper.setAttribute("style", `box-sizing:border-box;width:${width}px;min-height:${height}px;margin:0;padding:0;background-color:${background || "#fff"}`);
  wrapper.append(body);
  return { clone: wrapper, resources };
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
    const promise = imageResource({ ref: "img://visual-source", url, widthHint: 800 })
      .then((resource) => `data:${resource.mime};base64,${resource.data}`)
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

async function renderSlice(document: Document, xml: string, width: number, totalHeight: number, slice: VisualSlice, scale: number): Promise<HTMLCanvasElement> {
  const output = document.createElement("canvas");
  output.width = Math.max(1, Math.floor(width * scale));
  output.height = Math.max(1, Math.floor(slice.height * scale));
  const context = output.getContext("2d", { alpha: false });
  if (!context) throw new Error("VISUAL_RENDER_FAILED");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, output.width, output.height);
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

function mostlyBlank(document: Document, canvas: HTMLCanvasElement): boolean {
  const sample = document.createElement("canvas");
  sample.width = 96;
  sample.height = 96;
  const context = sample.getContext("2d", { alpha: false });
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
  const height = Math.ceil(Math.max(document.documentElement.scrollHeight, document.body.scrollHeight));
  if (width < 16 || height < 1) throw new Error("EMPTY_PAGE");
  if (width > 8192 || height > 2_000_000) throw new Error("TOO_LARGE");
  checkpoint(options);
  const plan = planVisualSlices(width, height, boundariesOf(document, width), options.maxPages);
  if (!plan.slices.length) throw new Error("EMPTY_PAGE");
  const warnings: string[] = [];
  if (plan.truncated) warnings.push("页面过长，视觉快照已达到页数上限");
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
      pages.push({ blocks: [{ type: "image", ref, widthHint: 499 }] });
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
