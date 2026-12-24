// Open test/fixtures/08-structured-elements.html, run npm test, then from userscript/:
// playwright-cli run-code --filename=scripts/verify-structured.js
async page => {
  const output = "../verifier/runs";
  const consoleErrors = [];
  const pageErrors = [];
  page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
  page.on("pageerror", error => pageErrors.push(String(error)));
  if ((await page.title()) !== "结构化元素布局回归") throw new Error("open 08-structured-elements.html before this check");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addScriptTag({ path: "dist/structured-browser.js" });

  const capture = () => page.evaluate(async () => {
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
  if (!(text.indexOf("STRUCT_FIRST") < text.indexOf("STRUCT_SECOND") && text.indexOf("STRUCT_SECOND") < text.indexOf("STRUCT_THIRD") && text.indexOf("STRUCT_THIRD") < text.indexOf("TAIL_TEXT"))) {
    throw new Error("DOM text order was not retained");
  }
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
  for (const element of [...icons, ...fallbacks]) {
    const resource = contract.resources[element.ref];
    if (!resource || resource.mime !== "image/png" || !resource.data) throw new Error(`local resource missing: ${element.ref}`);
    const size = await page.evaluate(async data => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      return { width: image.naturalWidth, height: image.naturalHeight, bytes: atob(data).length };
    }, resource.data);
    if (size.bytes <= 0 || size.bytes > 5 * 1024 * 1024) throw new Error(`local resource size limit mismatch: ${element.ref}`);
    if (size.width > Math.ceil(element.width * 2) + 2 || size.height > Math.ceil(element.height * 2) + 2 ||
      size.width >= layouts[0].sourceWidth * 2 || size.height >= Math.max(...layouts.map(block => block.sourceHeight)) * 2) {
      throw new Error(`local fallback was not bounded to its own region: ${JSON.stringify({ element, size })}`);
    }
  }
  if (!captured.warnings.some(warning => warning.includes("独立局部图像")) || captured.warnings.some(warning => warning.includes("无法读取"))) {
    throw new Error(`unexpected structured fallback warnings: ${JSON.stringify(captured.warnings)}`);
  }

  const firstBoundary = layouts[0].sourceHeight;
  await page.evaluate(async boundary => {
    const source = document.getElementById("ordinary-photo").src;
    const image = document.createElement("img");
    image.id = "cross-page-photo";
    image.alt = "跨页独立图片";
    image.src = source;
    image.style.cssText = `position:absolute;left:250px;top:${boundary - 20}px;width:100px;height:70px;object-fit:cover`;
    document.body.append(image);
    await image.decode();
  }, firstBoundary);
  const crossedCapture = await capture();
  const crossed = [];
  crossedCapture.contract.pages.forEach((sourcePage, pageIndex) => {
    sourcePage.blocks[0].elements.forEach(element => {
      if (element.type === "image" && element.role === "image" && element.width === 100 && element.height === 70) {
        crossed.push({ pageIndex, ...element });
      }
    });
  });
  if (crossed.length !== 2 || crossed[0].pageIndex === crossed[1].pageIndex ||
    crossed.some(element => element.width !== 100 || element.height !== 70)) {
    throw new Error(`cross-page image did not retain one source geometry on two slices: ${JSON.stringify(crossed)}`);
  }
  if (!(crossed[1].y < 0)) throw new Error(`continued image must retain a negative local y on the next slice: ${JSON.stringify(crossed)}`);

  const counts = elements.reduce((result, element) => {
    result[element.type] = (result[element.type] || 0) + 1;
    if (element.type === "image") result[`role:${element.role}`] = (result[`role:${element.role}`] || 0) + 1;
    return result;
  }, {});
  if (consoleErrors.length || pageErrors.length) throw new Error(`unexpected browser errors: ${JSON.stringify({ consoleErrors, pageErrors })}`);
  const report = {
    status: "passed",
    browser: "Chromium via playwright-cli",
    userAgent: await page.evaluate(() => navigator.userAgent),
    fixture: "08-structured-elements.html",
    viewportCss: { width: 390, height: 844 },
    contractVersion: contract.version,
    layout: contract.meta.layout,
    sourcePages: contract.pages.length,
    elementCounts: counts,
    localResourceRefs: [...icons, ...fallbacks].map(element => element.ref),
    localResourcesBoundedToOwnRegions: true,
    legacyWholePageImageBlocks: 0,
    hiddenTextExcluded: true,
    domOrderRetained: true,
    crossPageImages: crossed,
    warnings: captured.warnings,
    consoleErrors,
    pageErrors,
    realXBrowser: "not_run: no physical X Browser device attached",
    realAndroidPdf: "not_run_by_this_browser_check",
    pdfReaderSelection: "not_run_by_this_browser_check"
  };
  const pending = page.waitForEvent("download");
  await page.evaluate(value => {
    const href = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
    const anchor = document.createElement("a");
    anchor.download = "structured-browser.json";
    anchor.href = href;
    document.documentElement.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  }, report);
  await (await pending).saveAs(`${output}/structured-browser.json`);
  return report;
}
