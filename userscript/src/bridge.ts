const PORTS = Array.from({ length: 11 }, (_, index) => 47500 + index);

export type RawResponse = { status: number; responseText: string; response: unknown; responseHeaders?: string; error?: string };
type RequestOptions = Record<string, unknown>;
type RequestHandle = { abort?: () => void };
type Requester = (options: RequestOptions) => void | RequestHandle;
const memoryValues = new Map<string, unknown>();

// XBrowser documents direct global calls. Do not require GM functions to be
// enumerable properties of globalThis: some hosts install lexical bindings.
export function readValue<T>(key: string, fallback: T): T {
  if (typeof GM_getValue === "function") return GM_getValue(key, fallback);
  return (memoryValues.has(key) ? memoryValues.get(key) : fallback) as T;
}

export function writeValue(key: string, value: unknown): void {
  if (typeof GM_setValue === "function") { GM_setValue(key, value); return; }
  // Never put the bridge token in page-visible localStorage. Memory-only
  // fallback state is intentionally re-synchronised through the App deep link.
  memoryValues.set(key, value);
}

function fetchRequester(options: RequestOptions): RequestHandle {
  const controller = new AbortController();
  const onload = options.onload as ((response: RawResponse & { responseHeaders?: string }) => void) | undefined;
  const onerror = options.onerror as ((error: unknown) => void) | undefined;
  const onabort = options.onabort as (() => void) | undefined;
  void fetch(String(options.url), {
    method: String(options.method || "GET"),
    headers: options.headers as HeadersInit | undefined,
    body: options.data as BodyInit | undefined,
    credentials: "omit",
    cache: "no-store",
    signal: controller.signal,
  }).then(async (response) => {
    const responseHeaders = Array.from(response.headers.entries()).map(([key, value]) => `${key}: ${value}`).join("\r\n");
    if (options.responseType === "arraybuffer") {
      onload?.({ status: response.status, responseText: "", response: await response.arrayBuffer(), responseHeaders });
    } else {
      const responseText = await response.text();
      onload?.({ status: response.status, responseText, response: responseText, responseHeaders });
    }
  }).catch((error: unknown) => {
    if (controller.signal.aborted) onabort?.();
    else onerror?.(error);
  });
  return { abort: () => controller.abort() };
}

function requester(): Requester {
  if (typeof GM_xmlhttpRequest === "function") return (options) => GM_xmlhttpRequest(options);
  const modern = typeof GM !== "undefined" ? GM : undefined;
  if (typeof modern?.xmlHttpRequest === "function") {
    return (options) => modern.xmlHttpRequest!(options);
  }
  if (typeof fetch === "function") return fetchRequester;
  throw new Error("BRIDGE_API_UNAVAILABLE");
}

export function rawRequest(options: RequestOptions): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    let request: Requester;
    try { request = requester(); } catch (error) { reject(error); return; }
    let settled = false;
    let abort: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      callback();
    };
    const timeoutMs = Number(options.timeout || 0);
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timer = setTimeout(() => {
        try { abort?.(); } catch { /* the request is already being abandoned */ }
        finish(() => reject(new Error("TIMEOUT")));
      }, timeoutMs);
    }
    try {
      const handle = request({
        ...options,
        onload: (response: RawResponse) => finish(() => resolve(response)),
        onerror: () => finish(() => reject(new Error("NETWORK"))),
        onabort: () => finish(() => reject(new Error("CANCELLED"))),
        ontimeout: () => finish(() => reject(new Error("TIMEOUT"))),
      });
      abort = handle?.abort?.bind(handle);
    } catch (error) {
      finish(() => reject(error instanceof Error ? error : new Error("NETWORK")));
    }
  });
}

export async function jsonRequest(port: number, method: string, path: string, token = "", body?: string, timeout = 15_000) {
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
    const result = await jsonRequest(port, "GET", "/v1/health", "", undefined, 700);
    return result.status === 200 && result.body.ok === true && Array.isArray(result.body.contractVersions) &&
      result.body.contractVersions.includes(1) && result.body.contractVersions.includes(2) &&
      result.body.contractVersions.includes(3);
  } catch { return false; }
}

export async function findBridge(): Promise<number | null> {
  requester();
  const cached = Number(readValue("bridgePort", 0));
  if (cached >= 47500 && cached <= 47510 && await healthy(cached)) return cached;
  const candidates = PORTS.filter((port) => port !== cached);
  // After a cache miss, probe together. A closed port must not delay every subsequent port.
  const results = await Promise.all(candidates.map(async (port) => await healthy(port) ? port : null));
  const found = results.find((port): port is number => port !== null) ?? null;
  if (found !== null) writeValue("bridgePort", found);
  return found;
}
