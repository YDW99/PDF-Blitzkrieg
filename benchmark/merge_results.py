#!/usr/bin/env python3
"""Merge per-cell benchmark JSON without inventing missing or failed measurements."""
import csv
import json
import pathlib
import sys

source = pathlib.Path(sys.argv[1])
out = pathlib.Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)
fields = ["timestamp", "device", "androidVersion", "sdk", "pages", "path", "temperature",
          "forcedGc", "durationMs", "rssPeakKb", "success", "status", "transferMs", "sizeBytes", "error"]
rows = []
documents = []
for path in sorted(source.rglob("*.json")):
    data = json.loads(path.read_text())
    meta = data["metadata"]
    record = data["record"]
    row = {key: record.get(key) for key in fields}
    for key in ("device", "androidVersion", "sdk"):
        row[key] = meta.get(key)
    row["timestamp"] = meta.get("timestamp")
    row["sourceFile"] = str(path)
    rows.append(row)
    documents.append(data)

with (out / "results.json").open("w") as handle:
    json.dump({"schemaVersion": 1, "records": documents}, handle, ensure_ascii=False, indent=2)
with (out / "results.csv").open("w", newline="") as handle:
    writer = csv.DictWriter(handle, fieldnames=fields + ["sourceFile"])
    writer.writeheader()
    writer.writerows(rows)
print(json.dumps({"merged": len(rows), "passed": sum(r["status"] == "passed" for r in rows),
                  "failed": sum(r["status"] == "failed" for r in rows),
                  "notRun": sum(r["status"] == "not_run" for r in rows)}, ensure_ascii=False))
