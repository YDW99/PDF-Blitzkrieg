import { build } from "esbuild";
await build({ entryPoints: ["src/extractor.ts"], bundle: true, platform: "node", format: "cjs", target: "es2017", outfile: "dist/extractor.cjs" });
await build({ entryPoints: ["src/bridge.ts"], bundle: true, platform: "node", format: "cjs", target: "es2017", outfile: "dist/bridge.cjs" });
await build({ entryPoints: ["src/readiness.ts"], bundle: true, platform: "node", format: "cjs", target: "es2017", outfile: "dist/readiness.cjs" });
