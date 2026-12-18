"""Export held-out Mozilla windows for the offline browser evaluator."""

import argparse
import csv
import hashlib
import json
from collections import defaultdict
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument("mozilla_csv", type=Path)
parser.add_argument("output", type=Path)
args = parser.parse_args()
windows = defaultdict(list)
with args.mozilla_csv.open() as data:
    for row in csv.DictReader(data):
        key = row["test_set_id"]
        if int(hashlib.sha256(key.encode()).hexdigest()[:8], 16) % 100 >= 90:
            windows[key].append(row)
with args.output.open("w") as out:
    for key, records in windows.items():
        if len(records) < 2:
            continue
        tasks = {}
        tabs, labels = [], {}
        for i, row in enumerate(records, 1):
            tabs.append({"ref": i, "title": row["title"], "url": row["url"]})
            labels[str(i)] = tasks.setdefault(row["task_id"], len(tasks))
        out.write(
            json.dumps(
                {
                    "id": key,
                    "locale": "en",
                    "split": args.output.stem,
                    "tabs": tabs,
                    "tab_count": len(tabs),
                    "reference": {"assignments": labels},
                }
            )
            + "\n"
        )
