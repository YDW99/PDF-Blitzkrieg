#!/usr/bin/env python3
import csv
import json
import pathlib
import sys

root = pathlib.Path(sys.argv[1])
records = []
for file in sorted(root.glob('device-records/*.json')):
    record = json.loads(file.read_text())
    # PrintManager opens a user-driven system UI; it must never be reported as a completed measurement.
    if record['path'] == 'printmanager' and 'requires the system print UI' in record.get('error', ''):
        record['status'] = 'not_run'
        record['duration_ms'] = 0
        record['output_bytes'] = 0
        record['rss_peak_kb'] = 0
    records.append(record)
keys = ['timestamp', 'run_id', 'path', 'pages', 'temperature', 'repetition', 'device', 'android_release', 'sdk', 'app_version', 'duration_ms', 'rss_peak_kb', 'output_bytes', 'upload_ms', 'status', 'error', 'cold_definition', 'warm_definition', 'rss_definition']
(root / 'results.json').write_text(json.dumps(records, ensure_ascii=False, indent=2) + '\n')
with (root / 'results.csv').open('w', newline='') as stream:
    writer = csv.DictWriter(stream, fieldnames=keys, extrasaction='ignore')
    writer.writeheader()
    writer.writerows(records)
print(json.dumps({'records': len(records), 'passed': sum(r['status'] == 'passed' for r in records), 'failed': sum(r['status'] == 'failed' for r in records), 'not_run': sum(r['status'] == 'not_run' for r in records)}))
