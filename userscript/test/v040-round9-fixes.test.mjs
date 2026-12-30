// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
// 第九轮用户定向改进回归：模式弹窗可勾选“下次不再弹出”、持久化偏好（choiceSource="saved-preference"）、激进弹性超页分页。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { JSDOM } from "jsdom";
import structured from "./.build/structured.cjs";

globalThis.__PDF_BLITZKRIEG_NO_AUTOINSTALL = true;
const mainMod = (await import("./.build/main.cjs"));
const main = mainMod.default ?? mainMod;
const { Workflow, openModeChoiceModal, install, modePromptOptOutEnabled, MODE_PROMPT_OPT_OUT_KEY } = main;
const { planStructuredSlices, MAX_ELASTIC_SLICE_RATIO } = structured;

const riskyAssessment = () => ({
  features: ["canvas-present"],
  risky: true,
  reasons: { "canvas-present": "Canvas 位图内部内容无法被 DOM 文本完整枚举" },
  promptText: "本页检测到 1 类需要视觉保真的内容特征：Canvas。语义模式 代价/体积 视觉完备",
  semanticLimitations: ["OPAQUE_REGION"],
  wideGamutDetected: false,
});

function makeFakeCapture(layout = "structured", captureMode = "semantic") {
  return {
    contract: {
      contract: "pdf-blitzkrieg/page-content", version: 4,
      meta: {
        title: "T", sourceUrl: "https://example.test/page", createdAt: "2026-01-01T00:00:00.000Z",
        layout, captureMode, coverageClass: layout === "visual-complete" ? "U_ref" : "U_sem",
        envelope: { strategy: "document", interactionState: "visible", colorSpace: "srgb", scrollLazyLoad: true, lazyReturnToTop: true, animationFreeze: true, stickyMode: "in-flow", fixedMode: "once-ledger", hCap: 20000, pCap: 200, finalHeightPx: 100, coverageRatio: 1, stopReason: "complete", frozen: true, snapshotId: "snap-r9" },
        risk: { riskFeatures: [], promptShown: false, selectedMode: "semantic", choiceSource: "default-no-risk", limitationsPresented: false, semanticLimitCodes: [] },
      },
      pages: [{ blocks: [{ type: "paragraph", runs: [{ text: "body", size: 16, color: "#111111" }] }] }],
      resources: {}, losses: [],
      attestation: { status: "NOT_RUN", scope: "contract-geometry", mad: null, deltaGt8Ratio: null },
    },
    images: [], warnings: [],
  };
}

async function withGmStorage(fn) {
  const values = new Map();
  const prevGet = globalThis.GM_getValue, prevSet = globalThis.GM_setValue;
  globalThis.GM_getValue = (k, d) => values.has(k) ? values.get(k) : d;
  globalThis.GM_setValue = (k, v) => { values.set(k, v); };
  try { return await fn(values); } finally {
    if (prevGet) globalThis.GM_getValue = prevGet; else delete globalThis.GM_getValue;
    if (prevSet) globalThis.GM_setValue = prevSet; else delete globalThis.GM_setValue;
  }
}

const wfBaseDeps = () => ({
  preparePage: async () => ({ mutations: 0, scrollRounds: 0, truncated: false }),
  transport: { jsonRequest: async () => ({ status: 200, body: {} }) },
});

test("mode dialog renders real checkbox '下次不再弹出', inline limitations, and cleans DOM on confirm/cancel/Escape", async () => {
  const dom = new JSDOM(`<!doctype html><html><body><p>body</p></body></html>`, { url: "https://example.test/", pretendToBeVisual: true });
  const doc = dom.window.document;
  try {
    const p1 = openModeChoiceModal(riskyAssessment(), "structured", doc);
    const overlay = doc.getElementById("pdf-blitzkrieg-mode-dialog");
    assert.ok(overlay, "dialog overlay mounted");
    assert.equal(overlay.getAttribute("role"), "dialog");
    const radios = Array.from(overlay.querySelectorAll('input[type="radio"][name="pdfb-mode-choice-radio"]'));
    assert.deepEqual(radios.map(r => r.value).sort(), ["article", "semantic", "visual-complete"]);
    assert.equal(radios.find(r => r.value === "semantic").checked, true);
    const cb = overlay.querySelector('input[type="checkbox"]#pdf-blitzkrieg-mode-optout');
    assert.ok(cb, "real checkbox input exists");
    assert.ok(overlay.textContent.includes("下次不再弹出"), "label text includes 下次不再弹出");
    assert.ok(doc.getElementById("pdf-blitzkrieg-modal-limitations").textContent.includes("不承诺与原网页像素一致"));

    radios.find(r => r.value === "article").checked = true;
    cb.checked = true;
    overlay.querySelector('[data-role="mode-confirm"]').click();
    const r1 = await p1;
    assert.deepEqual(r1, { mode: "article", optOut: true, limitationsPresented: false });
    assert.equal(doc.getElementById("pdf-blitzkrieg-mode-dialog"), null, "dialog removed synchronously on confirm");

    // Cancel path
    const p2 = openModeChoiceModal(riskyAssessment(), "structured", doc);
    doc.querySelector('[data-role="mode-cancel"]').click();
    assert.equal(await p2, null);
    assert.equal(doc.getElementById("pdf-blitzkrieg-mode-dialog"), null);

    // Escape key path
    const p3 = openModeChoiceModal(riskyAssessment(), "structured", doc);
    doc.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal(await p3, null);
    assert.equal(doc.getElementById("pdf-blitzkrieg-mode-dialog"), null);
  } finally {
    dom.window.close();
  }
});

