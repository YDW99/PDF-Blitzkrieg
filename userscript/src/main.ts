import { findBridge, jsonRequest, readValue, writeValue } from "./bridge";
import { extractDocument, imageResource } from "./extractor";
import type { ExtractionResult } from "./extractor";
import { preparePage } from "./readiness";
import { captureVisualDocument } from "./visual";

const IMAGE_CONCURRENCY = 4;
const PAGE_BUDGET_MS = 180_000;
const IMAGE_BUDGET_MS = 90_000;
const TOTAL_BUDGET_MS = 8 * 60_000;

type LayoutMode = "visual" | "article";

declare global {
  interface Window { PDFBlitzkrieg?: { run: () => Promise<void>; cancel: () => void } }
}

function layoutMode(): LayoutMode {
  return readValue<string>("layoutMode", "visual") === "article" ? "article" : "visual";
}

class Workflow {
  private abort = new AbortController();
  private running = false;
  private button?: HTMLButtonElement;

  constructor() {
    this.installUi();
    GM_registerMenuCommand("使用原版网页布局（默认）", () => {
      writeValue("layoutMode", "visual");
      alert("已选择原版网页布局：保留栏目、卡片、图片和相对位置");
    });
    GM_registerMenuCommand("使用正文重排（文章模式）", () => {
      writeValue("layoutMode", "article");
      alert("已选择正文重排：适合文章阅读，不保留网页原版布局");
    });
    GM_registerMenuCommand("设置本地桥令牌", () => {
      const token = prompt("粘贴 PDF Blitzkrieg App 中显示的访问令牌（仅保存于当前脚本）", readValue("token", ""));
      if (token !== null) writeValue("token", token.trim());
    });
    GM_registerMenuCommand("重新连接本地桥", () => {
      void this.run();
    });
  }

  private installUi(): void {
    if (document.getElementById("pdf-blitzkrieg-generate")) return;
    const style = document.createElement("style");
    style.id = "pdf-blitzkrieg-style";
    style.textContent = `#pdf-blitzkrieg-generate{position:fixed;right:18px;bottom:22px;z-index:2147483647;border:0;border-radius:24px;padding:12px 18px;background:#1769e0;color:#fff;font:600 14px/1.4 system-ui;box-shadow:0 4px 18px #0005;cursor:pointer;max-width:min(88vw,420px);white-space:normal}#pdf-blitzkrieg-generate:disabled{opacity:.72;cursor:wait}`;
    const button = document.createElement("button");
    button.id = "pdf-blitzkrieg-generate";
    button.type = "button";
    button.textContent = "生成 PDF";
    button.addEventListener("click", () => this.running ? this.cancel() : void this.run());
    const attach = () => {
      if (!document.body || this.button?.isConnected) return;
      document.head?.append(style);
      document.body.append(button);
      this.button = button;
    };
    attach();
    new MutationObserver(attach).observe(document.documentElement, { childList: true, subtree: true });
  }

  private status(text: string, busy = false): void {
    if (this.button) {
      this.button.textContent = text;
      this.button.disabled = busy;
    }
    console.info(`[PDF Blitzkrieg] ${text}`);
  }

  cancel(): void {
    if (!this.running) return;
    this.abort.abort();
    this.status("正在取消并回滚未完成的 PDF…");
    const token = readValue("token", "");
    const port = readValue<number>("port", 47500);
    if (token) {
      void jsonRequest({ method: "POST", port, token, path: "/v1/jobs/active/cancel", timeout: 10_000 }).catch(() => undefined);
    }
  }

