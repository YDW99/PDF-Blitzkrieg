import { bestSrcset, isPlaceholderSource } from "./image-utils";

export interface PreparationOptions {
  maxRounds: number;
  stableRounds: number;
  budgetMs: number;
  stepDelayMs: number;
  mutationQuietMs: number;
  imageQuietMs: number;
  shouldCancel: () => boolean;
}

export interface PreparationResult {
  mutations: number;
  scrollRounds: number;
  truncated: boolean;
}

const defaults: PreparationOptions = {
  maxRounds: 24,
  stableRounds: 3,
  budgetMs: 12_000,
  stepDelayMs: 160,
  mutationQuietMs: 180,
  imageQuietMs: 900,
  shouldCancel: () => false,
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function heightOf(document: Document): number {
  return Math.max(document.documentElement?.scrollHeight || 0, document.body?.scrollHeight || 0);
}

function placeholder(source: string): boolean {
  return isPlaceholderSource(source);
}

function hasNonPlaceholderLazySource(image: HTMLImageElement): boolean {
  const attrs = ["data-original", "data-lazy-src", "data-src", "data-url", "data-fullsrc", "data-large_image", "data-actualsrc"];
  return attrs.some(attr => {
    const value = image.getAttribute(attr);
    return Boolean(value && !placeholder(value));
  }) || Boolean(bestSrcset(image.getAttribute("data-srcset")));
}

/** Activates common lazy-image conventions without changing the content contract. */
export function promoteLazyImages(document: Document): void {
  for (const image of Array.from(document.querySelectorAll("img"))) {
    image.loading = "eager";
    const lazySrcset = image.getAttribute("data-srcset");
    if (lazySrcset && !image.getAttribute("srcset")) image.srcset = lazySrcset;
    const current = image.currentSrc || image.getAttribute("src") || "";
    const tinyPlaceholder = image.naturalWidth > 0 && image.naturalWidth <= 2 && image.naturalHeight <= 2 && hasNonPlaceholderLazySource(image);
    if (!placeholder(current) && !tinyPlaceholder && image.complete && image.naturalWidth > 0) continue;
    const candidate = [
      image.getAttribute("data-original"),
      image.getAttribute("data-lazy-src"),
      image.getAttribute("data-src"),
      image.getAttribute("data-url"),
      image.getAttribute("data-fullsrc"),
      image.getAttribute("data-large_image"),
      image.getAttribute("data-actualsrc"),
      bestSrcset(image.getAttribute("srcset") || lazySrcset),
    ].find((value) => value && !placeholder(value));
    if (candidate && candidate !== image.getAttribute("src")) image.src = candidate;
  }
}

async function observeQuiet(document: Document, quietMs: number, maxWaitMs: number): Promise<number> {
  const Observer = document.defaultView?.MutationObserver;
  if (maxWaitMs <= 0 || !Observer) return 0;
  return await new Promise((resolve) => {
    let mutations = 0;
    let quietTimer: ReturnType<typeof setTimeout> | undefined;
    let done = false;
    const observer = new Observer((records) => {
      mutations += records.length;
      if (quietTimer !== undefined) clearTimeout(quietTimer);
      quietTimer = setTimeout(finish, quietMs);
    });
    const finish = () => {
      if (done) return;
      done = true;
      observer.disconnect();
      if (quietTimer !== undefined) clearTimeout(quietTimer);
      clearTimeout(deadline);
      resolve(mutations);
    };
    const deadline = setTimeout(finish, maxWaitMs);
    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["src", "srcset", "style", "class"] });
    quietTimer = setTimeout(finish, quietMs);
  });
}

async function waitForVisibleImages(document: Document, budgetMs: number): Promise<void> {
  const images = Array.from(document.images).filter((image) => {
    const rect = image.getBoundingClientRect();
    return image.src && rect.width > 0 && rect.height > 0 && !image.complete;
  });
  if (!images.length || budgetMs <= 0) return;
  await new Promise<void>((resolve) => {
    let done = false;
    const handlers = new Map<HTMLImageElement, () => void>();
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      for (const [image, handler] of handlers) {
        image.removeEventListener("load", handler);
        image.removeEventListener("error", handler);
      }
      handlers.clear();
      resolve();
    };
    const timer = setTimeout(finish, budgetMs);
    let remaining = images.length;
    for (const image of images) {
      const handler = () => {
        if (handlers.has(image)) {
          image.removeEventListener("load", handler);
          image.removeEventListener("error", handler);
          handlers.delete(image);
          if (--remaining <= 0) finish();
        }
      };
      handlers.set(image, handler);
      image.addEventListener("load", handler);
      image.addEventListener("error", handler);
    }
  });
}

/** Scroll immediately without inheriting CSS scroll-behavior:smooth (also safe for legacy WebViews). */
function instantScroll(document: Document, view: Window, x: number, y: number): void {
  const root = document.documentElement;
  const body = document.body;
  const previousRoot = root?.style.scrollBehavior ?? "";
  const previousBody = body?.style.scrollBehavior ?? "";
  try {
    if (root) root.style.scrollBehavior = "auto";
    if (body) body.style.scrollBehavior = "auto";
    view.scrollTo(x, y);
  } finally {
    if (root) root.style.scrollBehavior = previousRoot;
    if (body) body.style.scrollBehavior = previousBody;
  }
}

