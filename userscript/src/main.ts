// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import { findBridge, jsonRequest, readValue, writeValue } from "./bridge";
import type { JsonRequestOptions } from "./bridge";
import { extractDocument, imageResource } from "./extractor";
import type { ExtractionResult } from "./extractor";
import { preparePage } from "./readiness";
import { captureVisualDocument, normalizeImageResource } from "./visual";
import { captureStructuredDocument } from "./structured";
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

const SCRIPT_VERSION = "0.3.34";
const BUTTON_ID = "pdf-blitzkrieg-generate";
const STYLE_ID = "pdf-blitzkrieg-style";
const IMAGE_CONCURRENCY = 4;
const PAGE_BUDGET_MS = 180_000;
const IMAGE_BUDGET_MS = 90_000;
const TOTAL_BUDGET_MS = 8 * 60_000;

type LayoutMode = "structured" | "visual" | "article";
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
}

let menusRegistered = false;

function layoutMode(): LayoutMode {
  const saved = readValue<string>("layoutMode", "structured");
  return saved === "visual" || saved === "article" ? saved : "structured";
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
    GM_registerMenuCommand("使用元素保真布局（默认）", () => {
      writeValue("layoutMode", "structured");
      alert("已选择元素保真：文本、图片、图标和容器按原顺序独立输出");
    });
    GM_registerMenuCommand("使用整页快照（兼容模式）", () => {
      writeValue("layoutMode", "visual");
      alert("已选择整页快照：保留外观，但页面主体是位图，仅建议兼容复杂页面时使用");
    });
    GM_registerMenuCommand("使用正文重排（文章模式）", () => {
      writeValue("layoutMode", "article");
      alert("已选择正文重排：适合文章阅读，不保留网页原版布局");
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
          const attachPrint = (extracted: ExtractionResult): ExtractionResult => {
            extracted.contract.meta.print = {
              paper: print.paper,
              orientation: print.orientation,
              margins: { ...print.margins },
              pageRange: print.pageRange,
            };
            // Lets the bridge/App detect an outdated userscript in the browser.
            extracted.contract.meta.scriptVersion = SCRIPT_VERSION;
            if (preparationWarnings.length) extracted.warnings.push(...preparationWarnings);
            return extracted;
          };
          if (layoutMode() === "article") {
            this.status("正在重排正文…");
            const extracted = this.extractDocumentFn(document);
            if (!extracted.contract.pages.some(page => page.blocks.length > 0)) throw new Error("EMPTY_PAGE");
            return attachPrint(extracted);
          }
          const mode = layoutMode();
          this.status(mode === "structured" ? "正在提取独立网页元素…" : "正在保留整页视觉快照…");
          try {
            if (mode === "structured") {
              const structured = await this.captureStructuredFn(document, {
                shouldCancel,
                signal: cancelSignal,
                onProgress: (completed, total) => {
                  if (this.running && total > 0) this.status(`处理独立图标与局部内容 ${completed}/${total}…`);
                },
                contentRatio: ratio,
              });
              if (!structured.contract.pages.length) throw new Error("EMPTY_PAGE");
              return attachPrint(structured);
            }
            const visual = await this.captureVisualFn(document, {
              shouldCancel,
              signal: cancelSignal,
              onProgress: (completed, total, phase) => {
                if (!this.running) return;
                this.status(phase === "resources"
                  ? `内联视觉资源 ${completed}/${total}…`
                  : `渲染网页切片 ${completed}/${total}…`);
              },
              contentRatio: ratio,
              contentWidth: geometry.contentWidth,
            });
            if (!visual.contract.pages.length) throw new Error("EMPTY_PAGE");
            return attachPrint(visual);
          } catch (error) {
            const code = error instanceof Error ? error.message : "STRUCTURED_RENDER_FAILED";
            if (code === "CANCELLED" || code === "PAGE_TIMEOUT") throw error;
            console.warn(`PDF Blitzkrieg ${mode} capture failed; using article fallback`, error);
            this.status(mode === "structured" ? "元素提取不可用，正在降级为正文重排…" : "视觉快照不可用，正在降级为正文重排…");
            const fallback = this.extractDocumentFn(document);
            fallback.warnings.unshift(mode === "structured"
              ? `元素保真生成失败（${code}），已降级为正文重排；PDF 不保留网页原布局`
              : `整页快照生成失败（${code}），已降级为正文重排；PDF 不保留网页原版布局`);
            if (!fallback.contract.pages.some(page => page.blocks.length > 0)) throw new Error("EMPTY_PAGE");
            return attachPrint(fallback);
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
            allowBrowserFormats: extracted.contract.version >= 2,
            ...(this.cancelController ? { signal: this.cancelController.signal } : {}),
          });
          this.checkpoint();
          if (extracted.contract.version >= 2) {
            resource = await this.normalizeImageFn(document, resource, this.cancelController ? { signal: this.cancelController.signal } : {});
          }
          this.checkpoint();
          totalCharacters += resource.data.length;
          if (totalCharacters > 44 * 1024 * 1024) throw new Error("TOO_LARGE");
          extracted.contract.resources[image.ref] = resource;
        } catch (error) {
          if (this.cancelRequested || (error instanceof Error && ["CANCELLED", "TOO_LARGE"].includes(error.message))) throw error;
          extracted.warnings.push(`已跳过图片 ${image.ref}`);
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
    const layoutLabel = extracted.contract.meta.layout === "structured" ? "元素保真"
      : extracted.contract.meta.layout === "visual" ? "整页快照" : "正文重排";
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
