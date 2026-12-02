import { extractDocument, type PendingImage } from "./extractor";

const PORTS = Array.from({ length: 11 }, (_, index) => 47500 + index);
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const supportedMime = new Set(["image/png", "image/jpeg", "image/webp"]);

type RawResponse = { status: number; responseText: string; response: unknown; error?: string };

function rawRequest(options: Record<string, unknown>): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    GM_xmlhttpRequest({
      ...options,
      onload: (response: RawResponse) => resolve(response),
      onerror: () => reject(new Error("NETWORK")),
      ontimeout: () => reject(new Error("TIMEOUT")),
    });
  });
}

async function jsonRequest(port: number, method: string, path: string, token = "", body?: string, timeout = 15_000) {
  const started = Date.now();
  const response = await rawRequest({
    method,
    url: `http://127.0.0.1:${port}${path}`,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { "X-Blitzkrieg-Token": token } : {}),
    },
    data: body,
    timeout,
  });
  let json: Record<string, any> = {};
  try { json = JSON.parse(response.responseText || "{}"); } catch { /* status-specific handling below */ }
  return { status: response.status, body: json, durationMs: Date.now() - started };
}

async function healthy(port: number): Promise<boolean> {
  try {
    const result = await jsonRequest(port, "GET", "/v1/health", "", undefined, 900);
    return result.status === 200 && result.body.ok === true && Array.isArray(result.body.contractVersions) && result.body.contractVersions.includes(1);
  } catch { return false; }
}

async function findBridge(): Promise<number | null> {
  const cached = Number(GM_getValue("bridgePort", 0));
  if (cached >= 47500 && cached <= 47510 && await healthy(cached)) return cached;
  for (const port of PORTS) {
    if (port === cached) continue;
    if (await healthy(port)) {
      GM_setValue("bridgePort", port);
      return port;
    }
  }
  return null;
}

function askToken(): string {
  const current = String(GM_getValue("bridgeToken", ""));
  const value = window.prompt("输入 Android App 中显示的 PDF Blitzkrieg 令牌：", current);
  if (value?.trim()) {
    GM_setValue("bridgeToken", value.trim());
    return value.trim();
  }
  return current;
}

function notify(text: string, title = "PDF Blitzkrieg") {
  GM_notification({ title, text, timeout: 6000 });
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
    reader.onerror = () => reject(new Error("IMAGE_READ"));
    reader.readAsDataURL(blob);
  });
}

function decodeImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const image = new Image();
    image.onload = () => { URL.revokeObjectURL(url); resolve(image); };
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error("IMAGE_DECODE")); };
    image.src = url;
  });
}

async function compressImage(blob: Blob): Promise<Blob> {
  const image = await decodeImage(blob);
  for (const [maxDimension, quality] of [[1600, 0.82], [1200, 0.72], [900, 0.62]] as const) {
    const ratio = Math.min(1, maxDimension / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("CANVAS");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const compressed = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    canvas.width = canvas.height = 1;
    if (compressed && compressed.size <= MAX_IMAGE_BYTES) return compressed;
  }
  throw new Error("IMAGE_TOO_LARGE");
}

async function imageResource(image: PendingImage): Promise<{ mime: string; data: string }> {
  const response = await rawRequest({ method: "GET", url: image.url, responseType: "blob", timeout: 20_000 });
  if (response.status < 200 || response.status >= 300 || !(response.response instanceof Blob)) throw new Error("IMAGE_FETCH");
  let blob = response.response;
  if (!supportedMime.has(blob.type) || blob.size > MAX_IMAGE_BYTES) blob = await compressImage(blob);
  return { mime: blob.type, data: await blobToBase64(blob) };
}

async function pollJob(port: number, token: string, id: string): Promise<Record<string, any>> {
  const deadline = Date.now() + 10 * 60_000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const result = await jsonRequest(port, "GET", `/v1/jobs/${id}`, token);
    if (result.status === 200 && result.body.state === "complete") return result.body;
    if (result.status === 500 || result.body.state === "failed") throw new Error(result.body.reason || "GENERATION");
  }
  throw new Error("TIMEOUT");
}

