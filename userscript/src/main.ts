// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import { findBridge, jsonRequest, readValue, writeValue } from "./bridge";
import type { JsonRequestOptions } from "./bridge";
import { extractDocument, imageResource } from "./extractor";
import type { ExtractionResult } from "./extractor";
import { preparePage } from "./readiness";
import { captureVisualDocument, expandClosedDetailsForCapture, normalizeImageResource } from "./visual";
import { captureStructuredDocument } from "./structured";
import { detectCaptureRisks, buildModeRiskRecord } from "./mode-policy";
import type { RiskAssessment } from "./mode-policy";
import { captureVisualCompleteDocument } from "./raster-capture";
import type { RasterCaptureOptions, TrustedRasterProvider } from "./raster-capture";
import { buildDefaultEnvelope, cleanSingleLine, finalizeLosses, safeSourceUrl } from "./contract-v4";
import type { LayoutFormField, LayoutHeading, LossItem, ModeRiskRecord, SelectedMode } from "./contract-v4";
import {
  computeContentGeometry,
  confirmPrintOptions,
  DEFAULT_MARGINS,
  DEFAULT_ORIENTATION,
  DEFAULT_PAGE_RANGE,
  DEFAULT_PAPER,
  printOptionsFromStorage,
  validatePrintOptions,
} from "./print-options";

export const SCRIPT_VERSION = "0.4.0-rc.18";
export const MODE_PROMPT_OPT_OUT_KEY = "modePromptOptOut";
/** Persistent menu toggle for thorough in-place scroll-panel expansion. */
export const THOROUGH_SCROLL_CONTAINER_EXPANSION_KEY = "thoroughScrollContainerExpansion";
const BUTTON_ID = "pdf-blitzkrieg-generate";
const STYLE_ID = "pdf-blitzkrieg-style";
const IMAGE_CONCURRENCY = 4;
/** Safe serialized POST body ceiling (48 MiB) keeping margin below Bridge 50 MiB REQUEST_BYTES limit. */
export const FINAL_REQUEST_SAFE_BYTES = 48 * 1024 * 1024;
const PAGE_BUDGET_MS = 180_000;
const IMAGE_BUDGET_MS = 90_000;
const TOTAL_BUDGET_MS = 8 * 60_000;

export type LayoutMode = "structured" | "visual-complete" | "article";
type StoredLayoutMode = LayoutMode;
export interface ModeChoiceDecision { mode: SelectedMode; limitationsPresented?: boolean; optOut?: boolean }
type Job = Record<string, any>;
type BridgeTransport = {
  findBridge: () => Promise<number | null>;
  jsonRequest: typeof jsonRequest;
};

export interface WorkflowDependencies {
  transport?: Partial<BridgeTransport>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  imageResource?: typeof imageResource;
  normalizeImageResource?: typeof normalizeImageResource;
  extractDocument?: typeof extractDocument;
  captureStructuredDocument?: typeof captureStructuredDocument;
  captureVisualDocument?: typeof captureVisualDocument;
  preparePage?: typeof preparePage;
  openBridgeApp?: () => void;
  /** Q1/Q2/Q8 mode-policy hooks (defaults use read-only detector and native prompt). */
  detectRisks?: (doc: Document) => RiskAssessment;
  chooseMode?: (assessment: RiskAssessment, currentMode: StoredLayoutMode) => ModeChoiceDecision | null | Promise<ModeChoiceDecision | null>;
  notifyLimitations?: (assessment: RiskAssessment) => boolean;
  presentLimitationsBanner?: (assessment: RiskAssessment) => boolean;
  captureTrustedRaster?: (doc: Document, options: RasterCaptureOptions) => Promise<ExtractionResult>;
  trustedRasterProvider?: TrustedRasterProvider;
  rasterImageFormat?: "png" | "jpeg";
  /** Q1/Q2: default false = never silently switch to article on semantic failure. */
  allowArticleFallbackOnError?: boolean;
  /** Benchmark harness marker: records choiceSource="benchmark-explicit" while still invoking chooser with full prompt. */
  benchmarkExplicitChoice?: boolean;
  explicitModeChoice?: ModeChoiceDecision | (() => ModeChoiceDecision | null);
}

let menusRegistered = false;

export function thoroughScrollContainerExpansionEnabled(): boolean {
  return readValue<boolean>(THOROUGH_SCROLL_CONTAINER_EXPANSION_KEY, false) === true;
}

function layoutMode(): LayoutMode {
  const saved = readValue<string>("layoutMode", "structured");
  return saved === "article" || saved === "visual-complete" ? saved : "structured";
}

/** Legacy native prompt fallback (kept exported for hosts/tests). */
export function defaultPromptModeChoice(assessment: RiskAssessment, currentMode: LayoutMode): ModeChoiceDecision | null {
  const globalPrompt = typeof prompt === "function" ? prompt.bind(globalThis) : null;
  const windowPrompt = typeof window !== "undefined" && typeof window.prompt === "function" ? window.prompt.bind(window) : null;
  const promptFn = globalPrompt || windowPrompt;
  if (!promptFn) throw new Error("MODE_PROMPT_REQUIRED");
  const defaultAnswer = currentMode === "article" ? "3" : currentMode === "visual-complete" ? "2" : "1";
  const message = `${assessment.promptText}

请输入 1 = 语义模式，2 = 视觉完备模式，3 = 正文重排（点取消则不生成）：`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const raw = promptFn(message, defaultAnswer);
    if (raw === undefined) throw new Error("MODE_PROMPT_REQUIRED");
    if (Object.is(raw, null)) return null;
    const value = String(raw).trim().toLowerCase();
    if (value === "1" || value === "semantic") return { mode: "semantic" };
    if (value === "2" || value === "visual-complete" || value === "visual") return { mode: "visual-complete" };
    if (value === "3" || value === "article") return { mode: "article" };
  }
  throw new Error("MODE_PROMPT_INVALID");
}

/** Presents semantic-mode coverage limitations visibly (alert and/or on-page status panel). */
export function defaultNotifyLimitations(assessment: RiskAssessment, doc?: Document): boolean {
  const d = doc || (typeof document !== "undefined" ? document : null);
  const text = [
    "你已选择语义模式。本页命中了需要视觉保真或受信任栅格面的特征，语义模式的覆盖范围与限制如下：",
    ...assessment.features.map(f => `- ${assessment.reasons[f] || f}`),
    "",
    "语义模式只承诺文本可搜、链接可点、排版几何与 losses 账本，不承诺与原网页像素一致；",
    "不可得区域标为 OPAQUE_* 或显式降级并逐条写入 losses 账本。",
  ].join("\n");
  let shown = false;
  try { if (typeof alert === "function") { alert(text); shown = true; } } catch { /* alert may be blocked */ }
  if (!shown && d?.defaultView) {
    try { if (typeof d.defaultView.alert === "function") { d.defaultView.alert(text); shown = true; } } catch { /* ignore */ }
  }
  if (d && d.documentElement) {
    try {
      const prior = d.getElementById("pdf-blitzkrieg-limitations");
      if (prior && prior.parentNode) prior.parentNode.removeChild(prior);
      const panel = d.createElement("div");
      panel.id = "pdf-blitzkrieg-limitations";
      panel.setAttribute("role", "status");
      panel.setAttribute("data-blitzkrieg-limitations", "1");
      panel.style.cssText = "position:fixed;left:12px;bottom:64px;max-width:min(90vw,520px);max-height:35vh;overflow:auto;z-index:2147483646;background:#17243b;color:#fff;padding:12px 14px;border-radius:10px;font:13px/1.5 system-ui;white-space:pre-wrap";
      panel.textContent = text;
      d.documentElement.appendChild(panel);
      const timer = setTimeout(() => { try { panel.remove(); } catch { /* ignore */ } }, 12_000);
      (timer as unknown as { unref?: () => void }).unref?.();
      shown = true;
    } catch { /* DOM unavailable */ }
  }
  return shown;
}

export function modePromptOptOutEnabled(): boolean {
  return readValue<boolean>(MODE_PROMPT_OPT_OUT_KEY, false) === true;
}

