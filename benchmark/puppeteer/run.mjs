import { launch } from 'puppeteer-core';
import { mkdir, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const output = process.argv[2];
if (!output) throw new Error('Usage: node run.mjs OUTPUT_DIRECTORY');
await mkdir(output, { recursive: true });
const executablePath = process.env.CHROMIUM_PATH || '/usr/bin/chromium';
const runId = new Date().toISOString().replaceAll(/[-:.]/g, '');
const records = [];

function rss(pid) {
  try {
    const children = execFileSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' }).trim().split(/\s+/).filter(Boolean);
    return Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' }).trim() || 0) + children.reduce((sum, child) => sum + rss(Number(child)), 0);
  } catch { return 0; }
}

async function sample(pid, stop) {
  let peak = 0;
  while (!stop.stopped) {
    peak = Math.max(peak, rss(pid));
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  return Math.max(peak, rss(pid));
}

function html(pages) {
  const content = Array.from({ length: pages }, (_, index) => `<section style="break-after:page"><h1>Source page ${index + 1}</h1><p>${'Bounded native rendering reference. '.repeat(24)}</p></section>`).join('');
  return `<!doctype html><meta charset="utf-8"><style>@page{size:A4;margin:18mm}body{font:12px sans-serif}</style>${content}`;
}

let failed = false;
for (const pages of [100, 300, 500]) {
  for (const temperature of ['cold', 'warm']) {
    for (let repetition = 1; repetition <= 2; repetition++) {
      const startedWall = new Date().toISOString();
      let browser;
      let duration = 0;
      let bytes = 0;
      let peak = 0;
      let error = '';
      const stop = { stopped: false };
      let sampler;
      try {
        browser = await launch({ executablePath, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
        sampler = sample(browser.process().pid, stop);
        const page = await browser.newPage();
        await page.setContent(html(pages), { waitUntil: 'load' });
        if (temperature === 'warm') await page.pdf({ format: 'A4', printBackground: true });
        const started = process.hrtime.bigint();
        const pdf = await page.pdf({ format: 'A4', printBackground: true });
        duration = Number(process.hrtime.bigint() - started) / 1e6;
        if (pdf.subarray(0, 5).toString() !== '%PDF-') throw new Error('Invalid PDF header');
        bytes = pdf.length;
      } catch (caught) {
        error = caught.stack || String(caught);
        failed = true;
      } finally {
        stop.stopped = true;
        if (sampler) peak = await sampler;
        if (browser) await browser.close();
      }
      records.push({ timestamp: startedWall, run_id: runId, path: 'puppeteer', pages, temperature, repetition, device: process.platform + '-' + process.arch, duration_ms: Math.round(duration), rss_peak_kb: peak, output_bytes: bytes, upload_ms: 0, status: error ? 'failed' : 'passed', error, cold_definition: 'new Chromium process; no warm-up', warm_definition: 'same Chromium after one unmeasured page.pdf', rss_definition: 'peak periodically sampled Chromium process-tree RSS; not exact instantaneous peak' });
    }
  }
}
await writeFile(path.join(output, 'results.json'), JSON.stringify(records, null, 2));
const keys = Object.keys(records[0]);
await writeFile(path.join(output, 'results.csv'), keys.join(',') + '\n' + records.map(record => keys.map(key => JSON.stringify(record[key] ?? '')).join(',')).join('\n') + '\n');
if (failed) process.exitCode = 1;
