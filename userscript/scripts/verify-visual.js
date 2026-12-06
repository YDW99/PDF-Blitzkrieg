// First open test/fixtures/06-portal-visual.html, then run from userscript/:
// playwright-cli run-code --filename=scripts/verify-visual.js
async page => {
  const output = "../verifier/runs";
  const consoleErrors = [];
  const expectedConsoleErrors = [];
  const pageErrors = [];
  let phase = "portal";
  page.on("console", message => {
    if (message.type() === "error") (phase === "resourceFailure" ? expectedConsoleErrors : consoleErrors).push(message.text());
  });
  page.on("pageerror", error => pageErrors.push(String(error)));
  if ((await page.title()) !== "门户视觉布局回归") throw new Error("open 06-portal-visual.html before this check");
  await page.setViewportSize({ width: 390, height: 844 });
  const saveHref = async (filename, href) => {
    const pending = page.waitForEvent("download");
    await page.evaluate(({ filename, href }) => {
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
    const pending = page.waitForEvent("download");
    await page.evaluate(({ filename, value }) => {
      const blob = new Blob([JSON.stringify(value)], { type: "application/json" });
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

  await page.addScriptTag({ path: "dist/visual-browser.js" });
  await page.screenshot({ path: `${output}/076-v015-portal-source.png`, fullPage: true });
  const copyCheck = await page.evaluate(() => {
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
  const captured = await page.evaluate(async () => {
    const result = await window.PDFVisual.captureVisualDocument(document);
    return { contract: result.contract, warnings: result.warnings, images: result.images };
  });
  const contract = captured.contract;
  if (contract.contract !== "pdf-blitzkrieg/page-content" || contract.version !== 1) throw new Error("contract identity mismatch");
  if (contract.meta.layout !== "visual" || captured.images.length !== 0) throw new Error("visual layout not selected");
  if (contract.pages.length < 2) throw new Error(`expected multiple portal slices, got ${contract.pages.length}`);
  const documentRuns = [];
  for (let index = 0; index < contract.pages.length; index++) {
    const sourcePage = contract.pages[index];
    if (sourcePage.blocks.length !== 1) throw new Error(`slice ${index} block count mismatch`);
    const block = sourcePage.blocks[0];
    if (block.type !== "image" || block.ref !== `img://visual-${index}` || block.widthHint !== 499) throw new Error(`slice ${index} block mismatch`);
    if (!(block.sourceWidth > 0) || !(block.sourceHeight > 0) || !Array.isArray(block.textRuns)) throw new Error(`slice ${index} text layer missing`);
    for (const run of block.textRuns) {
      if (!run.text.trim() || run.x < 0 || run.y < 0 || run.width <= 0 || run.height <= 0 ||
        run.x + run.width > block.sourceWidth + 0.5 || run.y + run.height > block.sourceHeight + 0.5) {
        throw new Error(`slice ${index} has invalid text geometry: ${JSON.stringify(run)}`);
      }
      documentRuns.push({ ...run, documentY: block.sourceHeight * 0 + contract.pages.slice(0, index).reduce((sum, item) => sum + item.blocks[0].sourceHeight, 0) + run.y });
    }
    const resource = contract.resources[block.ref];
    if (!resource || resource.mime !== "image/jpeg" || !resource.data) throw new Error(`slice ${index} resource missing`);
    const size = await page.evaluate(data => atob(data).length, resource.data);
    if (size === 0 || size > 5 * 1024 * 1024) throw new Error(`slice ${index} byte limit mismatch`);
    await saveHref(`076-v015-portal-slice-${index + 1}.jpg`, `data:image/jpeg;base64,${resource.data}`);
  }
  const joinedText = documentRuns.map(run => run.text).join("");
  for (const expected of ["城市门户", "热门头条", "焦点头条必须在横幅下方保持原有层级", "Selectable English text", "中文换行文本必须按浏览器实际行框保存"]) {
    if (!joinedText.includes(expected)) throw new Error(`visible text missing from selectable layer: ${expected}`);
  }
  for (const hidden of ["隐藏文字绝不可选择", "无障碍隐藏文字绝不可选择", "布局隐藏文字绝不可选择"]) {
    if (joinedText.includes(hidden)) throw new Error(`hidden text leaked into selectable layer: ${hidden}`);
  }
  if (documentRuns.filter(run => run.text.includes("城市门户")).length !== 1) throw new Error("portal title must occur exactly once");
  const wrappedRuns = documentRuns.filter(run => {
    const center = run.documentY + run.height / 2;
    return center >= copyCheck.top && center <= copyCheck.bottom && run.x < copyCheck.right && run.x + run.width > copyCheck.left;
  });
  if (wrappedRuns.length !== copyCheck.lineBoxes) throw new Error(`wrapped line mismatch: browser=${copyCheck.lineBoxes}, contract=${wrappedRuns.length}`);
  await saveJson("076-v015-portal-contract.json", contract);

  const crossSlice = await page.evaluate(async boundary => {
    const marker = "跨页唯一定位句不得重复";
    const span = document.createElement("span");
    span.textContent = marker;
    span.style.cssText = `position:absolute;left:12px;top:${boundary - 10}px;width:330px;height:20px;line-height:20px;font-size:14px;background:#fff`;
    document.body.append(span);
    const result = await window.PDFVisual.captureVisualDocument(document);
    const matches = [];
    result.contract.pages.forEach((sourcePage, pageIndex) => {
      sourcePage.blocks[0].textRuns.forEach(run => { if (run.text.includes(marker)) matches.push({ pageIndex, run }); });
    });
    span.remove();
    return { marker, matches, warnings: result.warnings };
  }, contract.pages[0].blocks[0].sourceHeight);
  if (crossSlice.matches.length !== 1) throw new Error(`cross-slice line was not assigned exactly once: ${JSON.stringify(crossSlice)}`);

  const textBudget = await page.evaluate(() => {
    const runs = Array.from({ length: 2001 }, (_, index) => ({ text: `预算${index}`, x: 0, y: index * 2, width: 60, height: 2, fontSize: 10, bold: false }));
    return window.PDFVisual.layoutVisualTextRuns(runs, [{ top: 0, height: 5000 }], 390);
  });
  if (!textBudget.truncated || textBudget.slices[0].length !== 2000) throw new Error("visual text budget did not truncate explicitly");

  phase = "resourceFailure";
  const resourceFailure = await page.evaluate(async () => {
    const image = document.createElement("img");
    image.src = "http://127.0.0.1:9/definitely-unavailable.png";
    image.alt = "expected unavailable resource";
    image.style.cssText = "display:block;width:100%;height:60px";
    document.body.append(image);
    const result = await window.PDFVisual.captureVisualDocument(document, { maxPages: 1 });
    return { warnings: result.warnings, pageCount: result.contract.pages.length };
  });
  if (!resourceFailure.warnings.some(text => text.includes("视觉资源地址不可用"))) throw new Error("resource failure warning missing");
  if (!resourceFailure.warnings.some(text => text.includes("文本层已按上限截断"))) throw new Error("text truncation warning missing");

  phase = "failureChecks";
  await page.setContent("<!doctype html><html><body><p style='color:#fff;background:#fff'>white text must not produce a silent blank PDF</p></body></html>");
  await page.addScriptTag({ path: "dist/visual-browser.js" });
  const blankError = await page.evaluate(async () => {
    try { await window.PDFVisual.captureVisualDocument(document); return ""; }
    catch (error) { return error instanceof Error ? error.message : String(error); }
  });
  if (blankError !== "VISUAL_RENDER_FAILED") throw new Error(`blank capture check failed: ${blankError}`);

  const cancellationError = await page.evaluate(async () => {
    try { await window.PDFVisual.captureVisualDocument(document, { shouldCancel: () => true }); return ""; }
    catch (error) { return error instanceof Error ? error.message : String(error); }
  });
  if (cancellationError !== "CANCELLED") throw new Error(`cancellation check failed: ${cancellationError}`);

  const report = {
    status: "passed",
    browser: "Chromium via playwright-cli",
    userAgent: await page.evaluate(() => navigator.userAgent),
    fixture: "06-portal-visual.html",
    viewportCss: { width: 390, height: 844 },
    pages: contract.pages.length,
    layout: contract.meta.layout,
    textRuns: documentRuns.length,
    wrappedLineBoxes: copyCheck.lineBoxes,
    wrappedRuns: wrappedRuns.map(run => run.text),
    hiddenTextExcluded: true,
    crossSlice,
    textBudget: { truncated: textBudget.truncated, acceptedRuns: textBudget.slices[0].length },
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
    pdfReaderSelection: "not_run_by_this_browser_check"
  };
  await saveJson("076-v015-browser-visual.json", report);
  return report;
}
