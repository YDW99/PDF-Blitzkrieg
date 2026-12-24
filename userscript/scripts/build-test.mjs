import { build } from "esbuild";
await build({ entryPoints: ["src/extractor.ts"], bundle: true, platform: "node", format: "cjs", target: "es2017", outfile: "dist/extractor.cjs" });
await build({ entryPoints: ["src/bridge.ts"], bundle: true, platform: "node", format: "cjs", target: "es2017", outfile: "dist/bridge.cjs" });
await build({ entryPoints: ["src/readiness.ts"], bundle: true, platform: "node", format: "cjs", target: "es2017", outfile: "dist/readiness.cjs" });
await build({ entryPoints: ["src/visual.ts"], bundle: true, platform: "node", format: "cjs", target: "es2017", outfile: "dist/visual.cjs" });
await build({ entryPoints: ["src/visual.ts"], bundle: true, platform: "browser", format: "iife", globalName: "PDFVisual", target: "es2017", outfile: "dist/visual-browser.js" });
await build({ entryPoints: ["src/structured.ts"], bundle: true, platform: "node", format: "cjs", target: "es2017", outfile: "dist/structured.cjs" });
await build({ entryPoints: ["src/structured.ts"], bundle: true, platform: "browser", format: "iife", globalName: "PDFStructured", target: "es2017", outfile: "dist/structured-browser.js" });
await build({ entryPoints: ["src/print-options.ts"], bundle: true, platform: "node", format: "cjs", target: "es2017", outfile: "dist/print-options.cjs" });
