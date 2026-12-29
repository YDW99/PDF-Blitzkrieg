// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import bridge from "./.build/bridge.cjs";

globalThis.__PDF_BLITZKRIEG_NO_AUTOINSTALL = true;
const main = (await import("./.build/main.cjs")).default ?? await import("./.build/main.cjs");
const { Workflow, throwForTerminalJob, install } = main;
const { writeValue } = bridge;

function makeExtraction(version = 4, layout = "structured") {
  return {
    contract: {
      contract: "pdf-blitzkrieg/page-content",
      version,
      meta: { title: "T", sourceUrl: "https://example.test/", createdAt: "2026-01-01T00:00:00.000Z", layout },
      pages: [{ blocks: [{ type: "paragraph", runs: [{ text: "hello body", size: 16, color: "#111111" }] }] }],
      resources: {},
    },
    images: [],
    warnings: [],
  };
}

function makeButton() {
  const dom = new JSDOM("<!doctype html><body><button id='b'>生成 PDF</button></body>", { url: "https://example.test/" });
  return { dom, button: dom.window.document.getElementById("b") };
}

afterEach(() => {
  bridge.writeValue("layoutMode", "structured");
  writeValue("printPaper", "");
  writeValue("printOrientation", "");
  writeValue("printMargins", "");
});

test("BUG-10: throwForTerminalJob maps CANCELLED to code CANCELLED and FAILED to error reason", () => {
  assert.throws(() => throwForTerminalJob({ state: "CANCELLED", error: "PDF generation cancelled" }), (err) => {
    assert.equal(err.message, "CANCELLED");
    assert.equal(err.terminalJob, true);
    return true;
  });
  assert.throws(() => throwForTerminalJob({ state: "FAILED", error: "boom" }), /boom/);
});

test("pollJob fails fast with TOKEN_MISMATCH on 401 instead of polling until timeout", async () => {
  const { button } = makeButton();
  let polls = 0;
  const transport = {
    jsonRequest: async (_port, _method, path) => {
      if (path === "/v1/jobs/j1") { polls++; return { status: 401, body: { error: "Invalid or missing token" } }; }
      return { status: 200, body: {} };
    },
    findBridge: async () => 47500,
  };
  const wf = new Workflow(button, { transport, sleep: async () => {} });
  wf.port = 47500;
  await assert.rejects(wf.pollJob("j1"), /TOKEN_MISMATCH/);
  assert.equal(polls, 1);
});

test("BUG-10: pollJob throws CANCELLED for state CANCELLED regardless of reason text", async () => {
  const { button } = makeButton();
  const transport = {
    jsonRequest: async () => ({ status: 200, body: { state: "CANCELLED", error: "PDF generation cancelled" } }),
  };
  const wf = new Workflow(button, { transport, sleep: async () => {} });
  wf.port = 47500;
  await assert.rejects(wf.pollJob("j1"), (err) => err.message === "CANCELLED");
});

test("BUG-10: run() maps timeout CANCELLED to TIMEOUT and manual cancel stays gray friendly text", async () => {
  {
    const { button } = makeButton();
    const wf = new Workflow(button, { transport: { jsonRequest: async () => ({ status: 200, body: {} }) } });
    wf.perform = async () => { wf.timeoutRequested = true; wf.cancelRequested = true; throw new Error("CANCELLED"); };
    await wf.run();
    assert.equal(button.textContent, "生成超时，已取消并清理");
    assert.notEqual(button.style.background, "#a42828");
  }
  {
    const { button } = makeButton();
    let loggedErrors = 0;
    const origError = console.error;
    console.error = () => { loggedErrors++; };
    try {
      const wf = new Workflow(button, { transport: { jsonRequest: async () => ({ status: 200, body: {} }) } });
      wf.perform = async () => { wf.cancelRequested = true; throw new Error("PDF generation cancelled"); };
      await wf.run();
      assert.equal(button.textContent, "已取消，未保留未完成 PDF");
      assert.equal(loggedErrors, 0);
    } finally { console.error = origError; }
  }
});

