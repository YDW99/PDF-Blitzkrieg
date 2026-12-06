#!/usr/bin/env python3
"""Build the OFL-licensed visual-text font with unambiguous CJK cmap entries.

Input: the upstream NotoSansCJK-Regular.ttc (Simplified Chinese face index 2).
The output is a modified, renamed font; it remains under SIL OFL 1.1.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont

# Debian fonts-noto-cjk 1:20220127+repack1-1 and the matching upstream Noto TTC.
EXPECTED_SOURCE_SHA256 = "b76b0433203017ca80401b2ee0dd69350349871c4b19d504c34dbdd80541690a"

RANGES = (
    (0x0020, 0x007E),  # Basic Latin
    (0x00A0, 0x024F),  # Latin supplements and extensions
    (0x0370, 0x03FF),  # Greek
    (0x0400, 0x04FF),  # Cyrillic
    (0x2000, 0x206F),  # General punctuation
    (0x20A0, 0x20CF),  # Currency
    (0x2100, 0x214F),  # Letterlike symbols
    (0x2190, 0x21FF),  # Arrows
    (0x2200, 0x22FF),  # Mathematical operators
    (0x3000, 0x303F),  # CJK punctuation
    (0x3040, 0x30FF),  # Hiragana and Katakana
    (0x3100, 0x312F),  # Bopomofo
    (0x31A0, 0x31BF),  # Bopomofo extended
    (0x31F0, 0x31FF),  # Katakana phonetic extensions
    (0x3400, 0x4DBF),  # CJK Extension A
    (0x4E00, 0x9FFF),  # Unified CJK ideographs
    (0xFF00, 0xFFEF),  # Full-width and half-width forms
)


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--metadata", type=Path)
    parser.add_argument("--font-number", type=int, default=2)
    args = parser.parse_args()

    source_sha256 = sha256(args.input)
    if source_sha256 != EXPECTED_SOURCE_SHA256:
        raise RuntimeError(
            f"Unexpected upstream font SHA-256: {source_sha256}; "
            "use the documented Noto CJK input instead of substituting another font"
        )
    font = TTFont(args.input, fontNumber=args.font_number, recalcTimestamp=False)
    source_family = font["name"].getDebugName(1)
    unicodes = {
        codepoint
        for start, end in RANGES
        for codepoint in range(start, end + 1)
    }
    options = subset.Options()
    options.name_IDs = ["*"]
    options.name_legacy = True
    options.name_languages = ["*"]
    options.recalc_timestamp = False
    subsetter = subset.Subsetter(options=options)
    subsetter.populate(unicodes=unicodes)
    subsetter.subset(font)

    # Avoid upstream primary names in this modified font. Preserve copyright and license names.
    for record in font["name"].names:
        replacement = None
        if record.nameID in (1, 16):
            replacement = "Blitzkrieg Text"
        elif record.nameID == 4:
            replacement = "Blitzkrieg Text Regular"
        elif record.nameID == 6:
            replacement = "BlitzkriegText-Regular"
        if replacement is not None:
            record.string = replacement.encode(record.getEncoding(), errors="strict")

    cmap = font.getBestCmap()
    if cmap.get(0x6587) is None or 0x2F42 in cmap:
        raise RuntimeError("CJK glyph alias removal failed")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    font.save(args.output)
    metadata = {
        "source": str(args.input),
        "sourceSha256": source_sha256,
        "sourceFaceIndex": args.font_number,
        "sourceFamily": source_family,
        "outputFamily": "Blitzkrieg Text",
        "license": "SIL Open Font License 1.1",
        "unicodeRanges": [[start, end] for start, end in RANGES],
        "excludedAliases": "Kangxi radicals and CJK compatibility ideographs are outside the subset",
        "outputBytes": args.output.stat().st_size,
        "outputSha256": sha256(args.output),
    }
    destination = args.metadata or args.output.with_suffix(".json")
    destination.write_text(json.dumps(metadata, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps(metadata, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