  async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.abort = new AbortController();
    const started = Date.now();
    const deadline = started + TOTAL_BUDGET_MS;
    const checkpoint = () => {
      if (this.abort.signal.aborted) throw new Error("CANCELLED");
      if (Date.now() > deadline) throw new Error("PAGE_TIMEOUT");
    };
    try {
      this.status("正在连接 PDF Blitzkrieg 本地桥…", true);
      let token = readValue("token", "");
      let port = readValue<number>("port", 47500);
      let health = await findBridge(token, port, this.abort.signal).catch(() => null);
      if (!health) {
        // A blocked deep link is not a successful launch; the user can always open the App manually.
        try { location.href = `pdfblitzkrieg://connect?return=${encodeURIComponent(location.href)}`; } catch { /* manual fallback below */ }
        await new Promise((resolve) => setTimeout(resolve, 1800));
        health = await findBridge(token, port, this.abort.signal).catch(() => null);
      }
      if (!health) {
        this.status("未找到本地桥：请打开 App，或设置访问令牌后重试");
        return;
      }
      port = health.port;
      writeValue("port", port);
      token = health.token;
      writeValue("token", token);
      if (!health.contractVersions.includes(1)) throw new Error("UNSUPPORTED_CONTRACT");

      this.status("正在展开页面并等待图片…", true);
      await preparePage(document, { signal: this.abort.signal, deadline: Math.min(deadline, Date.now() + PAGE_BUDGET_MS) });
      checkpoint();
      this.status(layoutMode() === "visual" ? "正在保留网页原版布局…" : "正在提取正文…", true);
      let extracted: ExtractionResult;
      if (layoutMode() === "visual") {
        try {
          extracted = await captureVisualDocument(document, {
            shouldCancel: () => { checkpoint(); return false; },
            onProgress: (completed, total, phase) => {
              this.status(phase === "resources"
                ? `正在内联视觉资源 ${completed}/${total}…`
                : `正在渲染原版布局 ${completed}/${total} 页…`, true);
            }
          });
        } catch (error) {
          const code = error instanceof Error ? error.message : "VISUAL_RENDER_FAILED";
          if (code === "CANCELLED" || code === "PAGE_TIMEOUT") throw error;
          console.warn("PDF Blitzkrieg visual capture failed; using article fallback", error);
          const fallback = extractDocument(document);
          fallback.warnings.unshift(`原版网页布局生成失败（${code}），已降级为正文重排；PDF 不保留网页原版布局`);
          extracted = fallback;
        }
      } else extracted = extractDocument(document);
      const warnings = [...extracted.warnings];
      const resources = extracted.contract.resources;
      let imageIndex = 0;
      const downloadImage = async (image: ExtractionResult["images"][number]) => {
        checkpoint();
        this.status(`正在读取图片 ${++imageIndex}/${extracted.images.length}…`, true);
        try {
          resources[image.ref] = await Promise.race([
            imageResource(image),
            new Promise<never>((_, reject) => setTimeout(() => reject(new Error("NETWORK_TIMEOUT")), IMAGE_BUDGET_MS)),
          ]);
        } catch (error) {
          warnings.push(`${image.ref}: ${error instanceof Error ? error.message : "IMAGE_FAILED"}`);
          for (const page of extracted.contract.pages) {
            page.blocks = page.blocks.filter((block: Record<string, any>) => block.ref !== image.ref);
          }
        }
      };
      let cursor = 0;
      await Promise.all(Array.from({ length: Math.min(IMAGE_CONCURRENCY, extracted.images.length) }, async () => {
        while (cursor < extracted.images.length) await downloadImage(extracted.images[cursor++]);
      }));
      checkpoint();
      if (!extracted.contract.pages.some((page) => page.blocks.length)) throw new Error("EMPTY_DOCUMENT");
      this.status(`正在本机生成 ${extracted.contract.pages.length} 个源页面…`, true);
      const response = await jsonRequest<any>({
        method: "POST", port, token, path: "/v1/generate", body: extracted.contract,
        timeout: Math.max(1000, deadline - Date.now()), signal: this.abort.signal,
      });
      let result = response;
      if (response.state === "QUEUED" || response.state === "RUNNING") {
        result = await this.waitForJob(response.id || response.jobId, port, token, deadline);
      }
      if (result.state !== "COMPLETE") throw new Error(result.error || result.message || "GENERATION_FAILED");
      const warningCount = warnings.length + (result.warnings?.length || 0);
      for (const warning of warnings) console.warn(`[PDF Blitzkrieg] ${warning}`);
      const layoutLabel = extracted.contract.meta.layout === "visual" ? "原版布局" : "正文重排";
      this.status(warningCount ? `${layoutLabel} PDF 已生成 · ${warningCount} 条警告` : `${layoutLabel} PDF 已生成 · ${result.pages || 0} 页`);
      if (result.outputUri || result.uri) {
        // Only the result URI is opened; the source URL and Contract are never sent to a web service.
        window.open(result.outputUri || result.uri, "_blank", "noopener");
      } else this.status(`${layoutLabel} PDF 已保存到 Downloads / PDF Blitzkrieg${warningCount ? ` · ${warningCount} 条警告` : ""}`);
    } catch (error) {
      const code = error instanceof Error ? error.message : "UNKNOWN";
      const labels: Record<string, string> = {
        CANCELLED: "已取消，未保留未完成 PDF", PAGE_TIMEOUT: "页面处理超时，请重试", EMPTY_DOCUMENT: "未提取到内容，请先展开页面",
        UNAUTHORIZED: "令牌不匹配：请从 App 复制新令牌", UNSUPPORTED_CONTRACT: "App 与脚本契约版本不兼容，请同时升级",
        NETWORK_ERROR: "连接中断：请保持 App 在前台后重试", NETWORK_TIMEOUT: "本地桥响应超时，请重试",
      };
      this.status(labels[code] || `生成失败：${code}`);
      console.error("[PDF Blitzkrieg]", error);
    } finally {
      this.running = false;
      if (this.button) this.button.disabled = false;
    }
  }

  private async waitForJob(id: string, port: number, token: string, deadline: number): Promise<any> {
    if (!id) throw new Error("MISSING_JOB_ID");
    let delay = 500;
    while (Date.now() < deadline) {
      this.abort.signal.throwIfAborted();
      const result = await jsonRequest<any>({ method: "GET", port, token, path: `/v1/jobs/${encodeURIComponent(id)}`, timeout: 15_000, signal: this.abort.signal });
      if (result.state === "COMPLETE" || result.state === "FAILED" || result.state === "CANCELLED") return result;
      this.status(`正在生成 PDF：${result.completedPages || result.preparedPages || 0}/${result.pages || "?"} 页…`, true);
      await new Promise((resolve) => setTimeout(resolve, delay));
      delay = Math.min(3000, Math.round(delay * 1.4));
    }
    throw new Error("NETWORK_TIMEOUT");
  }
}

const workflow = new Workflow();
window.PDFBlitzkrieg = { run: () => workflow.run(), cancel: () => workflow.cancel() };
