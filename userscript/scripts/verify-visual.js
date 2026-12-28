// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
// Visual browser regression. Run build-test first, then via playwright-cli:
// playwright-cli run-code --filename=scripts/verify-visual.js
// Optional config via globalThis.__BK_VERIFY_CONFIG__ / window.__BK_VERIFY_CONFIG__:
// { fixtureUrl, bundlePath, bundleUrl, outputDir, expectedWidthHint }
async page => {
  const injected = (typeof globalThis !== "undefined" && globalThis.__BK_VERIFY_CONFIG__) || {};
  const pageConfig = await page.evaluate(() => window.__BK_VERIFY_CONFIG__ || {}).catch(() => ({}));
  const config = { ...injected, ...pageConfig };
  const nonce = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const output = config.outputDir || `/tmp/pdf-blitzkrieg-verify/${nonce}-visual`;
  const bundlePath = config.bundlePath || (typeof process !== "undefined" && process.env?.BK_VISUAL_BUNDLE_PATH) || "test/.build/visual-browser.js";
  const target = await page.context().newPage();
  const consoleErrors = [];
  const expectedConsoleErrors = [];
  const pageErrors = [];
  let phase = "portal";
  const onConsole = message => {
    if (message.type() !== "error") return;
    const combined = `${message.text()} ${message.location ? (message.location() || {}).url || "" : ""}`;
    if (phase === "resourceFailure" && /127\.0\.0\.1:9/.test(combined)) expectedConsoleErrors.push(combined);
    else consoleErrors.push(combined);
  };
  const onPageError = error => pageErrors.push(String(error));
  target.on("console", onConsole);
  target.on("pageerror", onPageError);

  const saveHref = async (filename, href) => {
    const pending = target.waitForEvent("download");
    await target.evaluate(({ filename, href }) => {
      const anchor = document.createElement("a");
      anchor.download = filename;
      anchor.href = href;
      document.documentElement.append(anchor);
      anchor.click();
      anchor.remove();
    }, { filename, href });
    await (await pending).saveAs(`${output}/${filename}`);
  };
  const saveJson = async (filename, value) => {
    const pending = target.waitForEvent("download");
    await target.evaluate(({ filename, value }) => {
      const blob = new Blob([JSON.stringify(value, null, 2)], { type: "application/json" });
      const href = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.download = filename;
      anchor.href = href;
      document.documentElement.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(href), 1000);
    }, { filename, value });
    await (await pending).saveAs(`${output}/${filename}`);
  };
  const sha256Hex = async text => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
  };
  const loadBundle = async () => {
    if (config.bundleUrl) {
      const response = await fetch(config.bundleUrl, { cache: "no-store" });
      if (!response.ok) throw new Error(`bundle fetch failed HTTP ${response.status}`);
      const source = await response.text();
      await target.addScriptTag({ content: source });
      return sha256Hex(source);
    }
    const handle = await target.addScriptTag({ path: bundlePath });
    const source = await handle.evaluate(el => el.textContent || "");
    return sha256Hex(source);
  };

  try {
    const fixtureUrl = config.fixtureUrl || (page.url() && page.url() !== "about:blank" ? page.url() : "");
    if (!fixtureUrl) throw new Error("fixtureUrl is required");
    await target.goto(fixtureUrl, { waitUntil: "load" });
    if ((await target.title()) !== "门户视觉布局回归") throw new Error("expected 06-portal-visual.html fixture");
    await target.setViewportSize({ width: 390, height: 844 });
    const bundleSha256 = await loadBundle();
    await target.screenshot({ path: `${output}/portal-visual-source.png`, fullPage: true });

    const copyCheck = await target.evaluate(() => {
      const element = document.querySelector(".copy-check");
      const range = document.createRange();
      range.selectNodeContents(element);
      const rect = element.getBoundingClientRect();
      return {
        left: rect.left + scrollX, right: rect.right + scrollX,
        top: rect.top + scrollY, bottom: rect.bottom + scrollY,
        lineBoxes: Array.from(range.getClientRects()).filter(item => item.width > 0 && item.height > 0).length,
      };
    });
    if (copyCheck.lineBoxes < 2) throw new Error("copy-check fixture did not actually wrap in Chromium");
    const captured = await target.evaluate(async () => {
      const result = await window.PDFVisual.captureVisualDocument(document);
      return { contract: result.contract, warnings: result.warnings, images: result.images };
    });
    const contract = captured.contract;
    if (contract.contract !== "pdf-blitzkrieg/page-content" || contract.version !== 1) throw new Error("contract identity mismatch");
    if (contract.meta.layout !== "visual" || captured.images.length !== 0) throw new Error("visual layout not selected");
    if (contract.pages.length < 2) throw new Error(`expected multiple portal slices, got ${contract.pages.length}`);
    const documentRuns = [];
    let expectedDocumentTop = 0;
    const expectedWidthHint = config.expectedWidthHint || 499;
    for (let index = 0; index < contract.pages.length; index++) {
      const sourcePage = contract.pages[index];
      if (sourcePage.blocks.length !== 1) throw new Error(`slice ${index} block count mismatch`);
      const block = sourcePage.blocks[0];
      if (block.type !== "image" || block.ref !== `img://visual-${index}` ||
        block.widthHint !== expectedWidthHint || !Number.isInteger(block.widthHint) || block.widthHint < 16 || block.widthHint > 8192) {
        throw new Error(`slice ${index} block/widthHint mismatch: ${block.widthHint} expected ${expectedWidthHint}`);
      }
      if (!(block.sourceWidth > 0) || !(block.sourceHeight > 0) || !Array.isArray(block.textRuns)) throw new Error(`slice ${index} text layer missing`);
      for (const run of block.textRuns) {
        if (!run.text.trim() || run.x < 0 || run.y < 0 || run.width <= 0 || run.height <= 0 ||
          run.x + run.width > block.sourceWidth + 0.5 || run.y + run.height > block.sourceHeight + 0.5) {
          throw new Error(`slice ${index} has invalid text geometry: ${JSON.stringify(run)}`);
        }
        documentRuns.push({ ...run, documentY: expectedDocumentTop + run.y });
      }
      expectedDocumentTop += block.sourceHeight;
      const resource = contract.resources[block.ref];
      if (!resource || resource.mime !== "image/jpeg" || !resource.data) throw new Error(`slice ${index} resource missing`);
      const size = await target.evaluate(data => atob(data).length, resource.data);
      if (size === 0 || size > 5 * 1024 * 1024) throw new Error(`slice ${index} byte limit mismatch`);
      await saveHref(`portal-visual-slice-${index + 1}.jpg`, `data:image/jpeg;base64,${resource.data}`);
    }
    const joinedText = documentRuns.map(run => run.text).join("");
    for (const expected of ["城市门户", "热门头条", "焦点头条必须在横幅下方保持原有层级", "Selectable English text", "中文换行文本必须按浏览器实际行框保存"]) {
      if (!joinedText.includes(expected)) throw new Error(`visible text missing from selectable layer: ${expected}`);
    }
    for (const hidden of ["隐藏文字绝不可选择", "无障碍隐藏文字绝不可选择", "布局隐藏文字绝不可选择"]) {
      if (joinedText.includes(hidden)) throw new Error(`hidden text leaked into selectable layer: ${hidden}`);
    }
    const hiddenTextExcluded = !joinedText.includes("隐藏文字绝不可选择") && !joinedText.includes("无障碍隐藏文字绝不可选择");
    if (documentRuns.filter(run => run.text.includes("城市门户")).length !== 1) throw new Error("portal title must occur exactly once");
    const wrappedRuns = documentRuns.filter(run => {
      const center = run.documentY + run.height / 2;
      return center >= copyCheck.top && center <= copyCheck.bottom && run.x < copyCheck.right && run.x + run.width > copyCheck.left;
    });
    if (wrappedRuns.length !== copyCheck.lineBoxes) throw new Error(`wrapped line mismatch: browser=${copyCheck.lineBoxes}, contract=${wrappedRuns.length}`);
    await saveJson("portal-visual-contract.json", contract);

    const crossSlice = await target.evaluate(async boundary => {
      const marker = "跨页唯一定位句不得重复";
      const span = document.createElement("span");
      span.id = "cross-slice-marker-test";
      span.textContent = marker;
      span.style.cssText = `position:absolute;left:12px;top:${boundary - 10}px;width:330px;height:20px;line-height:20px;font-size:14px;background:#fff`;
      document.body.append(span);
      try {
        const result = await window.PDFVisual.captureVisualDocument(document);
        let totalOccurrences = 0;
        const matches = [];
        result.contract.pages.forEach((sourcePage, pageIndex) => {
          sourcePage.blocks[0].textRuns.forEach(run => {
            const occurrences = run.text.split(marker).length - 1;
            totalOccurrences += occurrences;
            if (occurrences) matches.push({ pageIndex, run, occurrences });
          });
        });
        return { marker, matches, totalOccurrences, warnings: result.warnings };
      } finally {
        span.remove();
      }
    }, contract.pages[0].blocks[0].sourceHeight);
    if (crossSlice.totalOccurrences !== 1 || crossSlice.matches.length !== 1) {
      throw new Error(`cross-slice line was not assigned exactly once: ${JSON.stringify({ totalOccurrences: crossSlice.totalOccurrences, matchCount: crossSlice.matches.length })}`);
    }
    if (await target.evaluate(() => Boolean(document.getElementById("cross-slice-marker-test")))) throw new Error("cross-slice marker DOM leaked");

    const textBudget = await target.evaluate(() => {
      const budget = window.PDFVisual.MAX_VISUAL_TEXT_RUNS_PER_SLICE;
      if (!Number.isInteger(budget) || budget < 1) throw new Error("visual text run budget constant not exported");
      const runs = Array.from({ length: budget + 1 }, (_, index) => ({ text: `预算${index}`, x: 0, y: index * 2, width: 60, height: 2, fontSize: 10, bold: false }));
      return { budget, result: window.PDFVisual.layoutVisualTextRuns(runs, [{ top: 0, height: budget * 3 + 100 }], 390) };
    });
    if (!textBudget.result.truncated || textBudget.result.slices[0].length !== textBudget.budget) throw new Error("visual text budget did not truncate explicitly");

    phase = "resourceFailure";
    const resourceFailure = await target.evaluate(async () => {
      const image = document.createElement("img");
      image.src = "http://127.0.0.1:9/definitely-unavailable.png";
      image.alt = "expected unavailable resource";
      image.style.cssText = "display:block;width:100%;height:60px";
      document.body.append(image);
      try {
        const result = await window.PDFVisual.captureVisualDocument(document, { maxPages: 1 });
        return { warnings: result.warnings, pageCount: result.contract.pages.length };
      } finally {
        image.remove();
      }
    });
    if (!resourceFailure.warnings.some(text => text.includes("视觉资源地址不可用"))) throw new Error("resource failure warning missing");
    if (!resourceFailure.warnings.some(text => text.includes("文本层已按上限截断"))) throw new Error("text truncation warning missing");

    phase = "failureChecks";
    await target.setContent("<!doctype html><html><body><p style='color:#fff;background:#fff'>white text must not produce a silent blank PDF</p></body></html>");
    await loadBundle();
    const blankError = await target.evaluate(async () => {
      try { await window.PDFVisual.captureVisualDocument(document); return ""; }
      catch (error) { return error instanceof Error ? error.message : String(error); }
    });
    if (blankError !== "VISUAL_RENDER_FAILED") throw new Error(`blank capture check failed: ${blankError}`);

    const cancellationError = await target.evaluate(async () => {
      try { await window.PDFVisual.captureVisualDocument(document, { shouldCancel: () => true }); return ""; }
      catch (error) { return error instanceof Error ? error.message : String(error); }
    });
    if (cancellationError !== "CANCELLED") throw new Error(`cancellation check failed: ${cancellationError}`);

    if (consoleErrors.length || pageErrors.length) {
      throw new Error(`Unexpected console/page errors: ${JSON.stringify({ consoleErrors, pageErrors })}`);
    }
    const report = {
      status: (consoleErrors.length === 0 && pageErrors.length === 0) ? "passed" : "failed",
      generatedAt: new Date().toISOString(),
      runNonce: nonce,
      outputDir: output,
      bundleSha256,
      browser: "Chromium via playwright-cli",
      userAgent: await target.evaluate(() => navigator.userAgent),
      fixture: "06-portal-visual.html",
      viewportCss: { width: 390, height: 844 },
      pages: contract.pages.length,
      layout: contract.meta.layout,
      widthHintChecked: expectedWidthHint,
      textRuns: documentRuns.length,
      wrappedLineBoxes: copyCheck.lineBoxes,
      wrappedRuns: wrappedRuns.map(run => run.text),
      hiddenTextExcluded,
      crossSlice: { totalOccurrences: crossSlice.totalOccurrences, matchPages: crossSlice.matches.map(m => m.pageIndex) },
      textBudget: { budget: textBudget.budget, truncated: textBudget.result.truncated, acceptedRuns: textBudget.result.slices[0].length },
      warnings: captured.warnings,
      resourceFailure,
      blankError,
      cancellationError,
      consoleErrors,
      expectedConsoleErrors,
      pageErrors,
      realSohu: "not_run: m.sohu.com redirects to /limit/ in this environment",
      realBilibili: "not_run",
      realXBrowser: "not_run: no physical X Browser device attached",
      realAndroidTextExtraction: "not_run_by_this_browser_check",
      pdfReaderSelection: "not_run_by_this_browser_check",
    };
    await saveJson("visual-browser-report.json", report);
    return report;
  } finally {
    target.off("console", onConsole);
    target.off("pageerror", onPageError);
    await target.close().catch(() => undefined);
  }
}
