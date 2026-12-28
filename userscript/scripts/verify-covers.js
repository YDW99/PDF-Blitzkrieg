// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
// Cover image resource browser regression. Run scripts/build-test.mjs first.
async page => {
  const injected = (typeof globalThis !== "undefined" && globalThis.__BK_VERIFY_CONFIG__) || {};
  const pageConfig = await page.evaluate(() => window.__BK_VERIFY_CONFIG__ || {}).catch(() => ({}));
  const config = { ...injected, ...pageConfig };
  const nonce = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const output = config.outputDir || `/tmp/pdf-blitzkrieg-verify/${nonce}-covers`;
  const bundlePath = config.bundlePath || (typeof process !== "undefined" && process.env?.BK_VISUAL_BUNDLE_PATH) || "test/.build/visual-browser.js";
  const webp = "UklGRlwAAABXRUJQVlA4IFAAAADwAgCdASoIAAgAAQAcJbACdHIA/ACu/9wA3gAFcK9mKAD+y//qlZ3wEF2ngxpGvz//rUTfgYa8sFS/Rj0E+oXWIf/89u+UGX84+DgL/8JgAA==";
  const avif = "AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAADrbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAAAAAAAOcGl0bQAAAAAAAQAAAB5pbG9jAAAAAEQAAAEAAQAAAAEAAAETAAAAoQAAAChpaW5mAAAAAAABAAAAGmluZmUCAAAAAAEAAGF2MDFDb2xvcgAAAABqaXBycAAAAEtpcGNvAAAAFGlzcGUAAAAAAAAAQAAAACQAAAAQcGl4aQAAAAADCAgIAAAADGF2MUOBAAwAAAAAE2NvbHJuY2x4AAEADQAGgAAAABdpcG1hAAAAAAAAAAEAAQQBAoMEAAAAqW1kYXQSAAoJGBV/jaICGg0IMpEBRXHh4ZlQooovlAAAAtmU62zbNBK3nqOlECeS4T1yEG9jv81RCYVE3hbpklLlUYbco/7imKgKLQ5K9VXMFeXu1GyKy1bAjk0h7XH1GrdfKY9l9lsoYzFXsfxkQTH3HpdaorNsMd5QJadtIP31hs8wVvQh1dsgPNg+w3mjI3sDQFP/lIoJ3ak+PczI4+HRfTo/WA==";
  const counts = { cover: 0, avif: 0, retry: 0, missing: 0 };
  const pageErrors = [];
  const consoleErrors = [];
  const target = await page.context().newPage();
  const onPageError = error => pageErrors.push(String(error));
  const onConsole = message => {
    if (message.type() !== "error") return;
    const combined = `${message.text()} ${(message.location?.() || {}).url || ""}`;
    // Expected 503-then-retry and permanent 404 cover fixtures log network resource failures.
    if (/cdn\.example\.test\/(?:retry|missing)\.webp/.test(combined)) return;
    consoleErrors.push(combined);
  };
  target.on("pageerror", onPageError);
  target.on("console", onConsole);
  const routePattern = "https://cdn.example.test/**";
  const routeHandler = async route => {
    const pathname = new URL(route.request().url()).pathname;
    const headers = { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" };
    if (pathname.endsWith("cover.webp")) {
      counts.cover++;
      return route.fulfill({ status: 200, headers, contentType: "image/webp", body: Buffer.from(webp, "base64") });
    }
    if (pathname.endsWith("cover.avif")) {
      counts.avif++;
      return route.fulfill({ status: 200, headers, contentType: "image/avif", body: Buffer.from(avif, "base64") });
    }
    if (pathname.endsWith("retry.webp")) {
      counts.retry++;
      if (counts.retry === 1) return route.fulfill({ status: 503, headers, body: "temporary" });
      return route.fulfill({ status: 200, headers, contentType: "image/webp", body: Buffer.from(webp, "base64") });
    }
    if (pathname.endsWith("missing.webp")) {
      counts.missing++;
      return route.fulfill({ status: 404, headers, body: "missing" });
    }
    return route.fulfill({ status: 404, headers, body: "unexpected" });
  };

  try {
    const fixtureUrl = config.fixtureUrl || (page.url() && page.url() !== "about:blank" ? page.url() : "");
    if (!fixtureUrl) throw new Error("fixtureUrl is required");
    await target.goto(fixtureUrl, { waitUntil: "load" });
    if ((await target.title()) !== "哔哩哔哩封面资源回归") throw new Error("expected 07-bilibili-covers.html fixture");
    await target.setViewportSize({ width: 390, height: 844 });
    await target.route(routePattern, routeHandler);
    let bundleSha256 = "";
    if (config.bundleUrl) {
      const response = await fetch(config.bundleUrl, { cache: "no-store" });
      if (!response.ok) throw new Error(`bundle fetch failed HTTP ${response.status}`);
      const source = await response.text();
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));
      bundleSha256 = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
      await target.addScriptTag({ content: source });
    } else {
      await target.addScriptTag({ path: bundlePath });
    }

    const placeholder = await target.evaluate(async () => {
      const image = new Image();
      image.src = window.PDFVisual.TRANSPARENT_PIXEL;
      await image.decode();
      return { width: image.naturalWidth, height: image.naturalHeight };
    });
    if (placeholder.width !== 1 || placeholder.height !== 1) throw new Error(`invalid transparent placeholder: ${JSON.stringify(placeholder)}`);
    await target.screenshot({ path: `${output}/covers-source.png`, fullPage: true });
    const captured = await target.evaluate(async () => {
      const result = await window.PDFVisual.captureVisualDocument(document, { maxPages: 1 });
      const ids = ["cover-a", "cover-b", "cover-c", "cover-avif", "cover-retry", "cover-missing"];
      const rectangles = ids.map(id => {
        const rect = document.getElementById(id).getBoundingClientRect();
        return { id, left: rect.left + scrollX, top: rect.top + scrollY, width: rect.width, height: rect.height };
      });
      return { contract: result.contract, warnings: result.warnings, rectangles };
    });
    if (captured.contract.pages.length !== 1) throw new Error(`expected one cover slice, got ${captured.contract.pages.length}`);
    const block = captured.contract.pages[0].blocks[0];
    if (block.textRuns.length === 0) throw new Error("cover fixture lost its text layer");
    if (!captured.warnings.some(text => text.includes("1 个视觉资源地址不可用"))) throw new Error(`unexpected warnings: ${JSON.stringify(captured.warnings)}`);
    if (captured.warnings.some(text => text.includes("页面过长"))) throw new Error(`short fixture was falsely truncated: ${JSON.stringify(captured.warnings)}`);

    const pixels = await target.evaluate(async captured => {
      const block = captured.contract.pages[0].blocks[0];
      const resource = captured.contract.resources[block.ref];
      const image = new Image();
      image.src = `data:${resource.mime};base64,${resource.data}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext("2d", { alpha: false, willReadFrequently: true });
      context.drawImage(image, 0, 0);
      const scaleX = canvas.width / block.sourceWidth;
      const scaleY = canvas.height / block.sourceHeight;
      const results = [];
      for (const rect of captured.rectangles) {
        if (rect.id === "cover-missing") {
          // Map the whole DOM rectangle (inset 2 CSS px to avoid borders) to canvas pixels so the
          // native broken-image icon at top-left 0..16px and any alt text anywhere are included.
          const x0 = Math.max(0, Math.floor(rect.left * scaleX) + 2);
          const y0 = Math.max(0, Math.floor(rect.top * scaleY) + 2);
          const x1 = Math.min(canvas.width, Math.ceil((rect.left + rect.width) * scaleX) - 2);
          const y1 = Math.min(canvas.height, Math.ceil((rect.top + rect.height) * scaleY) - 2);
          const w = Math.max(1, x1 - x0), h = Math.max(1, y1 - y0);
          const data = context.getImageData(x0, y0, w, h).data;
          const histogram = new Map();
          for (let i = 0; i < data.length; i += 4) {
            const key = `${data[i]},${data[i + 1]},${data[i + 2]}`;
            histogram.set(key, (histogram.get(key) || 0) + 1);
          }
          let bgKey = "", bgCount = -1;
          for (const [key, count] of histogram) if (count > bgCount) { bgKey = key; bgCount = count; }
          const bg = bgKey.split(",").map(Number);
          let nonBgPixels = 0;
          for (let i = 0; i < data.length; i += 4) {
            if (Math.max(Math.abs(data[i] - bg[0]), Math.abs(data[i + 1] - bg[1]), Math.abs(data[i + 2] - bg[2])) > 12) nonBgPixels++;
          }
          results.push({ id: rect.id, nonBgPixels, totalPixels: w * h, background: bg });
        } else {
          const x = Math.min(canvas.width - 5, Math.max(2, Math.floor((rect.left + rect.width * 0.25) * scaleX)));
          const y = Math.min(canvas.height - 5, Math.max(2, Math.floor((rect.top + rect.height * 0.25) * scaleY)));
          const data = context.getImageData(x - 2, y - 2, 5, 5).data;
          let red = 0, green = 0, blue = 0, samples = 0;
          for (let index = 0; index < data.length; index += 4) {
            red += data[index]; green += data[index + 1]; blue += data[index + 2];
            samples++;
          }
          results.push({ id: rect.id, red: red / samples, green: green / samples, blue: blue / samples, samples });
        }
      }
      return { mime: resource.mime, width: canvas.width, height: canvas.height, results };
    }, captured);

    let brokenIconOrAltPixels = false;
    let coverColorsOk = true;
    for (const pixel of pixels.results) {
      if (pixel.id === "cover-missing") {
        brokenIconOrAltPixels = pixel.nonBgPixels > 0;
        if (brokenIconOrAltPixels) throw new Error(`failed cover still contains a broken icon or alt text: ${JSON.stringify(pixel)}`);
      } else if (!(pixel.red > 140 && pixel.green < 140 && pixel.blue < 170)) {
        coverColorsOk = false;
        throw new Error(`successful cover has no real colored pixels: ${JSON.stringify(pixel)}`);
      }
    }
    const dedupOk = counts.cover === 1 && counts.avif === 1 && counts.retry === 2 && counts.missing === 1;
    if (!dedupOk) throw new Error(`deduplication/retry budget mismatch: ${JSON.stringify(counts)}`);
    if (pageErrors.length || consoleErrors.length) throw new Error(`browser errors: ${JSON.stringify({ pageErrors, consoleErrors })}`);

    const resource = contractBlockResource(captured);
    function contractBlockResource(cap) { return cap.contract.resources[cap.contract.pages[0].blocks[0].ref]; }
    const pending = target.waitForEvent("download");
    await target.evaluate(({ filename, href }) => {
      const anchor = document.createElement("a");
      anchor.download = filename;
      anchor.href = href;
      document.documentElement.append(anchor);
      anchor.click();
      anchor.remove();
    }, { filename: "covers-slice.jpg", href: `data:${resource.mime};base64,${resource.data}` });
    await (await pending).saveAs(`${output}/covers-slice.jpg`);

    const report = {
      status: "passed",
      generatedAt: new Date().toISOString(),
      runNonce: nonce,
      outputDir: output,
      bundleSha256,
      browser: "Chromium via playwright-cli",
      fixture: "07-bilibili-covers.html",
      placeholder,
      requestCounts: counts,
      coverRequests: counts.cover,
      duplicateCoverRequests: Math.max(0, counts.cover - 1),
      deduplicationBudgetOk: dedupOk,
      retry: { attempts: counts.retry, recovered: counts.retry === 2 },
      avif: { requests: counts.avif, decodedAndNormalized: resource.mime === "image/jpeg" && counts.avif === 1 },
      permanentFailure: {
        requests: counts.missing,
        brokenIconOrAltPixels,
        bounded: captured.contract.pages.length === 1,
      },
      coverColorsOk,
      pixels,
      warnings: captured.warnings,
      textRuns: block.textRuns.length,
      pageErrors,
      consoleErrors,
      realBilibili: "not_run: deterministic local fixture only",
      realXBrowser: "not_run",
      realTampermonkey: "not_run",
      pdfReaderSelection: "not_run_by_this_browser_check",
    };
    const reportDownload = target.waitForEvent("download");
    await target.evaluate(value => {
      const href = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
      const anchor = document.createElement("a");
      anchor.download = "covers-browser-report.json";
      anchor.href = href;
      document.documentElement.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(href), 1000);
    }, report);
    await (await reportDownload).saveAs(`${output}/covers-browser-report.json`);
    return report;
  } finally {
    await target.unroute(routePattern, routeHandler).catch(() => undefined);
    target.off("pageerror", onPageError);
    target.off("console", onConsole);
    await target.close().catch(() => undefined);
  }
}
