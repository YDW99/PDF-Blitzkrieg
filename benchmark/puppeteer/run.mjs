// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GC_TIMING_SCOPE = 'after DOM fixture setup, outside durationMs and RSS sampling window';
const WORKLOAD_PROFILE_ID = 'neutral-text-table-v1';
const PARAGRAPH = 'Parallel preparation and serial writing. ' + 'Measured content. '.repeat(12);
const DEFAULT_SEED = 42;

function usage() {
  return `Usage: node puppeteer/run.mjs [--pages 1,10,50] [--samples 3] [--seed 42] [--out DIR]\n` +
    `Env: BENCHMARK_PAGES, BENCH_SAMPLES/BENCHMARK_SAMPLES, BENCH_SEED, BENCHMARK_OUTPUT, CHROMIUM_PATH\n`;
}

function parsePositiveIntList(raw, label) {
  const str = String(raw ?? '');
  if (/^[,\s]*$/.test(str) || /,\s*,/.test(str) || /^\s*,|,\s*$/.test(str)) {
    throw new Error(`${label} must be a non-empty list of positive integers without empty entries, got '${str}'`);
  }
  const tokens = str.split(/[,\s]+/).filter(Boolean);
  const values = [];
  for (const token of tokens) {
    if (!/^[1-9]\d*$/.test(token)) throw new Error(`Invalid ${label} entry '${token}': expected positive integer`);
    const value = Number(token);
    if (!Number.isSafeInteger(value) || value <= 0 || value > 1000) {
      throw new Error(`Out-of-range ${label} value '${token}' (must be 1..1000)`);
    }
    if (!values.includes(value)) values.push(value);
  }
  return values;
}

