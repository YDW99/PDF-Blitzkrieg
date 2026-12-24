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
    if (url.pathname === "/v1/health") return route.fulfill({ status: 200, headers: cors, body: JSON.stringify({ ok: true, appVersion: "test", contractVersions: [1, 2, 3] }) });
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
  const userscript = await page.evaluate(async () => {
    const response = await fetch("/userscript/dist/Blitzkrieg-Extractor.user.js", { cache: "no-store" });
    const source = await response.text();
    return {
      version: source.match(/\/\/ @version\s+([^\s]+)/)?.[1] || "",
      source
    };
  });
  const userscriptVersion = userscript.version;
  if (userscriptVersion !== "0.3.0") throw new Error(`unexpected userscript version: ${userscriptVersion}`);
  await page.addScriptTag({ content: userscript.source });
  const menus = await page.evaluate(() => window.__pdfTestMenus.map(item => item.label));
  if (!menus.includes("使用元素保真布局（默认）") || !menus.includes("使用整页快照（兼容模式）") ||
    !menus.includes("使用正文重排（文章模式）") || !menus.includes("打印选项（纸张／方向／边距／页范围）")) {
    throw new Error("layout or print menu commands missing");
  }

  await page.evaluate(() => {
    window.__pdfAlerts = [];
    window.alert = message => window.__pdfAlerts.push(String(message));
    const menu = window.__pdfTestMenus.find(item => item.label === "打印选项（纸张／方向／边距／页范围）");
    const before = JSON.stringify(window.__pdfTestValues);
    const invalidAnswers = ["tabloid", "portrait", "default", "all"];
    window.prompt = () => invalidAnswers.shift() ?? null;
    menu.callback();
    if (JSON.stringify(window.__pdfTestValues) !== before || !window.__pdfAlerts.at(-1).includes("设置无效")) {
      throw new Error("invalid paper was silently accepted or partially saved");
    }
    const validAnswers = ["letter", "landscape", "10,20,30,40", "1-2"];
    window.prompt = () => validAnswers.shift() ?? null;
    menu.callback();
    const values = window.__pdfTestValues;
    if (values.printPaper !== "letter" || values.printOrientation !== "landscape" ||
      values.printMargins !== "10,20,30,40" || values.printPageRange !== "1-2") {
      throw new Error(`valid print options were not saved: ${JSON.stringify(values)}`);
    }

    const style = document.createElement("style");
    style.textContent = "a{color:inherit;text-decoration:none}";
    document.head.append(style);
    const target = document.querySelector(".timeline h2");
    target.id = "workflow-target";
    const hero = document.querySelector(".hero h2");
    const internal = document.createElement("a");
    internal.href = "#workflow-target";
    internal.textContent = hero.textContent;
    hero.replaceChildren(internal);
    const copy = document.querySelector(".copy-check");
    const external = document.createElement("a");
    external.href = "https://example.test/workflow?q=PDF%20Blitzkrieg";
    external.textContent = copy.textContent;
    copy.replaceChildren(external);
  });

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
  const structured = submissions[0];
  if (submissions.length !== 1 || structured.version !== 3 || structured.meta.layout !== "structured" || structured.pages.length < 2) {
    throw new Error("default workflow is not multi-page structured capture");
  }
  if (structured.pages.some(item => item.blocks.length !== 1 || item.blocks[0].type !== "layout" || !Array.isArray(item.blocks[0].elements))) {
    throw new Error("default workflow emitted a non-layout block");
  }
  const structuredElements = structured.pages.flatMap(item => item.blocks[0].elements);
  const structuredText = structuredElements.filter(item => item.type === "text").map(item => item.text).join("");
  if (!structuredText.includes("城市门户") || !structuredText.includes("Selectable English text")) throw new Error("structured submission lacks selectable text elements");
  if (structuredText.includes("隐藏文字绝不可选择")) throw new Error("hidden text entered the structured workflow submission");
  if (!structuredElements.some(item => item.type === "rect") || !structuredElements.some(item => item.type === "image" && item.role === "image") ||
    !structuredElements.some(item => item.type === "image" && item.role === "fallback")) throw new Error("structured decoration, image or local fallback missing");
  const ordinaryRefs = new Set(structuredElements.filter(item => item.type === "image" && item.role === "image").map(item => item.ref));
  if (ordinaryRefs.size !== 1 || !structured.resources[ordinaryRefs.values().next().value]) throw new Error("ordinary image resources were not deduplicated and materialized");
  const expectedPrint = {
    paper: "letter", orientation: "landscape",
    margins: { top: 10, right: 20, bottom: 30, left: 40 }, pageRange: "1-2"
  };
  if (JSON.stringify(structured.meta.print) !== JSON.stringify(expectedPrint)) {
    throw new Error(`structured print options mismatch: ${JSON.stringify(structured.meta.print)}`);
  }
  const structuredLayouts = structured.pages.map(item => item.blocks[0]);
  const structuredLinks = structuredLayouts.flatMap(item => item.links || []);
  const destinations = structuredLayouts.flatMap(item => item.destinations || []);
  const uriLinks = structuredLinks.filter(item => item.action?.type === "uri");
  const goToLinks = structuredLinks.filter(item => item.action?.type === "goto");
  if (!uriLinks.some(item => item.action.uri === "https://example.test/workflow?q=PDF%20Blitzkrieg") ||
    !goToLinks.length || !destinations.length ||
    !goToLinks.every(item => destinations.some(target => target.id === item.action.destination)) ||
    !structuredLinks.every(item => Array.isArray(item.fragments) && item.fragments.length > 0)) {
    throw new Error("external, internal or per-fragment structured link evidence is missing");
  }
  const structuredStatus = await page.locator("#pdf-blitzkrieg-generate").textContent();
  if (!structuredStatus.includes("元素保真")) throw new Error(`structured status label missing: ${structuredStatus}`);

  await page.evaluate(() => window.GM_setValue("layoutMode", "article"));
  await run(2);
  if (submissions.length !== 2 || submissions[1].meta.layout !== "article" || submissions[1].pages.length !== 1) throw new Error("article mode did not use the article contract");
  const articleStatus = await page.locator("#pdf-blitzkrieg-generate").textContent();

  await page.evaluate(() => window.GM_setValue("layoutMode", "visual"));
  await run(3);
  if (submissions.length !== 3 || submissions[2].version !== 1 || submissions[2].meta.layout !== "visual" ||
    submissions[2].pages.some(item => item.blocks[0].type !== "image")) throw new Error("explicit visual compatibility mode did not use the v1 snapshot contract");
  const visualStatus = await page.locator("#pdf-blitzkrieg-generate").textContent();

  await page.evaluate(() => { window.HTMLCanvasElement.prototype.getContext = () => null; });
  await run(4);
  if (submissions.length !== 4 || submissions[3].meta.layout !== "article") throw new Error("visual failure did not fall back to article mode");
  if (!submissions.every(item => JSON.stringify(item.meta.print) === JSON.stringify(expectedPrint))) {
    throw new Error("structured, article, visual and fallback did not share the same print options");
  }
  const fallbackStatus = await page.locator("#pdf-blitzkrieg-generate").textContent();
  if (!fallbackStatus.includes("警告")) throw new Error("article fallback was not visibly marked with a warning");
  if (pageErrors.length || consoleErrors.length) throw new Error(`unexpected browser errors: ${JSON.stringify({ pageErrors, consoleErrors })}`);

  const report = {
    status: "passed",
    browser: "Chromium via playwright-cli",
    userscriptVersion,
    bridge: "mocked HTTP responses; not an Android device test",
    menus,
    printOptionsByMode: {
      structured: submissions[0].meta.print,
      article: submissions[1].meta.print,
      visualCompatibility: submissions[2].meta.print,
      fallback: submissions[3].meta.print
    },
    structured: {
      contractVersion: structured.version, sourcePages: structured.pages.length,
      textElements: structuredElements.filter(item => item.type === "text").length,
      rectElements: structuredElements.filter(item => item.type === "rect").length,
      imageElements: structuredElements.filter(item => item.type === "image").length,
      ordinaryResourceCount: ordinaryRefs.size, status: structuredStatus,
      printOptions: structured.meta.print,
      uriLinks: uriLinks.length, goToLinks: goToLinks.length,
      linkFragments: structuredLinks.reduce((sum, item) => sum + item.fragments.length, 0),
      destinations: destinations.length, invalidPaperRejected: true
    },
    article: { sourcePages: submissions[1].pages.length, status: articleStatus },
    visualCompatibility: { contractVersion: submissions[2].version, sourcePages: submissions[2].pages.length, status: visualStatus },
    fallback: { sourcePages: submissions[3].pages.length, status: fallbackStatus },
    pageErrors,
    consoleErrors,
    realSohu: "not_run", realXBrowser: "not_run"
  };
  const pending = page.waitForEvent("download");
  await page.evaluate(value => {
    const href = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
    const anchor = document.createElement("a");
    anchor.download = "v030-workflow.json";
    anchor.href = href;
    document.documentElement.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  }, report);
  await (await pending).saveAs("../verifier/runs/v030-workflow.json");
  return report;
}
