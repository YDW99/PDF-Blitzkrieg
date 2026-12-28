// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
// Structured browser regression. Run build-test first, then via playwright-cli.
async page => {
  const injected = (typeof globalThis !== "undefined" && globalThis.__BK_VERIFY_CONFIG__) || {};
  const pageConfig = await page.evaluate(() => window.__BK_VERIFY_CONFIG__ || {}).catch(() => ({}));
  const config = { ...injected, ...pageConfig };
  const nonce = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const output = config.outputDir || `/tmp/pdf-blitzkrieg-verify/${nonce}-structured`;
  const bundlePath = config.bundlePath || (typeof process !== "undefined" && process.env?.BK_STRUCTURED_BUNDLE_PATH) || "test/.build/structured-browser.js";
  const target = await page.context().newPage();
  const consoleErrors = [];
  const pageErrors = [];
  const onConsole = message => {
    if (message.type() !== "error") return;
    const url = (message.location?.() || {}).url || "";
    if (url.endsWith("/favicon.ico")) return; // browser default favicon probe on fixture server
    consoleErrors.push(`${message.text()} ${url}`);
  };
  const onPageError = error => pageErrors.push(String(error));
  target.on("console", onConsole);
  target.on("pageerror", onPageError);
  const sha256Hex = async text => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
  };

  try {
    const fixtureUrl = config.fixtureUrl || (page.url() && page.url() !== "about:blank" ? page.url() : "");
    if (!fixtureUrl) throw new Error("fixtureUrl is required");
    await target.goto(fixtureUrl, { waitUntil: "load" });
    if ((await target.title()) !== "结构化元素布局回归") throw new Error("expected 08-structured-elements.html fixture");
    await target.setViewportSize({ width: 390, height: 844 });
    let bundleSha256 = "";
    if (config.bundleUrl) {
      const response = await fetch(config.bundleUrl, { cache: "no-store" });
      if (!response.ok) throw new Error(`bundle fetch failed HTTP ${response.status}`);
      const source = await response.text();
      bundleSha256 = await sha256Hex(source);
      await target.addScriptTag({ content: source });
    } else {
      const handle = await target.addScriptTag({ path: bundlePath });
      bundleSha256 = await sha256Hex(await handle.evaluate(el => el.textContent || ""));
    }

    const capture = () => target.evaluate(async () => {
      const result = await window.PDFStructured.captureStructuredDocument(document);
      return { contract: result.contract, warnings: result.warnings, images: result.images };
    });
    const captured = await capture();
    const contract = captured.contract;
    if (contract.contract !== "pdf-blitzkrieg/page-content" || contract.version !== 3) throw new Error("structured contract identity mismatch");
    if (contract.meta.layout !== "structured" || contract.pages.length < 2) throw new Error("default structured multi-page capture missing");
    const layouts = contract.pages.map((sourcePage, index) => {
      if (sourcePage.blocks.length !== 1 || sourcePage.blocks[0].type !== "layout") throw new Error(`page ${index} is not one layout block`);
      const block = sourcePage.blocks[0];
      if (!(block.sourceWidth > 0) || !(block.sourceHeight > 0) || !Array.isArray(block.elements)) throw new Error(`page ${index} geometry missing`);
      if (block.elements.some(element => !["text", "image", "rect"].includes(element.type))) throw new Error(`page ${index} contains an unsupported element`);
      return block;
    });
    if (contract.pages.some(sourcePage => sourcePage.blocks.some(block => block.type === "image"))) {
      throw new Error("structured output contains a legacy page image block");
    }
    const elements = layouts.flatMap(block => block.elements);
    const text = elements.filter(element => element.type === "text").map(element => element.text).join("\n");
    for (const expected of ["STRUCT_FIRST", "STRUCT_SECOND", "Selectable English text", "STRUCT_THIRD", "渐变仅保留为自己的局部装饰图像", "TAIL_TEXT"]) {
      if (!text.includes(expected)) throw new Error(`visible structured text missing: ${expected}`);
    }
    for (const hidden of ["HIDDEN_DISPLAY", "HIDDEN_VISIBILITY"]) {
      if (text.includes(hidden)) throw new Error(`hidden text leaked into structured output: ${hidden}`);
    }
    const domOrderRetained = text.indexOf("STRUCT_FIRST") < text.indexOf("STRUCT_SECOND") &&
      text.indexOf("STRUCT_SECOND") < text.indexOf("STRUCT_THIRD") && text.indexOf("STRUCT_THIRD") < text.indexOf("TAIL_TEXT");
    if (!domOrderRetained) throw new Error("DOM text order was not retained");

    const images = elements.filter(element => element.type === "image");
    const ordinary = images.filter(element => element.role === "image" && element.width === 72 && element.height === 42);
    const icons = images.filter(element => element.role === "icon");
    const fallbacks = images.filter(element => element.role === "fallback");
    if (ordinary.length !== 1 || captured.images.length !== 1) throw new Error("ordinary image did not remain an independent deduplicated pending resource");
    if (icons.length !== 1 || icons[0].width !== 28 || icons[0].height !== 28) throw new Error("SVG icon geometry mismatch");
    if (fallbacks.length < 2 || !fallbacks.some(element => element.width === 96 && element.height === 48) ||
      !fallbacks.some(element => element.width === 340 && element.height === 116)) throw new Error("canvas or complex-background local fallback missing");
    if (images.some(element => element.width === layouts[0].sourceWidth && element.height === layouts[0].sourceHeight)) {
      throw new Error("an element was rasterized at whole-page dimensions");
    }

    const localPixelChecks = [];
    for (const element of [...icons, ...fallbacks]) {
      const resource = contract.resources[element.ref];
      if (!resource || resource.mime !== "image/png" || !resource.data) throw new Error(`local resource missing: ${element.ref}`);
      const size = await target.evaluate(async data => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        ctx.drawImage(image, 0, 0);
        const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        let nonTransparent = 0;
        let blueInk = 0;
        for (let i = 0; i < pixels.length; i += 4) {
          if (pixels[i + 3] > 16) nonTransparent++;
          if (pixels[i + 3] > 100 && pixels[i] < 80 && pixels[i + 2] > 80) blueInk++;
        }
        return { width: image.naturalWidth, height: image.naturalHeight, bytes: atob(data).length, nonTransparent, blueInk };
      }, resource.data);
      if (size.bytes <= 0 || size.bytes > 5 * 1024 * 1024) throw new Error(`local resource size limit mismatch: ${element.ref}`);
      const lowerW = element.width * 0.5 - 1;
      const lowerH = element.height * 0.5 - 1;
      const totalPx = size.width * size.height;
      const alphaOk = size.nonTransparent / totalPx > 0.005;
      if (!alphaOk) throw new Error(`local resource is nearly fully transparent: ${JSON.stringify({ element, size })}`);
      if (size.width < lowerW || size.height < lowerH ||
        size.width > Math.ceil(element.width * 2) + 2 || size.height > Math.ceil(element.height * 2) + 2 ||
        size.width >= layouts[0].sourceWidth * 2 || size.height >= Math.max(...layouts.map(block => block.sourceHeight)) * 2) {
        throw new Error(`local fallback was not bounded close to its own region: ${JSON.stringify({ element, size })}`);
      }
      localPixelChecks.push({ ref: element.ref, width: size.width, height: size.height, alphaRatio: size.nonTransparent / totalPx, blueInk: size.blueInk });
    }
    if (!icons.every(icon => (localPixelChecks.find(p => p.ref === icon.ref)?.blueInk || 0) > 0)) {
      throw new Error("icon raster lost its visible pixels");
    }

    // Ordinary image resource itself must exist, have allowed MIME and decode in browser.
    const ordinaryRef = ordinary[0].ref;
    // Materialize pending ordinary images the same way Workflow.loadImages does before validating.
    const pendingInfo = captured.images.find(item => item.ref === ordinaryRef);
    if (pendingInfo) {
      const materialized = await target.evaluate(async (url) => {
        const response = await fetch(url);
        const blob = await response.blob();
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let binary = "";
        for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        return { mime: blob.type, data: btoa(binary) };
      }, pendingInfo.url);
      contract.resources[ordinaryRef] = materialized;
    }
    const ordinaryResource = contract.resources[ordinaryRef];
    if (!ordinaryResource || !["image/png", "image/jpeg", "image/webp"].includes(ordinaryResource.mime)) {
      throw new Error(`ordinary image resource missing/invalid MIME: ${JSON.stringify(ordinaryResource && { mime: ordinaryResource.mime })}`);
    }
    const ordinaryDecoded = await target.evaluate(async ({ mime, data }) => {
      const image = new Image();
      image.src = `data:${mime};base64,${data}`;
      await image.decode();
      return image.naturalWidth > 0 && image.naturalHeight > 0;
    }, ordinaryResource);
    if (!ordinaryDecoded) throw new Error("ordinary image resource failed decode()");

    if (!captured.warnings.some(warning => warning.includes("独立局部图像")) || captured.warnings.some(warning => warning.includes("无法读取"))) {
      throw new Error(`unexpected structured fallback warnings: ${JSON.stringify(captured.warnings)}`);
    }

    const firstBoundary = layouts[0].sourceHeight;
    const crossedResult = await target.evaluate(async ({ boundary }) => {
      const source = document.getElementById("ordinary-photo").src;
      const image = document.createElement("img");
      let objectUrl = "";
      try {
        const response = await fetch(source);
        objectUrl = URL.createObjectURL(await response.blob());
        image.id = `cross-page-photo-${Date.now()}`;
        image.alt = "跨页独立图片";
        image.src = objectUrl;
        image.style.cssText = `position:absolute;left:250px;top:${boundary - 20}px;width:100px;height:70px;object-fit:cover`;
        document.body.append(image);
        await image.decode();
        const result = await window.PDFStructured.captureStructuredDocument(document);
        const crossRef = result.images.find(item => item.url === objectUrl)?.ref || null;
        return { result: { contract: result.contract, warnings: result.warnings }, crossRef };
      } finally {
        image.remove();
        if (objectUrl) URL.revokeObjectURL(objectUrl);
      }
    }, { boundary: firstBoundary });
    const crossed = [];
    const crossedPages = crossedResult.result.contract.pages;
    const crossRef = crossedResult.crossRef;
    if (!crossRef) throw new Error("unique cross-page image pending ref missing");
    crossedPages.forEach((sourcePage, pageIndex) => {
      sourcePage.blocks[0].elements.forEach(element => {
        if (element.ref === crossRef) crossed.push({ pageIndex, ...element });
      });
    });
    if (crossed.length !== 2) throw new Error(`expected exactly two fragments of unique cross-page image, got ${JSON.stringify(crossed)}`);
    const [p0, p1] = [...crossed].sort((a, b) => a.pageIndex - b.pageIndex);
    const sliceH0 = crossedPages[p0.pageIndex].blocks[0].sourceHeight;
    const sliceH1 = crossedPages[p1.pageIndex].blocks[0].sourceHeight;
    const vis0 = Math.max(0, Math.min(sliceH0, p0.y + 70) - Math.max(0, p0.y));
    const vis1 = Math.max(0, Math.min(sliceH1, p1.y + 70) - Math.max(0, p1.y));
    if (p0.ref !== p1.ref || Math.abs(p1.pageIndex - p0.pageIndex) !== 1 ||
      p0.y < 0 || !(p1.y < 0) || Math.abs(p1.y - (p0.y - sliceH0)) > 1 || Math.abs(vis0 + vis1 - 70) > 2) {
      throw new Error(`cross-page image geometry/ref mismatch: ${JSON.stringify({ crossed, sliceH0, vis0, vis1 })}`);
    }
    const domClean = await target.evaluate(() => !Array.from(document.querySelectorAll("img")).some(img => img.alt === "跨页独立图片"));
    if (!domClean) throw new Error("cross-page test DOM node leaked");

    const counts = elements.reduce((result, element) => {
      result[element.type] = (result[element.type] || 0) + 1;
      if (element.type === "image") result[`role:${element.role}`] = (result[`role:${element.role}`] || 0) + 1;
      return result;
    }, {});
    if (consoleErrors.length || pageErrors.length) throw new Error(`unexpected browser errors: ${JSON.stringify({ consoleErrors, pageErrors })}`);
    const report = {
      status: consoleErrors.length === 0 && pageErrors.length === 0 ? "passed" : "failed",
      generatedAt: new Date().toISOString(),
      runNonce: nonce,
      outputDir: output,
      bundleSha256,
      browser: "Chromium via playwright-cli",
      userAgent: await target.evaluate(() => navigator.userAgent),
      fixture: "08-structured-elements.html",
      viewportCss: { width: 390, height: 844 },
      contractVersion: contract.version,
      layout: contract.meta.layout,
      sourcePages: contract.pages.length,
      elementCounts: counts,
      localResourceRefs: [...icons, ...fallbacks].map(element => element.ref),
      localPixelChecks,
      localResourcesBoundedToOwnRegions: localPixelChecks.length === icons.length + fallbacks.length,
      ordinaryResourceDecoded: ordinaryDecoded,
      legacyWholePageImageBlocks: 0,
      hiddenTextExcluded: true,
      domOrderRetained,
      crossPageImages: crossed.map(e => ({ pageIndex: e.pageIndex, x: e.x, y: e.y, ref: e.ref })),
      crossPageComplement: { sliceH0, vis0, vis1 },
      warnings: captured.warnings,
      consoleErrors,
      pageErrors,
      realXBrowser: "not_run: no physical X Browser device attached",
      realAndroidPdf: "not_run_by_this_browser_check",
      pdfReaderSelection: "not_run_by_this_browser_check",
    };
    const pending = target.waitForEvent("download");
    await target.evaluate(value => {
      const href = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
      const anchor = document.createElement("a");
      anchor.download = "structured-browser-report.json";
      anchor.href = href;
      document.documentElement.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(href), 1000);
    }, report);
    await (await pending).saveAs(`${output}/structured-browser-report.json`);
    return report;
  } finally {
    target.off("console", onConsole);
    target.off("pageerror", onPageError);
    await target.close().catch(() => undefined);
  }
}
