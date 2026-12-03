"""Audit and refit the open-purpose grouping models from synthetic training features."""
import argparse
import gzip
import hashlib
import json
from pathlib import Path

import numpy as np

from train_dense_review import fit_trees

HERE = Path(__file__).resolve().parent
DATA = HERE / "data/open"
QUANTILES = [1, 3, 5, 8, 11, 15, 19, 25, 32, 40, 48, 55, 62, 70, 78, 85, 90, 94, 97, 99]


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def train(path, name):
    dims, columns, rounds = (47, 29, 70) if name == "pair" else (95, 42, 60)
    trees = fit_trees(path, dims, columns, rounds=rounds, row_limit=36000,
                      regularizer=16, step=.16, leaf_bound=3, gain_floor=.8, logit_bound=20)
    return json.dumps({"trees": trees["trees"], "base": trees["base"]}, separators=(",", ":"))


def pack(source, destination):
    """Convert original float observations to the exact features seen by the tree fitter."""
    index = [json.loads(line) for line in (source / "mixed-index.jsonl").read_text().splitlines()]
    pairs = np.memmap(source / "mixed.bin", mode="r", dtype="<f4").reshape(-1, 50)
    train_windows = [w for w in index if w["src"].startswith("train")]
    selected = np.concatenate([np.arange(w["offset"], w["offset"] + w["count"]) for w in train_windows])
    rng = np.random.default_rng(38871)
    target = pairs[selected, -1]
    probabilities = np.ones(len(selected)) * .2
    probabilities += 1.2 * target + .4 * pairs[selected, 2] + .18 * (pairs[selected, 14] > .5)
    chosen = rng.choice(selected, size=175000, replace=False, p=probabilities/probabilities.sum())
    sample = pairs[chosen]
    x = sample[:, 2:-1]
    y = sample[:, -1]
    weights = np.ones(len(x), np.float32) / (.2 + 1.2*y + .4*x[:,0] + .18*(x[:,12]>.5)).clip(.1,4)
    # IDs refer only to train_windows. Human-readable source keys are used by the audit.
    ends = np.array([w["offset"] + w["count"] for w in train_windows])
    # The full matrix includes development windows between source banks.
    indices = np.searchsorted([w["offset"] for w in train_windows], chosen, side="right") - 1
    if np.any(chosen >= ends[indices]):
        raise ValueError("A development observation entered the training sample")
    pack_one(destination / "pair.npz", x, y, weights, rng, len(selected), indices)

    raw = np.memmap(source / "thread-strong.bin", mode="r", dtype="<f4").reshape(-1, 97)
    pack_one(destination / "availability.npz", raw[:, :-2], raw[:, -2], raw[:, -1],
             np.random.default_rng(38813), len(raw))
    keys = [[w["src"], w["k"]] for w in train_windows]
    (destination / "pair-training-windows.json.gz").write_bytes(
        gzip.compress(json.dumps(keys, separators=(",", ":")).encode(), compresslevel=9, mtime=0))


def pack_one(path, x, y, weights, rng, count, source_ids=None):
    q = np.percentile(x, QUANTILES, axis=0)
    thresholds = [np.unique(column).astype(np.float32) for column in q.T]
    bins = np.asarray([np.searchsorted(t, x[:, i], side="right") for i,t in enumerate(thresholds)], np.uint8)
    initial = float(np.log((weights @ y) / (weights @ (1-y))))
    source = {} if source_ids is None else {"source_window": source_ids.astype("<u2")}
    np.savez_compressed(path, bins=bins, thresholds=np.concatenate(thresholds),
                        lengths=[len(t) for t in thresholds], target=y, weight=weights, initial=initial,
                        raw_count=count, rng=json.dumps(rng.bit_generator.state), **source)


def audit(directory):
    report = json.loads((HERE / "open-purpose-results.json").read_text())
    for name, wanted in report["training_file_sha256"].items():
        if sha(directory / name) != wanted:
            raise ValueError(f"Training artifact mismatch: {name}")
    keys = json.loads(gzip.decompress((directory / "pair-training-windows.json.gz").read_bytes()))
    with np.load(directory / "pair.npz", allow_pickle=False) as data:
        included = [keys[i] for i in np.unique(data["source_window"])]
        if len(included) != len(keys) or any(not k.startswith("train") for k,_ in included):
            raise ValueError("Pair fitting must cover every declared training window")
    docs = [json.loads(line) for line in gzip.decompress(
        (directory / "documents.jsonl.gz").read_bytes()).splitlines()]
    held = {d["topic"] for d in docs if d["split"].startswith("dev")}
    seen = {d["topic"] for d in docs if d["split"].startswith("train")}
    if seen & held:
        raise ValueError("A project appears in both training and development")
    for selected in ["train-authors", "train-tasks", "dev-authors", "dev-tasks"]:
        rows = [json.loads(line) for line in gzip.decompress(
            (directory / (selected + ".jsonl.gz")).read_bytes()).splitlines()]
        cases = {tuple(sorted(w["docs"])) for w in rows}
        if len(cases) != len(rows) or any(docs[i]["split"] != selected for w in rows for i in w["docs"]):
            raise ValueError(f"Duplicate or cross-split window in {selected}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, default=DATA)
    parser.add_argument("--pack", type=Path, help="Optional raw training capture directory")
    parser.add_argument("--audit-only", action="store_true")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if args.pack:
        pack(args.pack, args.data)
    audit(args.data)
    if args.audit_only:
        print("Verified the synthetic split and training observations.")
        return
    if not args.output:
        parser.error("Supply --output for the regenerated module")
    text = (HERE / "open-purpose-runtime.js.in").read_text()
    for token, name in [("__PAIR_MODEL__","pair"), ("__AVAILABILITY_MODEL__","availability")]:
        print("Fitting", name, flush=True)
        text = text.replace(token, train(args.data / (name+".npz"), name))
    args.output.write_text(text)
    print(sha(args.output), args.output)


if __name__ == "__main__":
    main()
