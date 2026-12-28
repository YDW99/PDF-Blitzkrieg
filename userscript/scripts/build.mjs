// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
import { build } from "esbuild";
import { readFile, copyFile, mkdir, readdir, unlink } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const userscriptRoot = path.resolve(scriptDir, "..");
const appRoot = path.resolve(userscriptRoot, "..");
const distDir = path.join(userscriptRoot, "dist");
const metaPath = path.join(userscriptRoot, "src", "meta.js");
const entryPath = path.join(userscriptRoot, "src", "main.ts");
const outPath = path.join(distDir, "Blitzkrieg-Extractor.user.js");

const banner = await readFile(metaPath, "utf8");
await mkdir(distDir, { recursive: true });
// Keep dist strictly for the deliverable userscript, never stale test bundles.
for (const name of await readdir(distDir)) {
  if (name !== "Blitzkrieg-Extractor.user.js") {
    await unlink(path.join(distDir, name)).catch(() => undefined);
  }
}
await build({
  entryPoints: [entryPath],
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "es2017",
  banner: { js: banner },
  outfile: outPath,
  legalComments: "inline",
});
const rawDir = path.join(appRoot, "app", "src", "main", "res", "raw");
await mkdir(rawDir, { recursive: true });
await copyFile(outPath, path.join(rawDir, "blitzkrieg_extractor_user.js"));
