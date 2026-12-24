#!/usr/bin/env python3
from collections import Counter
import os
from pathlib import Path
import sys

if len(sys.argv) != 3:
    raise SystemExit("usage: compare_trees.py SOURCE TARGET")
roots = {"source": Path(sys.argv[1]), "target": Path(sys.argv[2])}
sets = {}
for name, root in roots.items():
    if not root.is_dir():
        raise SystemExit(f"missing directory: {root}")
    entries = set()
    for directory, dirnames, filenames in os.walk(root, followlinks=False):
        base = Path(directory)
        for entry in dirnames + filenames:
            entries.add((base / entry).relative_to(root).as_posix())
    sets[name] = entries
for name, values in sets.items():
    counts = Counter(value.split("/")[0] for value in values)
    print(f"{name.upper()}_ENTRIES={len(values)}")
    print(f"{name.upper()}_TOP_LEVEL={dict(counts)}")
only_source = sorted(sets["source"] - sets["target"])
only_target = sorted(sets["target"] - sets["source"])
print(f"ONLY_SOURCE={len(only_source)}")
print(f"ONLY_TARGET={len(only_target)}")
print(f"ONLY_TARGET_TOP_LEVEL={dict(Counter(value.split('/')[0] for value in only_target))}")
for label, values in (("ONLY_SOURCE_SAMPLE", only_source[:30]), ("ONLY_TARGET_SAMPLE", only_target[:30])):
    for value in values:
        print(f"{label}: {value}")
sys.exit(1 if only_source or only_target else 0)
