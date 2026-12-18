"""Combine Comet evaluation reports, matching each reference window to the previous run."""

import argparse
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
# Preserve profile boundaries as archived groups carry over within a run.
COHORTS = {
    "Multilingual regression": ("TabCrew", ["multi"]),
    "Fresh Mozilla sample": ("Mozilla", ["moz9", "moz1"]),
    "English regression": ("TabCrew", ["english"]),
    "Fresh mixed-language sample": ("TabCrew", ["multi80"]),
    "Additional multilingual windows": ("TabCrew", ["multi140"]),
    "Additional Mozilla windows": ("Mozilla", ["moz6"]),
}


def load(path):
    return json.loads(path.read_text())


def metrics(rows):
    correct = sum(r["correct"] for r in rows)
    wrong = sum(r["wrong"] for r in rows)
    missed = sum(r["missed"] for r in rows)
    pairs = sum(r["tabs"] * (r["tabs"] - 1) // 2 for r in rows)
    return {
        "windows": len(rows),
        "native": sum(r["native"] for r in rows),
        "tabs": sum(r["tabs"] for r in rows),
        "pairs": pairs,
        "exact": sum(r["wrong"] == r["missed"] == 0 for r in rows),
        "correctJoins": correct,
        "wrongJoins": wrong,
        "missedJoins": missed,
        "pairAccuracy": round(1 - (wrong + missed) / pairs, 6),
        "precision": round(correct / max(1, correct + wrong), 6),
        "recall": round(correct / max(1, correct + missed), 6),
        "f1": round(2 * correct / max(1, 2 * correct + wrong + missed), 6),
    }


def reference(rows):
    return [(r["id"], r["tabs"], r["correct"] + r["missed"]) for r in rows]


def read_run(directory, name, shuffled=False):
    prefix = "shuffled-" if shuffled else ""
    data = load(directory / f"{prefix}{name}.json")
    if data["shuffled"] != shuffled or data["mixed"] != (name != "english"):
        raise ValueError(f"Unexpected evaluator settings for {prefix}{name}")
    return data["details"]


def combine(directory):
    report = load(directory / "context-results.json")
    previous = load(HERE / "topic-results.json")["browser"]
    if previous.keys() != COHORTS.keys():
        raise ValueError("Previous benchmark cohorts changed")
    report["browser"] = {}
    for part in ("previous", "original", "shuffled"):
        cohorts = {}
        sources = {"Mozilla": [], "TabCrew": []}
        for name, (source, keys) in COHORTS.items():
            rows = previous[name]["details"]
            if part != "previous":
                current = []
                for key in keys:
                    current.extend(read_run(directory, key, part == "shuffled"))
                if reference(current) != reference(rows):
                    raise ValueError(f"Reference mismatch for {part} {name}")
                rows = current
                cohorts[name] = {**metrics(rows), "details": rows}
            sources[source].extend(rows)
        pooled = sources["Mozilla"] + sources["TabCrew"]
        summary = {
            "pooled": metrics(pooled),
            "bySource": {s: metrics(rows) for s, rows in sources.items()},
        }
        if cohorts:
            summary["cohorts"] = cohorts
        report["browser"][part] = summary
    additional = {
        "Mozilla": read_run(directory, "moz22"),
        "TabCrew": read_run(directory, "multi200"),
    }
    extra = additional["Mozilla"] + additional["TabCrew"]
    if len(extra) != 14 or len({w["id"] for w in extra + pooled}) != 70:
        raise ValueError("Missing or repeated browser sessions")
    original = report["browser"]["original"]["cohorts"]
    original_rows = [row for cohort in original.values() for row in cohort["details"]]
    report["allOriginalWindows"] = metrics(original_rows + extra)
    report["newBrowserSample"] = {
        "pooled": metrics(extra),
        "bySource": {
            s: {**metrics(rows), "details": rows} for s, rows in additional.items()
        },
    }
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("directory", type=Path, help="Compact and browser reports")
    result = combine(parser.parse_args().directory)
    (HERE / "context-results.json").write_text(json.dumps(result, indent=2) + "\n")
    for name, sample in result["browser"].items():
        print(name, sample["pooled"])
    print("additional", result["newBrowserSample"]["pooled"])
