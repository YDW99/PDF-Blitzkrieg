#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 YDW99
"""Build the OFL-licensed visual-text font with unambiguous CJK cmap entries.

Input: the upstream NotoSansCJK-Regular.ttc (Simplified Chinese face index 2).
The output is a modified, renamed font; it remains under SIL OFL 1.1.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

import fontTools
from fontTools import subset
from fontTools.ttLib import TTFont

# Debian fonts-noto-cjk 1:20220127+repack1-1 and the matching upstream Noto TTC.
EXPECTED_SOURCE_SHA256 = "b76b0433203017ca80401b2ee0dd69350349871c4b19d504c34dbdd80541690a"
LOCKED_FONT_NUMBER = 2
SOURCE_LOGICAL_NAME = "NotoSansCJK-Regular.ttc"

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
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


# Explicitly preferred canonical code points for upstream shared-glyph groups.
PREFERRED_CODEPOINTS = (0x2022, 0x2013, 0x2026, 0x002D, 0x0020)


def canonical_codepoint_rank(codepoint: int) -> tuple[int, int]:
    if codepoint in PREFERRED_CODEPOINTS:
        priority = 1000 - PREFERRED_CODEPOINTS.index(codepoint)
    elif 0x4E00 <= codepoint <= 0x9FFF:
        priority = 500
    else:
        priority = 0
    return (-priority, codepoint)


def deduplicate_cmap(font: TTFont) -> list[int]:
    """Keep exactly one canonical Unicode code point per glyph in every Unicode cmap."""
    best = font.getBestCmap() or {}
    by_glyph: dict[str, list[int]] = {}
    for codepoint, glyph_name in best.items():
        by_glyph.setdefault(glyph_name, []).append(codepoint)
    keep = {
        sorted(codepoints, key=canonical_codepoint_rank)[0]
        for codepoints in by_glyph.values()
    }
    removed = sorted(set(best) - keep)
    for table in font["cmap"].tables:
        if table.isUnicode():
            table.cmap = {
                codepoint: glyph_name
                for codepoint, glyph_name in table.cmap.items()
                if codepoint in keep
            }
    return removed


# Proportional (Latin-width) forms of the curly quotes. Upstream Noto Sans CJK SC maps
# U+2018..U+201D to full-width 1000-unit glyphs and reaches the proportional forms only
# through GSUB substitutions. Those substituted glyphs have no cmap entry, so Skia's PDF
# Type3 ToUnicode fallback turns them into empty/garbage code points and full-width quotes
# leave visible gaps in Latin text. Map them to the proportional glyphs directly.
PROPORTIONAL_QUOTES = {
    0x2018: "cid63129",
    0x2019: "cid63130",
    0x201C: "cid63132",
    0x201D: "cid63133",
}

# Layout substitutions whose output glyphs have no Unicode cmap entry. Android applies
# them while shaping (ASCII apostrophe -> proportional quote, fi/ff/fl ligatures, digit
# variants under locl), and Skia's PDF Type3 reverse-cmap ToUnicode then emits wrong text
# layer characters (e.g. "Infinite" -> "In\u00b0nite", "MiniMax's" -> "MiniMax:s").
# Disable these substitution features so every drawn glyph is a cmap glyph.
UNSAFE_SUBSTITUTION_FEATURES = ("liga", "clig", "dlig", "calt", "locl")


def apply_proportional_quotes(font: TTFont) -> None:
    order = set(font.getGlyphOrder())
    for glyph_name in PROPORTIONAL_QUOTES.values():
        if glyph_name not in order:
            raise RuntimeError(f"Proportional quote glyph {glyph_name} missing after subsetting")
    for table in font["cmap"].tables:
        if not table.isUnicode():
            continue
        for codepoint, glyph_name in PROPORTIONAL_QUOTES.items():
            table.cmap[codepoint] = glyph_name
    # A proportional glyph must not also serve another code point.
    cmap = font.getBestCmap() or {}
    seen: dict[str, int] = {}
    for codepoint, glyph_name in cmap.items():
        if glyph_name in seen:
            raise RuntimeError(
                f"Proportional quote {glyph_name} shared by U+{seen[glyph_name]:04X} and U+{codepoint:04X}"
            )
        seen[glyph_name] = codepoint


def disable_unsafe_substitutions(font: TTFont) -> list[str]:
    if "GSUB" not in font:
        return []
    disabled: list[str] = []
    for record in font["GSUB"].table.FeatureList.FeatureRecord:
        if record.FeatureTag in UNSAFE_SUBSTITUTION_FEATURES:
            record.Feature.LookupListIndex = []
            disabled.append(record.FeatureTag)
    return sorted(set(disabled))


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--metadata", type=Path)
    parser.add_argument("--font-number", type=int, default=LOCKED_FONT_NUMBER)
    args = parser.parse_args()

    if args.font_number != LOCKED_FONT_NUMBER:
        raise RuntimeError(f"Locked font face index is {LOCKED_FONT_NUMBER}, got {args.font_number}")

    source_sha256 = sha256(args.input)
    if source_sha256 != EXPECTED_SOURCE_SHA256:
        raise RuntimeError(
            f"Unexpected upstream font SHA-256: {source_sha256}; "
            "use the documented Noto CJK input instead of substituting another font"
        )
    font = TTFont(args.input, fontNumber=args.font_number, recalcTimestamp=False)
    source_family = font["name"].getDebugName(1)
    source_ps_name = font["name"].getDebugName(6) or ""
    if source_family != "Noto Sans CJK SC" and "SC" not in source_ps_name:
        raise RuntimeError(f"Expected Simplified Chinese font face, got {source_family!r}")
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

    removed_aliases = deduplicate_cmap(font)
    disabled_features = disable_unsafe_substitutions(font)
    apply_proportional_quotes(font)
    cmap = font.getBestCmap()
    if cmap.get(0x6587) is None or 0x2F42 in cmap:
        raise RuntimeError("CJK glyph alias removal failed")
    # Hard gate: every retained code point must reverse back to itself (no shared glyphs).
    reverse: dict[str, int] = {}
    for codepoint, glyph_name in cmap.items():
        if glyph_name in reverse:
            raise RuntimeError(
                f"Ambiguous cmap glyph {glyph_name}: U+{reverse[glyph_name]:04X} and U+{codepoint:04X}"
            )
        reverse[glyph_name] = codepoint
    for codepoint, glyph_name in cmap.items():
        if reverse[cmap[codepoint]] != codepoint:
            raise RuntimeError(f"Reverse cmap mismatch for U+{codepoint:04X}")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    font.save(args.output)

    reloaded = TTFont(args.output)
    saved_cmap = reloaded.getBestCmap()
    assert saved_cmap == cmap
    for table in reloaded["cmap"].tables:
        if table.isUnicode():
            reverse_table: dict[str, int] = {}
            for codepoint, glyph_name in table.cmap.items():
                if glyph_name in reverse_table:
                    raise RuntimeError(f"Saved Unicode cmap still shares glyphs at U+{codepoint:04X}")
                reverse_table[glyph_name] = codepoint
    metadata = {
        "source": SOURCE_LOGICAL_NAME,
        "sourceSha256": source_sha256,
        "sourceFaceIndex": LOCKED_FONT_NUMBER,
        "sourceFamily": source_family,
        "fontToolsVersion": fontTools.__version__,
        "outputFamily": "Blitzkrieg Text",
        "license": "SIL Open Font License 1.1",
        "unicodeRanges": [[start, end] for start, end in RANGES],
        "excludedAliases": (
            "Kangxi radicals and CJK compatibility ideographs are outside the subset; "
            f"{len(removed_aliases)} non-canonical shared-glyph cmap aliases removed for 1:1 glyph reverse lookup"
        ),
        "disabledGsubFeatures": disabled_features,
        "proportionalQuoteGlyphs": {f"U+{cp:04X}": name for cp, name in PROPORTIONAL_QUOTES.items()},
        "outputBytes": args.output.stat().st_size,
        "outputSha256": sha256(args.output),
    }
    destination = args.metadata or args.output.with_suffix(".json")
    destination.write_text(json.dumps(metadata, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps(metadata, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
