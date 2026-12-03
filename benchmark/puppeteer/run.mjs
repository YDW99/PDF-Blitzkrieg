import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runId = new Date().toISOString().replaceAll(':', '').replaceAll('.', '').replaceAll('-', '');
const outDir = process.env.BENCHMARK_OUTPUT || path.join(root, 'results', `${runId}-puppeteer`);
fs.mkdirSync(outDir, { recursive: true });
const executablePath = process.env.CHROMIUM_PATH || '/usr/bin/chromium';
const pageSizes = (process.env.BENCHMARK_PAGES || '1,10,50').split(',').map(Number);
const records = [];

function html(pages) {
  const body = Array.from({ length: pages }, (_, index) => `<section class="page">
    <h1>Puppeteer reference ${index + 1}</h1>
    <p>Parallel preparation and serial writing are Android implementation details; this desktop reference measures Chromium page.pdf only.</p>
    <table><tr><th>Page</th><th>Path</th></tr><tr><td>${index + 1}</td><td>Puppeteer</td></tr></table>
  </section>`).join('');
  return `<!doctype html><meta charset="utf-8"><style>
    @page { size: A4; margin: 0; }
    * { box-sizing: border-box; } body { margin: 0; font-family: sans-serif; color: #172033; }
    .page { width: 210mm; height: 297mm; padding: 17mm; break-after: page; overflow: hidden; }
    .page:last-child { break-after: auto; } h1 { font-size: 24pt; } p { font-size: 12pt; line-height: 1.6; }
    table { border-collapse: collapse; width: 100%; } th, td { border: 1px solid #64748b; padding: 8px; text-align: left; }
  </style>${body}`;
}

function processRows() {
  const rows = [];
  for (const entry of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const status = fs.readFileSync(`/proc/${entry}/status`, 'utf8');
      const pid = Number(entry);
      const ppid = Number(status.match(/^PPid:\s+(\d+)$/m)?.[1]);
      const rss = Number(status.match(/^VmRSS:\s+(\d+)\s+kB$/m)?.[1] || 0);
      rows.push({ pid, ppid, rss });
    } catch { /* process exited */ }
  }
  return rows;
}
function treeRss(rootPid) {
  if (!rootPid) return 0;
  const rows = processRows();
  const selected = new Set([rootPid]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const row of rows) if (!selected.has(row.pid) && selected.has(row.ppid)) { selected.add(row.pid); changed = true; }
  }
  return rows.filter(row => selected.has(row.pid)).reduce((sum, row) => sum + row.rss, 0);
}

async function generate(browser, pages, forcedGc, suffix) {
  const page = await browser.newPage();
  try {
    await page.setContent(html(pages), { waitUntil: 'load' });
    if (forcedGc) await page.evaluate(() => { if (typeof window.gc === 'function') window.gc(); });
    const target = path.join(outDir, `puppeteer-${pages}-${suffix}.pdf`);
    const bytes = await page.pdf({ path: target, printBackground: true, preferCSSPageSize: true });
    if (Buffer.from(bytes).subarray(0, 4).toString('ascii') !== '%PDF') throw new Error('Puppeteer output lacks PDF header');
    return bytes.length;
  } finally { await page.close(); }
}

for (const pages of pageSizes) {
  for (const temperature of ['cold', 'warm']) {
    for (const gc of ['off', 'on']) {
      const forcedGc = gc === 'on';
      let browser;
      let interval;
      let rssPeakKb = 0;
      let durationMs;
      let sizeBytes;
      let status = 'passed';
      let error = null;
      const startedAt = new Date().toISOString();
      try {
        browser = await puppeteer.launch({ executablePath, headless: true,
          args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--js-flags=--expose-gc'] });
        if (temperature === 'warm') await generate(browser, pages, false, 'warmup');
        const pid = browser.process()?.pid;
        rssPeakKb = treeRss(pid);
        interval = setInterval(() => { rssPeakKb = Math.max(rssPeakKb, treeRss(pid)); }, 25);
        const started = performance.now();
        sizeBytes = await generate(browser, pages, forcedGc, `${temperature}-gc-${gc}`);
        durationMs = Math.round(performance.now() - started);
        rssPeakKb = Math.max(rssPeakKb, treeRss(pid));
      } catch (caught) {
        status = 'failed';
        error = String(caught?.stack || caught).slice(0, 2000);
      } finally {
        if (interval) clearInterval(interval);
        if (browser) await browser.close().catch(() => {});
      }
      records.push({ metadata: { timestamp: startedAt, device: `${os.type()} ${os.arch()} ${os.hostname()}`,
        androidVersion: null, sdk: null, coldDefinition: 'fresh Chromium process; no warm-up',
        warmDefinition: 'one unmeasured page.pdf before the measured page.pdf',
        rssDefinition: 'observed sum of Chromium process-tree VmRSS sampled every 25 ms',
        transferDefinition: null, userscriptExtractionIncluded: false },
        record: { path: 'puppeteer', pages, temperature, forcedGc, durationMs: durationMs ?? null,
          rssPeakKb: rssPeakKb || null, success: status === 'passed', status,
          transferMs: null, sizeBytes: sizeBytes ?? null, error } });
      console.log(`puppeteer pages=${pages} ${temperature} gc=${gc}: ${status}${durationMs == null ? '' : ` ${durationMs} ms`}`);
    }
  }
}

fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify({ schemaVersion: 1, records }, null, 2));
const fields = ['timestamp', 'device', 'androidVersion', 'sdk', 'pages', 'path', 'temperature', 'forcedGc', 'durationMs', 'rssPeakKb', 'success', 'status', 'transferMs', 'sizeBytes', 'error'];
const quote = value => `"${String(value ?? '').replaceAll('"', '""')}"`;
const rows = records.map(({ metadata, record }) => fields.map(field => {
  if (field === 'timestamp') return quote(metadata.timestamp);
  if (['device', 'androidVersion', 'sdk'].includes(field)) return quote(metadata[field]);
  return quote(record[field]);
}).join(','));
fs.writeFileSync(path.join(outDir, 'results.csv'), `${fields.join(',')}\n${rows.join('\n')}\n`);
console.log(`Puppeteer benchmark records: ${outDir}`);
if (records.some(item => item.record.status === 'failed')) process.exitCode = 1;
