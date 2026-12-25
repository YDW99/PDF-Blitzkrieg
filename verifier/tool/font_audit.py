#!/usr/bin/env python3
"""Independent font cmap injectivity and MuPDF/FreeType text-extraction round-trip audit.

Red-light verified on the pre-v0.3.4 OTF: old font had 20 duplicate-glyph mappings and extracted
U+2022 bullet as U+30FB katakana middle dot. This audit requires both injective cmap and exact
round-trip equality in a real MuPDF PDF text object.
"""
from __future__ import annotations

import sys
from pathlib import Path

from fontTools.ttLib import TTFont
import pymupdf


def audit(otf_path: Path) -> dict:
    tt = TTFont(str(otf_path))
    cmap = tt.getBestCmap()
    glyphs = list(cmap.values())
    duplicate_mappings = len(glyphs) - len(set(glyphs))
    sample_cps = [0x4E2D, 0x6587, 0x2013, 0x2022]
    for cp in (0x2012, 0x00B7, 0x2014, 0x00B0):
        if cp in cmap:
            sample_cps.append(cp)
    missing = [f"0x{cp:x}" for cp in sample_cps if cp not in cmap]
    text = "".join(chr(cp) for cp in sample_cps if cp in cmap)

    doc = pymupdf.open()
    try:
        page = doc.new_page(width=500, height=200)
        page.insert_text((30, 80), text, fontname="BlitzText", fontfile=str(otf_path), fontsize=18)
        extracted = page.get_text("text").strip()
    finally:
        doc.close()

    injective_ok = duplicate_mappings == 0
    roundtrip_ok = extracted == text and not missing
    return {
        "ok": injective_ok and roundtrip_ok,
        "cmapCodepoints": len(cmap),
        "duplicateGlyphMappings": duplicate_mappings,
        "injectiveOk": injective_ok,
        "missingSampleCodepoints": missing,
        "expectedCodepoints": [f"0x{ord(c):x}" for c in text],
        "extractedCodepoints": [f"0x{ord(c):x}" for c in extracted],
        "roundtripOk": roundtrip_ok,
        "hasCjkWen": cmap.get(0x6587) is not None,
        "hasKangxiWenAlias": 0x2F42 in cmap,
    }


def main() -> int:
    otf = Path(sys.argv[1]) if len(sys.argv) > 1 else (
        Path(__file__).resolve().parents[2] / "core/src/main/assets/blitzkrieg_text.otf"
    )
    import json
    result = audit(otf)
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result["ok"] and result["hasCjkWen"] else 1


if __name__ == "__main__":
    sys.exit(main())
