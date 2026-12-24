"use strict";
var __defProp = Object.defineProperty;
var __defProps = Object.defineProperties;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropDescs = Object.getOwnPropertyDescriptors;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getOwnPropSymbols = Object.getOwnPropertySymbols;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __propIsEnum = Object.prototype.propertyIsEnumerable;
var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
var __spreadValues = (a, b) => {
  for (var prop in b || (b = {}))
    if (__hasOwnProp.call(b, prop))
      __defNormalProp(a, prop, b[prop]);
  if (__getOwnPropSymbols)
    for (var prop of __getOwnPropSymbols(b)) {
      if (__propIsEnum.call(b, prop))
        __defNormalProp(a, prop, b[prop]);
    }
  return a;
};
var __spreadProps = (a, b) => __defProps(a, __getOwnPropDescs(b));
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/bridge.ts
var bridge_exports = {};
__export(bridge_exports, {
  findBridge: () => findBridge,
  jsonRequest: () => jsonRequest,
  rawRequest: () => rawRequest,
  readValue: () => readValue,
  writeValue: () => writeValue
});
module.exports = __toCommonJS(bridge_exports);
var PORTS = Array.from({ length: 11 }, (_, index) => 47500 + index);
var memoryValues = /* @__PURE__ */ new Map();
function readValue(key, fallback) {
  if (typeof GM_getValue === "function") return GM_getValue(key, fallback);
  return memoryValues.has(key) ? memoryValues.get(key) : fallback;
}
function writeValue(key, value) {
  if (typeof GM_setValue === "function") {
    GM_setValue(key, value);
    return;
  }
  memoryValues.set(key, value);
}
function fetchRequester(options) {
  const controller = new AbortController();
  const onload = options.onload;
  const onerror = options.onerror;
  const onabort = options.onabort;
  void fetch(String(options.url), {
    method: String(options.method || "GET"),
    headers: options.headers,
    body: options.data,
    credentials: "omit",
    cache: "no-store",
    signal: controller.signal
  }).then(async (response) => {
    const responseHeaders = Array.from(response.headers.entries()).map(([key, value]) => `${key}: ${value}`).join("\r\n");
    if (options.responseType === "arraybuffer") {
      onload == null ? void 0 : onload({ status: response.status, responseText: "", response: await response.arrayBuffer(), responseHeaders });
    } else {
      const responseText = await response.text();
      onload == null ? void 0 : onload({ status: response.status, responseText, response: responseText, responseHeaders });
    }
  }).catch((error) => {
    if (controller.signal.aborted) onabort == null ? void 0 : onabort();
    else onerror == null ? void 0 : onerror(error);
  });
  return { abort: () => controller.abort() };
}
function requester() {
  if (typeof GM_xmlhttpRequest === "function") return (options) => GM_xmlhttpRequest(options);
  const modern = typeof GM !== "undefined" ? GM : void 0;
  if (typeof (modern == null ? void 0 : modern.xmlHttpRequest) === "function") {
    return (options) => modern.xmlHttpRequest(options);
  }
  if (typeof fetch === "function") return fetchRequester;
  throw new Error("BRIDGE_API_UNAVAILABLE");
}
function rawRequest(options) {
  return new Promise((resolve, reject) => {
    var _a;
    let request;
    try {
      request = requester();
    } catch (error) {
      reject(error);
      return;
    }
    let settled = false;
    let abort;
    let timer;
    const finish = (callback) => {
      if (settled) return;
      settled = true;
      if (timer !== void 0) clearTimeout(timer);
      callback();
    };
    const timeoutMs = Number(options.timeout || 0);
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timer = setTimeout(() => {
        try {
          abort == null ? void 0 : abort();
        } catch (e) {
        }
        finish(() => reject(new Error("TIMEOUT")));
      }, timeoutMs);
    }
    try {
      const handle = request(__spreadProps(__spreadValues({}, options), {
        onload: (response) => finish(() => resolve(response)),
        onerror: () => finish(() => reject(new Error("NETWORK"))),
        onabort: () => finish(() => reject(new Error("CANCELLED"))),
        ontimeout: () => finish(() => reject(new Error("TIMEOUT")))
      }));
      abort = (_a = handle == null ? void 0 : handle.abort) == null ? void 0 : _a.bind(handle);
    } catch (error) {
      finish(() => reject(error instanceof Error ? error : new Error("NETWORK")));
    }
  });
}
async function jsonRequest(port, method, path, token = "", body, timeout = 15e3) {
  const started = Date.now();
  const response = await rawRequest({
    method,
    url: `http://127.0.0.1:${port}${path}`,
    headers: __spreadValues(__spreadValues({}, body ? { "Content-Type": "application/json" } : {}), token ? { "X-Blitzkrieg-Token": token } : {}),
    data: body,
    timeout
  });
  let json = {};
  try {
    json = JSON.parse(response.responseText || "{}");
  } catch (e) {
  }
  return { status: response.status, body: json, durationMs: Date.now() - started };
}
async function healthy(port) {
  try {
    const result = await jsonRequest(port, "GET", "/v1/health", "", void 0, 700);
    return result.status === 200 && result.body.ok === true && Array.isArray(result.body.contractVersions) && result.body.contractVersions.includes(1) && result.body.contractVersions.includes(2) && result.body.contractVersions.includes(3);
  } catch (e) {
    return false;
  }
}
async function findBridge() {
  var _a;
  requester();
  const cached = Number(readValue("bridgePort", 0));
  if (cached >= 47500 && cached <= 47510 && await healthy(cached)) return cached;
  const candidates = PORTS.filter((port) => port !== cached);
  const results = await Promise.all(candidates.map(async (port) => await healthy(port) ? port : null));
  const found = (_a = results.find((port) => port !== null)) != null ? _a : null;
  if (found !== null) writeValue("bridgePort", found);
  return found;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  findBridge,
  jsonRequest,
  rawRequest,
  readValue,
  writeValue
});