function limitationBannerMessage(assessment: RiskAssessment): string {
  return [
    "你已选择语义模式（含已记住的选择）。本页命中需要视觉保真或受信任栅格面的特征，语义模式的限制如下：",
    ...assessment.features.map(f => `- ${assessment.reasons[f] || f}`),
    "语义模式只承诺文本可搜、链接可点、排版几何与 losses 账本，不承诺与原网页像素一致；不可得区域写入 losses 账本。",
  ].join("\n");
}

/** Non-modal on-page limitations banner (OWN_UI-excluded from capture). Never calls alert()/prompt(). */
export function presentLimitationsBanner(assessment: RiskAssessment, doc?: Document): boolean {
  const d = doc || (typeof document !== "undefined" ? document : null);
  if (!d || !d.documentElement) return false;
  try {
    const prior = d.getElementById("pdf-blitzkrieg-limitations");
    if (prior && prior.parentNode) prior.parentNode.removeChild(prior);
    const panel = d.createElement("div");
    panel.id = "pdf-blitzkrieg-limitations";
    panel.setAttribute("role", "status");
    panel.setAttribute("data-blitzkrieg-limitations", "1");
    panel.style.cssText = "position:fixed;left:12px;bottom:64px;max-width:min(90vw,520px);max-height:35vh;overflow:auto;z-index:2147483646;background:#17243b;color:#fff;padding:12px 14px;border-radius:10px;font:13px/1.5 system-ui;white-space:pre-wrap";
    panel.textContent = limitationBannerMessage(assessment);
    d.documentElement.appendChild(panel);
    const timer = setTimeout(() => { try { panel.remove(); } catch { /* ignore */ } }, 12_000);
    (timer as unknown as { unref?: () => void }).unref?.();
    return true;
  } catch { return false; }
}

