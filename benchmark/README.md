# Benchmark matrix

Four independent paths, 100 / 300 / 500 source pages × cold / warm × 2 repetitions.

- `core`: production `PdfForge` on Android, synthetic Contract with explicit page count.
- `bridge_e2e`: real NanoHTTPD loopback request, Contract parsing, production engine, MediaStore commit and `%PDF` readback. Client-side upload is excluded from server generation and recorded separately.
- `printmanager`: real `PrintManager` and `PrintDocumentAdapter` entry only; the system print UI requires a person to confirm, so automated records remain `not_run` rather than inventing timings.
- `puppeteer`: desktop Chromium `page.pdf()` reference, not an Android renderer.

Cold Android means a newly started instrumentation process without warm-up. Warm executes the same path once without measurement in that process. Puppeteer cold launches a new Chromium process; warm performs one unmeasured `page.pdf()` first. RSS is the peak observed during periodic VmRSS sampling, not an instruction-level exact allocation peak. The current software-emulated x86_64 Android 10 environment must not be represented as physical-phone performance.

## Android

```sh
benchmark/run-android.sh /absolute/results-directory
```

Build once before the matrix when needed. Each cell runs in a separate instrumentation invocation, emits one JSON/CSV record under device-records, and finally merges records without inventing missing cells.

## Puppeteer

```sh
cd benchmark
npm ci
CHROMIUM_PATH=/path/to/chromium node run.mjs /absolute/results-directory
```

The runner checks `%PDF`, samples the Chromium process tree, and exits nonzero if any attempted measurement fails.
