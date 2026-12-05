export type Block =
  | { type: "heading"; level: number; text: string }
  | { type: "paragraph"; runs: Run[] }
  | { type: "image"; ref: string; widthHint: number }
  | { type: "table"; rows: string[][]; headerRow: boolean };

export interface Run {
  text: string;
  bold?: boolean;
  italic?: boolean;
  size?: number;
  color?: string;
}

export interface PendingImage {
  ref: string;
  url: string;
  widthHint: number;
}

export interface ExtractionResult {
  contract: {
    contract: "pdf-blitzkrieg/page-content";
    version: 1;
    meta: {
      title: string;
      sourceUrl: string;
      createdAt: string;
      layout?: "visual" | "article";
    };
    pages: { blocks: Record<string, unknown>[] }[];
    resources: Record<string, { mime: string; data: string }>;
  };
  images: PendingImage[];
  warnings: string[];
}

const SKIP = "script,style,noscript,template,nav,footer,header,form,button,svg,canvas,iframe,object,embed";
const TEXT = /^(P|DIV|LI|BLOCKQUOTE|PRE|H1|H2|H3|H4|H5|H6)$/;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

function clean(text: string): string {
  return text.replace(/[\t\r\f ]+/g, " ").replace(/\n[\n ]+/g, "\n").trim();
}

function colorOf(style: CSSStyleDeclaration): string | undefined {
  const match = style.color.match(/rgba?\(\s*(\d+)[, ]\s*(\d+)[, ]\s*(\d+)/);
  if (!match) return undefined;
  return `#${match.slice(1, 4).map((v) => Number(v).toString(16).padStart(2, "0")).join("")}`;
}

function textRuns(element: Element, inherited: Partial<Run> = {}): Run[] {
  const runs: Run[] = [];
  const view = element.ownerDocument.defaultView;
  const walk = (node: Node, styleRun: Partial<Run>) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = clean(node.textContent || "");
      if (text) runs.push({ text, ...styleRun });
      return;
    }
    if (!(node instanceof Element) || node.matches(SKIP)) return;
    const style = view?.getComputedStyle(node);
    if (style?.display === "none" || style?.visibility === "hidden") return;
    const weight = Number.parseInt(style?.fontWeight || "400", 10);
    const size = Number.parseFloat(style?.fontSize || "");
    const next: Partial<Run> = {
      ...styleRun,
      bold: node.matches("strong,b") || weight >= 600 || styleRun.bold,
      italic: node.matches("em,i") || style?.fontStyle === "italic" || styleRun.italic,
      size: Number.isFinite(size) ? Math.max(6, Math.min(96, Math.round(size * 0.75 * 2) / 2)) : styleRun.size,
      color: style ? colorOf(style) : styleRun.color,
    };
    for (const child of Array.from(node.childNodes)) walk(child, next);
  };
  for (const child of Array.from(element.childNodes)) walk(child, inherited);
  return runs;
}

