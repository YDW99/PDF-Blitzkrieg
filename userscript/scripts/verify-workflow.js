// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
// Full userscript workflow over mocked HTTP bridge. Not an Android device test.
// Open 06-portal-visual.html over HTTP (or pass fixtureUrl via __BK_VERIFY_CONFIG__) and run build.
async page => {
  const injected = (typeof globalThis !== "undefined" && globalThis.__BK_VERIFY_CONFIG__) || {};
  const pageConfig = await page.evaluate(() => window.__BK_VERIFY_CONFIG__ || {}).catch(() => ({}));
  const config = { ...injected, ...pageConfig };
  const nonce = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const output = config.outputDir || `/tmp/pdf-blitzkrieg-verify/${nonce}-workflow`;
  const userscriptPath = config.userscriptPath || (typeof process !== "undefined" && process.env?.BK_USERSCRIPT_PATH) || "dist/Blitzkrieg-Extractor.user.js";
  const target = await page.context().newPage();
  const submissions = [];
  let postAttempts = 0;
  let bridgeToken = "initial-token-" + "a".repeat(32);
  let mockMode = "normal";
  let allowBusyConsoleError = false;
  let allowTrustedUnavailableConsoleError = false;
  let phase = "normal";
  const jobs = new Map();
  let jobSeq = 0;
  const pageErrors = [];
  const consoleErrors = [];
  const downloads = [];
  const routePattern = "**/*";
  const onPageError = error => pageErrors.push(String(error));
  const onConsole = message => {
    if (message.type() !== "error") return;
    const text = `${message.text()} ${(message.location?.() || {}).url || ""}`;
    if (phase === "authProbe" && /status of 401/.test(text)) return;
    if (allowBusyConsoleError && (/PDF Blitzkrieg.*BUSY/.test(text) || /status of 409/.test(text))) return;
    if (allowTrustedUnavailableConsoleError && /TRUSTED_SURFACE_UNAVAILABLE/.test(text)) return;
    consoleErrors.push(text);
  };
  const onDownload = download => downloads.push(download.suggestedFilename());
  target.on("pageerror", onPageError);
  target.on("console", onConsole);
  target.on("download", onDownload);

  const routeHandler = async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.hostname !== "127.0.0.1" || !url.pathname.startsWith("/v1/")) return route.continue();
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type,X-Blitzkrieg-Token",
      "Access-Control-Allow-Private-Network": "true",
      "Content-Type": "application/json",
    };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors, body: "" });
    if (url.pathname === "/v1/health") {
      return route.fulfill({ status: 200, headers: cors, body: JSON.stringify({ ok: true, appVersion: "test", contractVersions: [4] }) });
    }
    if (url.port !== "47500") return route.fulfill({ status: 404, headers: cors, body: "{}" });
    if (request.headers()["x-blitzkrieg-token"] !== bridgeToken) {
      return route.fulfill({ status: 401, headers: cors, body: JSON.stringify({ error: "TOKEN_MISMATCH" }) });
    }
    if (url.pathname === "/v1/jobs" && request.method() === "GET") {
      return route.fulfill({ status: 200, headers: cors, body: JSON.stringify({ ok: true, jobs: Array.from(jobs.values()).map(j => ({ id: j.id, state: j.state, createdAt: j.createdAt })) }) });
    }
    if (url.pathname === "/v1/generate" && request.method() === "POST") {
      postAttempts++;
      if (mockMode === "busy") return route.fulfill({ status: 409, headers: cors, body: JSON.stringify({ error: "BUSY" }) });
      const contract = request.postDataJSON();
      submissions.push(contract);
      const id = `mock-${++jobSeq}`;
      jobs.set(id, { id, state: "QUEUED", polls: 0, completeAfter: 2, createdAt: Date.now(), withOutput: submissions.length === 1, contract });
      return route.fulfill({ status: 202, headers: cors, body: JSON.stringify({ id, state: "QUEUED", createdAt: Date.now() }) });
    }
    const jobMatch = /^\/v1\/jobs\/([^/]+)$/.exec(url.pathname);
    if (jobMatch && request.method() === "GET") {
      const job = jobs.get(decodeURIComponent(jobMatch[1]));
      if (!job) return route.fulfill({ status: 404, headers: cors, body: JSON.stringify({ error: "NOT_FOUND" }) });
      job.polls++;
      job.state = job.polls >= job.completeAfter ? "COMPLETE" : "RUNNING";
      const body = {
        id: job.id, state: job.state, preparedPages: job.polls, completedPages: job.polls, totalPages: 2,
        createdAt: job.createdAt, pages: job.state === "COMPLETE" ? job.contract.pages.length : 0, warnings: [], failedPages: 0,
      };
      if (job.state === "COMPLETE" && job.withOutput) {
        body.outputUri = "data:application/pdf;base64,JVBERi0xLjQKJeLj";
      }
      return route.fulfill({ status: 200, headers: cors, body: JSON.stringify(body) });
    }
    if (/^\/v1\/jobs\/[^/]+\/cancel$/.test(url.pathname) && request.method() === "POST") {
      return route.fulfill({ status: 200, headers: cors, body: JSON.stringify({ ok: true }) });
    }
    return route.fulfill({ status: 404, headers: cors, body: JSON.stringify({ error: "NOT_FOUND" }) });
  };

  const sha256Hex = async text => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
  };

  try {
    const fixtureUrl = config.fixtureUrl || (page.url() && page.url().startsWith("http") ? page.url() : "");
    if (!fixtureUrl) throw new Error("HTTP fixtureUrl is required for workflow verification");
    await target.goto(fixtureUrl, { waitUntil: "load" });
    if ((await target.title()) !== "门户视觉布局回归") throw new Error("expected 06-portal-visual.html fixture");
    await target.setViewportSize({ width: 390, height: 844 });
    await target.route(routePattern, routeHandler);
    await target.evaluate(() => {
      window.__pdfTestValues = { token: "initial-token-" + "a".repeat(32) };
      window.__pdfTestMenus = [];
      window.GM_getValue = (key, fallback) => key in window.__pdfTestValues ? window.__pdfTestValues[key] : fallback;
      window.GM_setValue = (key, value) => { window.__pdfTestValues[key] = value; };
      window.GM_registerMenuCommand = (label, callback) => { window.__pdfTestMenus.push({ label, callback }); };
    });

    // Load official userscript from HTTP (or absolute path) and verify header/version dynamically.
    let userscriptSource = "";
    let userscriptVersion = "";
    if (config.userscriptUrl) {
      const response = await fetch(config.userscriptUrl, { cache: "no-store" });
      if (!response.ok) throw new Error(`userscript fetch failed HTTP ${response.status}`);
      userscriptSource = await response.text();
    } else {
      const handle = await target.addScriptTag({ path: userscriptPath });
      void handle;
      const menusAfterPathLoad = await target.evaluate(() => window.__pdfTestMenus.length);
      if (menusAfterPathLoad === 0) throw new Error("userscript did not install menus from path");
    }
    if (userscriptSource) {
      if (!userscriptSource.startsWith("// ==UserScript==\n")) throw new Error("userscript header missing // ==UserScript== first line");
      userscriptVersion = userscriptSource.match(/\/\/ @version\s+([^\s]+)/)?.[1] || "";
      if (config.expectedVersion && userscriptVersion !== config.expectedVersion) {
        throw new Error(`unexpected userscript version: ${userscriptVersion}, expected ${config.expectedVersion}`);
      }
      if (!userscriptVersion) throw new Error("@version missing in userscript header");
      await target.addScriptTag({ content: userscriptSource });
    } else {
      const sourceMeta = await target.evaluate(() => document.querySelector("script:last-of-type")?.textContent || "");
      userscriptVersion = sourceMeta.match(/\/\/ @version\s+([^\s]+)/)?.[1] || (config.expectedVersion || "loaded-by-path");
    }
    const bundleSha256 = await sha256Hex(userscriptSource || `path:${userscriptPath}`);
    // Strict 401 check for wrong token over the mocked bridge (including CORS preflight).
    phase = "authProbe";
    let authProbe;
    try {
      authProbe = await target.evaluate(async () => {
        const bad = await fetch("http://127.0.0.1:47500/v1/jobs", { headers: { "X-Blitzkrieg-Token": "wrong-token-value-0123456789abcdef" } });
        return { badStatus: bad.status };
      });
    } finally { phase = "normal"; }
    if (authProbe.badStatus !== 401) throw new Error(`mock bridge failed to reject wrong token: ${authProbe.badStatus}`);

    // Rotate server token and re-pair through the real settings menu command.
    bridgeToken = "rotated-token-" + "b".repeat(32);
    const rePaired = await target.evaluate(nextToken => {
      window.__pdfAlerts = [];
      window.alert = message => window.__pdfAlerts.push(String(message));
      window.prompt = () => nextToken;
      const menu = window.__pdfTestMenus.find(item => item.label === "设置本地桥令牌");
      menu.callback();
      return window.__pdfTestValues.token === nextToken;
    }, bridgeToken);
    if (!rePaired) throw new Error("token rotation via menu failed");


    const menus = await target.evaluate(() => window.__pdfTestMenus.map(item => item.label));
    if (!menus.includes("语义模式（文本可选/链接可点，默认）") || !menus.includes("视觉完备模式（受信任栅格面）") ||
      !menus.includes("正文重排（文章模式）") || !menus.includes("打印选项（纸张／方向／边距／页范围）")) {
      throw new Error("layout or print menu commands missing");
    }

    await target.evaluate(() => {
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
      const targetEl = document.querySelector(".timeline h2");
      targetEl.id = "workflow-target";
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

    // Exact completion sync: click resets button text synchronously; POST submissions.push happens
    // before route.fulfill, so observing this run's final button text guarantees POST count advanced.
    const run = async ({ kind = "normal", expectedSubmissions }) => {
      await target.evaluate(() => document.getElementById("pdf-blitzkrieg-generate").click());
      const pattern = kind === "busy" ? /已有 PDF 正在生成/ : /PDF 已生成/;
      await target.waitForFunction(source => new RegExp(source).test(document.getElementById("pdf-blitzkrieg-generate")?.textContent || ""), pattern.source, { timeout: 120_000 })
        .catch(async error => {
          const state = await target.evaluate(() => ({ text: document.getElementById("pdf-blitzkrieg-generate")?.textContent, values: window.__pdfTestValues }));
          throw new Error(`workflow did not finish: ${error.message}; ${JSON.stringify(state)}`);
        });
      if (expectedSubmissions !== undefined && submissions.length !== expectedSubmissions) {
        throw new Error(`submission count mismatch: got ${submissions.length}, expected ${expectedSubmissions}`);
      }
    };

    await run({ expectedSubmissions: 1 });
    const structured = submissions[0];
    if (structured.version !== 4 || structured.meta.layout !== "structured" || structured.pages.length < 2) {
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
      margins: { top: 10, right: 20, bottom: 30, left: 40 }, pageRange: "1-2",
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
      !goToLinks.every(item => destinations.some(targetDest => targetDest.id === item.action.destination)) ||
      !structuredLinks.every(item => Array.isArray(item.fragments) && item.fragments.length > 0)) {
      throw new Error("external, internal or per-fragment structured link evidence is missing");
    }
    const structuredStatus = await target.locator("#pdf-blitzkrieg-generate").textContent();
    if (!structuredStatus.includes("元素保真")) throw new Error(`structured status label missing: ${structuredStatus}`);
    if (!downloads.length) throw new Error("download branch was not exercised for COMPLETE outputUri");

    await target.evaluate(() => window.GM_setValue("layoutMode", "article"));
    await run({ expectedSubmissions: 2 });
    if (submissions[1].meta.layout !== "article" || submissions[1].pages.length !== 1) throw new Error("article mode did not use the article contract");
    const articleStatus = await target.locator("#pdf-blitzkrieg-generate").textContent();

    // v4 Q1/Q3: visual-complete requires a trusted raster surface and never falls back silently.
    await target.evaluate(() => {
      window.__PDF_BLITZKRIEG_TRUSTED_RASTER__ = {
        surfaceKind: "chrome-cdp",
        async captureViewport(req) {
          const c = document.createElement("canvas");
          c.width = 390; c.height = Math.max(64, Math.floor(req.height || 600));
          const ctx = c.getContext("2d");
          ctx.fillStyle = "#eef4ff"; ctx.fillRect(0, 0, c.width, c.height);
          ctx.fillStyle = "#173d7a"; ctx.fillRect(20, 20, c.width - 40, 120);
          ctx.fillStyle = "#e0245e"; ctx.fillRect(40, 160, 120, 120);
          return { dataUrl: c.toDataURL("image/png"), width: c.width, height: c.height, scrollX: 0, scrollY: req.scrollY, viewportWidth: req.width || 390, viewportHeight: c.height };
        },
      };
      window.GM_setValue("layoutMode", "visual-complete");
    });
    await run({ expectedSubmissions: 3 });
    if (submissions[2].version !== 4 || submissions[2].meta.captureMode !== "visual-complete" ||
      submissions[2].pages.some(item => item.blocks[0].type !== "layout")) throw new Error("visual-complete did not emit Contract v4 layout raster contract");
    const visualStatus = await target.locator("#pdf-blitzkrieg-generate").textContent();

    // Fail-closed without provider: button surfaces TRUSTED_SURFACE_UNAVAILABLE friendly message and submissions stay at 3.
    allowTrustedUnavailableConsoleError = true;
    try {
      await target.evaluate(() => {
        delete window.__PDF_BLITZKRIEG_TRUSTED_RASTER__;
        window.GM_setValue("layoutMode", "visual-complete");
        document.getElementById("pdf-blitzkrieg-generate").click();
      });
      await target.waitForFunction(() => (document.getElementById("pdf-blitzkrieg-generate")?.textContent || "").includes("没有受信任栅格截图面"), null, { timeout: 30_000 });
    } finally {
      allowTrustedUnavailableConsoleError = false;
    }
    const fallbackStatus = await target.locator("#pdf-blitzkrieg-generate").textContent();
    if (submissions.length !== 3) throw new Error("visual-complete without trusted surface must fail closed without submitting");
    if (!submissions.every(item => JSON.stringify(item.meta.print) === JSON.stringify(expectedPrint))) {
      throw new Error("structured, article and visual-complete did not share the same print options");
    }
    if (!fallbackStatus.includes("视觉")) throw new Error("trusted-surface fail-closed message was not surfaced visibly");

    // 409 BUSY conflict branch (does not create a submission).
    await target.evaluate(() => window.GM_setValue("layoutMode", "article"));
    mockMode = "busy";
    allowBusyConsoleError = true;
    try {
      await run({ kind: "busy", expectedSubmissions: 3 });
    } finally {
      mockMode = "normal";
      allowBusyConsoleError = false;
    }
    if (postAttempts !== 4) throw new Error(`expected exactly 4 POST attempts (3 accepted + 1 busy), got ${postAttempts}`);
    if (pageErrors.length || consoleErrors.length) throw new Error(`unexpected browser errors: ${JSON.stringify({ pageErrors, consoleErrors })}`);

    const report = {
      status: pageErrors.length === 0 && consoleErrors.length === 0 ? "passed" : "failed",
      generatedAt: new Date().toISOString(),
      runNonce: nonce,
      outputDir: output,
      userscriptVersion,
      bundleSha256,
      browser: "Chromium via playwright-cli",
      bridge: "mocked HTTP responses; not an Android device test",
      authWrongTokenStatus: authProbe.badStatus,
      menuTokenRePaired: rePaired,
      polled202ToComplete: true,
      postAttempts,
      busy409Verified: true,
      downloadsObserved: downloads.length,
      menus,
      printOptionsByMode: {
        structured: submissions[0].meta.print,
        article: submissions[1].meta.print,
        visualComplete: submissions[2].meta.print,
        failClosedWithoutTrustedSurface: null,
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
        destinations: destinations.length, invalidPaperRejected: true,
      },
      article: { sourcePages: submissions[1].pages.length, status: articleStatus },
      visualComplete: { contractVersion: submissions[2].version, sourcePages: submissions[2].pages.length, status: visualStatus },
      failClosedWithoutTrustedSurface: { submissionsAfterRejectedRun: submissions.length, status: fallbackStatus },
      pageErrors,
      consoleErrors,
      realSohu: "not_run", realXBrowser: "not_run",
    };
    const reportDownload = target.waitForEvent("download");
    await target.evaluate(value => {
      const href = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
      const anchor = document.createElement("a");
      anchor.download = "workflow-browser-report.json";
      anchor.href = href;
      document.documentElement.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(href), 1000);
    }, report);
    await (await reportDownload).saveAs(`${output}/workflow-browser-report.json`);
    return report;
  } finally {
    await target.evaluate(() => {
      if (window.__savedGetContext) window.HTMLCanvasElement.prototype.getContext = window.__savedGetContext;
    }).catch(() => undefined);
    await target.unroute(routePattern, routeHandler).catch(() => undefined);
    target.off("pageerror", onPageError);
    target.off("console", onConsole);
    target.off("download", onDownload);
    await target.close().catch(() => undefined);
  }
}
