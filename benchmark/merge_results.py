#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 YDW99
"""Merge per-cell benchmark JSON and verify matrix completeness and schema strictly by default."""
import argparse
import csv
import io
import json
import os
import pathlib
import sys
import tempfile

CSV_FIELDS = [
    "timestamp", "device", "androidVersion", "sdk", "pages", "path", "temperature",
    "forcedGc", "durationMs", "rssPeakKb", "success", "status", "transferMs", "sizeBytes", "error",
    "appVersion", "buildFingerprint", "sampleCount", "p50Ms", "p95Ms", "minMs", "maxMs", "sourceFile",
]
VALID_STATUS = {"passed", "failed", "not_run"}


def parse_list(raw, name):
    if raw is None:
        return None
    tokens = [tok for tok in str(raw).replace(",", " ").split() if tok]
    if not tokens:
        raise ValueError(f"{name} must not be empty")
    return tokens


def parse_pages(raw):
    tokens = parse_list(raw, "pages") or []
    pages = []
    for tok in tokens:
        if not tok.isdigit() or int(tok) <= 0:
            raise ValueError(f"Invalid page count {tok!r}: expected positive integers")
        value = int(tok)
        if value not in pages:
            pages.append(value)
    if not pages:
        raise ValueError("pages must contain at least one positive integer")
    return pages


def parse_gc_values(raw):
    tokens = parse_list(raw, "gc") or []
    values = []
    for tok in tokens:
        low = tok.lower()
        if low in ("on", "true"):
            value = True
        elif low in ("off", "false"):
            value = False
        else:
            raise ValueError(f"Invalid gc value {tok!r}; expected off/on")
        if value not in values:
            values.append(value)
    return values


def atomic_write_text(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="") as handle:
            handle.write(text)
        os.replace(tmp_name, path)
    except BaseException:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def atomic_write_json(path, payload):
    atomic_write_text(path, json.dumps(payload, ensure_ascii=False, indent=2) + "\n")


def csv_value(value):
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value)