test("ROB-07: run() executes 202 POST -> poll COMPLETE -> download branch and ignores malformed poll bodies", async () => {
  const { dom, button } = makeButton();
  const prevDoc = globalThis.document;
  globalThis.document = dom.window.document;
  let polls = 0;
  const calls = [];
  const transport = {
    findBridge: async () => 47500,
    jsonRequest: async (_port, method, path) => {
      calls.push(`${method} ${path}`);
      if (path === "/v1/jobs" && method === "GET") return { status: 200, body: { jobs: [] } };
      if (path === "/v1/generate") return { status: 202, body: { id: "job-1", state: "QUEUED" } };
      if (path === "/v1/jobs/job-1") {
        polls++;
        if (polls === 1) return { status: 200, body: { state: "RUNNING", completedPages: 1, totalPages: 2 } };
        if (polls === 2) return { status: 200, body: null }; // malformed null JSON coerced, must retry
        return { status: 200, body: { state: "COMPLETE", outputUri: "https://127.0.0.1:47500/download/1", pages: 2, warnings: [] } };
      }
      return { status: 200, body: {} };
    },
  };
  try {
    const wf = new Workflow(button, { transport, sleep: async () => {} });
    wf.loadContract = async () => makeExtraction();
    const downloads = [];
    wf.download = (uri) => { downloads.push(uri); return true; };
    await wf.run();
    assert.equal(polls, 3);
    assert.deepEqual(downloads, ["https://127.0.0.1:47500/download/1"]);
    assert.match(button.textContent, /PDF 已生成/);
  } finally {
    if (prevDoc) globalThis.document = prevDoc;
    else delete globalThis.document;
    dom.window.close();
  }
});

test("BUG-12: local cancel during POST that completes server-side never auto-downloads and cancels concrete job id", async () => {
  const { dom, button } = makeButton();
  const prevDoc = globalThis.document;
  globalThis.document = dom.window.document;
  let wf;
  const cancelPaths = [];
  const transport = {
    findBridge: async () => 47500,
    jsonRequest: async (_port, method, path) => {
      if (path === "/v1/jobs" && method === "GET") return { status: 200, body: { jobs: [] } };
      if (path === "/v1/generate") {
        await wf.cancel(); // user cancels while POST is in flight
        return { status: 200, body: { id: "job-late", state: "COMPLETE", outputUri: "content://media/1" } };
      }
      if (method === "POST" && path.endsWith("/cancel")) { cancelPaths.push(path); return { status: 200, body: {} }; }
      return { status: 200, body: {} };
    },
  };
  try {
    wf = new Workflow(button, { transport, sleep: async () => {} });
    wf.loadContract = async () => makeExtraction();
    let downloaded = false;
    wf.download = () => { downloaded = true; return true; };
    await wf.run();
    assert.equal(downloaded, false);
    assert.ok(cancelPaths.includes("/v1/jobs/job-late/cancel"), `concrete cancel expected, got ${JSON.stringify(cancelPaths)}`);
    assert.match(button.textContent, /已取消/);
    assert.notEqual(button.style.background, "#a42828");
  } finally {
    if (prevDoc) globalThis.document = prevDoc;
    else delete globalThis.document;
    dom.window.close();
  }
});

test("BUG-12: cancelRemote treats 404 idempotently and warns on other non-2xx without throwing", async () => {
  const { button } = makeButton();
  let status = 404;
  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(" "));
  try {
    const wf = new Workflow(button, { transport: { jsonRequest: async () => ({ status, body: {} }) } });
    wf.port = 47500;
    wf.jobId = "abc";
    await wf.cancelRemote();
    status = 500;
    await wf.cancelRemote();
    assert.equal(warnings.length, 1);
  } finally { console.warn = origWarn; }
});

