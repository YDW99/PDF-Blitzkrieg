#!/usr/bin/env python3
"""Compare GitHub directory-listing metadata against a frozen push manifest.

Input JSON format: {"<repo-relative-path>": {"sha": "<git-blob-sha>", "size": <bytes>}, ...}
Usage: python3 verifier/v4/check_github_readback.py manifest.json listing.json
"""
import json
import sys


def main():
    manifest = json.load(open(sys.argv[1], encoding="utf-8"))
    listing = json.load(open(sys.argv[2], encoding="utf-8"))
    bad = []
    for entry in manifest["privateRepo"]["files"]:
        p = entry["path"]
        item = listing.get(p)
        if not isinstance(item, dict) or item.get("sha") != entry["gitBlob"] or int(item.get("size", -1)) != entry["size"]:
            bad.append({"path": p, "got": item, "want_sha": entry["gitBlob"], "want_size": entry["size"]})
    print(json.dumps({"checked": len(manifest["privateRepo"]["files"]), "mismatches": len(bad), "details": bad[:10]}, ensure_ascii=False))
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
