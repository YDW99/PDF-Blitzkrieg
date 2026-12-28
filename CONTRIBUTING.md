# Contributing to PDF Blitzkrieg

Thanks for your interest in PDF Blitzkrieg (PDF-Blitzkrieg网页转PDF工具).

## License of contributions (inbound = outbound)

This project is licensed under the **Mozilla Public License 2.0 (MPL-2.0)**
(`LICENSE`). By submitting a contribution (patch, pull request, commit) you
agree to license it under MPL-2.0 on the same terms as the rest of the
project. There is **no Contributor License Agreement (CLA)** at present; you
keep the copyright in your contribution and confirm that you have the right to
license it under MPL-2.0.

Documentation files under `docs/` are licensed under **CC-BY-4.0**.

## Developer Certificate of Origin

Sign off every commit:

```
git commit -s -m "fix(userscript): ..."
```

The `Signed-off-by:` trailer certifies the Developer Certificate of Origin
(https://developercertificate.org/).

## Header requirement

Every new source file (`.kt`, `.kts`, `.ts`, `.js`, `.mjs`, `.py`) must start
with:

```
// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
```

(`#` comments for Python). Data/config/binary files without a header are
covered by `REUSE.toml`. Verify with `reuse lint`; the header of the userscript
bundle is generated from `userscript/src/meta.js` (`@license MPL-2.0`).

## Adding a dependency

1. Add it to the relevant Gradle / npm manifest.
2. Run `gradle licensesCheck` (the one-shot gate reads `.license-policy.yaml`).
   Every production runtime dependency must match one of the `permit` patterns
   (Apache, MIT, BSD, MPL, ISC, CC-BY, Bouncy Castle). If a new license truly
   must be accepted, discuss it first and add a scoped entry with a documented
   rationale to `.license-policy.yaml` and `docs/ADR-002-开源许可与CLA策略.md`.
3. Update `NOTICE`.

## Development checks

```bash
# Userscript (TypeScript) — from userscript/
npm ci
npm run typecheck
node scripts/build-test.mjs
node --test test/*.test.mjs
npm run build          # writes dist/ and app/src/main/res/raw/ (must stay byte-identical)

# Android — from repository root (JDK 17)
gradle :core:testDebugUnitTest
gradle assembleDebug

# Compliance gates (also run in CI)
gradle licensesCheck
reuse lint
```

Notes:
- Userscript builds must keep `dist/Blitzkrieg-Extractor.user.js` and
  `app/src/main/res/raw/blitzkrieg_extractor_user.js` byte-identical.
- Do not edit the frozen historical verifiers `verifier/v1..v6` or
  `verifier/verify_artifact.py`; new verification logic belongs in
  `verifier/tool/`.
- Do not add a `v0.3.25` test file: the v0.3.25 transition fix is asserted in
  `v0324-fixes.test.mjs` (P3).

## Trademark

MPL-2.0 grants copyright and patent rights, not trademark rights. Modified
versions distributed to others must not use the "PDF Blitzkrieg" name as their
own product name. See `TRADEMARK.md`.

## Security and privacy

Please report sensitive issues privately to the maintainer instead of opening a
public issue. Do not include personal data, browsing data or device identifiers
in bug reports, test fixtures or sample PDFs.