test("ROB-37: recoverJob never claims another job when candidates are ambiguous; unique candidate is attached", async () => {
  const { button } = makeButton();
  const candidates = [
    { id: "mine", createdAt: 1000, state: "RUNNING" },
    { id: "other", createdAt: 1010, state: "RUNNING" },
  ];
  const transport = {
    jsonRequest: async (_p, method, path) => {
      if (path === "/v1/jobs") return { status: 200, body: { jobs: candidates } };
      if (path === "/v1/generate") throw new Error("NETWORK");
      return { status: 200, body: {} };
    },
  };
  const wf = new Workflow(button, { transport, sleep: async () => {}, now: () => 2000 });
  wf.port = 47500;
  await assert.rejects(wf.generate(makeExtraction()), /RESULT_UNKNOWN/);

  candidates.splice(1, 1);
  candidates[0].state = "COMPLETE";
  const wf2 = new Workflow(button, { transport: {
    ...transport,
    jsonRequest: async (_p, method, path) => {
      if (path === "/v1/jobs") return { status: 200, body: { jobs: candidates } };
      throw new Error("TIMEOUT");
    },
  }, sleep: async () => {}, now: () => 2000 });
  wf2.port = 47500;
  const attached = await wf2.generate(makeExtraction());
  assert.equal(attached.id, "mine");
});

test("ROB-35: persistent 401 during connect reports TOKEN_MISMATCH and respects deadline", async () => {
  const { button } = makeButton();
  let nowMs = 10_000;
  const transport = {
    findBridge: async () => 47500,
    jsonRequest: async () => ({ status: 401, body: { error: "TOKEN_MISMATCH" } }),
  };
  const wf = new Workflow(button, {
    transport,
    now: () => nowMs,
    sleep: async (ms) => { nowMs += Math.max(ms, 1000); },
    openBridgeApp: () => {},
  });
  await assert.rejects(wf.connect(), /TOKEN_MISMATCH/);
  assert.ok(nowMs - 10_000 <= 16_000, `connect loop exceeded budget: ${nowMs - 10_000}ms`);
});

test("ROB-02: slow image TIMEOUT skips only that image; cancel between fetch and normalize aborts promptly", async () => {
  const { button } = makeButton();
  const extracted = makeExtraction(3);
  extracted.images = [{ ref: "img://0", url: "https://cdn.test/slow.png", widthHint: 100 }];
  extracted.contract.pages[0].blocks = [{ type: "layout", sourceWidth: 390, sourceHeight: 500, elements: [{ type: "image", ref: "img://0", x: 0, y: 0, width: 10, height: 10 }] }];
  const wf = new Workflow(button, {
    transport: { jsonRequest: async () => ({ status: 200, body: {} }) },
    imageResource: async () => { throw new Error("TIMEOUT"); },
    normalizeImageResource: async (_doc, r) => r,
  });
  await wf.loadImages(extracted);
  assert.equal(wf.cancelRequested, false);
  assert.equal(extracted.warnings.length, 1);
  assert.equal(extracted.contract.pages[0].blocks[0].elements.length, 0);

  // Cancellation after imageResource resolves is observed before normalizeImageResource runs.
  let calls = 0;
  const ex2 = makeExtraction(3);
  ex2.images = [{ ref: "img://avif", url: "https://cdn.test/a.avif", widthHint: 100 }];
  ex2.contract.pages[0].blocks = [];
  const wf3 = new Workflow(button, {
    transport: { jsonRequest: async () => ({ status: 200, body: {} }) },
    imageResource: async () => { wf3.cancelRequested = true; return { mime: "image/avif", data: "AAAA" }; },
    normalizeImageResource: async () => { calls++; return { mime: "image/jpeg", data: "AAAA" }; },
  });
  await assert.rejects(wf3.loadImages(ex2), /CANCELLED/);
  assert.equal(calls, 0, "normalizeImageResource skipped after cancellation");
});

