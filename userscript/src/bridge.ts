// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
const PORTS = Array.from({ length: 11 }, (_, index) => 47500 + index);

export type RawResponse = { status: number; responseText: string; response: unknown; responseHeaders?: string; error?: string };
type RequestOptions = Record<string, unknown>;
type RequestHandle = { abort?: () => void; then?: unknown } | void;
type Requester = (options: RequestOptions) => RequestHandle;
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
  if (typeof GM_xmlhttpRequest === "function") return (options) => GM_xmlhttpRequest(options) as RequestHandle;
  const modern = typeof GM !== "undefined" ? GM : undefined;
  if (typeof modern?.xmlHttpRequest === "function") {
    const modernFn = modern.xmlHttpRequest!;
    return (options) => modernFn(options) as RequestHandle;
  }
  if (typeof fetch === "function") return fetchRequester;
  throw new Error("BRIDGE_API_UNAVAILABLE");
}

export function rawRequest(options: RequestOptions): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const { signal: rawSignal, ...requestOptions } = options;
    const signal = rawSignal as AbortSignal | undefined;
    const isAborted = () => Boolean(signal && signal.aborted);
    if (isAborted()) { reject(new Error("CANCELLED")); return; }
    let request: Requester;
    try { request = requester(); } catch (error) { reject(error); return; }
    let settled = false;
    let abort: (() => void) | undefined;
    let abortWhenReady = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const removeSignalListener = () => {
      try { signal?.removeEventListener("abort", onExternalAbort); } catch { /* non-DOM signal */ }
    };
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      removeSignalListener();
      callback();
    };
    function onExternalAbort() {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      removeSignalListener();
      if (abort) { try { abort(); } catch { /* already abandoned */ } }
      else abortWhenReady = true;
      reject(new Error("CANCELLED"));
    }
    const timeoutMs = Number(options.timeout || 0);
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timer = setTimeout(() => {
        // Mark settled before abort(): some hosts fire onabort synchronously from abort(),
        // and that callback must not win the race with a TIMEOUT settlement.
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        removeSignalListener();
        try { abort?.(); } catch { /* the request is already being abandoned */ }
        reject(new Error("TIMEOUT"));
      }, timeoutMs);
    }
    if (signal && typeof signal.addEventListener === "function") {
      try { signal.addEventListener("abort", onExternalAbort, { once: true }); } catch { /* ignore */ }
    }
    try {
      const handle = request({
        ...requestOptions,
        onload: (response: RawResponse) => finish(() => resolve(response)),
        onerror: () => finish(() => reject(new Error("NETWORK"))),
        onabort: () => finish(() => reject(new Error("CANCELLED"))),
        ontimeout: () => finish(() => reject(new Error("TIMEOUT"))),
      }) as { abort?: unknown; then?: unknown } | null | undefined;
      if (handle && typeof handle.abort === "function") {
        abort = (handle.abort as () => void).bind(handle);
      }
      if (abortWhenReady || isAborted()) {
        if (!settled) onExternalAbort();
        else if (settled && abortWhenReady) { try { abort?.(); } catch { /* ignore */ } }
      }
      if (handle && typeof handle.then === "function") {
        Promise.resolve(handle).then(
          (value: unknown) => {
            if (value && typeof (value as RawResponse).status === "number") {
              finish(() => resolve(value as RawResponse));
            }
          },
          (error: unknown) => {
            const message = error instanceof Error ? `${error.name} ${error.message}` : String(error || "");
            finish(() => reject(new Error(/timeout|timed\s*out/i.test(message) ? "TIMEOUT" : "NETWORK")));
          },
        );
      }
    } catch (error) {
      finish(() => reject(error instanceof Error ? error : new Error("NETWORK")));
    }
  });
}

export interface JsonRequestOptions {
  signal?: AbortSignal;
  headers?: Record<string, string>;
}

export async function jsonRequest(
  port: number,
  method: string,
  path: string,
  token = "",
  body?: string,
  timeout = 15_000,
  extra?: JsonRequestOptions,
) {
  const started = Date.now();
  const response = await rawRequest({
    method,
    url: `http://127.0.0.1:${port}${path}`,
    headers: {
      // The loopback bridge decodes request bodies strictly as UTF-8; declare it
      // explicitly so intermediaries never fall back to a legacy single-byte charset.
      ...(body !== undefined ? { "Content-Type": "application/json; charset=utf-8" } : {}),
      ...(token ? { "X-Blitzkrieg-Token": token } : {}),
      ...(extra?.headers || {}),
    },
    data: body,
    timeout,
    ...(extra?.signal ? { signal: extra.signal } : {}),
  });
  let json: Record<string, any> = {};
  try {
    const parsed: unknown = JSON.parse(response.responseText || "{}");
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      json = parsed as Record<string, any>;
    } else {
      console.warn("PDF Blitzkrieg non-object JSON response ignored", String(response.responseText || "").length);
    }
  } catch { /* status-specific handling below */ }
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
