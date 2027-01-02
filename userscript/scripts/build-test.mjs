// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import { build } from "esbuild";
import { mkdir, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const userscriptRoot = path.resolve(scriptDir, "..");
const srcDir = path.join(userscriptRoot, "src");
const outDir = path.join(userscriptRoot, "test", ".build");

await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

const nodeTargets = [
  ["extractor.ts", "extractor.cjs"],
  ["bridge.ts", "bridge.cjs"],
  ["readiness.ts", "readiness.cjs"],
  ["visual.ts", "visual.cjs"],
  ["structured.ts", "structured.cjs"],
  ["print-options.ts", "print-options.cjs"],
  ["main.ts", "main.cjs"],
  ["contract-v4.ts", "contract-v4.cjs"],
  ["mode-policy.ts", "mode-policy.cjs"],
  ["raster-capture.ts", "raster-capture.cjs"],
];
await Promise.all(nodeTargets.map(([entry, outfile]) => build({
  entryPoints: [path.join(srcDir, entry)],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "es2017",
  outfile: path.join(outDir, outfile),
})));

const browserTargets = [
  { entry: "src/visual.ts", globalName: "PDFVisual", outfile: "visual-browser.js" },
  { entry: "src/structured.ts", globalName: "PDFStructured", outfile: "structured-browser.js" },
  { entry: "test/e2e/entry.ts", globalName: "BKE2E", outfile: "e2e-browser.js" },
];
await Promise.all(browserTargets.map(({ entry, globalName, outfile }) => build({
  entryPoints: [path.join(userscriptRoot, entry)],
  bundle: true,
  platform: "browser",
  format: "iife",
  globalName,
  target: "es2017",
  outfile: path.join(outDir, outfile),
})));
