// Open 06-portal-visual.html over HTTP, run npm run build, then from userscript/:
// playwright-cli run-code --filename=scripts/verify-workflow.js
async page => {
  await page.unrouteAll();
  const submissions = [];
  const pageErrors = [];
  const consoleErrors = [];
  page.on("pageerror", error => pageErrors.push(String(error)));
  page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => {
    window.__pdfTestValues = {};
    window.__pdfTestMenus = [];
    window.GM_getValue = (key, fallback) => key in window.__pdfTestValues ? window.__pdfTestValues[key] : fallback;
    window.GM_setValue = (key, value) => { window.__pdfTestValues[key] = value; };
    window.GM_registerMenuCommand = (label, callback) => { window.__pdfTestMenus.push({ label, callback }); };
  });
  await page.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.hostname !== "127.0.0.1" || !url.pathname.startsWith("/v1/")) return route.continue();
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type,X-Blitzkrieg-Token",
      "Access-Control-Allow-Private-Network": "true",
      "Content-Type": "application/json"
    };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors, body: "" });
    if (url.pathname === "/v1/health") return route.fulfill({ status: 200, headers: cors, body: JSON.stringify({ ok: true, appVersion: "test", contractVersions: [1] }) });
    if (url.port !== "47500") return route.fulfill({ status: 404, headers: cors, body: "{}" });
    if (!request.headers()["x-blitzkrieg-token"]) return route.fulfill({ status: 401, headers: cors, body: JSON.stringify({ error: "TOKEN_MISMATCH" }) });
    if (url.pathname === "/v1/jobs") return route.fulfill({ status: 200, headers: cors, body: JSON.stringify({ jobs: [] }) });
    if (url.pathname === "/v1/generate" && request.method() === "POST") {
      const contract = request.postDataJSON();
      submissions.push(contract);
      return route.fulfill({ status: 200, headers: cors, body: JSON.stringify({
        id: `mock-${submissions.length}`, state: "COMPLETE", outputUri: "", pages: contract.pages.length,
        completedPages: contract.pages.length, failedPages: 0, warnings: []
      }) });
    }
    return route.fulfill({ status: 404, headers: cors, body: JSON.stringify({ error: "NOT_FOUND" }) });
  });
  const userscriptVersion = await page.evaluate(async () => {
    const response = await fetch("/userscript/dist/Blitzkrieg-Extractor.user.js", { cache: "no-store" });
    const source = await response.text();
    return source.match(/\/\/ @version\s+([^\s]+)/)?.[1] || "";
  });
  if (userscriptVersion !== "0.1.5") throw new Error(`unexpected userscript version: ${userscriptVersion}`);
  await page.addScriptTag({ path: "dist/Blitzkrieg-Extractor.user.js" });
  const menus = await page.evaluate(() => window.__pdfTestMenus.map(item => item.label));
  if (!menus.includes("使用原版网页布局（默认）") || !menus.includes("使用正文重排（文章模式）")) throw new Error("layout menu commands missing");

  const run = async expectedCount => {
    await page.click("#pdf-blitzkrieg-generate");
    await page.waitForFunction(count => {
      const button = document.getElementById("pdf-blitzkrieg-generate");
      return window.__pdfSubmissionsReady === count || (button && /PDF 已生成/.test(button.textContent) && window.__pdfWorkflowRuns === count);
    }, expectedCount, { timeout: 120_000 }).catch(async error => {
      const state = await page.evaluate(() => ({ text: document.getElementById("pdf-blitzkrieg-generate")?.textContent, values: window.__pdfTestValues }));
      throw new Error(`workflow ${expectedCount} did not finish: ${error.message}; ${JSON.stringify(state)}`);
    });
    await page.waitForTimeout(120);
  };
  await page.evaluate(() => {
    window.__pdfWorkflowRuns = 0;
    const observer = new MutationObserver(() => {
      const text = document.getElementById("pdf-blitzkrieg-generate")?.textContent || "";
      if (/PDF 已生成/.test(text)) window.__pdfWorkflowRuns++;
    });
    observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true });
  });

  await run(1);
  if (submissions.length !== 1 || submissions[0].meta.layout !== "visual" || submissions[0].pages.length < 2) throw new Error("default workflow is not multi-page visual capture");
  const visualTextRuns = submissions[0].pages.flatMap(item => item.blocks[0].textRuns || []);
  const visualText = visualTextRuns.map(item => item.text).join("");
  if (!visualTextRuns.length || !visualText.includes("城市门户") || !visualText.includes("Selectable English text")) throw new Error("default visual submission lacks selectable text runs");
  if (submissions[0].pages.some(item => !(item.blocks[0].sourceWidth > 0) || !(item.blocks[0].sourceHeight > 0))) throw new Error("visual source geometry missing");
  if (visualText.includes("隐藏文字绝不可选择")) throw new Error("hidden text entered the workflow submission");
  const visualStatus = await page.locator("#pdf-blitzkrieg-generate").textContent();

  await page.evaluate(() => window.GM_setValue("layoutMode", "article"));
  await run(2);
  if (submissions.length !== 2 || submissions[1].meta.layout !== "article" || submissions[1].pages.length !== 1) throw new Error("article mode did not use the article contract");
  const articleStatus = await page.locator("#pdf-blitzkrieg-generate").textContent();

  await page.evaluate(() => {
    window.GM_setValue("layoutMode", "visual");
    window.HTMLCanvasElement.prototype.getContext = () => null;
  });
  await run(3);
  if (submissions.length !== 3 || submissions[2].meta.layout !== "article") throw new Error("visual failure did not fall back to article mode");
  const fallbackStatus = await page.locator("#pdf-blitzkrieg-generate").textContent();
  if (!fallbackStatus.includes("警告")) throw new Error("article fallback was not visibly marked with a warning");
  if (pageErrors.length || consoleErrors.length) throw new Error(`unexpected browser errors: ${JSON.stringify({ pageErrors, consoleErrors })}`);

  const report = {
    status: "passed",
    browser: "Chromium via playwright-cli",
    userscriptVersion,
    bridge: "mocked HTTP responses; not an Android device test",
    menus,
    visual: { sourcePages: submissions[0].pages.length, textRuns: visualTextRuns.length, selectableTextVerified: true, status: visualStatus },
    article: { sourcePages: submissions[1].pages.length, status: articleStatus },
    fallback: { sourcePages: submissions[2].pages.length, status: fallbackStatus },
    pageErrors,
    consoleErrors,
    realSohu: "not_run", realXBrowser: "not_run"
  };
  const pending = page.waitForEvent("download");
  await page.evaluate(value => {
    const href = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
    const anchor = document.createElement("a");
    anchor.download = "077-v015-workflow.json";
    anchor.href = href;
    document.documentElement.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  }, report);
  await (await pending).saveAs("../verifier/runs/077-v015-workflow.json");
  return report;
}