def looks_like_record(data):
    return (
        isinstance(data, dict)
        and isinstance(data.get("metadata"), dict)
        and isinstance(data.get("record"), dict)
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=pathlib.Path, help="Directory containing per-cell JSON records")
    parser.add_argument("output", type=pathlib.Path, help="Output directory for results.json/results.csv")
    parser.add_argument("--pages", "--expected-pages", dest="pages", default=None,
                        help="Expected positive page sizes (comma or space separated; default: sizes seen)")
    parser.add_argument("--paths", default=None,
                        help="Expected benchmark paths (comma separated; default: paths seen)")
    parser.add_argument("--temperatures", default="cold,warm", help="Expected temperatures (default cold,warm)")
    parser.add_argument("--gc", dest="gcs", default="off,on", help="Expected GC modes (default off,on)")
    parser.add_argument("--allow-incomplete", action="store_true",
                        help="Exploratory mode: tolerate missing/unexpected matrix cells and failed records")
    args = parser.parse_args()

    source = args.source.resolve()
    out = args.output.resolve()
    if not source.is_dir():
        print(f"error: source directory does not exist: {source}", file=sys.stderr)
        return 2

    try:
        temperatures = parse_list(args.temperatures, "temperatures") or []
        for temp in temperatures:
            if temp not in ("cold", "warm"):
                raise ValueError(f"Invalid temperature {temp!r}")
        gcs = parse_gc_values(args.gcs)
        expected_paths_arg = parse_list(args.paths, "paths") if args.paths else None
        expected_pages_arg = parse_pages(args.pages) if args.pages else None
    except ValueError as exc:
        print(f"error: invalid argument: {exc}", file=sys.stderr)
        return 2

    out_results = (out / "results.json").resolve()
    out_csv = (out / "results.csv").resolve()

    entries = []  # (source_path_str, data)
    seen_keys = {}
    hard_errors = []
    ignored_files = []

    for path in sorted(source.rglob("*.json")):
        resolved = path.resolve()
        if resolved in (out_results, out_csv) or path.name.startswith(".") or path.name.endswith(".pdfinspect.json"):
            continue
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
            ignored_files.append((str(path), f"unparseable UTF-8 JSON: {exc}"))
            continue
        if not looks_like_record(data):
            ignored_files.append((str(path), "not a {metadata, record} benchmark record"))
            continue

        meta = data["metadata"]
        record = data["record"]
        label = str(path)
        marker_ok = bool(meta.get("timestamp") or meta.get("appVersion") or meta.get("schemaVersion"))
        pages = record.get("pages")
        pages_ok = isinstance(pages, int) and not isinstance(pages, bool) and pages > 0
        raw_gc = record.get("forcedGc")
        forced_gc = raw_gc.lower() == "on" if isinstance(raw_gc, str) and raw_gc.lower() in ("on", "off") else raw_gc
        path_name = record.get("path")
        temp = record.get("temperature")
        status = record.get("status")
        success = record.get("success")

        if not marker_ok:
            hard_errors.append(f"{label}: missing metadata timestamp/appVersion/schemaVersion marker")
        if not isinstance(path_name, str) or not path_name.strip():
            hard_errors.append(f"{label}: record.path must be a non-empty string")
        if not pages_ok:
            hard_errors.append(f"{label}: record.pages must be a positive integer, got {pages!r}")
        if temp not in ("cold", "warm"):
            hard_errors.append(f"{label}: record.temperature must be cold or warm, got {temp!r}")
        if not isinstance(forced_gc, bool):
            hard_errors.append(f"{label}: record.forcedGc must be boolean")
        if status not in VALID_STATUS:
            hard_errors.append(f"{label}: record.status must be passed/failed/not_run, got {status!r}")
        if not isinstance(success, bool) or success != (status == "passed"):
            hard_errors.append(f"{label}: record.success ({success!r}) inconsistent with status ({status!r})")

        # Attach host PdfInspect sidecar audit when present (<stem>.pdfinspect.json).
        sidecar = path.with_name(path.stem + ".pdfinspect.json")
        if sidecar.is_file():
            try:
                audit = json.loads(sidecar.read_text(encoding="utf-8"))
                if isinstance(audit, dict):
                    record["pdfInspect"] = audit
                    if audit.get("valid") is False or (isinstance(audit.get("pages"), int) and audit.get("pages") != pages):
                        hard_errors.append(f"{label}: pdfInspect audit failed: {audit}")
            except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
                hard_errors.append(f"{sidecar}: invalid pdfInspect sidecar: {exc}")

        if "appVersion" not in record and meta.get("appVersion") is not None:
            record["appVersion"] = meta.get("appVersion")

        entries.append((label, data))
        if isinstance(path_name, str) and pages_ok and temp in ("cold", "warm") and isinstance(forced_gc, bool):
            key = (path_name, pages, temp, forced_gc)
            seen_keys.setdefault(key, []).append(label)

    duplicates = sorted(f"{key}: {len(files)} records ({files})"
                        for key, files in seen_keys.items() if len(files) > 1)

    all_keys = set(seen_keys)
    expected_pages = expected_pages_arg if expected_pages_arg is not None else sorted({k[1] for k in all_keys})
    expected_paths = expected_paths_arg if expected_paths_arg is not None else sorted({k[0] for k in all_keys})
    expected_matrix = {
        (p, pg, t, g) for p in expected_paths for pg in expected_pages
        for t in temperatures for g in gcs
    }
    missing_keys = sorted(expected_matrix - all_keys)
    unexpected_keys = sorted(all_keys - expected_matrix)

    entries.sort(key=lambda item: (
        str(item[1]["record"].get("path")), int(item[1]["record"].get("pages") or 0),
        str(item[1]["record"].get("temperature")), str(item[1]["record"].get("forcedGc")), item[0],
    ))
    documents_sorted = [data for _, data in entries]
    failed_records = sorted(
        (d["record"].get("path"), d["record"].get("pages"), d["record"].get("temperature"), d["record"].get("forcedGc"))
        for d in documents_sorted if d["record"].get("status") == "failed"
    )

    rows = []
    for source_label, data in entries:
        meta = data["metadata"]
        record = data["record"]
        row = {key: record.get(key) for key in CSV_FIELDS}
        for key in ("device", "androidVersion", "sdk"):
            row[key] = meta.get(key, record.get(key))
        row["timestamp"] = meta.get("timestamp", record.get("timestamp"))
        row["appVersion"] = meta.get("appVersion", record.get("appVersion"))
        row["buildFingerprint"] = meta.get("buildFingerprint", record.get("buildFingerprint"))
        if isinstance(record.get("forcedGc"), bool):
            row["forcedGc"] = record["forcedGc"]
        else:
            row["forcedGc"] = str(record.get("forcedGc")).lower() == "on"
        row["sourceFile"] = source_label
        rows.append(row)

    summary = {
        "merged": len(rows),
        "passed": sum(r["status"] == "passed" for r in rows),
        "failed": len(failed_records),
        "notRun": sum(r["status"] == "not_run" for r in rows),
        "expected": len(expected_matrix),
        "missing": len(missing_keys),
        "unexpected": len(unexpected_keys),
        "duplicates": len(duplicates),
        "schemaErrors": len(hard_errors),
        "ignoredFiles": len(ignored_files),
    }
    output_doc = {"schemaVersion": 1, "records": documents_sorted, "summary": summary}
    if hard_errors or missing_keys or unexpected_keys or duplicates or failed_records:
        output_doc["matrixIssues"] = {
            "missing": [list(k) for k in missing_keys],
            "unexpected": [list(k) for k in unexpected_keys],
            "duplicates": duplicates,
            "schemaErrors": hard_errors,
            "failedCells": [list(k) for k in failed_records],
        }

    out.mkdir(parents=True, exist_ok=True)
    atomic_write_json(out / "results.json", output_doc)
    buffer = io.StringIO()
    writer = csv.DictWriter(buffer, fieldnames=CSV_FIELDS, lineterminator="\n")
    writer.writeheader()
    for row in rows:
        writer.writerow({k: csv_value(row.get(k)) for k in CSV_FIELDS})
    atomic_write_text(out / "results.csv", buffer.getvalue())

    print(json.dumps(summary, ensure_ascii=False))
    for path_str, reason in ignored_files:
        print(f"warning: ignored non-record JSON {path_str}: {reason}", file=sys.stderr)
    for err in hard_errors + duplicates:
        print(f"error: {err}", file=sys.stderr)

    strict_failed = bool(hard_errors or duplicates)
    completeness_failed = bool(missing_keys or unexpected_keys or failed_records or not rows)
    if strict_failed or (completeness_failed and not args.allow_incomplete):
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