function makeDialogNode(doc: Document, tag: string, css: string, text?: string): HTMLElement {
  const node = doc.createElement(tag);
  node.style.cssText = css;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * Accessible DOM mode dialog with radio choices, inline semantic limitations and a real
 * "下次不再弹出" checkbox. Removed synchronously before resolving so it can never enter PDF capture.
 */
export function openModeChoiceModal(assessment: RiskAssessment, currentMode: LayoutMode, doc: Document): Promise<ModeChoiceDecision | null> {
  if (!doc || !doc.documentElement || typeof doc.createElement !== "function") {
    throw new Error("MODE_PROMPT_REQUIRED");
  }
  return new Promise<ModeChoiceDecision | null>((resolve) => {
    let done = false;
    const overlay = makeDialogNode(doc, "div",
      "position:fixed;inset:0;z-index:2147483647;background:rgba(8,15,28,0.62);display:flex;align-items:center;justify-content:center;padding:16px");
    overlay.id = "pdf-blitzkrieg-mode-dialog";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("data-pdf-blitzkrieg-own-ui", "1");

    const panel = makeDialogNode(doc, "div",
      "max-width:min(94vw,520px);max-height:86vh;overflow:auto;background:#0f172a;color:#eef4ff;border-radius:14px;padding:18px 18px 14px;font:14px/1.55 system-ui,sans-serif;box-shadow:0 18px 50px rgba(0,0,0,0.45)");
    const title = makeDialogNode(doc, "div", "font-size:18px;font-weight:700;margin-bottom:6px", "选择 PDF 生成模式");
    const intro = makeDialogNode(doc, "div", "color:#cbd5e1;margin-bottom:10px",
      assessment.risky
        ? `本页检测到 ${assessment.features.length} 类需视觉保真的内容特征（${assessment.features.join("、")}）。请选择模式：`
        : "请选择本次生成使用的模式：");
    panel.appendChild(title);
    panel.appendChild(intro);

    const initialValue: SelectedMode = currentMode === "article" ? "article" : currentMode === "visual-complete" ? "visual-complete" : "semantic";
    const options: Array<{ value: SelectedMode; title: string; desc: string }> = [
      { value: "semantic", title: "语义模式（推荐，纯油猴可用）", desc: "文本可选可搜、链接可点、有书签与部分表单域、体积小；不承诺像素一致。" },
      { value: "visual-complete", title: "视觉完备模式（需受信任截图面）", desc: "像素原样+文字层，但需要扩展截图或 CDP 调试协议入口；纯油猴不可用。" },
      { value: "article", title: "正文重排（文章模式）", desc: "重排为标题/段落/表格，不保留原网页布局。" },
    ];
    const radioInputs: HTMLInputElement[] = [];
    for (const opt of options) {
      const row = makeDialogNode(doc, "label", "display:flex;gap:10px;align-items:flex-start;padding:8px;border:1px solid #334155;border-radius:8px;margin-bottom:7px;cursor:pointer");
      const radio = doc.createElement("input");
      radio.type = "radio";
      radio.name = "pdfb-mode-choice-radio";
      radio.value = opt.value;
      radio.checked = opt.value === initialValue;
      radio.style.marginTop = "4px";
      radioInputs.push(radio);
      const textWrap = makeDialogNode(doc, "div", "");
      textWrap.appendChild(makeDialogNode(doc, "div", "font-weight:700", opt.title));
      textWrap.appendChild(makeDialogNode(doc, "div", "font-size:12px;color:#cbd5e1", opt.desc));
      row.appendChild(radio);
      row.appendChild(textWrap);
      panel.appendChild(row);
    }

    const limitBox = makeDialogNode(doc, "div", "background:#172554;color:#dbeafe;border-radius:8px;padding:8px 10px;font-size:12px;margin:6px 0 10px",
      `语义模式限制说明（选择语义模式即表示已知悉）：${assessment.features.length ? assessment.features.map(f => assessment.reasons[f] || f).join("；") + "。" : ""}不承诺与原网页像素一致，复杂局部按 losses 账本显式降级记录。`);
    limitBox.id = "pdf-blitzkrieg-modal-limitations";
    panel.appendChild(limitBox);

    const optOutLabel = makeDialogNode(doc, "label", "display:flex;align-items:center;gap:8px;margin:8px 0 14px;cursor:pointer;font-weight:600");
    const checkbox = doc.createElement("input");
    checkbox.type = "checkbox";
    checkbox.id = "pdf-blitzkrieg-mode-optout";
    checkbox.setAttribute("data-role", "mode-opt-out");
    optOutLabel.appendChild(checkbox);
    optOutLabel.appendChild(makeDialogNode(doc, "span", "", "下次不再弹出（记住本次选择作为默认模式）"));
    panel.appendChild(optOutLabel);

    const btnRow = makeDialogNode(doc, "div", "display:flex;justify-content:flex-end;gap:10px");
    const cancelBtn = makeDialogNode(doc, "button", "padding:8px 14px;border-radius:8px;border:1px solid #475569;background:#1e293b;color:#e2e8f0;cursor:pointer", "取消") as HTMLButtonElement;
    cancelBtn.type = "button";
    cancelBtn.setAttribute("data-role", "mode-cancel");
    const okBtn = makeDialogNode(doc, "button", "padding:8px 18px;border-radius:8px;border:none;background:#2563eb;color:#fff;font-weight:700;cursor:pointer", "确定") as HTMLButtonElement;
    okBtn.type = "button";
    okBtn.setAttribute("data-role", "mode-confirm");
    btnRow.appendChild(cancelBtn);
    btnRow.appendChild(okBtn);
    panel.appendChild(btnRow);
    overlay.appendChild(panel);

    const finish = (value: ModeChoiceDecision | null) => {
      if (done) return;
      done = true;
      try { doc.removeEventListener("keydown", onKey, true); } catch { /* ignore */ }
      try { overlay.remove(); } catch { if (overlay.parentNode) overlay.parentNode.removeChild(overlay); }
      resolve(value);
    };
    const onKey = (ev: Event) => {
      if ((ev as KeyboardEvent).key === "Escape") { ev.preventDefault(); finish(null); }
    };
    cancelBtn.addEventListener("click", () => finish(null));
    okBtn.addEventListener("click", () => {
      const chosen = radioInputs.find(r => r.checked);
      const mode: SelectedMode = chosen?.value === "article" || chosen?.value === "visual-complete" ? chosen.value : "semantic";
      // Semantic limitations box is rendered inside the dialog before confirmation.
      finish({ mode, optOut: checkbox.checked, limitationsPresented: mode === "semantic" });
    });
    doc.addEventListener("keydown", onKey, true);
    doc.documentElement.appendChild(overlay);
  });
}

export async function defaultInteractiveModeChoice(assessment: RiskAssessment, currentMode: LayoutMode): Promise<ModeChoiceDecision | null> {
  if (typeof document !== "undefined" && document && document.documentElement) {
    return openModeChoiceModal(assessment, currentMode, document);
  }
  return defaultPromptModeChoice(assessment, currentMode);
}

/**
 * #83: After loadImages() adds normal images into contract.resources, re-check the actual serialized
 * UTF-8 request size before POST. If it reaches maxBytes, deterministically remove formFields first
 * (then headings), iterating from the last page/block backward and popping array tails, then ledger
 * PAGE_BUDGET_REACHED with exact removed counts, mark attestation PARTIAL and add warnings.
 */
export function enforceFinalRequestBudget(
  extracted: ExtractionResult,
  maxBytes: number = FINAL_REQUEST_SAFE_BYTES,
): { removedForms: number; removedHeadings: number; bytesBefore: number; bytesAfter: number } {
  const encoder = new TextEncoder();
  const byteLen = (value: unknown): number => encoder.encode(JSON.stringify(value)).length;
  const bytesBefore = byteLen(extracted.contract);
  if (bytesBefore < maxBytes) {
    return { removedForms: 0, removedHeadings: 0, bytesBefore, bytesAfter: bytesBefore };
  }
  const formArrays: LayoutFormField[][] = [];
  const headingArrays: LayoutHeading[][] = [];
  for (let pi = extracted.contract.pages.length - 1; pi >= 0; pi--) {
    const blocks = extracted.contract.pages[pi].blocks;
    for (let bi = blocks.length - 1; bi >= 0; bi--) {
      const block = blocks[bi];
      if (block.type !== "layout") continue;
      if (Array.isArray(block.formFields)) formArrays.push(block.formFields);
      if (Array.isArray(block.headings)) headingArrays.push(block.headings);
    }
  }
  const prevLosses = (extracted.contract.losses || []).filter(
    l => !(l.code === "PAGE_BUDGET_REACHED" && typeof l.reason === "string" && l.reason.includes("Final request budget exceeded after loading images")),
  );
  const warnMarker = "最终请求体预算（含已加载图片）超出安全阈值";
  extracted.warnings = (extracted.warnings || []).filter(w => !String(w).includes(warnMarker));

  // #107: ledger entries themselves add UTF-8 JSON bytes to contract. Iteratively trim extras and
  // refresh ledger counts, re-measuring AFTER every ledger update, until the FULL serialized contract
  // is strictly below maxBytes. If even with all formFields/headings removed it cannot fit, refuse to send.
  let removedForms = 0;
  let removedHeadings = 0;
  for (let round = 0; round < 32; round++) {
    let est = byteLen(extracted.contract);
    const drainPool = (pool: unknown[][], isForm: boolean): void => {
      for (const arr of pool) {
        while (arr.length > 0 && est >= maxBytes) {
          const item = arr[arr.length - 1];
          arr.pop();
          est -= byteLen(item) + (arr.length > 0 ? 1 : 0);
          if (isForm) removedForms++;
          else removedHeadings++;
        }
        if (est < maxBytes) break;
      }
    };
    drainPool(formArrays, true);
    est = byteLen(extracted.contract);
    if (est >= maxBytes) drainPool(headingArrays, false);

    if (removedForms > 0 || removedHeadings > 0) {
      const added: LossItem[] = [];
      if (removedForms > 0) {
        added.push({
          code: "PAGE_BUDGET_REACHED", count: removedForms, bbox: null, mechanism: "M5", severity: "warn",
          reason: `Final request budget exceeded after loading images; omitted ${removedForms} form field(s) deterministically (last page backward) to keep POST body under ${maxBytes} bytes`,
        });
      }
      if (removedHeadings > 0) {
        added.push({
          code: "PAGE_BUDGET_REACHED", count: removedHeadings, bbox: null, mechanism: "M5", severity: "warn",
          reason: `Final request budget exceeded after loading images; omitted ${removedHeadings} heading(s) deterministically (last page backward) to keep POST body under ${maxBytes} bytes`,
        });
      }
      extracted.contract.losses = finalizeLosses([...prevLosses, ...added]);
    } else {
      extracted.contract.losses = finalizeLosses(prevLosses);
    }
    if (extracted.contract.attestation) extracted.contract.attestation.status = "PARTIAL";
    else extracted.contract.attestation = { status: "PARTIAL", scope: "contract-geometry", referenceRasterizer: "", dpi: 0, mad: null, deltaGt8Ratio: null };

    const bytesNow = byteLen(extracted.contract);
    if (bytesNow < maxBytes) {
      if (removedForms > 0 || removedHeadings > 0) {
        extracted.warnings.push(`最终请求体预算（含已加载图片）超出安全阈值，已从后往前确定性裁剪表单字段 ${removedForms} 项、标题 ${removedHeadings} 项（PAGE_BUDGET_REACHED，attestation=PARTIAL，最终 ${bytesNow} B）`);
      }
      return { removedForms, removedHeadings, bytesBefore, bytesAfter: bytesNow };
    }
    const allEmpty = formArrays.every(a => a.length === 0) && headingArrays.every(a => a.length === 0);
    if (allEmpty || round === 31) {
      throw new Error("REQUEST_BUDGET_EXCEEDED");
    }
  }
  throw new Error("REQUEST_BUDGET_EXCEEDED");
}

function pushContractLoss(extracted: ExtractionResult, entry: LossItem): void {
  extracted.contract.losses = finalizeLosses([...(extracted.contract.losses || []), entry]);
  if (extracted.contract.attestation) {
    if (extracted.contract.attestation.scope !== "reference-raster") extracted.contract.attestation.status = "PARTIAL";
  } else {
    extracted.contract.attestation = { status: "PARTIAL", scope: "contract-geometry", referenceRasterizer: "", dpi: 0, mad: null, deltaGt8Ratio: null };
  }
}

function token(): string {
  let value = readValue("token", "") as string;
  if (!(value.length >= 32 && value.length <= 128 && /^[A-Za-z0-9_-]+$/.test(value))) {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    value = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    writeValue("token", value);
  }
  return value;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function jobIdentifier(job: Job | null | undefined): string | null {
  if (!job) return null;
  const id = job.id ?? job.jobId;
  return typeof id === "string" && id ? id : null;
}

/** Native JobStore writes state="CANCELLED" and puts the human reason in reason/error. */
export function throwForTerminalJob(job: Job): void {
  if (!job || typeof job.state !== "string") return;
  if (job.state === "CANCELLED") {
    const error = new Error("CANCELLED");
    (error as Error & { terminalJob?: boolean }).terminalJob = true;
    throw error;
  }
  if (job.state === "FAILED") {
    const reason = typeof job.error === "string" && job.error.trim() ? job.error : "GENERATION_FAILED";
    const error = new Error(reason);
    (error as Error & { terminalJob?: boolean }).terminalJob = true;
    throw error;
  }
}

export function openBridgeApp(userGesture = false): void {
  if (typeof document === "undefined") return;
  const uri = `pdfblitzkrieg://connect?token=${encodeURIComponent(token())}`;
  const frame = document.createElement("iframe");
  frame.style.display = "none";
  frame.src = uri;
  document.documentElement.append(frame);
  const frameTimer = setTimeout(() => frame.remove(), 4000);
  (frameTimer as unknown as { unref?: () => void }).unref?.();
  if (userGesture) {
    // A real anchor click inside a user gesture survives CSP frame-src / gesture policies.
    const anchor = document.createElement("a");
    anchor.href = uri;
    anchor.textContent = "点击打开 PDF Blitzkrieg App 完成配对";
    anchor.style.cssText = "position:fixed;top:12px;left:12px;z-index:2147483647;background:#17243b;color:#fff;padding:10px 14px;border-radius:8px;font:14px system-ui";
    document.documentElement.append(anchor);
    try { anchor.click(); } catch { /* visible link remains clickable */ }
    const anchorTimer = setTimeout(() => anchor.remove(), 15_000);
    (anchorTimer as unknown as { unref?: () => void }).unref?.();
  }
}

export function install(): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (window.top !== window.self) return;
  if (!menusRegistered && typeof GM_registerMenuCommand === "function") {
    GM_registerMenuCommand("设置本地桥令牌", () => {
      const entered = prompt("粘贴 PDF Blitzkrieg App 中显示的令牌", "")?.trim();
      if (!entered) return;
      if (!/^[A-Za-z0-9_-]{32,128}$/.test(entered)) { alert("令牌格式无效"); return; }
      writeValue("token", entered);
      writeValue("bridgePort", 0);
      alert("令牌已保存");
    });
    GM_registerMenuCommand("打开本地 App 配对", () => {
      try { openBridgeApp(true); } catch { /* manual instructions below */ }
      alert("已尝试拉起 PDF Blitzkrieg App。若未自动打开，请手动打开 App 复制令牌，或使用菜单「设置本地桥令牌」粘贴。");
    });
    GM_registerMenuCommand("语义模式（文本可选/链接可点，默认）", () => {
      writeValue("layoutMode", "structured");
      alert("已选择语义模式：文本可选可搜、链接可点、标题生成书签、支持文本/复选/下拉表单域；不承诺像素一致。命中风险特征时仍会先提示限制并由你确认。");
    });
    GM_registerMenuCommand("视觉完备模式（受信任栅格面）", () => {
      writeValue("layoutMode", "visual-complete");
      alert("已选择视觉完备模式：通过受信任栅格面保留合成像素并叠加可搜索文字层。需要扩展截图或调试协议等受信任入口；纯油猴页面没有受信任面时会明确提示不可用，不会用 SVG 克隆冒充。");
    });
    GM_registerMenuCommand("正文重排（文章模式）", () => {
      writeValue("layoutMode", "article");
      alert("已选择正文重排：适合文章阅读，重排为标题/段落/表格，不保留网页原版布局。若已开启“下次不再弹出”，后续将直接使用此模式。");
    });
    GM_registerMenuCommand("模式问卷：开关“下次不再弹出”（点击切换）", () => {
      const next = !modePromptOptOutEnabled();
      writeValue(MODE_PROMPT_OPT_OUT_KEY, next);
      const modeLabel = layoutMode() === "article" ? "正文重排" : layoutMode() === "visual-complete" ? "视觉完备模式" : "语义模式";
      alert(next
        ? `已开启“下次不再弹出”：后续生成不再弹出模式问卷，直接使用当前默认模式「${modeLabel}」（选语义模式遇风险页仅在页面角落显示非阻塞限制提示，不弹窗）。如需恢复问卷，再次点击本菜单即可。`
        : "已恢复每次生成弹出模式选择问卷（弹窗内可重新勾选“下次不再弹出”）。");
    });
    GM_registerMenuCommand("包络策略（document 默认／viewport-sequence）", () => {
      const ans = prompt("选择包络策略：\n1 = document（默认稳健：滚动懒加载回顶、fixed 只留一份、H_cap=20000px，超长页面自动提升至最多 50000px，或 200 页）\n2 = viewport-sequence（逐屏视口策略，固定层按屏呈现）", readValue<string>("envelopeStrategy", "document") === "viewport-sequence" ? "2" : "1");
      if (ans === null) return;
      const v = ans.trim().toLowerCase();
      if (v === "1" || v === "document") { writeValue("envelopeStrategy", "document"); alert("已选择 document 稳健包络"); }
      else if (v === "2" || v === "viewport-sequence") { writeValue("envelopeStrategy", "viewport-sequence"); alert("已选择 viewport-sequence 逐屏包络（策略差异会写入包络字段与账本）"); }
      else alert("输入无效，未修改包络策略");
    });
    GM_registerMenuCommand("可见态策略（visible 自然可见／expand-all 展开静态折叠）", () => {
      const ans = prompt("选择可见态策略（Q4）：\n1 = visible（默认保存当前自然可见态，不模拟 hover/focus/点击）\n2 = expand-all（静态展开 <details> 等折叠块并记包络账本；JS 驱动的 Tab/折叠不执行）", readValue<string>("interactionState", "visible") === "expand-all" ? "2" : "1");
      if (ans === null) return;
      const v = ans.trim().toLowerCase();
      if (v === "1" || v === "visible") { writeValue("interactionState", "visible"); alert("已选择当前自然可见态（默认稳健）"); }
      else if (v === "2" || v === "expand-all") { writeValue("interactionState", "expand-all"); alert("已选择展开全部静态折叠入口（仅限静态规则，不执行网页脚本交互）"); }
      else alert("输入无效，未修改可见态策略");
    });
    GM_registerMenuCommand("滚动容器彻底展开：开关（点击切换）", () => {
      const next = !thoroughScrollContainerExpansionEnabled();
      writeValue(THOROUGH_SCROLL_CONTAINER_EXPANSION_KEY, next);
      alert(next
        ? "已开启“彻底展开页面中的滚动容器”：语义模式生成 PDF 时，将内部滚动面板原地展开到完整内容高度，释放被裁剪的溢出文字，采集结束后恢复原网页。"
        : "已关闭“彻底展开页面中的滚动容器”：保持当前屏幕可见布局，隐藏的滚动内容以续页追加到分页点之后。");
    });
    GM_registerMenuCommand("广色域／ICC 色彩策略说明", () => {
      alert("默认色彩策略（Q7）：统一按 sRGB 输出（探针 6/6 口径），检测到 display-p3/rec2020 时提示并在 losses 中落 L2 宽色域账本（WIDE_GAMUT_L2）。\n\n广色域/ICC 捕获入口当前未开放：按 Q7 拍板，必须等目标真机与目标阅读器验证通过（当前设备矩阵为 NOT_RUN）后才开放，本菜单不会静默启用未经证实的能力。");
    });
    GM_registerMenuCommand("打印选项（纸张／方向／边距／页范围）", () => {
      const paperInput = prompt("纸张：a4 或 letter", readValue("printPaper", DEFAULT_PAPER));
      if (paperInput === null) return;
      const orientationInput = prompt("方向：portrait 或 landscape", readValue("printOrientation", DEFAULT_ORIENTATION));
      if (orientationInput === null) return;
      const marginsInput = prompt("边距：default、none 或 top,right,bottom,left（pt）", readValue("printMargins", "default"));
      if (marginsInput === null) return;
      const rangeInput = prompt("页范围：all 或 如 1-3,5", readValue("printPageRange", DEFAULT_PAGE_RANGE));
      if (rangeInput === null) return;
      const paper = paperInput.trim().toLowerCase();
      const orientation = orientationInput.trim().toLowerCase();
      const mTrim = marginsInput.trim().toLowerCase();
      const pageRange = rangeInput.trim() || "all";
      let validated;
      try {
        const marginsObj = mTrim === "none" ? { top: 0, right: 0, bottom: 0, left: 0 }
          : mTrim === "default" ? { ...DEFAULT_MARGINS }
          : (() => {
              const parts = mTrim.split(",").map(p => p.trim());
              if (parts.length !== 4 || parts.some(p => p === "")) throw new Error("边距格式无效：需要四个用逗号分隔的数值");
              const nums = parts.map(p => Number(p));
              if (nums.some(v => !Number.isFinite(v) || v < 0 || v > 144)) throw new Error("边距格式无效：每项必须是 0–144 之间的数值");
              return { top: nums[0], right: nums[1], bottom: nums[2], left: nums[3] };
            })();
        validated = validatePrintOptions({ paper: paper as "a4" | "letter", orientation: orientation as "portrait" | "landscape", margins: marginsObj, pageRange });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        alert(`设置无效：${message}`);
        return;
      }
      writeValue("printPaper", validated.paper);
      writeValue("printOrientation", validated.orientation);
      writeValue("printMargins", mTrim === "none" ? "none" : mTrim === "default" ? "default" : marginsInput.trim());
      writeValue("printPageRange", validated.pageRange);
      alert(confirmPrintOptions(validated));
    });
    menusRegistered = true;
  }
  if (document.getElementById(BUTTON_ID)) return;
  if (!document.getElementById(STYLE_ID)) {
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `#${BUTTON_ID}{position:fixed;right:18px;bottom:18px;z-index:2147483647;border:0;border-radius:12px;padding:13px 18px;background:#17243b;color:#fff;font:600 14px system-ui;box-shadow:0 8px 28px #0004;cursor:pointer;max-width:min(86vw,430px)}#${BUTTON_ID}:disabled{opacity:.8;cursor:wait}`;
    document.documentElement.append(style);
  }
  const button = document.createElement("button");
  button.id = BUTTON_ID;
  button.type = "button";
  button.textContent = `生成 PDF · v${SCRIPT_VERSION}`;
  document.documentElement.append(button);
  const workflow = new Workflow(button);
  button.addEventListener("click", () => {
    if (workflow.running) void workflow.cancel();
    else void workflow.run();
  });
}

export class Workflow {
  running = false;
  cancelRequested = false;
  timeoutRequested = false;
  submissionInFlight = false;
  jobId: string | null = null;
  private port: number | null = null;
  private authToken = "";
  private postAttempted = false;
  private cancelController: AbortController | null = null;
  private readonly transport: BridgeTransport;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly imageResourceFn: typeof imageResource;
  private readonly normalizeImageFn: typeof normalizeImageResource;
  private readonly extractDocumentFn: typeof extractDocument;
  private readonly captureStructuredFn: typeof captureStructuredDocument;
  private readonly captureVisualFn: typeof captureVisualDocument;
  private readonly preparePageFn: typeof preparePage;
  private readonly openAppFn: () => void;
  private readonly detectRisksFn: (doc: Document) => RiskAssessment;
  private readonly chooseModeFn?: WorkflowDependencies["chooseMode"];
  private readonly notifyLimitationsFn: (assessment: RiskAssessment) => boolean;
  private readonly presentLimitationsBannerFn: (assessment: RiskAssessment) => boolean;
  private readonly captureTrustedRasterFn: (doc: Document, options: RasterCaptureOptions) => Promise<ExtractionResult>;
  private readonly trustedRasterProvider?: TrustedRasterProvider;
  private readonly rasterImageFormat: "png" | "jpeg";
  private readonly allowArticleFallbackOnError: boolean;
  private readonly benchmarkExplicitChoice: boolean;
  explicitModeChoice?: ModeChoiceDecision | (() => ModeChoiceDecision | null);

  constructor(private readonly button: HTMLButtonElement, deps: WorkflowDependencies = {}) {
    this.transport = {
      findBridge: deps.transport?.findBridge ?? findBridge,
      jsonRequest: deps.transport?.jsonRequest ?? jsonRequest,
    };
    this.sleep = deps.sleep ?? sleep;
    this.now = deps.now ?? (() => Date.now());
    this.imageResourceFn = deps.imageResource ?? imageResource;
    this.normalizeImageFn = deps.normalizeImageResource ?? normalizeImageResource;
    this.extractDocumentFn = deps.extractDocument ?? extractDocument;
    this.captureStructuredFn = deps.captureStructuredDocument ?? captureStructuredDocument;
    this.captureVisualFn = deps.captureVisualDocument ?? captureVisualDocument;
    this.preparePageFn = deps.preparePage ?? preparePage;
    this.openAppFn = deps.openBridgeApp ?? (() => openBridgeApp(false));
    this.detectRisksFn = deps.detectRisks ?? detectCaptureRisks;
    this.chooseModeFn = deps.chooseMode;
    this.notifyLimitationsFn = deps.notifyLimitations ?? ((a: RiskAssessment) => defaultNotifyLimitations(a, document));
    this.presentLimitationsBannerFn = deps.presentLimitationsBanner ?? ((a: RiskAssessment) => presentLimitationsBanner(a, document));
    this.captureTrustedRasterFn = deps.captureTrustedRaster ?? captureVisualCompleteDocument;
    this.trustedRasterProvider = deps.trustedRasterProvider;
    this.rasterImageFormat = deps.rasterImageFormat ?? "png";
    this.allowArticleFallbackOnError = deps.allowArticleFallbackOnError === true;
    this.benchmarkExplicitChoice = deps.benchmarkExplicitChoice === true;
    this.explicitModeChoice = deps.explicitModeChoice;
  }

  private status(text: string): void {
    this.button.textContent = text;
  }

  checkpoint(): void {
    if (this.cancelRequested || this.cancelController?.signal.aborted) throw new Error("CANCELLED");
  }

  private request(port: number, method: string, path: string, body?: string, timeout = 15_000) {
    const extra: JsonRequestOptions = {};
    if (this.cancelController) extra.signal = this.cancelController.signal;
    return this.transport.jsonRequest(port, method, path, this.authToken, body, timeout, extra);
  }

  async connect(): Promise<void> {
    this.authToken = token();
    let sawHealthy401 = false;
    let port = await this.transport.findBridge();
    this.checkpoint();
    if (port !== null) {
      const auth = await this.request(port, "GET", "/v1/jobs", undefined, 8_000).catch((error: unknown) => {
        if (error instanceof Error && error.message === "CANCELLED") throw error;
        return null;
      });
      this.checkpoint();
      if (auth?.status === 200) { this.port = port; return; }
      if (auth?.status === 401) {
        sawHealthy401 = true;
        this.authToken = token();
        const retry = await this.request(port, "GET", "/v1/jobs", undefined, 8_000).catch((error: unknown) => {
          if (error instanceof Error && error.message === "CANCELLED") throw error;
          return null;
        });
        this.checkpoint();
        if (retry?.status === 200) { this.port = port; return; }
      }
    }

    // Opening the App is asynchronous. Keep probing briefly instead of failing immediately.
    this.status("正在启动 PDF Blitzkrieg…");
    try { this.openAppFn(); } catch { /* manual launch remains available */ }
    const deadline = this.now() + 15_000;
    while (this.now() < deadline) {
      this.checkpoint();
      const remainingBeforeSleep = deadline - this.now();
      if (remainingBeforeSleep < 500) break;
      await this.sleep(Math.min(900, Math.max(0, remainingBeforeSleep - 500)));
      this.checkpoint();
      port = await this.transport.findBridge();
      this.checkpoint();
      if (port === null) continue;
      const remaining = deadline - this.now();
      if (remaining < 500) break;
      const auth = await this.request(port, "GET", "/v1/jobs", undefined, Math.max(500, Math.min(5_000, remaining))).catch((error: unknown) => {
        if (error instanceof Error && error.message === "CANCELLED") throw error;
        return null;
      });
      this.checkpoint();
      if (auth?.status === 200) { this.port = port; return; }
      if (auth?.status === 401) { sawHealthy401 = true; continue; }
    }
    throw new Error(sawHealthy401 ? "TOKEN_MISMATCH" : "NO_BRIDGE");
  }

  async loadContract(): Promise<ExtractionResult> {
    this.status("等待页面与图片就绪…");
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pageTimedOut = false;
    const shouldCancel = () => this.cancelRequested || pageTimedOut || Boolean(this.cancelController?.signal.aborted);
    const cancelSignal = this.cancelController?.signal;
    try {
      return await Promise.race([
        (async () => {
          const preparation = await this.preparePageFn(document, { shouldCancel });
          this.checkpoint();
          // v0.3.21: surface pages that never hydrated (literal `[popover:]` placeholders, missing
          // icons/controls) instead of silently shipping an unrendered skeleton as the PDF.
          const pendingPlaceholders = preparation && typeof preparation.pendingPlaceholders === "number" ? preparation.pendingPlaceholders : 0;
          const preparationWarnings: string[] = [];
          if (pendingPlaceholders > 0) {
            const sample = preparation && preparation.placeholderSample ? `（示例：${preparation.placeholderSample}）` : "";
            preparationWarnings.push(`检测到 ${pendingPlaceholders} 处未水合占位符${sample}，站点脚本可能未加载完成，建议刷新网页后重新生成`);
          }
          const print = printOptionsFromStorage(readValue);
          const geometry = computeContentGeometry(print);
          const ratio = geometry.contentRatio;
          const envelopeStrategy = readValue<string>("envelopeStrategy", "document") === "viewport-sequence" ? "viewport-sequence" : "document";
          const interactionState = readValue<string>("interactionState", "visible") === "expand-all" ? "expand-all" : "visible";
          const thoroughScrollContainerExpansion = thoroughScrollContainerExpansionEnabled();
          let activeRiskRecord: ModeRiskRecord = {
            riskFeatures: [], promptShown: false, selectedMode: "semantic",
            choiceSource: "default-no-risk", limitationsPresented: false, semanticLimitCodes: [],
          };
          const attachPrint = (extracted: ExtractionResult): ExtractionResult => {
            extracted.contract.version = 4;
            extracted.contract.meta.print = {
              paper: print.paper,
              orientation: print.orientation,
              margins: { ...print.margins },
              pageRange: print.pageRange,
            };
            // Lets the bridge/App detect an outdated userscript in the browser.
            extracted.contract.meta.scriptVersion = SCRIPT_VERSION;
            extracted.contract.meta.sourceUrl = safeSourceUrl(extracted.contract.meta.sourceUrl || document.location?.href || "");
            extracted.contract.meta.risk = activeRiskRecord;
            // Keep the producer's real executed envelope: never overwrite strategy/sticky/fixed or
            // relabel interactionState to something the producer did not actually execute.
            extracted.contract.meta.envelope = buildDefaultEnvelope(extracted.contract.meta.envelope || {});
            if (preparationWarnings.length) extracted.warnings.push(...preparationWarnings);
            return extracted;
          };

          // Q1/Q2/Q8: read-only auto-detection, mandatory user choice on risky pages, no silent mode switch.
          const assessment = this.detectRisksFn(document);
          let chosenMode: SelectedMode;
          let promptShown = false;
          let choiceSource: ModeRiskRecord["choiceSource"] = "default-no-risk";
          let decisionLimitations = false;

          const explicit = this.explicitModeChoice;
          if (explicit) {
            const resolved = typeof explicit === "function" ? explicit() : explicit;
            if (!resolved) throw new Error("CANCELLED");
            chosenMode = resolved.mode;
            decisionLimitations = Boolean(resolved.limitationsPresented);
            // Host/benchmark caller explicitly supplied the choice on its own behalf via this hook.
            promptShown = true;
            choiceSource = "benchmark-explicit";
          } else if (modePromptOptOutEnabled()) {
            // User checked "下次不再弹出": run stored layoutMode without prompting; record promptShown=false honestly.
            const current = layoutMode();
            chosenMode = current === "article" ? "article" : current === "visual-complete" ? "visual-complete" : "semantic";
            promptShown = false;
            choiceSource = "saved-preference";
          } else if (assessment.risky) {
            const decision = this.chooseModeFn
              ? await this.chooseModeFn(assessment, layoutMode())
              : await defaultInteractiveModeChoice(assessment, layoutMode());
            if (!decision) throw new Error("CANCELLED");
            chosenMode = decision.mode;
            decisionLimitations = Boolean(decision.limitationsPresented);
            promptShown = true;
            choiceSource = this.benchmarkExplicitChoice ? "benchmark-explicit" : "user";
            if (decision.optOut === true) {
              writeValue("layoutMode", chosenMode === "article" ? "article" : chosenMode === "visual-complete" ? "visual-complete" : "structured");
              writeValue(MODE_PROMPT_OPT_OUT_KEY, true);
            }
          } else {
            const current = layoutMode();
            chosenMode = current === "article" ? "article" : current === "visual-complete" ? "visual-complete" : "semantic";
            choiceSource = current === "structured" ? "default-no-risk" : "explicit-menu";
          }

          let limitationsPresented = false;
          if (assessment.risky && chosenMode === "semantic") {
            limitationsPresented = choiceSource === "saved-preference"
              ? this.presentLimitationsBannerFn(assessment)
              : (decisionLimitations || this.notifyLimitationsFn(assessment));
            if (!limitationsPresented) throw new Error("MODE_LIMITATIONS_NOT_SHOWN");
          }
          activeRiskRecord = buildModeRiskRecord(assessment, chosenMode, promptShown, choiceSource, limitationsPresented);

          if (chosenMode === "article") {
            this.status("正在重排正文…");
            const detailsExpansion = interactionState === "expand-all" ? expandClosedDetailsForCapture(document, 500) : null;
            try {
              const extracted = this.extractDocumentFn(
                document,
                document.location?.href || "",
                interactionState === "expand-all" ? { interactionState: "expand-all" } : undefined,
              );
              if (!extracted.contract.pages.some(page => page.blocks.length > 0)) throw new Error("EMPTY_PAGE");
              if (interactionState === "expand-all") {
                pushContractLoss(extracted, {
                  code: "INTERACTION_LIMIT_DOC", count: Math.max(1, detailsExpansion?.count ?? 0), bbox: null, mechanism: "M2", severity: "info",
                  reason: `Article expand-all opened ${detailsExpansion?.count ?? 0} closed <details> before reflow extraction and restored DOM afterwards; JS-driven tabs/accordions are not simulated`,
                });
              }
              return attachPrint(extracted);
            } finally {
              detailsExpansion?.restore();
            }
          }

          if (chosenMode === "visual-complete") {
            this.status("正在通过受信任栅格面捕获视觉完备页面…");
            const visual = await this.captureTrustedRasterFn(document, {
              shouldCancel,
              signal: cancelSignal,
              onProgress: (completed, total, phase) => {
                if (!this.running || total <= 0) return;
                this.status(phase === "resources" ? `受信任栅格资源 ${completed}/${total}…` : `受信任栅格切片 ${completed}/${total}…`);
              },
              contentRatio: ratio,
              contentWidth: geometry.contentWidth,
              contentHeightPt: geometry.contentHeight,
              envelopeStrategy,
              interactionState,
              imageFormat: this.rasterImageFormat,
              riskRecord: activeRiskRecord,
              ...(this.trustedRasterProvider ? { trustedRasterProvider: this.trustedRasterProvider } : {}),
            });
            if (!visual.contract.pages.length) throw new Error("EMPTY_PAGE");
            return attachPrint(visual);
          }

          this.status(assessment.risky ? "正在按你选择的语义模式提取（限制已展示并记帐）…" : "正在提取独立网页元素…");
          try {
            const structured = await this.captureStructuredFn(document, {
              shouldCancel,
              signal: cancelSignal,
              onProgress: (completed, total) => {
                if (this.running && total > 0) this.status(`处理独立图标与局部内容 ${completed}/${total}…`);
              },
              contentRatio: ratio,
              envelopeStrategy,
              interactionState,
              thoroughScrollContainerExpansion,
              // OP-1.5/1.6: semantic ledger and continuation-target resolution are enabled only on
              // the semantic capture path; contentWidth drives the native pt minimum filter.
              contentWidth: geometry.contentWidth,
              semanticLinkLedger: true,
              preferContinuationTargets: true,
              riskRecord: activeRiskRecord,
            });
            if (!structured.contract.pages.length) throw new Error("EMPTY_PAGE");
            if (assessment.risky) {
              pushContractLoss(structured, {
                code: "MODE_SEMANTIC_LIMIT", count: 1, bbox: null, mechanism: "M1", severity: "warn", category: "F1",
                reason: choiceSource === "saved-preference"
                ? `User selected semantic mode via saved preference ("next time do not ask"); non-modal limitations banner presented for: ${assessment.features.join(", ")}`
                : `User explicitly chose semantic mode after semantic-mode limitations were presented for: ${assessment.features.join(", ")}`,
              });
            }
            return attachPrint(structured);
          } catch (error) {
            const code = error instanceof Error ? error.message : "STRUCTURED_RENDER_FAILED";
            if (code === "CANCELLED" || code === "PAGE_TIMEOUT" || code === "TIMEOUT") throw error;
            // Q1/Q2: never silently switch to article on failure unless caller explicitly enabled it.
            if (!this.allowArticleFallbackOnError) throw error;
            this.status("元素提取失败，按显式配置降级为正文重排…");
            const fallback = this.extractDocumentFn(document);
            fallback.warnings.unshift(`元素保真生成失败（${cleanSingleLine(code, 80)}），已按显式配置降级为正文重排（MODE_FALLBACK_EXPLICIT）；PDF 不保留网页原布局`);
            if (!fallback.contract.pages.some(page => page.blocks.length > 0)) throw new Error("EMPTY_PAGE");
            pushContractLoss(fallback, {
              code: "MODE_FALLBACK_EXPLICIT", count: 1, bbox: null, mechanism: "M3", severity: "warn", category: "F8",
              reason: `Explicit allowArticleFallbackOnError=true enabled article fallback after semantic capture failed (${cleanSingleLine(code, 80)})`,
            });
            const out = attachPrint(fallback);
            out.contract.meta.risk = activeRiskRecord;
            out.contract.meta.captureMode = "article";
            return out;
          }
        })(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            pageTimedOut = true;
            reject(new Error("PAGE_TIMEOUT"));
          }, PAGE_BUDGET_MS);
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  async loadImages(extracted: ExtractionResult): Promise<void> {
    let cursor = 0;
    let completed = 0;
    let totalCharacters = Object.values(extracted.contract.resources).reduce((sum, resource) => sum + resource.data.length, 0);
    const deadline = this.now() + IMAGE_BUDGET_MS;
    const worker = async () => {
      while (cursor < extracted.images.length) {
        this.checkpoint();
        if (this.now() >= deadline) throw new Error("IMAGE_TIMEOUT");
        const index = cursor++;
        const image = extracted.images[index];
        this.status(`处理图片 ${Math.min(completed + 1, extracted.images.length)}/${extracted.images.length}…`);
        try {
          let resource = await this.imageResourceFn(image, {
            allowBrowserFormats: extracted.contract.version === 4,
            ...(this.cancelController ? { signal: this.cancelController.signal } : {}),
          });
          this.checkpoint();
          if (extracted.contract.version === 4) {
            resource = await this.normalizeImageFn(document, resource, this.cancelController ? { signal: this.cancelController.signal } : {});
          }
          this.checkpoint();
          totalCharacters += resource.data.length;
          if (totalCharacters > 44 * 1024 * 1024) throw new Error("TOO_LARGE");
          extracted.contract.resources[image.ref] = resource;
        } catch (error) {
          if (this.cancelRequested || (error instanceof Error && ["CANCELLED", "TOO_LARGE"].includes(error.message))) throw error;
          extracted.warnings.push(`已跳过图片 ${image.ref}（已记入 losses 账本）`);
          // Synchronous block: atomic within this JS turn (no await inside the catch).
          extracted.contract.losses = finalizeLosses([...(extracted.contract.losses || []), {
            code: "IMAGE_RESOURCE_SKIPPED", count: 1, bbox: null, mechanism: "M4", severity: "warn",
            reason: "Image failed to load/normalize and was omitted instead of drawing a blank box",
          }]);
          if (extracted.contract.attestation && extracted.contract.attestation.status === "PASS") {
            extracted.contract.attestation.status = "PARTIAL";
          }
          for (const page of extracted.contract.pages) {
            page.blocks = page.blocks.map((block: Record<string, any>) => {
              if (block.type === "layout" && Array.isArray(block.elements)) {
                return { ...block, elements: block.elements.filter((element: Record<string, any>) => element.ref !== image.ref) };
              }
              return block;
            }).filter((block: Record<string, any>) => block.ref !== image.ref);
          }
        } finally {
          completed++;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(IMAGE_CONCURRENCY, extracted.images.length) }, worker));
    this.checkpoint();
  }

  async recoverJob(port: number, submittedAt: number): Promise<Job | null> {
    const response = await this.transport.jsonRequest(port, "GET", "/v1/jobs", this.authToken, undefined, 8000);
    if (response.status !== 200 || !Array.isArray(response.body?.jobs)) return null;
    const jobs = (response.body.jobs as Job[]).filter((job: Job) => job && Number(job.createdAt || 0) >= submittedAt - 2000 && jobIdentifier(job));
    // Without a server-echoed request id we can only claim an unambiguously unique candidate;
    // never pick "latest" and risk downloading/cancelling another tab's PDF.
    return jobs.length === 1 ? jobs[0] : null;
  }

  async pollJob(id: string): Promise<Job> {
    let failures = 0;
    while (true) {
      this.checkpoint();
      let retryable = false;
      try {
        const response = await this.request(this.port!, "GET", `/v1/jobs/${encodeURIComponent(id)}`, undefined, 8000);
        if (response.status === 200 && response.body && typeof response.body.state === "string") {
          failures = 0;
          const job = response.body;
          if (job.state === "COMPLETE") {
            if (this.cancelRequested) throw new Error("CANCELLED_AFTER_COMMIT");
            return job;
          }
          throwForTerminalJob(job);
          this.status(job.totalPages > 0 ? `生成 PDF ${job.completedPages}/${job.totalPages} 页…` : "正在生成 PDF…");
        } else if (response.status === 401) {
          throw new Error("TOKEN_MISMATCH");
        } else if (response.status === 404) {
          throw new Error("JOB_LOST");
        } else if (response.status >= 400 && response.status < 500) {
          throw new Error(typeof response.body?.error === "string" && response.body.error ? response.body.error : `HTTP_${response.status}`);
        } else {
          retryable = true; // Includes 200 with null/array/missing state body and 5xx.
        }
      } catch (error) {
        if ((error as Error & { terminalJob?: boolean })?.terminalJob) throw error;
        if (error instanceof Error && ["CANCELLED", "CANCELLED_AFTER_COMMIT", "JOB_LOST"].includes(error.message)) throw error;
        if (!(error instanceof Error) || !["NETWORK", "TIMEOUT"].includes(error.message)) {
          if (!retryable) throw error;
        }
        retryable = true;
      }
      if (retryable) {
        failures++;
        if (failures >= 3) {
          const replacement = await this.transport.findBridge();
          this.checkpoint();
          if (replacement !== null) { this.port = replacement; failures = 0; }
          else throw new Error("BRIDGE_DISCONNECTED");
        }
      }
      await this.sleep(700);
    }
  }

  async generate(extracted: ExtractionResult): Promise<Job> {
    enforceFinalRequestBudget(extracted);
    this.status("正在提交生成任务…");
    let job: Job | null = null;
    const submittedAt = this.now();
    this.submissionInFlight = true;
    this.postAttempted = true;
    try {
      const response = await this.request(this.port!, "POST", "/v1/generate", JSON.stringify(extracted.contract), 130_000);
      if (response.status === 200 || response.status === 202) job = response.body;
      else if (response.status === 409) throw new Error("BUSY");
      else if (response.status === 413) throw new Error("TOO_LARGE");
      else if (response.status === 401) throw new Error("TOKEN_MISMATCH");
      else throw new Error(response.body?.error || `HTTP_${response.status}`);
    } catch (error) {
      const code = error instanceof Error ? error.message : "GENERATION_FAILED";
      if (code === "CANCELLED" || this.cancelRequested) throw new Error(this.timeoutRequested ? "TIMEOUT" : "CANCELLED");
      if (!["NETWORK", "TIMEOUT"].includes(code)) throw error;
      // The server may have accepted the POST before its response was lost. Attach only to an
      // unambiguous task; never blindly POST or guess the newest job in a multi-tab race.
      await this.sleep(1000);
      this.checkpoint();
      job = await this.recoverJob(this.port!, submittedAt).catch((recoverError: unknown) => {
        if (recoverError instanceof Error && recoverError.message === "CANCELLED") throw recoverError;
        return null;
      });
      if (!job) throw new Error("RESULT_UNKNOWN");
      this.jobId = jobIdentifier(job);
      throwForTerminalJob(job);
    } finally {
      this.submissionInFlight = false;
    }
    if (!job) throw new Error("GENERATION_FAILED");
    this.jobId = jobIdentifier(job) || this.jobId;
    throwForTerminalJob(job);
    if (job.state === "COMPLETE") {
      if (this.cancelRequested) {
        await this.cancelRemote();
        throw new Error("CANCELLED_AFTER_COMMIT");
      }
      this.checkpoint();
      return job;
    }
    if (!this.jobId) throw new Error("GENERATION_FAILED");
    if (this.cancelRequested) {
      await this.cancelRemote();
      throw new Error("CANCELLED");
    }
    this.checkpoint();
    return await this.pollJob(this.jobId);
  }

  async perform(): Promise<void> {
    await this.connect();
    this.checkpoint();
    const extracted = await this.loadContract();
    this.checkpoint();
    await this.loadImages(extracted);
    this.checkpoint();
    const result = await this.generate(extracted);
    if (this.cancelRequested) {
      this.button.style.background = "#526072";
      this.status(this.friendlyError("CANCELLED_AFTER_COMMIT"));
      return;
    }
    const downloaded = result.outputUri ? this.download(result.outputUri) : false;
    const failedPages = Number(result.failedPages || 0);
    const warningCount = Number(result.warnings?.length || 0) + extracted.warnings.length + failedPages;
    this.button.style.background = warningCount ? "#a15c00" : "#18794e";
    const layoutLabel = extracted.contract.meta.captureMode === "visual-complete" || extracted.contract.meta.layout === "visual-complete" ? "视觉完备"
      : extracted.contract.meta.layout === "structured" ? "元素保真"
      : extracted.contract.meta.layout === "visual" ? "视觉克隆（兼容）" : "正文重排";
    const savedHint = result.outputUri && !downloaded ? " · 已保存到 下载/PDF Blitzkrieg" : "";
    this.status(warningCount
      ? `${layoutLabel} PDF 已生成 · ${warningCount} 条警告${savedHint}`
      : `${layoutLabel} PDF 已生成 · ${result.pages || 0} 页${savedHint}`);
    if (extracted.warnings.length) console.warn("PDF Blitzkrieg", extracted.warnings);
    if (result.warnings?.length) console.warn("PDF Blitzkrieg", result.warnings);
  }

  async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.cancelRequested = false;
    this.timeoutRequested = false;
    this.submissionInFlight = false;
    this.postAttempted = false;
    this.jobId = null;
    this.cancelController = new AbortController();
    this.button.disabled = false;
    this.button.style.background = "#17243b";
    this.status("准备生成 · 点击取消");
    const timer = setTimeout(() => {
      this.timeoutRequested = true;
      this.cancelRequested = true;
      this.status("生成超时，正在取消并清理…");
      this.cancelController?.abort();
      void this.cancelRemote(true);
    }, TOTAL_BUDGET_MS);
    try {
      await this.perform();
    } catch (error) {
      let code = error instanceof Error ? error.message : "GENERATION_FAILED";
      if (code !== "CANCELLED_AFTER_COMMIT" && (this.cancelRequested || code === "CANCELLED")) {
        code = this.timeoutRequested ? "TIMEOUT" : "CANCELLED";
      }
      if (this.timeoutRequested && code === "TIMEOUT") { /* already mapped */ }
      if (code !== "CANCELLED_AFTER_COMMIT") await this.cancelRemote(true);
      const neutralCancel = code === "CANCELLED" || code === "TIMEOUT" || code === "CANCELLED_AFTER_COMMIT";
      this.button.style.background = neutralCancel ? "#526072" : "#a42828";
      this.status(this.friendlyError(code));
      if (!neutralCancel) console.error("PDF Blitzkrieg", error);
    } finally {
      clearTimeout(timer);
      this.running = false;
      this.submissionInFlight = false;
      this.jobId = null;
      this.cancelController = null;
      this.button.disabled = false;
      const resetTimer = setTimeout(() => {
        if (!this.running) {
          this.button.textContent = `生成 PDF · v${SCRIPT_VERSION}`;
          this.button.style.background = "#17243b";
        }
      }, 6000);
      (resetTimer as unknown as { unref?: () => void }).unref?.();
    }
  }

  async cancel(): Promise<void> {
    if (!this.running) return;
    this.cancelRequested = true;
    this.button.disabled = true;
    this.status("正在取消并清理…");
    this.cancelController?.abort();
    await this.cancelRemote();
  }

  async cancelRemote(force = false): Promise<void> {
    if (!this.port || (!this.jobId && !this.submissionInFlight && !(force && this.postAttempted))) return;
    const id = this.jobId || "active";
    try {
      // Do not pass the already-aborted run signal here: the cancel request itself must go out.
      const response = await this.transport.jsonRequest(
        this.port, "POST", `/v1/jobs/${encodeURIComponent(id)}/cancel`, this.authToken, "{}", 5000,
      );
      if ((response.status < 200 || response.status >= 300) && response.status !== 404) {
        console.warn(`PDF Blitzkrieg cancel returned HTTP ${response.status}`);
      }
    } catch { /* App-side timeout is the final backstop */ }
  }

  friendlyError(code: string): string {
    switch (code) {
      case "CANCELLED": return "已取消，未保留未完成 PDF";
      case "CANCELLED_AFTER_COMMIT": return "已取消，但 PDF 可能已保存到 下载/PDF Blitzkrieg（未自动打开）";
      case "TIMEOUT": return "生成超时，已取消并清理";
      case "PAGE_TIMEOUT": return "页面展开或元素提取超时，请减少内容后重试";
      case "IMAGE_TIMEOUT": return "图片处理超时，请重试";
      case "EMPTY_PAGE": return "未读取到可生成内容，请展开页面后重试";
      case "NO_BRIDGE": return "仍未连接本地桥：请手动打开 PDF Blitzkrieg App 保持运行，或用菜单「打开本地 App 配对」/「设置本地桥令牌」配对";
      case "TOKEN_MISMATCH": return "桥令牌不匹配：请打开 App 重新复制令牌，或用菜单「设置本地桥令牌」粘贴";
      case "BUSY": return "已有 PDF 正在生成，请等待或先取消";
      case "TOO_LARGE": return "页面内容超过大小限制";
      case "BRIDGE_DISCONNECTED": return "桥连接中断，请重新打开 App";
      case "RESULT_UNKNOWN": return "提交结果未知，请在 App 检查任务，未自动重发或下载";
      case "BRIDGE_API_UNAVAILABLE": return "请启用油猴脚本及 GM 请求权限";
      case "MODE_PROMPT_REQUIRED": return "当前环境无法弹出模式选择提示，已停止生成（不会静默替你选择模式）";
      case "MODE_PROMPT_INVALID": return "模式选择输入无效，已停止生成，请重新发起并选择 1/2/3";
      case "MODE_LIMITATIONS_NOT_SHOWN": return "语义模式限制说明未能展示，已停止生成（不会在未说明限制时静默选语义）";
      case "TRUSTED_SURFACE_UNAVAILABLE": return "当前入口没有受信任栅格截图面，不能承诺 U_ref 视觉原样：请在扩展/调试协议入口使用，或显式改选语义模式";
      case "UNSUPPORTED_CONTRACT_VERSION": return "App 只支持 Contract v4，请升级 App 与油猴脚本到 v0.4.0-rc.18 及以上";
      default: return `生成失败：${code.slice(0, 90)}`;
    }
  }

  download(uri: string): boolean {
    // PDFs are already committed to Downloads/MediaStore. content:// links in web pages are
    // usually blocked or open an ERR_UNKNOWN_URL_SCHEME tab; tell the user where the file is.
    if (/^(content|file):/i.test(uri)) return false;
    const anchor = document.createElement("a");
    anchor.href = uri;
    anchor.download = "PDF-Blitzkrieg.pdf";
    anchor.target = "_blank";
    document.documentElement.append(anchor);
    anchor.click();
    anchor.remove();
    return true;
  }
}

if (typeof globalThis !== "undefined" && !(globalThis as { __PDF_BLITZKRIEG_NO_AUTOINSTALL?: boolean }).__PDF_BLITZKRIEG_NO_AUTOINSTALL &&
  typeof window !== "undefined" && typeof document !== "undefined" && window.top === window.self) {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", install, { once: true });
  else install();
}
