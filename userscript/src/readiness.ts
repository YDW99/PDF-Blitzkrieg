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
  return !source || source === "about:blank" || /^data:image\/gif;base64,R0lGODlhAQAB/i.test(source);
}

function bestSrcset(value: string | null): string {
  if (!value) return "";
  let best = "";
  let bestDensity = -1;
  for (const item of value.split(",")) {
    const parts = item.trim().split(/\s+/);
    if (!parts[0]) continue;
    const descriptor = parts[1] || "1x";
    const density = Number.parseFloat(descriptor) || 1;
    if (density > bestDensity) { best = parts[0]; bestDensity = density; }
  }
  return best;
}

/** Activates common lazy-image conventions without changing the content contract. */
export function promoteLazyImages(document: Document): void {
  for (const image of Array.from(document.querySelectorAll("img"))) {
    image.loading = "eager";
    const lazySrcset = image.getAttribute("data-srcset");
    if (lazySrcset && !image.getAttribute("srcset")) image.srcset = lazySrcset;
    const current = image.currentSrc || image.getAttribute("src") || "";
    if (!placeholder(current) && image.complete && image.naturalWidth > 0) continue;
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
  await Promise.race([
    Promise.all(images.map((image) => new Promise<void>((resolve) => {
      const finish = () => { image.removeEventListener("load", finish); image.removeEventListener("error", finish); resolve(); };
      image.addEventListener("load", finish, { once: true });
      image.addEventListener("error", finish, { once: true });
    }))),
    sleep(budgetMs),
  ]);
}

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
    if (originalY !== 0) view.scrollTo(originalX, 0);
    while (rounds < options.maxRounds) {
      if (options.shouldCancel()) throw new Error("CANCELLED");
      const elapsed = Date.now() - started;
      if (elapsed >= options.budgetMs) { truncated = true; break; }
      const viewport = Math.max(view.innerHeight || 800, 200);
      const current = view.scrollY;
      const height = heightOf(document);
      const next = Math.min(current + viewport * 0.85, Math.max(height - viewport * 0.15, 0));
      const observation = observeQuiet(document, options.mutationQuietMs, Math.min(800, Math.max(options.budgetMs - (Date.now() - started), 0)));
      view.scrollTo(0, next);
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
    await waitForVisibleImages(document, Math.min(options.imageQuietMs, Math.max(options.budgetMs - (Date.now() - started), 0)));
    return { mutations, scrollRounds: rounds, truncated };
  } finally {
    try { view.scrollTo(originalX, originalY); } catch { /* a detached document cannot be restored */ }
  }
}
