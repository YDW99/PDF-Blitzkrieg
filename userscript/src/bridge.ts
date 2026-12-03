const PORTS = Array.from({ length: 11 }, (_, index) => 47500 + index);

export type RawResponse = { status: number; responseText: string; response: unknown; error?: string };
type RequestOptions = Record<string, unknown>;
type RequestHandle = { abort?: () => void };
type Requester = (options: RequestOptions) => void | RequestHandle;

function requester(): Requester {
  const scope = globalThis as typeof globalThis & {
    GM_xmlhttpRequest?: Requester;
    GM?: { xmlHttpRequest?: Requester };
  };
  if (typeof scope.GM_xmlhttpRequest === "function") return scope.GM_xmlhttpRequest;
  if (typeof scope.GM?.xmlHttpRequest === "function") return scope.GM.xmlHttpRequest.bind(scope.GM);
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
    return result.status === 200 && result.body.ok === true && Array.isArray(result.body.contractVersions) && result.body.contractVersions.includes(1);
  } catch { return false; }
}

export async function findBridge(): Promise<number | null> {
  requester();
  const cached = Number(GM_getValue("bridgePort", 0));
  if (cached >= 47500 && cached <= 47510 && await healthy(cached)) return cached;
  const candidates = PORTS.filter((port) => port !== cached);
  // After a cache miss, probe together. A closed port must not delay every subsequent port.
  const results = await Promise.all(candidates.map(async (port) => await healthy(port) ? port : null));
  const found = results.find((port): port is number => port !== null) ?? null;
  if (found !== null) GM_setValue("bridgePort", found);
  return found;
}
