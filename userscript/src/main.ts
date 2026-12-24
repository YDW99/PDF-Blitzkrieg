import { findBridge, jsonRequest, readValue, writeValue } from "./bridge";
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

const BUTTON_ID = "pdf-blitzkrieg-generate";
const STYLE_ID = "pdf-blitzkrieg-style";
const IMAGE_CONCURRENCY = 4;
const PAGE_BUDGET_MS = 180_000;
const IMAGE_BUDGET_MS = 90_000;
const TOTAL_BUDGET_MS = 8 * 60_000;

type LayoutMode = "structured" | "visual" | "article";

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

function openBridgeApp(): void {
  const uri = `pdfblitzkrieg://connect?token=${encodeURIComponent(token())}`;
  const frame = document.createElement("iframe");
  frame.style.display = "none";
  frame.src = uri;
  document.documentElement.append(frame);
  setTimeout(() => frame.remove(), 4000);
}

function install(): void {
  if (document.getElementById(BUTTON_ID)) return;
  if (typeof GM_registerMenuCommand === "function") {
    GM_registerMenuCommand("设置本地桥令牌", () => {
      const entered = prompt("粘贴 PDF Blitzkrieg App 中显示的令牌", "")?.trim();
      if (!entered) return;
      if (!/^[A-Za-z0-9_-]{32,128}$/.test(entered)) { alert("令牌格式无效"); return; }
      writeValue("token", entered);
      writeValue("bridgePort", 0);
      alert("令牌已保存");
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
  }
  if (!document.getElementById(STYLE_ID)) {
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `#${BUTTON_ID}{position:fixed;right:18px;bottom:18px;z-index:2147483647;border:0;border-radius:12px;padding:13px 18px;background:#17243b;color:#fff;font:600 14px system-ui;box-shadow:0 8px 28px #0004;cursor:pointer;max-width:min(86vw,430px)}#${BUTTON_ID}:disabled{opacity:.8;cursor:wait}`;
    document.documentElement.append(style);
  }
  const button = document.createElement("button");
  button.id = BUTTON_ID;
  button.type = "button";
  button.textContent = "生成 PDF";
  document.documentElement.append(button);
  const workflow = new Workflow(button);
  button.addEventListener("click", () => {
    if (workflow.running) void workflow.cancel();
    else void workflow.run();
  });
}

type Job = Record<string, any>;

export class Workflow {
  running = false;
  private cancelRequested = false;
  private timeoutRequested = false;
  private submissionInFlight = false;
  private port: number | null = null;
  private jobId: string | null = null;
  private authToken = "";

  constructor(private readonly button: HTMLButtonElement) {}

  private status(text: string): void {
    this.button.textContent = text;
  }

  private checkpoint(): void {
    if (this.cancelRequested) throw new Error("CANCELLED");
  }

  private async connect(): Promise<void> {
    this.authToken = token();
    let port = await findBridge();
    if (port !== null) {
      const auth = await jsonRequest(port, "GET", "/v1/jobs", this.authToken).catch(() => null);
      if (auth?.status === 200) { this.port = port; return; }
      if (auth?.status === 401) {
        this.authToken = token();
        const retry = await jsonRequest(port, "GET", "/v1/jobs", this.authToken).catch(() => null);
        if (retry?.status === 200) { this.port = port; return; }
      }
    }

    // Opening the App is asynchronous. Keep probing briefly instead of failing immediately.
    this.status("正在启动 PDF Blitzkrieg…");
    try { openBridgeApp(); } catch { /* manual launch remains available */ }
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      this.checkpoint();
      await sleep(900);
      port = await findBridge();
      if (port === null) continue;
      const auth = await jsonRequest(port, "GET", "/v1/jobs", this.authToken).catch(() => null);
      if (auth?.status === 200) { this.port = port; return; }
      if (auth?.status === 401) continue;
    }
    throw new Error("NO_BRIDGE");
  }

  private async loadContract(): Promise<ExtractionResult> {
    this.status("等待页面与图片就绪…");
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pageTimedOut = false;
    const shouldCancel = () => this.cancelRequested || pageTimedOut;
    try {
      return await Promise.race([
        (async () => {
          await preparePage(document, { shouldCancel });
          this.checkpoint();
          const print = printOptionsFromStorage(readValue);
          const ratio = computeContentGeometry(print).contentRatio;
          const attachPrint = (extracted: ExtractionResult): ExtractionResult => {
            extracted.contract.meta.print = {
              paper: print.paper,
              orientation: print.orientation,
              margins: { ...print.margins },
              pageRange: print.pageRange,
            };
            return extracted;
          };
          if (layoutMode() === "article") {
            this.status("正在重排正文…");
            const extracted = extractDocument(document);
            if (extracted.contract.pages[0].blocks.length === 0) throw new Error("EMPTY_PAGE");
            return attachPrint(extracted);
          }
          const mode = layoutMode();
          this.status(mode === "structured" ? "正在提取独立网页元素…" : "正在保留整页视觉快照…");
          try {
            if (mode === "structured") {
              const structured = await captureStructuredDocument(document, {
                shouldCancel,
                onProgress: (completed, total) => {
                  if (this.running && total > 0) this.status(`处理独立图标与局部内容 ${completed}/${total}…`);
                },
                contentRatio: ratio,
              });
              if (!structured.contract.pages.length) throw new Error("EMPTY_PAGE");
              return attachPrint(structured);
            }
            const visual = await captureVisualDocument(document, {
              shouldCancel,
              onProgress: (completed, total, phase) => {
                if (!this.running) return;
                this.status(phase === "resources"
                  ? `内联视觉资源 ${completed}/${total}…`
                  : `渲染网页切片 ${completed}/${total}…`);
              },
              contentRatio: ratio,
            });
            if (!visual.contract.pages.length) throw new Error("EMPTY_PAGE");
            return attachPrint(visual);
          } catch (error) {
            const code = error instanceof Error ? error.message : "STRUCTURED_RENDER_FAILED";
            if (code === "CANCELLED" || code === "PAGE_TIMEOUT") throw error;
            console.warn(`PDF Blitzkrieg ${mode} capture failed; using article fallback`, error);
            this.status(mode === "structured" ? "元素提取不可用，正在降级为正文重排…" : "视觉快照不可用，正在降级为正文重排…");
            const fallback = extractDocument(document);
            fallback.warnings.unshift(mode === "structured"
              ? `元素保真生成失败（${code}），已降级为正文重排；PDF 不保留网页原布局`
              : `整页快照生成失败（${code}），已降级为正文重排；PDF 不保留网页原版布局`);
            if (fallback.contract.pages[0].blocks.length === 0) throw new Error("EMPTY_PAGE");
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

  private async loadImages(extracted: ExtractionResult): Promise<void> {
    let cursor = 0;
    let completed = 0;
    let totalCharacters = Object.values(extracted.contract.resources).reduce((sum, resource) => sum + resource.data.length, 0);
    const deadline = Date.now() + IMAGE_BUDGET_MS;
    const worker = async () => {
      while (cursor < extracted.images.length) {
        this.checkpoint();
        if (Date.now() >= deadline) throw new Error("IMAGE_TIMEOUT");
        const index = cursor++;
        const image = extracted.images[index];
        this.status(`处理图片 ${Math.min(completed + 1, extracted.images.length)}/${extracted.images.length}…`);
        try {
          let resource = await imageResource(image, { allowBrowserFormats: extracted.contract.version >= 2 });
          if (extracted.contract.version >= 2) resource = await normalizeImageResource(document, resource);
          this.checkpoint();
          totalCharacters += resource.data.length;
          if (totalCharacters > 44 * 1024 * 1024) throw new Error("TOO_LARGE");
          extracted.contract.resources[image.ref] = resource;
        } catch (error) {
          if (error instanceof Error && ["CANCELLED", "TOO_LARGE"].includes(error.message)) throw error;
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

  private async recoverJob(port: number, submittedAt: number): Promise<Job | null> {
    const response = await jsonRequest(port, "GET", "/v1/jobs", this.authToken, undefined, 8000);
    if (response.status !== 200 || !Array.isArray(response.body.jobs)) return null;
    const jobs = response.body.jobs.filter((job: Job) => Number(job.createdAt || 0) >= submittedAt - 2000);
    jobs.sort((a: Job, b: Job) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
    return jobs[0] || null;
  }

  private async pollJob(id: string): Promise<Job> {
    let failures = 0;
    while (true) {
      this.checkpoint();
      try {
        const response = await jsonRequest(this.port!, "GET", `/v1/jobs/${encodeURIComponent(id)}`, this.authToken, undefined, 8000);
        if (response.status === 200) {
          failures = 0;
          const job = response.body;
          if (job.state === "COMPLETE") return job;
          if (job.state === "FAILED" || job.state === "CANCELLED") throw new Error(job.error || "GENERATION_FAILED");
          this.status(job.totalPages > 0 ? `生成 PDF ${job.completedPages}/${job.totalPages} 页…` : "正在生成 PDF…");
        } else if (response.status === 404) {
          throw new Error("JOB_LOST");
        } else if (++failures >= 3) {
          throw new Error("BRIDGE_DISCONNECTED");
        }
      } catch (error) {
        if (error instanceof Error && ["CANCELLED", "JOB_LOST", "BRIDGE_DISCONNECTED"].includes(error.message)) throw error;
        if (error instanceof Error && !["NETWORK", "TIMEOUT"].includes(error.message)) throw error;
        if (++failures >= 3) {
          const replacement = await findBridge();
          if (replacement !== null) { this.port = replacement; failures = 0; }
          else throw new Error("BRIDGE_DISCONNECTED");
        }
      }
      await sleep(700);
    }
  }

  private async generate(extracted: ExtractionResult): Promise<Job> {
    this.status("正在提交生成任务…");
    let job: Job | null = null;
    const submittedAt = Date.now();
    this.submissionInFlight = true;
    try {
      const response = await jsonRequest(this.port!, "POST", "/v1/generate", this.authToken, JSON.stringify(extracted.contract), 130_000);
      if (response.status === 200 || response.status === 202) job = response.body;
      else if (response.status === 409) throw new Error("BUSY");
      else if (response.status === 413) throw new Error("TOO_LARGE");
      else if (response.status === 401) throw new Error("TOKEN_MISMATCH");
      else throw new Error(response.body.error || `HTTP_${response.status}`);
    } catch (error) {
      if (!(error instanceof Error) || !["NETWORK", "TIMEOUT"].includes(error.message)) throw error;
      // The server may have accepted the POST before its response was lost. Attach to that
      // task; never blindly POST the same document again.
      await sleep(1000);
      job = await this.recoverJob(this.port!, submittedAt).catch(() => null);
      if (!job) throw new Error("RESULT_UNKNOWN");
      if (job.state === "FAILED" || job.state === "CANCELLED") throw new Error(job.error || "GENERATION_FAILED");
    } finally {
      this.submissionInFlight = false;
    }
    if (!job) throw new Error("GENERATION_FAILED");
    if (job.state === "COMPLETE") return job;
    this.jobId = typeof job.id === "string" ? job.id : null;
    if (!this.jobId) throw new Error("GENERATION_FAILED");
    if (this.cancelRequested) await this.cancelRemote();
    this.checkpoint();
    return await this.pollJob(this.jobId);
  }

  private async perform(): Promise<void> {
    await this.connect();
    this.checkpoint();
    const extracted = await this.loadContract();
    await this.loadImages(extracted);
    const result = await this.generate(extracted);
    if (result.outputUri) this.download(result.outputUri);
    const failedPages = Number(result.failedPages || 0);
    const warningCount = Number(result.warnings?.length || 0) + extracted.warnings.length + failedPages;
    this.button.style.background = warningCount ? "#a15c00" : "#18794e";
    const layoutLabel = extracted.contract.meta.layout === "structured" ? "元素保真"
      : extracted.contract.meta.layout === "visual" ? "整页快照" : "正文重排";
    this.status(warningCount
      ? `${layoutLabel} PDF 已生成 · ${warningCount} 条警告`
      : `${layoutLabel} PDF 已生成 · ${result.pages || 0} 页`);
    if (extracted.warnings.length) console.warn("PDF Blitzkrieg", extracted.warnings);
    if (result.warnings?.length) console.warn("PDF Blitzkrieg", result.warnings);
  }

  async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.cancelRequested = false;
    this.timeoutRequested = false;
    this.submissionInFlight = false;
    this.jobId = null;
    this.button.disabled = false;
    this.button.style.background = "#17243b";
    this.status("准备生成 · 点击取消");
    const timer = setTimeout(() => {
      this.timeoutRequested = true;
      this.cancelRequested = true;
      this.status("生成超时，正在取消并清理…");
      void this.cancelRemote();
    }, TOTAL_BUDGET_MS);
    try {
      // Do not abandon the performing promise: it may be inside POST. Keeping this run active
      // prevents a second click from overlapping an older, not-yet-cancelled submission.
      await this.perform();
    } catch (error) {
      let code = error instanceof Error ? error.message : "GENERATION_FAILED";
      if (this.timeoutRequested && code === "CANCELLED") code = "TIMEOUT";
      await this.cancelRemote();
      this.button.style.background = code === "CANCELLED" ? "#526072" : "#a42828";
      this.status(this.friendlyError(code));
      console.error("PDF Blitzkrieg", error);
    } finally {
      clearTimeout(timer);
      this.running = false;
      this.submissionInFlight = false;
      this.jobId = null;
      this.button.disabled = false;
      setTimeout(() => {
        if (!this.running) {
          this.button.textContent = "生成 PDF";
          this.button.style.background = "#17243b";
        }
      }, 6000);
    }
  }

  async cancel(): Promise<void> {
    if (!this.running) return;
    this.cancelRequested = true;
    this.button.disabled = true;
    this.status("正在取消并清理…");
    await this.cancelRemote();
  }

  private async cancelRemote(): Promise<void> {
    if (!this.port || (!this.jobId && !this.submissionInFlight)) return;
    const id = this.jobId || "active";
    try { await jsonRequest(this.port, "POST", `/v1/jobs/${encodeURIComponent(id)}/cancel`, this.authToken, "{}", 5000); }
    catch { /* App-side timeout is the final backstop */ }
  }

  private friendlyError(code: string): string {
    switch (code) {
      case "CANCELLED": return "已取消，未保留未完成 PDF";
      case "TIMEOUT": return "生成超时，已取消并清理";
      case "PAGE_TIMEOUT": return "页面展开或元素提取超时，请减少内容后重试";
      case "IMAGE_TIMEOUT": return "图片处理超时，请重试";
      case "EMPTY_PAGE": return "未读取到可生成内容，请展开页面后重试";
      case "NO_BRIDGE": return "仍未连接本地桥：请打开 App 并保持同机浏览器";
      case "TOKEN_MISMATCH": return "桥令牌不匹配，请在 App 中重新连接";
      case "BUSY": return "已有 PDF 正在生成，请等待或先取消";
      case "TOO_LARGE": return "页面内容超过大小限制";
      case "BRIDGE_DISCONNECTED": return "桥连接中断，请重新打开 App";
      case "RESULT_UNKNOWN": return "提交结果未知，请在 App 检查任务，未自动重发";
      case "BRIDGE_API_UNAVAILABLE": return "请启用油猴脚本及 GM 请求权限";
      default: return `生成失败：${code.slice(0, 90)}`;
    }
  }

  private download(uri: string): void {
    const anchor = document.createElement("a");
    anchor.href = uri;
    anchor.download = "PDF-Blitzkrieg.pdf";
    anchor.target = "_blank";
    document.documentElement.append(anchor);
    anchor.click();
    anchor.remove();
  }
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", install, { once: true });
else install();