async function generate(button: HTMLButtonElement) {
  button.disabled = true;
  button.textContent = "寻找本地桥…";
  const warnings: string[] = [];
  try {
    const port = await findBridge();
    if (!port) throw new Error("NO_BRIDGE");
    let token = String(GM_getValue("bridgeToken", ""));
    if (!token) token = askToken();
    if (!token) throw new Error("TOKEN_REQUIRED");

    button.textContent = "提取正文…";
    const extracted = extractDocument(document, location.href);
    if (extracted.contract.pages[0].blocks.length === 0) throw new Error("EMPTY");
    for (let index = 0; index < extracted.images.length; index++) {
      const image = extracted.images[index];
      button.textContent = `处理图片 ${index + 1}/${extracted.images.length}…`;
      try {
        extracted.contract.resources[image.ref] = await imageResource(image);
      } catch {
        warnings.push(`已跳过图片 ${image.ref}`);
        extracted.contract.pages[0].blocks = extracted.contract.pages[0].blocks.filter((block) => block.ref !== image.ref);
      }
    }

    button.textContent = "端上生成中…";
    const result = await jsonRequest(port, "POST", "/v1/generate", token, JSON.stringify(extracted.contract), 130_000);
    if (result.status === 401) throw new Error("UNAUTHORIZED");
    if (result.status === 413) throw new Error("TOO_LARGE");
    if (result.status === 415) throw new Error("UPGRADE");
    if (result.status === 202) {
      const completed = await pollJob(port, token, String(result.body.jobId));
      notify(`PDF 已生成：${completed.pages || "?"} 页，已保存到下载目录`);
    } else if (result.status === 200) {
      notify(`PDF 已生成：${result.body.pages || "?"} 页，已保存到下载目录${warnings.length ? `；${warnings.join("、")}` : ""}`);
    } else throw new Error(result.body.error || `HTTP_${result.status}`);
  } catch (error) {
    const code = error instanceof Error ? error.message : "UNKNOWN";
    const messages: Record<string, string> = {
      NO_BRIDGE: "未发现本地桥。请先启动 PDF Blitzkrieg；若浏览器提示本地网络访问，请允许。",
      TOKEN_REQUIRED: "需要 App 中显示的访问令牌。",
      UNAUTHORIZED: "令牌不正确，请重新从 App 复制。",
      TOO_LARGE: "内容超过 50 MiB 或单图超过 5 MiB，请减少内容后重试。",
      UPGRADE: "脚本与 App 契约版本不兼容，请升级 App。",
      TIMEOUT: "生成超时。请回到 App 检查任务状态。",
      EMPTY: "未识别到可生成的正文，可改用系统分享。",
      NETWORK: "桥连接中断。请确认 App 仍在运行。",
    };
    notify(messages[code] || `生成失败：${code}。可改用系统分享。`);
    if (code === "UNAUTHORIZED") askToken();
  } finally {
    button.disabled = false;
    button.textContent = "生成 PDF";
  }
}

const button = document.createElement("button");
button.type = "button";
button.textContent = "生成 PDF";
button.setAttribute("aria-label", "使用 PDF Blitzkrieg 生成 PDF");
button.style.cssText = [
  "position:fixed", "right:calc(16px + env(safe-area-inset-right, 0px))",
  "bottom:calc(16px + env(safe-area-inset-bottom, 0px))", "z-index:2147483646",
  "min-width:112px", "min-height:48px", "padding:12px 18px", "border:1px solid #2a3a52",
  "border-radius:14px", "background:#fbbf24", "color:#08101c", "font:600 15px sans-serif",
  "box-shadow:0 8px 24px rgba(0,0,0,.24)", "touch-action:manipulation", "cursor:pointer",
].join(";");
button.addEventListener("click", () => { void generate(button); });
(document.body || document.documentElement).appendChild(button);
GM_registerMenuCommand("设置 PDF Blitzkrieg 令牌", askToken);