test("BUG-13 / ROB-07 / Q1-Q2: landscape visual-complete passes contentWidth; semantic failure is fail-closed unless explicit fallback", async () => {
  const { dom, button } = makeButton();
  const prevDoc = globalThis.document, prevWin = globalThis.window;
  globalThis.document = dom.window.document;
  globalThis.window = dom.window;
  const savedStorage = {};
  globalThis.GM_getValue = (key, fallback) => key in savedStorage ? savedStorage[key] : fallback;
  globalThis.GM_setValue = (key, value) => { savedStorage[key] = value; };
  savedStorage.layoutMode = "visual-complete";
  savedStorage.printPaper = "a4";
  savedStorage.printOrientation = "landscape";
  savedStorage.printMargins = "default";
  let visualOpts = null;
  try {
    const wf = new Workflow(button, {
      preparePage: async () => ({ mutations: 0, scrollRounds: 0, truncated: false }),
      detectRisks: (doc) => ({ features: [], risky: false, reasons: {}, promptText: "no risk", semanticLimitations: [], wideGamutDetected: false }),
      captureTrustedRaster: async (_doc, opts) => {
        visualOpts = opts;
        const base = makeExtraction(4, "visual-complete");
        base.contract.meta.captureMode = "visual-complete";
        base.contract.meta.coverageClass = "U_ref";
        base.contract.meta.trustedSurface = "chrome-cdp";
        base.contract.pages = [{ blocks: [{ type: "layout", sourceWidth: 800, sourceHeight: 600, elements: [{ type: "image", ref: "img://visual-0", x: 0, y: 0, width: opts.contentWidth, height: 600, role: "raster", fit: "fill", radius: 0 }] }] }];
        return base;
      },
      transport: { jsonRequest: async () => ({ status: 200, body: {} }) },
    });
    const out = await wf.loadContract();
    assert.equal(visualOpts.contentWidth, 746, "A4 landscape content width = 842 - 48 - 48 = 746");
    assert.equal(out.contract.meta.print.orientation, "landscape");
    assert.equal(out.contract.meta.captureMode, "visual-complete");
    assert.equal(out.contract.meta.risk.selectedMode, "visual-complete");

    // Q1/Q2: semantic failure must NOT silently downgrade to article by default.
    savedStorage.layoutMode = "structured";
    let articleCalls = 0;
    const wf2 = new Workflow(button, {
      preparePage: async () => ({ mutations: 0, scrollRounds: 0, truncated: false }),
      detectRisks: () => ({ features: [], risky: false, reasons: {}, promptText: "no risk", semanticLimitations: [], wideGamutDetected: false }),
      captureStructuredDocument: async () => { throw new Error("ELEMENT_BROKEN"); },
      extractDocument: () => { articleCalls++; return makeExtraction(4, "article"); },
      transport: { jsonRequest: async () => ({ status: 200, body: {} }) },
    });
    await assert.rejects(wf2.loadContract(), /ELEMENT_BROKEN/);
    assert.equal(articleCalls, 0, "default semantic failure must not call article fallback");

    // Explicit opt-in fallback works and records MODE_FALLBACK_EXPLICIT in losses.
    const wf3 = new Workflow(button, {
      allowArticleFallbackOnError: true,
      preparePage: async () => ({ mutations: 0, scrollRounds: 0, truncated: false }),
      detectRisks: () => ({ features: [], risky: false, reasons: {}, promptText: "no risk", semanticLimitations: [], wideGamutDetected: false }),
      captureStructuredDocument: async () => { throw new Error("ELEMENT_BROKEN"); },
      extractDocument: () => makeExtraction(4, "article"),
      transport: { jsonRequest: async () => ({ status: 200, body: {} }) },
    });
    const fallback = await wf3.loadContract();
    assert.equal(fallback.contract.meta.layout, "article");
    assert.ok(fallback.warnings.some(w => w.includes("降级为正文重排")));
    assert.ok(fallback.contract.losses.some(l => l.code === "MODE_FALLBACK_EXPLICIT"));
  } finally {
    delete globalThis.GM_getValue;
    delete globalThis.GM_setValue;
    if (prevDoc) globalThis.document = prevDoc; else delete globalThis.document;
    if (prevWin) globalThis.window = prevWin; else delete globalThis.window;
    dom.window.close();
  }
});