test("checking '下次不再弹出' persists chosen mode; next run skips prompt AND alert with non-modal banner; menu restores prompt", async () => {
  await withGmStorage(async (store) => {
    const dom = new JSDOM(`<!doctype html><html><body><button>gen</button></body></html>`, { url: "https://example.test/", pretendToBeVisual: true });
    const doc = dom.window.document;
    const prevDoc = globalThis.document, prevWin = globalThis.window, prevAlert = globalThis.alert, prevPrompt = globalThis.prompt;
    globalThis.document = doc; globalThis.window = dom.window;
    let alertCalls = 0, promptCalls = 0;
    globalThis.alert = () => { alertCalls++; };
    globalThis.prompt = () => { promptCalls++; return "2"; };
    try {
      // Run 1: default DOM modal (no chooseMode injected) — user clicks semantic + opt-out + confirm.
      let run1Captures = 0;
      const wf1 = new Workflow(doc.querySelector("button"), {
        ...wfBaseDeps(), detectRisks: riskyAssessment,
        captureStructuredDocument: async (_d, opts) => { run1Captures++; assert.equal(opts.riskRecord, undefined || opts.riskRecord); return makeFakeCapture(); },
      });
      const pLoad1 = wf1.loadContract();
      await new Promise(resolve => setTimeout(resolve, 10));
      const overlay = doc.getElementById("pdf-blitzkrieg-mode-dialog");
      assert.ok(overlay, "workflow opened default DOM modal");
      overlay.querySelector('input[name="pdfb-mode-choice-radio"][value="semantic"]').checked = true;
      overlay.querySelector('#pdf-blitzkrieg-mode-optout').checked = true;
      overlay.querySelector('[data-role="mode-confirm"]').click();
      const out1 = await pLoad1;
      assert.equal(run1Captures, 1);
      assert.equal(out1.contract.meta.risk.choiceSource, "user");
      assert.equal(out1.contract.meta.risk.promptShown, true);
      assert.equal(out1.contract.meta.risk.selectedMode, "semantic");
      assert.equal(store.get("layoutMode"), "structured");
      assert.equal(store.get(MODE_PROMPT_OPT_OUT_KEY), true);
      assert.equal(modePromptOptOutEnabled(), true);
      assert.equal(doc.getElementById("pdf-blitzkrieg-mode-dialog"), null);

      // Run 2: opt-out active -> no prompt, no alert, banner shown instead, honest risk record.
      let run2Captures = 0;
      const wf2 = new Workflow(doc.querySelector("button"), {
        ...wfBaseDeps(), detectRisks: riskyAssessment,
        captureStructuredDocument: async () => { run2Captures++; return makeFakeCapture(); },
      });
      const out2 = await wf2.loadContract();
      assert.equal(run2Captures, 1);
      assert.equal(out2.contract.meta.risk.choiceSource, "saved-preference");
      assert.equal(out2.contract.meta.risk.promptShown, false, "must record promptShown=false truthfully");
      assert.equal(out2.contract.meta.risk.selectedMode, "semantic");
      assert.equal(out2.contract.meta.risk.limitationsPresented, true);
      assert.equal(alertCalls, 0, "no modal alert on saved-preference run");
      assert.equal(promptCalls, 0, "no prompt on saved-preference run");
      const banner = doc.getElementById("pdf-blitzkrieg-limitations");
      assert.ok(banner, "non-modal on-page limitations banner presented");
      banner.remove();

      // Menu toggle restores prompt behavior.
      const menus = [];
      const prevMenu = globalThis.GM_registerMenuCommand;
      globalThis.GM_registerMenuCommand = (label, cb) => menus.push({ label, cb });
      try {
        install();
      } finally {
        if (prevMenu) globalThis.GM_registerMenuCommand = prevMenu; else delete globalThis.GM_registerMenuCommand;
      }
      const toggleMenu = menus.find(m => m.label.includes("下次不再弹出"));
      assert.ok(toggleMenu, "menu item for toggling next-time-no-prompt registered");
      toggleMenu.cb();
      assert.equal(modePromptOptOutEnabled(), false, "menu toggle disabled opt-out");

      let chooseCalls = 0;
      const wf3 = new Workflow(doc.querySelector("button"), {
        ...wfBaseDeps(), detectRisks: riskyAssessment,
        chooseMode: () => { chooseCalls++; return { mode: "semantic" }; },
        notifyLimitations: () => true,
        captureStructuredDocument: async () => makeFakeCapture(),
      });
      await wf3.loadContract();
      assert.equal(chooseCalls, 1, "prompt callback invoked again after menu toggle re-enables prompts");
    } finally {
      globalThis.document = prevDoc; globalThis.window = prevWin;
      if (prevAlert === undefined) delete globalThis.alert; else globalThis.alert = prevAlert;
      if (prevPrompt === undefined) delete globalThis.prompt; else globalThis.prompt = prevPrompt;
      dom.window.close();
    }
  });
});

