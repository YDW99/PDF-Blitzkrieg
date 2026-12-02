import { build } from "esbuild";
await build({ entryPoints: ["src/extractor.ts"], bundle: true, platform: "node", format: "cjs", target: "es2017", outfile: "dist/extractor.cjs" });
