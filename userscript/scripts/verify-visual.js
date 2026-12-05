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
  await page.screenshot({ path: `${output}/070-v014-portal-source.png`, fullPage: true });
  const captured = await page.evaluate(async () => {
    const result = await window.PDFVisual.captureVisualDocument(document);
    return { contract: result.contract, warnings: result.warnings, images: result.images };
  });
  const contract = captured.contract;
  if (contract.contract !== "pdf-blitzkrieg/page-content" || contract.version !== 1) throw new Error("contract identity mismatch");
  if (contract.meta.layout !== "visual" || captured.images.length !== 0) throw new Error("visual layout not selected");
  if (contract.pages.length < 2) throw new Error(`expected multiple portal slices, got ${contract.pages.length}`);
  for (let index = 0; index < contract.pages.length; index++) {
    const sourcePage = contract.pages[index];
    if (sourcePage.blocks.length !== 1) throw new Error(`slice ${index} block count mismatch`);
    const block = sourcePage.blocks[0];
    if (block.type !== "image" || block.ref !== `img://visual-${index}` || block.widthHint !== 499) throw new Error(`slice ${index} block mismatch`);
    const resource = contract.resources[block.ref];
    if (!resource || resource.mime !== "image/jpeg" || !resource.data) throw new Error(`slice ${index} resource missing`);
    const size = await page.evaluate(data => {
      const binary = atob(data);
      return binary.length;
    }, resource.data);
    if (size === 0 || size > 5 * 1024 * 1024) throw new Error(`slice ${index} byte limit mismatch`);
    await saveHref(`070-v014-portal-slice-${index + 1}.jpg`, `data:image/jpeg;base64,${resource.data}`);
  }
  await saveJson("070-v014-portal-contract.json", contract);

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
    fixture: "06-portal-visual.html",
    viewportCss: { width: 390, height: 844 },
    pages: contract.pages.length,
    layout: contract.meta.layout,
    warnings: captured.warnings,
    resourceFailure,
    blankError,
    cancellationError,
    consoleErrors,
    expectedConsoleErrors,
    pageErrors,
    realSohu: "not_run: m.sohu.com redirects to /limit/ in this environment",
    realXBrowser: "not_run: no physical X Browser device attached"
  };
  await saveJson("070-v014-browser-visual.json", report);
  return report;
}
