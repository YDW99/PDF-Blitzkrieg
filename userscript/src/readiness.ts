// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import { bestSrcset, isPlaceholderSource } from "./image-utils";

export interface PreparationOptions {
  maxRounds: number;
  stableRounds: number;
  budgetMs: number;
  stepDelayMs: number;
  mutationQuietMs: number;
  imageQuietMs: number;
  /** v0.3.21: extra budget spent waiting for framework placeholders such as `[popover:]` to render. */
  hydrationBudgetMs: number;
  shouldCancel: () => boolean;
}

export interface PreparationResult {
  mutations: number;
  scrollRounds: number;
  truncated: boolean;
  /** v0.3.21: count of framework placeholders still present after the hydration wait (0 = hydrated). */
  pendingPlaceholders?: number;
  /** v0.3.21: first remaining placeholder token, e.g. `[popover:]`, for the warning message. */
  placeholderSample?: string | null;
}

const defaults: PreparationOptions = {
  // Long commercial landing pages (e.g. Apple iPhone Duo: ~37,000 CSS px at 390px viewport,
  // ~33,000 at 1280px) need ~50 viewport steps to trigger every IntersectionObserver/lazy image.
  maxRounds: 96,
  stableRounds: 3,
  budgetMs: 25_000,
  stepDelayMs: 80,
  mutationQuietMs: 180,
  imageQuietMs: 900,
  hydrationBudgetMs: 8_000,
  shouldCancel: () => false,
};

/**
 * Framework placeholders that only exist until client-side JavaScript hydrates the page:
 * Angular `[popover:]`/`[tabs:]`, `<ng-container>` text nodes in SSR HTML, Lit/Vue leftovers.
 * Capturing them produces literal `[popover:]` paragraphs and missing icons/controls.
 */
const PLACEHOLDER_SOURCE = /\[[a-z][a-z0-9-]{1,24}:\]/;
const PLACEHOLDER_SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "TEXTAREA", "TITLE"]);