export function imageSource(image: HTMLImageElement): string {
  const candidates = [image.currentSrc, image.src, image.dataset.src, image.dataset.original,
    image.getAttribute("data-original-src"), image.getAttribute("data-lazy-src")];
  const srcset = image.getAttribute("srcset");
  if (srcset) candidates.push(...srcset.split(",").map((item) => item.trim().split(/\s+/)[0]));
  return candidates.find((item) => item && /^https?:|^data:image\//.test(item)) || "";
}

function bestRoot(document: Document): Element {
  const candidates = Array.from(document.querySelectorAll("article,main,[role=main],.article,.content,.post,.entry-content,#content"))
    .filter((item) => !item.closest(SKIP));
  const root = candidates.sort((a, b) => clean(b.textContent || "").length - clean(a.textContent || "").length)[0] || document.body;
  return root;
}

export function selectArticle(document: Document): { title: string; root: Element } {
  const heading = bestRoot(document).querySelector("h1")?.textContent;
  const title = clean(document.querySelector("meta[property='og:title']")?.getAttribute("content") || heading || document.title || "Untitled");
  return { title, root: bestRoot(document) };
}

function collect(root: Element): { blocks: Block[]; images: PendingImage[] } {
  const blocks: Block[] = [];
  const images: PendingImage[] = [];
  const visited = new Set<Element>();
  const walk = (element: Element) => {
    if (visited.has(element) || element.matches(SKIP)) return;
    if (element.matches("[hidden],[aria-hidden=true]")) return;
    visited.add(element);
    if (/^H[1-6]$/.test(element.tagName)) {
      const text = clean(element.textContent || "");
      if (text) blocks.push({ type: "heading", level: Number(element.tagName[1]), text });
      return;
    }
    if (element.tagName === "IMG") {
      const image = element as HTMLImageElement;
      const url = imageSource(image);
      if (url) {
        const ref = `img://${images.length}`;
        const widthHint = Math.max(1, Math.round(image.naturalWidth || image.getBoundingClientRect().width || 800));
        images.push({ ref, url, widthHint });
        blocks.push({ type: "image", ref, widthHint });
      }
      return;
    }
    if (element.tagName === "TABLE") {
      const rows = Array.from(element.querySelectorAll("tr")).map((row) =>
        Array.from(row.querySelectorAll(":scope > th,:scope > td")).map((cell) => clean(cell.textContent || "")))
        .filter((row) => row.length > 0);
      const columns = rows.length ? Math.max(...rows.map((row) => row.length)) : 0;
      if (rows.length && columns <= 24) {
        const rectangular = rows.map((row) => [...row, ...Array(columns - row.length).fill("")]);
        blocks.push({ type: "table", rows: rectangular, headerRow: Boolean(element.querySelector("th")) });
      }
      return;
    }
    if (TEXT.test(element.tagName) && !element.querySelector("p,li,blockquote,pre,h1,h2,h3,h4,h5,h6,table,img")) {
      const runs = textRuns(element);
      if (runs.length) blocks.push({ type: "paragraph", runs });
      return;
    }
    for (const child of Array.from(element.children)) walk(child);
  };
  walk(root);
  return { blocks, images };
}

export function extractDocument(document: Document): ExtractionResult {
  const { title, root } = selectArticle(document);
  const { blocks, images } = collect(root);
  const sourceUrl = document.location?.href || "";
  const textLength = blocks.reduce((sum, block) => sum + ("text" in block ? block.text.length : 0), 0);
  const warnings: string[] = [];
  if (!blocks.length || textLength < 40) warnings.push("正文内容很少，可能需要展开页面或检查提取范围");
  return {
    contract: {
      contract: "pdf-blitzkrieg/page-content",
      version: 1,
      meta: { title: title.slice(0, 300), sourceUrl, createdAt: new Date().toISOString(), layout: "article" },
      pages: [{ blocks: blocks as unknown as Record<string, unknown>[] }],
      resources: {},
    },
    images,
    warnings,
  };
}

export async function imageResource(image: PendingImage): Promise<{ mime: string; data: string }> {
  if (image.url.startsWith("data:image/")) {
    const comma = image.url.indexOf(",");
    const header = image.url.slice(0, comma);
    if (!header.endsWith(";base64")) throw new Error("UNSUPPORTED_DATA_URL");
    return { mime: header.slice(5, -7), data: image.url.slice(comma + 1) };
  }
  const response = await request({ url: image.url, responseType: "arraybuffer", timeout: 90_000 });
  if (response.status < 200 || response.status >= 300) throw new Error(`IMAGE_HTTP_${response.status}`);
  const bytes = new Uint8Array(response.response as ArrayBuffer);
  if (bytes.byteLength > MAX_IMAGE_BYTES) throw new Error("IMAGE_TOO_LARGE");
  const mime = sniff(bytes) || String(response.responseHeaders || "").match(/content-type:\s*(image\/[\w.+-]+)/i)?.[1] || "";
  if (!/^image\/(png|jpeg|webp)$/.test(mime)) throw new Error("UNSUPPORTED_IMAGE");
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 32768) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
  }
  return { mime, data: btoa(binary) };
}

function sniff(bytes: Uint8Array): string {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP") return "image/webp";
  return "";
}

function request(options: Tampermonkey.Request): Promise<Tampermonkey.Response<unknown>> {
  return new Promise((resolve, reject) => {
    GM_xmlhttpRequest({ ...options, onload: resolve, onerror: () => reject(new Error("NETWORK_ERROR")), ontimeout: () => reject(new Error("NETWORK_TIMEOUT")) });
  });
}