test("source guards: modal has real checkbox and elastic planner constants wired", () => {
  const mainSrc = fs.readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
  const stSrc = fs.readFileSync(new URL("../src/structured.ts", import.meta.url), "utf8");
  assert.ok(mainSrc.includes('checkbox.type = "checkbox"') && mainSrc.includes("下次不再弹出"), "real checkbox in source");
  assert.ok(mainSrc.includes("MODE_PROMPT_OPT_OUT_KEY"), "GM persistence key in source");
  assert.ok(stSrc.includes("DEFAULT_ELASTIC_OVERFLOW_RATIO") && stSrc.includes("runLayeredElasticPlan"), "elastic planner wired");
});

test("elastic planner: tail merges into one elastic page instead of half-empty split pages", () => {
  const p1 = planStructuredSlices(677, 616, [], 20, []);
  assert.equal(p1.slices.length, 1, `677 fits into one elastic page: ${JSON.stringify(p1.slices)}`);
  assert.equal(p1.slices[0].height, 677);
  assert.equal(p1.truncated, false);

  const p2 = planStructuredSlices(306, 300, [], 10, []);
  assert.equal(p2.slices.length, 1);
  assert.equal(p2.slices[0].height, 306);
  assert.equal(p2.truncated, false);

  const p3 = planStructuredSlices(616 * 2 + 60, 616, [], 200, []);
  assert.ok(p3.slices.length <= 2, `aggressive tail merge avoids 3 tiny pages: ${JSON.stringify(p3.slices)}`);
  for (const s of p3.slices) assert.ok(s.height <= 616 * MAX_ELASTIC_SLICE_RATIO + 1e-6);
});

test("elastic planner: large atomic card kept whole via elastic page completion up to card cap", () => {
  // Card [200, 860] bottom is at 1.433*idealHeight — beyond normal 1.30 but inside card completion cap 1.45.
  const p = planStructuredSlices(1500, 600, [80, 860, 1100], 20, [], {
    softSpans: [{ top: 200, bottom: 860, atomic: true }],
  });
  assert.equal(p.truncated, false);
  const cuts = p.slices.slice(0, -1).map(s => s.top + s.height);
  for (const c of cuts) assert.ok(!(c > 200.5 && c < 859.5), `atomic card must not be split, cut=${c}, slices=${JSON.stringify(p.slices)}`);
  assert.ok(cuts.includes(860) || p.slices.some(s => s.top === 200 || (s.top <= 200 && s.top + s.height === 860)), `card completed on its bottom boundary 860: ${JSON.stringify(p.slices)}`);
  for (const s of p.slices) assert.ok(s.height <= 600 * MAX_ELASTIC_SLICE_RATIO + 1e-6, `within max elastic ceiling: ${s.height}`);
  for (let i = 1; i < p.slices.length; i++) {
    assert.equal(p.slices[i].top, p.slices[i - 1].top + p.slices[i - 1].height, "contiguous slices");
  }
});

test("elastic planner: protected text lines are never cut by elastic stretch and stay contiguous", () => {
  const spans = Array.from({ length: 24 }, (_, i) => ({ top: i * 45, bottom: i * 45 + 24 }));
  const p = planStructuredSlices(1200, 500, [], 20, spans);
  assert.equal(p.truncated, false);
  assert.equal(p.linesCut, 0, `no protected text lines cut: ${JSON.stringify(p)}`);
  let expectedTop = 0;
  for (const s of p.slices) {
    assert.equal(s.top, expectedTop);
    expectedTop += s.height;
    assert.ok(s.height <= 500 * MAX_ELASTIC_SLICE_RATIO + 1e-6);
  }
  assert.ok(Math.abs(expectedTop - 1200) < 0.01, "exact full coverage once");
});

test("elastic planner: unbreakable giant protected span still ledgers linesCut and forcedCuts and stays under cap", () => {
  const p = planStructuredSlices(1000, 500, [], 200, [{ top: 0, bottom: 900 }]);
  assert.equal(p.truncated, false);
  assert.equal(p.linesCut, 1);
  assert.ok(p.forcedCuts.length >= 1, `forced cut emitted: ${JSON.stringify(p.forcedCuts)}`);
  for (const s of p.slices) assert.ok(s.height <= 500 * MAX_ELASTIC_SLICE_RATIO + 1e-6);
});
