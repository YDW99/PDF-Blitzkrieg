import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import bridge from "../dist/bridge.cjs";
const { findBridge, rawRequest } = bridge;

function store(initial = {}) {
  const values = { ...initial };
  globalThis.GM_getValue = (key, fallback) => values[key] ?? fallback;
  globalThis.GM_setValue = (key, value) => { values[key] = value; };
  return values;
}

function success(options) {
  options.onload({ status: 200, responseText: JSON.stringify({ ok: true, contractVersions: [1] }), response: null });
}

afterEach(() => {
  delete globalThis.GM_xmlhttpRequest;
  delete globalThis.GM;
  delete globalThis.GM_getValue;
  delete globalThis.GM_setValue;
});

test("missing GM request API is reported explicitly", async () => {
  store();
  await assert.rejects(findBridge(), /BRIDGE_API_UNAVAILABLE/);
});

test("legacy GM API accepts a healthy cached port", async () => {
  const values = store({ bridgePort: 47503 });
  const urls = [];
  globalThis.GM_xmlhttpRequest = (options) => { urls.push(options.url); success(options); };
  assert.equal(await findBridge(), 47503);
  assert.deepEqual(urls, ["http://127.0.0.1:47503/v1/health"]);
  assert.equal(values.bridgePort, 47503);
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
