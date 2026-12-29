// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";
import bridge from "./.build/bridge.cjs";
const { findBridge, rawRequest, readValue, writeValue } = bridge;
const originalFetch = globalThis.fetch;

function store(initial = {}) {
  const values = { ...initial };
  globalThis.GM_getValue = (key, fallback) => values[key] ?? fallback;
  globalThis.GM_setValue = (key, value) => { values[key] = value; };
  return values;
}

function success(options) {
  options.onload({ status: 200, responseText: JSON.stringify({ ok: true, contractVersions: [4] }), response: null });
}

afterEach(() => {
  delete globalThis.GM_xmlhttpRequest;
  delete globalThis.GM;
  delete globalThis.GM_getValue;
  delete globalThis.GM_setValue;
  globalThis.fetch = originalFetch;
});

test("fetch fallback discovers the bridge without any GM API", async () => {
  const urls = [];
  globalThis.fetch = async (url, options) => {
    urls.push(String(url));
    assert.equal(options.credentials, "omit");
    if (String(url).startsWith("http://127.0.0.1:47504/")) {
      return new Response(JSON.stringify({ ok: true, contractVersions: [4] }), { status: 200 });
    }
    throw new Error("closed");
  };
  assert.equal(await findBridge(), 47504);
  assert.equal(urls.length, 11);
});

test("fallback storage is memory-only rather than page localStorage", () => {
  assert.equal(readValue("missing", "fallback"), "fallback");
  writeValue("token", "memory-token");
  assert.equal(readValue("token", ""), "memory-token");
  assert.equal(globalThis.localStorage, undefined);
});

test("legacy GM lexical binding works without a globalThis property", async () => {
  const context = vm.createContext({ module: { exports: {} }, exports: {}, setTimeout, clearTimeout });
  vm.runInContext(`let calls = 0;
    let GM_xmlhttpRequest = (options) => {
      calls++;
      options.onload({ status: 200, responseText: '{"ok":true}', response: null });
    };`, context);
  vm.runInContext(await readFile(new URL("./.build/bridge.cjs", import.meta.url), "utf8"), context);
  assert.equal(vm.runInContext("typeof globalThis.GM_xmlhttpRequest", context), "undefined");
  const response = await vm.runInContext(`module.exports.rawRequest({
    method: 'GET', url: 'http://127.0.0.1:47500/v1/health', timeout: 1000
  })`, context);
  assert.equal(response.status, 200);
  assert.equal(vm.runInContext("calls", context), 1);
});

test("fetch fallback returns binary image bodies and response headers", async () => {
  globalThis.fetch = async () => new Response(new Uint8Array([137, 80, 78, 71]), {
    status: 200, headers: { "Content-Type": "image/png" },
  });
  const response = await rawRequest({ method: "GET", url: "https://images.example.test/a.png", responseType: "arraybuffer", timeout: 1000 });
  assert.equal(response.status, 200);
  assert.deepEqual(Array.from(new Uint8Array(response.response)), [137, 80, 78, 71]);
  assert.match(response.responseHeaders, /content-type: image\/png/i);
});

test("legacy GM API accepts a healthy cached port", async () => {
  const values = store({ bridgePort: 47503 });
  const urls = [];
  globalThis.GM_xmlhttpRequest = (options) => { urls.push(options.url); success(options); };
  assert.equal(await findBridge(), 47503);
  assert.deepEqual(urls, ["http://127.0.0.1:47503/v1/health"]);
  assert.equal(values.bridgePort, 47503);
});

test("a legacy v1/v2/v3 App is not mistaken for the Contract v4 bridge (Q6)", async () => {
  store({ bridgePort: 47503 });
  const urls = [];
  globalThis.GM_xmlhttpRequest = (options) => {
    urls.push(options.url);
    options.onload({ status: 200, responseText: JSON.stringify({ ok: true, contractVersions: [1, 2, 3] }), response: null });
  };
  assert.equal(await findBridge(), null);
  assert.equal(urls.length, 11);
});

test("a legacy v1-only App is not mistaken for the v4 bridge", async () => {
  store({ bridgePort: 47503 });
  const urls = [];
  globalThis.GM_xmlhttpRequest = (options) => {
    urls.push(options.url);
    options.onload({ status: 200, responseText: JSON.stringify({ ok: true, contractVersions: [1] }), response: null });
  };
  assert.equal(await findBridge(), null);
  assert.equal(urls.length, 11);
});

test("modern GM API probes all candidates together and persists the lowest healthy port", async () => {
  const values = store({ bridgePort: 0 });
  const urls = [];
  globalThis.GM = { xmlHttpRequest(options) {
    urls.push(options.url);
    if (options.url.startsWith("http://127.0.0.1:47502/") || options.url.startsWith("http://127.0.0.1:47505/")) success(options);
    else options.onerror(new Error("closed"));
  } };
  assert.equal(await findBridge(), 47502);
  assert.equal(urls.length, 11);
  assert.deepEqual(urls, Array.from({ length: 11 }, (_, index) => `http://127.0.0.1:${47500 + index}/v1/health`));
  assert.equal(values.bridgePort, 47502);
});

test("all unavailable ports return null after exactly eleven probes", async () => {
  store();
  const urls = [];
  globalThis.GM_xmlhttpRequest = (options) => { urls.push(options.url); options.onerror(new Error("closed")); };
  assert.equal(await findBridge(), null);
  assert.equal(urls.length, 11);
  assert.equal(urls[0], "http://127.0.0.1:47500/v1/health");
  assert.equal(urls[10], "http://127.0.0.1:47510/v1/health");
});


test("a request host that ignores timeout is aborted by the local watchdog", async () => {
  store();
  let aborted = false;
  globalThis.GM_xmlhttpRequest = () => ({ abort() { aborted = true; } });
  await assert.rejects(rawRequest({ url: "http://127.0.0.1:47500/v1/health", timeout: 15 }), /TIMEOUT/);
  assert.equal(aborted, true);
});

test("JSON POST requests explicitly declare UTF-8 charset", async () => {
  const seen = [];
  globalThis.GM_xmlhttpRequest = (options) => {
    seen.push(options);
    options.onload({ status: 200, responseText: '{"ok":true}', response: '{"ok":true}' });
  };
  const bridge = (await import("./.build/bridge.cjs?utf8check=1")).default;
  await bridge.jsonRequest(47500, "POST", "/v1/generate", "tok", JSON.stringify({ text: "中文" }));
  assert.equal(seen[0].headers["Content-Type"], "application/json; charset=utf-8");
});
