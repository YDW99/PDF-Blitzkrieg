// Open test/fixtures/07-bilibili-covers.html, run scripts/build-test.mjs, then:
// playwright-cli run-code --filename=scripts/verify-covers.js
async page => {
  const output = "../verifier/runs";
  const webp = "UklGRlwAAABXRUJQVlA4IFAAAADwAgCdASoIAAgAAQAcJbACdHIA/ACu/9wA3gAFcK9mKAD+y//qlZ3wEF2ngxpGvz//rUTfgYa8sFS/Rj0E+oXWIf/89u+UGX84+DgL/8JgAA==";
  const avif = "AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAADrbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAAAAAAAOcGl0bQAAAAAAAQAAAB5pbG9jAAAAAEQAAAEAAQAAAAEAAAETAAAAoQAAAChpaW5mAAAAAAABAAAAGmluZmUCAAAAAAEAAGF2MDFDb2xvcgAAAABqaXBycAAAAEtpcGNvAAAAFGlzcGUAAAAAAAAAQAAAACQAAAAQcGl4aQAAAAADCAgIAAAADGF2MUOBAAwAAAAAE2NvbHJuY2x4AAEADQAGgAAAABdpcG1hAAAAAAAAAAEAAQQBAoMEAAAAqW1kYXQSAAoJGBV/jaICGg0IMpEBRXHh4ZlQooovlAAAAtmU62zbNBK3nqOlECeS4T1yEG9jv81RCYVE3hbpklLlUYbco/7imKgKLQ5K9VXMFeXu1GyKy1bAjk0h7XH1GrdfKY9l9lsoYzFXsfxkQTH3HpdaorNsMd5QJadtIP31hs8wVvQh1dsgPNg+w3mjI3sDQFP/lIoJ3ak+PczI4+HRfTo/WA==";
  const counts = { cover: 0, avif: 0, retry: 0, missing: 0 };
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(String(error)));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("https://cdn.example.test/**", async route => {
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
  });
  await page.addScriptTag({ path: "dist/visual-browser.js" });
  const placeholder = await page.evaluate(async () => {
    const image = new Image();
    image.src = window.PDFVisual.TRANSPARENT_PIXEL;
    await image.decode();
    return { width: image.naturalWidth, height: image.naturalHeight };
  });
  if (placeholder.width !== 1 || placeholder.height !== 1) throw new Error(`invalid transparent placeholder: ${JSON.stringify(placeholder)}`);
  await page.screenshot({ path: `${output}/116-v016-bilibili-cover-source.png`, fullPage: true });
  const captured = await page.evaluate(async () => {
    const result = await window.PDFVisual.captureVisualDocument(document, { maxPages: 1 });
    const ids = ["cover-a", "cover-b", "cover-c", "cover-avif", "cover-retry", "cover-missing"];
    const rectangles = ids.map(id => {
      const rect = document.getElementById(id).getBoundingClientRect();
      return { id, left: rect.left + scrollX, top: rect.top + scrollY, width: rect.width, height: rect.height };
    });
    return { contract: result.contract, warnings: result.warnings, rectangles };
  });
  if (captured.contract.pages.length !== 1) throw new Error(`expected one cover slice, got ${captured.contract.pages.length}`);
  if (captured.contract.pages[0].blocks[0].textRuns.length === 0) throw new Error("cover fixture lost its text layer");
  if (!captured.warnings.some(text => text.includes("1 个视觉资源地址不可用"))) throw new Error(`unexpected warnings: ${JSON.stringify(captured.warnings)}`);
  if (captured.warnings.some(text => text.includes("页面过长"))) throw new Error(`short fixture was falsely truncated: ${JSON.stringify(captured.warnings)}`);
  const pixels = await page.evaluate(async captured => {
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
      const x = Math.floor((rect.left + rect.width * 0.25) * scaleX);
      const y = Math.floor((rect.top + rect.height * 0.25) * scaleY);
      const data = context.getImageData(x - 2, y - 2, 5, 5).data;
      let red = 0, green = 0, blue = 0, dark = 0, samples = 0;
      for (let index = 0; index < data.length; index += 4) {
        red += data[index]; green += data[index + 1]; blue += data[index + 2];
        if (data[index] < 100 && data[index + 1] < 100 && data[index + 2] < 100) dark++;
        samples++;
      }
      results.push({ id: rect.id, red: red / samples, green: green / samples, blue: blue / samples, dark, samples });
    }
    return { mime: resource.mime, width: canvas.width, height: canvas.height, results };
  }, captured);
  for (const pixel of pixels.results) {
    if (pixel.id === "cover-missing") {
      if (pixel.dark !== 0 || pixel.red < 200 || pixel.green < 200 || pixel.blue < 200) {
        throw new Error(`failed cover still contains a broken icon or alt text: ${JSON.stringify(pixel)}`);
      }
    } else if (!(pixel.red > 140 && pixel.green < 140 && pixel.blue < 170)) {
      throw new Error(`successful cover has no real colored pixels: ${JSON.stringify(pixel)}`);
    }
  }
  if (counts.cover !== 1 || counts.avif !== 1 || counts.retry !== 2 || counts.missing !== 1) {
    throw new Error(`deduplication/retry budget mismatch: ${JSON.stringify(counts)}`);
  }
  if (pageErrors.length) throw new Error(`browser errors: ${JSON.stringify(pageErrors)}`);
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
  const block = captured.contract.pages[0].blocks[0];
  const resource = captured.contract.resources[block.ref];
  await saveHref("116-v016-bilibili-cover-slice.jpg", `data:${resource.mime};base64,${resource.data}`);
  const report = {
    status: "passed",
    browser: "Chromium via playwright-cli",
    fixture: "07-bilibili-covers.html",
    placeholder,
    requestCounts: counts,
    duplicateCoverRequests: counts.cover,
    retry: { attempts: counts.retry, recovered: true },
    avif: { requests: counts.avif, decodedAndNormalized: true },
    permanentFailure: { requests: counts.missing, brokenIconOrAltPixels: false, bounded: true },
    pixels,
    warnings: captured.warnings,
    textRuns: block.textRuns.length,
    pageErrors,
    realBilibili: "not_run: deterministic local fixture only",
    realXBrowser: "not_run",
    realTampermonkey: "not_run",
    pdfReaderSelection: "not_run_by_this_browser_check"
  };
  const pending = page.waitForEvent("download");
  await page.evaluate(value => {
    const href = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
    const anchor = document.createElement("a");
    anchor.download = "116-v016-bilibili-cover-verification.json";
    anchor.href = href;
    document.documentElement.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  }, report);
  await (await pending).saveAs(`${output}/116-v016-bilibili-cover-verification.json`);
  return report;
}