test("ROB-44: download skips content:// scheme and triggers standard browser download for http(s)", () => {
  const { dom } = makeButton();
  const prevDoc = globalThis.document;
  globalThis.document = dom.window.document;
  const button = dom.window.document.getElementById("b");
  const wf = new Workflow(button);
  let clicks = 0;
  const origClick = dom.window.HTMLAnchorElement.prototype.click;
  dom.window.HTMLAnchorElement.prototype.click = function () { clicks++; };
  try {
    assert.equal(wf.download("content://media/external/1"), false);
    assert.equal(clicks, 0);
    assert.equal(wf.download("https://example.test/a.pdf"), true);
    assert.equal(clicks, 1);
  } finally {
    dom.window.HTMLAnchorElement.prototype.click = origClick;
    if (prevDoc) globalThis.document = prevDoc; else delete globalThis.document;
    dom.window.close();
  }
});

test("ROB-57: install registers menus idempotently even when button already exists", () => {
  const dom = new JSDOM("<!doctype html><html><body><button id='pdf-blitzkrieg-generate'>Existing</button></body></html>", { url: "https://example.test/" });
  const prevWin = globalThis.window, prevDoc = globalThis.document;
  const prevMenu = globalThis.GM_registerMenuCommand;
  const menus = [];
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.GM_registerMenuCommand = (label, cb) => { menus.push({ label, cb }); };
  try {
    install();
    const firstCount = menus.length;
    assert.ok(firstCount >= 5);
    install();
    assert.equal(menus.length, firstCount, "second install must not duplicate menus");
    assert.equal(dom.window.document.querySelectorAll("#pdf-blitzkrieg-generate").length, 1);
  } finally {
    if (prevWin) globalThis.window = prevWin; else delete globalThis.window;
    if (prevDoc) globalThis.document = prevDoc; else delete globalThis.document;
    if (prevMenu) globalThis.GM_registerMenuCommand = prevMenu; else delete globalThis.GM_registerMenuCommand;
    dom.window.close();
  }
});

test("ROB-07: 409 BUSY and FAILED job states surface non-cancel failure status without downloading", async () => {
  {
    const { button } = makeButton();
    const wf = new Workflow(button, {
      transport: {
        findBridge: async () => 47500,
        jsonRequest: async (_p, method, path) => {
          if (method === "GET" && path === "/v1/jobs") return { status: 200, body: { jobs: [] } };
          if (path === "/v1/generate") return { status: 409, body: { error: "BUSY" } };
          return { status: 200, body: {} };
        },
      },
      sleep: async () => {},
    });
    wf.loadContract = async () => makeExtraction();
    let downloaded = false;
    wf.download = () => { downloaded = true; return true; };
    const origErr = console.error;
    console.error = () => {};
    try { await wf.run(); } finally { console.error = origErr; }
    assert.equal(downloaded, false);
    assert.match(button.textContent, /已有 PDF 正在生成/);
  }
  {
    const { button } = makeButton();
    const wf = new Workflow(button, {
      transport: { jsonRequest: async () => ({ status: 200, body: { state: "FAILED", error: "NATIVE_RENDER_BOOM" } }) },
      sleep: async () => {},
    });
    wf.port = 47500;
    await assert.rejects(wf.pollJob("jf"), /NATIVE_RENDER_BOOM/);
  }
});

test("ROB-36: deep link keeps pdfblitzkrieg://connect scheme with token and user-gesture anchor fallback", async () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://example.test/" });
  const prevDoc = globalThis.document;
  globalThis.document = dom.window.document;
  globalThis.GM_getValue = (k, f) => k === "token" ? "tok_" + "1".repeat(40) : f;
  globalThis.GM_setValue = () => {};
  let clickedHref = "";
  const origClick = dom.window.HTMLAnchorElement.prototype.click;
  dom.window.HTMLAnchorElement.prototype.click = function () { clickedHref = this.getAttribute("href"); };
  try {
    main.openBridgeApp(true);
    const iframe = dom.window.document.querySelector("iframe");
    assert.ok(iframe.src.startsWith("pdfblitzkrieg://connect?token="));
    assert.ok(clickedHref.startsWith("pdfblitzkrieg://connect?token="));
    iframe.remove();
  } finally {
    dom.window.HTMLAnchorElement.prototype.click = origClick;
    delete globalThis.GM_getValue;
    delete globalThis.GM_setValue;
    if (prevDoc) globalThis.document = prevDoc; else delete globalThis.document;
    dom.window.close();
  }
});