/** Count framework placeholders in visible page text (bounded walk, excludes the tool's own UI). */
export function countUnhydratedPlaceholders(document: Document): { count: number; sample: string | null } {
  const body = document.body;
  if (!body || typeof body.childNodes === "undefined") return { count: 0, sample: null };
  const view = document.defaultView;
  let count = 0;
  let sample: string | null = null;
  let visited = 0;
  const hiddenHost = (element: Element): boolean => {
    for (let node: Element | null = element; node && node !== body.parentElement; node = node.parentElement) {
      if (node.hasAttribute && (node.hasAttribute("hidden") || node.getAttribute("aria-hidden") === "true")) return true;
      if (view && typeof view.getComputedStyle === "function") {
        try {
          const style = view.getComputedStyle(node);
          if (style && (style.display === "none" || style.visibility === "hidden")) return true;
        } catch { /* detached or exotic node: treat as visible */ }
      }
    }
    return false;
  };
  const stack: Node[] = [body];
  while (stack.length && visited < 40000) {
    const node = stack.pop() as Node;
    visited++;
    if (node.nodeType === 3) {
      const text = node.nodeValue || "";
      if (!text || text.indexOf("[") < 0) continue;
      const match = PLACEHOLDER_SOURCE.exec(text);
      if (!match) continue;
      const parent = node.parentElement;
      if (parent && !hiddenHost(parent)) {
        count++;
        if (!sample) sample = match[0];
      }
      continue;
    }
    if (node.nodeType !== 1 && node.nodeType !== 9 && node.nodeType !== 11) continue;
    const element = node as Element;
    if (element.nodeType === 1) {
      const tag = element.tagName.toUpperCase();
      if (PLACEHOLDER_SKIP_TAGS.has(tag)) continue;
      if (element.id === "pdf-blitzkrieg-generate" || element.id === "pdf-blitzkrieg-style") continue;
      if (element.id === "pdf-blitzkrieg-root") continue;
    }
    const children = node.childNodes;
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
  return { count, sample };
}

/** Wait until placeholders vanish (hydration finished) or the budget runs out; polls + observes. */
async function waitForPlaceholdersClear(document: Document, budgetMs: number, options: PreparationOptions): Promise<void> {
  if (budgetMs <= 0 || countUnhydratedPlaceholders(document).count === 0) return;
  const Observer = document.defaultView?.MutationObserver;
  await new Promise<void>((resolve) => {
    let done = false;
    let lastScan = 0;
    let scheduled: ReturnType<typeof setTimeout> | undefined;
    let pollTimer: ReturnType<typeof setInterval> | undefined;
    let observer: MutationObserver | undefined;
    const finish = () => {
      if (done) return;
      done = true;
      if (scheduled !== undefined) clearTimeout(scheduled);
      if (pollTimer !== undefined) clearInterval(pollTimer);
      clearTimeout(deadline);
      try { observer?.disconnect(); } catch { /* already disconnected */ }
      resolve();
    };
    const scan = () => {
      if (done) return;
      lastScan = Date.now();
      try {
        if (options.shouldCancel && options.shouldCancel()) { finish(); return; }
        if (countUnhydratedPlaceholders(document).count === 0) finish();
      } catch { finish(); }
    };
    const requestScan = () => {
      if (done) return;
      const elapsed = Date.now() - lastScan;
      if (elapsed >= 80) { scan(); return; }
      if (scheduled === undefined) {
        scheduled = setTimeout(() => { scheduled = undefined; scan(); }, 80 - elapsed);
      }
    };
    const deadline = setTimeout(finish, Math.max(1, budgetMs));
    pollTimer = setInterval(requestScan, 200);
    if (Observer) {
      try {
        observer = new Observer(requestScan);
        observer.observe(document.documentElement || document, { childList: true, subtree: true, characterData: true });
      } catch { observer = undefined; }
    }
  });
}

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

const OWN_UI_SELECTOR = "#pdf-blitzkrieg-generate,#pdf-blitzkrieg-style,#pdf-blitzkrieg-limitations";

/**
 * Bounded DOM stabilization and lazy-load expansion. It never clicks "load more" and always
 * restores the user's viewport, including on timeout or unexpected host DOM errors.
 */
export async function preparePage(document: Document, overrides: Partial<PreparationOptions> = {}): Promise<PreparationResult> {
  const options = { ...defaults, ...overrides };
  const view = document.defaultView;
  if (!view) return { mutations: 0, scrollRounds: 0, truncated: false, pendingPlaceholders: 0, placeholderSample: null };
  const started = Date.now();
  const originalX = view.scrollX;
  const originalY = view.scrollY;
  let mutations = 0;
  let rounds = 0;
  let stable = 0;
  let truncated = false;
  // v0.3.21: time spent waiting for client-side hydration does not eat the scroll/image budget.
  let hydrationSpent = 0;
  let hydrationDeadline = 0;
  const waitForHydration = async (): Promise<void> => {
    if (options.hydrationBudgetMs <= 0) return;
    const state = countUnhydratedPlaceholders(document);
    if (state.count === 0) { hydrationDeadline = 0; return; }
    if (!hydrationDeadline) hydrationDeadline = Date.now() + options.hydrationBudgetMs;
    const remaining = hydrationDeadline - Date.now();
    if (remaining <= 0) return;
    const before = Date.now();
    await waitForPlaceholdersClear(document, remaining, options);
    hydrationSpent += Date.now() - before;
  };
  try {
    if (options.shouldCancel()) throw new Error("CANCELLED");
    promoteLazyImages(document);
    mutations += await observeQuiet(document, options.mutationQuietMs, Math.min(1_200, options.budgetMs + hydrationSpent));
    // Hydration gate: SSR shells such as Microsoft's Angular pages ship literal `[popover:]`
    // text until their JavaScript boots. Wait for those placeholders to disappear before
    // scrolling, otherwise the capture documents the unhydrated skeleton.
    await waitForHydration();
    // Bounded webfont gate: font-display:swap text re-wraps when the webfont arrives, so
    // measuring heights/boundaries before document.fonts.ready yields stale line breaks.
    const fontSet = (document as Document & { fonts?: { status?: string; ready?: Promise<unknown> } }).fonts;
    if (fontSet && fontSet.ready && fontSet.status !== "loaded") {
      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          clearInterval(poll);
          resolve();
        };
        const remaining = Math.max(0, options.budgetMs - (Date.now() - started - hydrationSpent));
        const timer = setTimeout(finish, Math.min(2_500, remaining));
        const poll = setInterval(() => { if (options.shouldCancel()) finish(); }, 100);
        fontSet.ready!.then(finish, finish);
      });
      if (options.shouldCancel()) throw new Error("CANCELLED");
    }
    let previousHeight = heightOf(document);
    let endReachedRounds = 0;
    if (originalY !== 0) instantScroll(document, view, originalX, 0);
    while (rounds < options.maxRounds) {
      if (options.shouldCancel()) throw new Error("CANCELLED");
      const elapsed = Date.now() - started - hydrationSpent;
      if (elapsed >= options.budgetMs) { truncated = true; break; }
      const viewport = Math.max(view.innerHeight || 800, 200);
      const current = view.scrollY;
      const height = heightOf(document);
      const next = Math.min(current + viewport * 0.85, Math.max(height - viewport * 0.15, 0));
      const remainingBudget = Math.max(0, options.budgetMs - (Date.now() - started - hydrationSpent));
      // Long, continuously animating pages (Apple scroll-linked sections mutate style/class on
      // every frame) never become "quiet"; waiting the full 800ms observation window per step
      // starves the scroll loop at ~18k px. Use a short observation slice per step on tall pages
      // and let the bounded final image/observe drain do the settling.
      const roundsNeeded = Math.max(1, Math.ceil(Math.max(height - viewport * 0.15, 0) / (viewport * 0.85)));
      const perRoundWaitCap = roundsNeeded > 20 ? Math.min(120, remainingBudget) : Math.min(800, remainingBudget);
      const observation = observeQuiet(document, options.mutationQuietMs, perRoundWaitCap);
      instantScroll(document, view, 0, next);
      rounds++;
      await sleep(Math.min(options.stepDelayMs, Math.max(options.budgetMs - (Date.now() - started - hydrationSpent), 0)));
      if (options.shouldCancel()) throw new Error("CANCELLED");
      promoteLazyImages(document);
      const changed = await observation;
      mutations += changed;
      const newHeight = heightOf(document);
      const atEnd = next >= Math.max(newHeight - viewport * 0.2, 0) - 2;
      stable = changed === 0 && newHeight === previousHeight && atEnd ? stable + 1 : 0;
      // Continuously animating landing pages never become mutation-quiet; once the document
      // height is stable and we have reached the bottom twice, further polling adds nothing.
      endReachedRounds = atEnd && newHeight === previousHeight ? endReachedRounds + 1 : 0;
      previousHeight = newHeight;
      if (stable >= options.stableRounds || endReachedRounds >= 2) break;
      if (rounds >= options.maxRounds) truncated = true;
    }
    // Scrolling itself can trigger hydration of lazy sections: give placeholders a second look
    // within the same hydration deadline before declaring the page unhydrated.
    await waitForHydration();
    if (Date.now() - started - hydrationSpent >= options.budgetMs) truncated = true;
    revealAnimatedContent(document);
    await waitForVisibleImages(document, Math.min(options.imageQuietMs, Math.max(options.budgetMs - (Date.now() - started - hydrationSpent), 0)));
    // Revealed sections may have just started decoding their (lazy) images: give them a bounded
    // extra drain so a QR code / illustration inside a revealed block is complete before capture.
    await waitForVisibleImages(document, Math.min(2_000, Math.max(600, options.budgetMs - (Date.now() - started - hydrationSpent))));
    const pending = countUnhydratedPlaceholders(document);
    return { mutations, scrollRounds: rounds, truncated, pendingPlaceholders: pending.count, placeholderSample: pending.sample };
  } finally {
    try { instantScroll(document, view, originalX, originalY); } catch { /* a detached document cannot be restored */ }
  }
}