/**
 * Scroll-reveal libraries (Microsoft's `.animation--effect-N-scroll`, AOS, WOW, …) keep sections at
 * `opacity: 0` until an IntersectionObserver callback fires while the section is on screen. A fast
 * programmatic scroll — or a throttled mobile WebView — can leave those sections invisible at
 * capture time, so the PDF silently loses whole heading/paragraph/QR blocks. Force only elements
 * whose own class/attribute declares an entrance animation and that are still transparent into
 * their revealed end state (opacity 1, no transform); ordinary hidden overlays are untouched.
 */
export function revealAnimatedContent(document: Document): number {
  const view = document.defaultView;
  if (!view || !document.body || typeof document.body.querySelectorAll !== "function") return 0;
  const selector = [
    '[class*="animation"]', '[class*="animate"]', '[class*="reveal"]', '[class*="aos"]',
    '[data-aos]', '[data-animate]', '[data-reveal]', '[data-scroll-reveal]',
  ].join(", ");
  let revealed = 0;
  let candidates: Element[] = [];
  try { candidates = Array.from(document.body.querySelectorAll(selector)).slice(0, 4000); } catch { return 0; }
  for (const element of candidates) {
    if (element.closest(OWN_UI_SELECTOR)) continue;
    let style: CSSStyleDeclaration;
    try { style = view.getComputedStyle(element); } catch { continue; }
    if (!style || style.display === "none") continue;
    const opacity = Number.parseFloat(style.opacity);
    if (!(Number.isFinite(opacity) && opacity < 0.99)) continue;
    const inline = (element as HTMLElement).style;
    if (!inline || typeof inline.setProperty !== "function") continue;
    // CSS animations outrank `!important` declarations while running, so cancel them first.
    inline.setProperty("animation", "none", "important");
    inline.setProperty("transition", "none", "important");
    inline.setProperty("opacity", "1", "important");
    if (style.transform && style.transform !== "none") inline.setProperty("transform", "none", "important");
    revealed++;
  }
  return revealed;
}

const OWN_UI_SELECTOR = "#pdf-blitzkrieg-generate,#pdf-blitzkrieg-style";

/**
 * Bounded DOM stabilization and lazy-load expansion. It never clicks "load more" and always
 * restores the user's viewport, including on timeout or unexpected host DOM errors.
 */
export async function preparePage(document: Document, overrides: Partial<PreparationOptions> = {}): Promise<PreparationResult> {
  const options = { ...defaults, ...overrides };
  const view = document.defaultView;
  if (!view) return { mutations: 0, scrollRounds: 0, truncated: false };
  const started = Date.now();
  const originalX = view.scrollX;
  const originalY = view.scrollY;
  let mutations = 0;
  let rounds = 0;
  let stable = 0;
  let truncated = false;
  try {
    if (options.shouldCancel()) throw new Error("CANCELLED");
    promoteLazyImages(document);
    mutations += await observeQuiet(document, options.mutationQuietMs, Math.min(1_200, options.budgetMs));
    let previousHeight = heightOf(document);
    if (originalY !== 0) instantScroll(document, view, originalX, 0);
    while (rounds < options.maxRounds) {
      if (options.shouldCancel()) throw new Error("CANCELLED");
      const elapsed = Date.now() - started;
      if (elapsed >= options.budgetMs) { truncated = true; break; }
      const viewport = Math.max(view.innerHeight || 800, 200);
      const current = view.scrollY;
      const height = heightOf(document);
      const next = Math.min(current + viewport * 0.85, Math.max(height - viewport * 0.15, 0));
      const observation = observeQuiet(document, options.mutationQuietMs, Math.min(800, Math.max(options.budgetMs - (Date.now() - started), 0)));
      instantScroll(document, view, 0, next);
      rounds++;
      await sleep(Math.min(options.stepDelayMs, Math.max(options.budgetMs - (Date.now() - started), 0)));
      if (options.shouldCancel()) throw new Error("CANCELLED");
      promoteLazyImages(document);
      const changed = await observation;
      mutations += changed;
      const newHeight = heightOf(document);
      const atEnd = next >= Math.max(newHeight - viewport * 0.2, 0) - 2;
      stable = changed === 0 && newHeight === previousHeight && atEnd ? stable + 1 : 0;
      previousHeight = newHeight;
      if (stable >= options.stableRounds) break;
      if (rounds >= options.maxRounds) truncated = true;
    }
    if (Date.now() - started >= options.budgetMs) truncated = true;
    revealAnimatedContent(document);
    await waitForVisibleImages(document, Math.min(options.imageQuietMs, Math.max(options.budgetMs - (Date.now() - started), 0)));
    // Revealed sections may have just started decoding their (lazy) images: give them a bounded
    // extra drain so a QR code / illustration inside a revealed block is complete before capture.
    await waitForVisibleImages(document, Math.min(2_000, Math.max(600, options.budgetMs - (Date.now() - started))));
    return { mutations, scrollRounds: rounds, truncated };
  } finally {
    try { instantScroll(document, view, originalX, originalY); } catch { /* a detached document cannot be restored */ }
  }
}
