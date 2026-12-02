import { build } from "esbuild";
import { readFile, copyFile, mkdir } from "node:fs/promises";
const banner = await readFile(new URL("../src/meta.js", import.meta.url), "utf8");
await build({ entryPoints: ["src/main.ts"], bundle: true, format: "iife", platform: "browser", target: "es2017", banner: { js: banner }, outfile: "dist/Blitzkrieg-Extractor.user.js", legalComments: "inline" });
await mkdir("../app/src/main/res/raw", { recursive: true });
await copyFile("dist/Blitzkrieg-Extractor.user.js", "../app/src/main/res/raw/blitzkrieg_extractor_user.js");