function parseCli(argv, env) {
  const options = {
    pagesRaw: env.BENCHMARK_PAGES || '1,10,50',
    samplesRaw: env.BENCH_SAMPLES ?? env.BENCHMARK_SAMPLES ?? '3',
    seedRaw: env.BENCH_SEED || String(DEFAULT_SEED),
    outDir: env.BENCHMARK_OUTPUT || null,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') { console.log(usage()); process.exit(0); }
    const takeValue = (name) => {
      if (arg.startsWith(`${name}=`)) return arg.slice(name.length + 1);
      if (arg === name) {
        if (i + 1 >= argv.length) throw new Error(`Missing value for ${name}`);
        return argv[++i];
      }
      return null;
    };
    const pages = takeValue('--pages');
    if (pages !== null) { options.pagesRaw = pages; continue; }
    const samples = takeValue('--samples');
    if (samples !== null) { options.samplesRaw = samples; continue; }
    const seed = takeValue('--seed');
    if (seed !== null) { options.seedRaw = seed; continue; }
    const out = takeValue('--out');
    if (out !== null) { options.outDir = out; continue; }
    throw new Error(`Unknown argument: ${arg}\n${usage()}`);
  }
  const pages = parsePositiveIntList(options.pagesRaw, 'BENCHMARK_PAGES/--pages');
  if (!/^[1-9]\d*$/.test(String(options.samplesRaw))) throw new Error(`--samples/BENCH_SAMPLES must be a positive integer, got '${options.samplesRaw}'`);
  const samples = Number(options.samplesRaw);
  if (!Number.isSafeInteger(samples) || samples > 100) throw new Error('--samples must be in 1..100');
  if (!/^-?\d+$/.test(String(options.seedRaw))) throw new Error(`--seed must be an integer, got '${options.seedRaw}'`);
  const seed = Number(options.seedRaw);
  return { pages, samples, seed, outDir: options.outDir };
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffledCells(pagesList, seed) {
  const cells = [];
  for (const pages of pagesList) {
    for (const temperature of ['cold', 'warm']) {
      for (const gc of ['off', 'on']) cells.push({ pages, temperature, gc });
    }
  }
  const rand = mulberry32(seed);
  for (let i = cells.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [cells[i], cells[j]] = [cells[j], cells[i]];
  }
  return cells;
}

function canonicalPageText(n) {
  return `Benchmark page ${n}\n${PARAGRAPH}\nPage|Path\n${n}|Benchmark\n`;
}

function html(pages) {
  const body = Array.from({ length: pages }, (_, index) => `<section class="page">
    <h1>Benchmark page ${index + 1}</h1>
    <p>${PARAGRAPH}</p>
    <table><tr><th>Page</th><th>Path</th></tr><tr><td>${index + 1}</td><td>Benchmark</td></tr></table>
  </section>`).join('');
  return `<!doctype html><meta charset="utf-8"><style>
    @page { size: A4; margin: 0; }
    * { box-sizing: border-box; } body { margin: 0; font-family: sans-serif; color: #172033; }
    .page { width: 210mm; height: 297mm; padding: 17mm; break-after: page; overflow: hidden; }
    .page:last-child { break-after: auto; } h1 { font-size: 24pt; } p { font-size: 12pt; line-height: 1.6; }
    table { border-collapse: collapse; width: 100%; } th, td { border: 1px solid #64748b; padding: 8px; text-align: left; }
  </style>${body}`;
}

// Runs /proc process-tree RSS sampling on a worker thread so the CDP-driving Node event loop never scans /proc.
const RSS_WORKER_SOURCE = `
const fs = require('node:fs');
const { parentPort, workerData } = require('node:worker_threads');
const ppidRe = /^PPid:\\s+(\\d+)$/m;
const rssRe = /^VmRSS:\\s+(\\d+)\\s+kB$/m;
let peakKb = 0, baselineKb = null, samples = 0, errors = 0, stopped = false;
function sampleTree() {
  const rootPid = workerData.rootPid;
  if (!rootPid) { errors++; return; }
  try {
    const rows = [];
    for (const entry of fs.readdirSync('/proc')) {
      if (!/^\\d+$/.test(entry)) continue;
      try {
        const status = fs.readFileSync('/proc/' + entry + '/status', 'utf8');
        const mPpid = ppidRe.exec(status);
        const mRss = rssRe.exec(status);
        if (!mPpid) continue;
        rows.push({ pid: Number(entry), ppid: Number(mPpid[1]), rss: mRss ? Number(mRss[1]) : 0 });
      } catch { /* process exited */ }
    }
    const selected = new Set([rootPid]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const row of rows) if (!selected.has(row.pid) && selected.has(row.ppid)) { selected.add(row.pid); changed = true; }
    }
    let sum = 0;
    for (const row of rows) if (selected.has(row.pid)) sum += row.rss;
    if (baselineKb === null) baselineKb = sum;
    if (sum > peakKb) peakKb = sum;
    samples++;
  } catch { errors++; }
}
parentPort.on('message', (msg) => {
  if (msg.type === 'reset') {
    peakKb = 0; baselineKb = null; samples = 0; errors = 0;
    sampleTree();
    parentPort.postMessage({ type: 'resetDone' });
  } else if (msg.type === 'finish') {
    stopped = true;
    parentPort.postMessage({ type: 'done', peakKb, baselineKb, samples, errors });
  }
});
setInterval(() => { if (!stopped) sampleTree(); }, 25).unref();
`;

class RssWindow {
  constructor(rootPid) {
    this.worker = null;
    this.stats = { peakKb: null, baselineKb: null, samples: 0, errors: 0 };
    this.supported = process.platform === 'linux' && fs.existsSync('/proc');
    if (!this.supported || !rootPid) return;
    this.worker = new Worker(RSS_WORKER_SOURCE, { eval: true, workerData: { rootPid } });
    this.pending = new Map();
    this.seq = 0;
    this.worker.on('message', (msg) => {
      for (const [id, resolve] of this.pending.entries()) {
        this.pending.delete(id);
        if (msg.type === 'resetDone') resolve({ ok: true });
        else if (msg.type === 'done') resolve(msg);
        break;
      }
    });
    this.worker.on('error', () => { this.supported = false; });
  }
  request(type) {
    if (!this.worker || !this.supported) return Promise.resolve(null);
    return new Promise((resolve) => {
      const timeout = setTimeout(() => { this.pending.clear(); resolve(null); }, 500);
      this.pending.set(1, (value) => { clearTimeout(timeout); resolve(value); });
      this.worker.postMessage({ type });
    });
  }
  async reset() { return this.request('reset'); }
  async close() {
    if (!this.worker) return { rssPeakKb: null, rssBaselineKb: null, rssSamples: 0, rssErrors: 0, rssStatus: this.supported ? 'no_samples' : 'not_supported' };
    const reply = await this.request('finish');
    await this.worker.terminate().catch(() => {});
    if (!reply || reply.errors > 0 && reply.samples === 0 || reply.peakKb <= 0) {
      return { rssPeakKb: null, rssBaselineKb: reply?.baselineKb ?? null, rssSamples: reply?.samples ?? 0, rssErrors: reply?.errors ?? 1, rssStatus: 'unavailable' };
    }
    return { rssPeakKb: reply.peakKb, rssBaselineKb: reply.baselineKb, rssSamples: reply.samples, rssErrors: reply.errors, rssStatus: 'ok' };
  }
}

function atomicWriteJson(filePath, payload) {
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
}

function csvField(value) {
  if (value === null || value === undefined) return '""';
  const text = typeof value === 'boolean' ? (value ? 'true' : 'false') : String(value);
  return `"${text.replaceAll('"', '""')}"`;
}

function writeSummaries(outDir, recordsDir) {
  const records = fs.readdirSync(recordsDir).filter(name => name.startsWith('record-') && name.endsWith('.json'))
    .sort().map(name => JSON.parse(fs.readFileSync(path.join(recordsDir, name), 'utf8')));
  atomicWriteJson(path.join(outDir, 'results.json'), { schemaVersion: 1, records });
  const fields = ['timestamp', 'device', 'androidVersion', 'sdk', 'pages', 'path', 'temperature', 'forcedGc', 'durationMs', 'rssPeakKb', 'success', 'status', 'transferMs', 'sizeBytes', 'error', 'appVersion', 'sampleCount', 'p50Ms', 'p95Ms', 'minMs', 'maxMs'];
  const rows = records.map(({ metadata, record }) => fields.map(field => {
    if (field === 'timestamp') return csvField(metadata.timestamp);
    if (['device', 'androidVersion', 'sdk'].includes(field)) return csvField(metadata[field]);
    return csvField(record[field]);
  }).join(','));
  const tmp = path.join(outDir, `.results.csv.${process.pid}.tmp`);
  fs.writeFileSync(tmp, `${fields.join(',')}\n${rows.join('\n')}\n`, 'utf8');
  fs.renameSync(tmp, path.join(outDir, 'results.csv'));
  return records;
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const rank = Math.max(1, Math.min(sorted.length, Math.ceil(p * sorted.length)));
  return sorted[rank - 1];
}

async function killBrowserTree(proc) {
  if (!proc || !proc.pid) return;
  try { execFileSync('pkill', ['-9', '-P', String(proc.pid)], { stdio: 'ignore', timeout: 2000 }); } catch { }
  try { process.kill(proc.pid, 'SIGKILL'); } catch { }
  try { process.kill(-proc.pid, 'SIGKILL'); } catch { }
}

async function closeBrowserSafely(browser, timeoutMs = 15_000) {
  if (!browser) return;
  const proc = browser.process();
  let timer;
  try {
    await Promise.race([
      browser.close().catch(() => {}),
      new Promise(resolve => { timer = setTimeout(resolve, timeoutMs, 'timeout'); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (proc && proc.exitCode === null && proc.signalCode === null) await killBrowserTree(proc);
}

async function main() {
  let options;
  try {
    options = parseCli(process.argv.slice(2), process.env);
  } catch (error) {
    console.error(`Parameter error: ${error.message}`);
    process.exit(2);
  }

  const runId = new Date().toISOString().replaceAll(':', '').replaceAll('.', '').replaceAll('-', '');
  const resultsRoot = path.join(root, 'results');
  let outDir = options.outDir;
  if (!outDir) {
    fs.mkdirSync(resultsRoot, { recursive: true });
    outDir = fs.mkdtempSync(path.join(resultsRoot, `${runId}-puppeteer-`));
  } else {
    fs.mkdirSync(outDir, { recursive: true });
  }
  const recordsDir = path.join(outDir, 'cell-records');
  fs.mkdirSync(recordsDir, { recursive: true });
  const executablePath = process.env.CHROMIUM_PATH || '/usr/bin/chromium';
  const launchTimeout = Number(process.env.PUPPETEER_LAUNCH_TIMEOUT_MS || 30_000);
  const protocolTimeout = Number(process.env.PUPPETEER_PROTOCOL_TIMEOUT_MS || 180_000);
  const cells = shuffledCells(options.pages, options.seed);

  const activeBrowsers = new Set();
  let interrupted = false;
  let signalExitCode = 0;
  const onSignal = (sig, code) => {
    if (interrupted) return;
    interrupted = true;
    signalExitCode = code;
    (async () => {
      const list = [...activeBrowsers];
      await Promise.all(list.map(b => closeBrowserSafely(b, 5000)));
      try { writeSummaries(outDir, recordsDir); } catch { }
      process.exit(code);
    })();
  };
  process.on('SIGINT', () => onSignal('SIGINT', 130));
  process.on('SIGTERM', () => onSignal('SIGTERM', 143));

  atomicWriteJson(path.join(outDir, 'matrix-plan.json'), { seed: options.seed, samples: options.samples, order: cells });
  let chromiumVersion = null;
  let puppeteerModule = null;

  async function preparePage(browser, pages) {
    const setupStart = performance.now();
    const page = await browser.newPage();
    try {
      await page.setContent(html(pages), { waitUntil: 'load' });
    } catch (error) {
      await page.close().catch(() => {});
      throw error;
    }
    return { page, setupMs: Math.round(performance.now() - setupStart) };
  }

  async function runSample(browser, pages, forcedGc, suffix) {
    let page;
    let cdp;
    let rssWindow;
    try {
      const prepared = await preparePage(browser, pages);
      page = prepared.page;
      let gcDurationMs = null;
      let gcMechanism = 'none';
      let forcedGcEffective = null;
      if (forcedGc) {
        cdp = await page.createCDPSession();
        const g0 = performance.now();
        await cdp.send('HeapProfiler.collectGarbage');
        gcDurationMs = Math.round(performance.now() - g0);
        gcMechanism = 'CDP HeapProfiler.collectGarbage';
        forcedGcEffective = true;
      }

      const pid = browser.process()?.pid;
      rssWindow = new RssWindow(pid);
      await rssWindow.reset();
      // Pure page.pdf segment: DOM ready, GC done, buffer returned before timer stops (no path write inside).
      const started = performance.now();
      const bytes = await page.pdf({ printBackground: true, preferCSSPageSize: true });
      const durationMs = Math.round(performance.now() - started);
      const rssStats = await rssWindow.close();
      rssWindow = null;

      const buffer = Buffer.from(bytes);
      if (buffer.length < 100 || buffer.subarray(0, 4).toString('ascii') !== '%PDF') {
        throw new Error('Puppeteer output lacks valid %PDF header / minimum size');
      }
      const tail = buffer.subarray(Math.max(0, buffer.length - 2048)).toString('latin1');
      if (!tail.includes('%%EOF')) throw new Error('Puppeteer output missing %%EOF trailer marker');

      const target = path.join(outDir, `puppeteer-${pages}-${suffix}.pdf`);
      const w0 = performance.now();
      fs.writeFileSync(target, buffer);
      const writeMs = Math.round(performance.now() - w0);
      const closeStart = performance.now();
      await page.close().catch(() => {});
      page = null;
      if (cdp) { await cdp.detach().catch(() => {}); cdp = null; }
      const closeMs = Math.round(performance.now() - closeStart);
      return {
        durationMs, sizeBytes: buffer.length, setupMs: prepared.setupMs, writeMs, closeMs, gcDurationMs,
        gcMechanism, forcedGcEffective, pdfFile: path.basename(target), ...rssStats,
      };
    } finally {
      if (rssWindow) await rssWindow.close();
      if (cdp) await cdp.detach().catch(() => {});
      if (page) await page.close().catch(() => {});
    }
  }

  for (let index = 0; index < cells.length; index++) {
    if (interrupted) break;
    const cell = cells[index];
    const { pages, temperature, gc } = cell;
    const forcedGc = gc === 'on';
    const cellId = `puppeteer-${pages}-${temperature}-gc-${gc}`;
    const startedAt = new Date().toISOString();
    let phase = 'setup';
    let status = 'passed';
    let error = null;
    let outcomes = [];
    let warmupMs = null;
    let browser = null;
      try {
      if (!puppeteerModule) puppeteerModule = (await import('puppeteer-core')).default;
      browser = await puppeteerModule.launch({
        executablePath, headless: true, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
        protocolTimeout, timeout: launchTimeout,
        args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
      });
      activeBrowsers.add(browser);
      chromiumVersion = chromiumVersion || await browser.version().catch(() => null);
      if (temperature === 'warm') {
        phase = 'warmup';
        const w0 = performance.now();
        const warm = await preparePage(browser, pages);
        await warm.page.pdf({ printBackground: true, preferCSSPageSize: true });
        await warm.page.close();
        warmupMs = Math.round(performance.now() - w0);
      }
      phase = 'measured';
      for (let s = 0; s < options.samples; s++) {
        outcomes.push(await runSample(browser, pages, forcedGc, `${temperature}-gc-${gc}${options.samples > 1 ? `-sample-${s}` : ''}`));
      }
    } catch (caught) {
      status = 'failed';
      error = String(caught?.stack || caught).slice(0, 2000);
    } finally {
      if (browser) {
        await closeBrowserSafely(browser);
        activeBrowsers.delete(browser);
      }
    }

    const durations = outcomes.map(o => o.durationMs).sort((a, b) => a - b);
    const last = outcomes[0] || {};
    const packageVersion = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).devDependencies?.['puppeteer-core'];
    const metadata = {
      timestamp: startedAt, device: `${os.type()} ${os.arch()} ${os.hostname()}`,
      buildModel: os.cpus()?.[0]?.model || null,
      androidVersion: null, sdk: null, appVersion: 'puppeteer-reference',
      buildFingerprint: `chromium=${chromiumVersion || 'unknown'}+puppeteer-core=${packageVersion}+node=${process.version}`,
      cpuGovernor: readSmallFile('/sys/devices/system/cpu/cpu0/cpufreq/scaling_governor'),
      thermalZone0Celsius: readSmallFile('/sys/class/thermal/thermal_zone0/temp'),
      matrixSeed: options.seed, matrixIndex: index,
      sampleCount: durations.length, samplesRequested: options.samples,
      coldDefinition: 'fresh Chromium process for cell; N samples sequential within that browser',
      warmDefinition: 'one unmeasured page.pdf before the measured page.pdf samples in the same browser',
      timingScope: 'Chromium page.pdf buffer generation only (page creation/setContent/writeMs/page.close outside)',
      gcTimingScope: GC_TIMING_SCOPE,
      gcMechanism: forcedGc ? 'CDP HeapProfiler.collectGarbage' : 'none',
      rssDefinition: thisRssDescription(),
      rssSamplingThread: 'dedicated worker_threads Worker (does not block CDP main thread); sum of VmRSS',
      rssStatus: last.rssStatus || 'not_sampled',
      workloadProfile: { id: WORKLOAD_PROFILE_ID, page1ContentSha256: crypto.createHash('sha256').update(canonicalPageText(1)).digest('hex'), paragraphChars: PARAGRAPH.length },
      userscriptExtractionIncluded: false,
    };
    const record = {
      path: 'puppeteer', pages, temperature, forcedGc, phase,
      status, success: status === 'passed',
      durationMs: durations.length ? percentile(durations, 0.5) : null,
      p50Ms: durations.length ? percentile(durations, 0.5) : null,
      p95Ms: durations.length ? percentile(durations, 0.95) : null,
      minMs: durations.length ? durations[0] : null,
      maxMs: durations.length ? durations[durations.length - 1] : null,
      sampleCount: durations.length,
      samplesDurationMs: durations,
      rssPeakKb: outcomes.reduce((max, o) => (o.rssPeakKb != null && (max === null || o.rssPeakKb > max) ? o.rssPeakKb : max), null),
      rssBaselineKb: last.rssBaselineKb ?? null,
      rssPeakDeltaKb: null, // filled below once rssPeakKb is computed
      setupMs: outcomes.length ? outcomes[0].setupMs : null,
      writeMs: outcomes.length ? outcomes.reduce((s, o) => s + o.writeMs, 0) / outcomes.length : null,
      transferMs: null,
      sizeBytes: last.sizeBytes ?? null,
      warmupMs, gcDurationMs: last.gcDurationMs ?? null,
      gcAvailable: forcedGc ? true : null,
      forcedGcEffective: forcedGc ? (outcomes.length > 0) : null,
      pdfFile: last.pdfFile ?? null,
      error,
    };
    if (record.rssPeakKb != null && last.rssBaselineKb != null) record.rssPeakDeltaKb = record.rssPeakKb - last.rssBaselineKb;
    atomicWriteJson(path.join(recordsDir, `record-${String(index).padStart(4, '0')}.json`), { metadata, record });
    try { writeSummaries(outDir, recordsDir); } catch (writeErr) { console.error(`Summary write failed: ${writeErr.message}`); }
    console.log(`${cellId}: ${status}${record.durationMs == null ? '' : ` ${record.durationMs} ms`}${error ? ` (${String(error).split('\n')[0]})` : ''}`);
  }

  const finalRecords = writeSummaries(outDir, recordsDir);
  console.log(`Puppeteer benchmark records: ${outDir}`);
  if (signalExitCode) process.exit(signalExitCode);
  if (interrupted || finalRecords.some(item => item.record.status === 'failed')) process.exitCode = 1;
}

function readSmallFile(filePath) {
  try { return fs.readFileSync(filePath, 'utf8').split('\n')[0].trim(); } catch { return null; }
}

function thisRssDescription() {
  return process.platform === 'linux' ? 'observed sum of Chromium process-tree VmRSS sampled every 25 ms on worker thread; null on failure' : 'not_supported (non-Linux host)';
}

main().catch(async (error) => {
  console.error(error?.stack || error);
  process.exit(1);
});
