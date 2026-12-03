"""Refit the three dense tab-grouping ensembles from the frozen synthetic train features."""
import argparse
import gzip
import hashlib
import json
from pathlib import Path

import numpy as np


HERE = Path(__file__).resolve().parent
SEED = 283321
# (input feature count, features tried per split, negative inclusion rate)
MODELS = {"group": (45, 30, .28), "thread": (60, 36, 1.), "available": (80, 42, 1.)}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def pack_training_set(raw_path, destination, model):
    """Encode the training split once using the quantiles the trees can actually see."""
    dimensions, _, keep = MODELS[model]
    raw = np.memmap(raw_path, dtype="<f4", mode="r").reshape(-1, dimensions + 2)
    rng = np.random.default_rng(SEED)
    selected = np.flatnonzero((raw[:, -2] > .01) | (rng.random(len(raw)) < keep))
    sample = np.asarray(raw[selected])
    x = sample[:, :dimensions]
    y = sample[:, dimensions]
    weights = np.array(sample[:, dimensions + 1])
    weights[y <= .01] /= keep
    quantiles = np.percentile(x, np.arange(5, 100, 5), axis=0)
    thresholds = [np.unique(q).astype(np.float32) for q in quantiles.T]
    bins = np.array([np.searchsorted(t, x[:, i], side="right")
                     for i, t in enumerate(thresholds)], np.uint8)
    initial = float(np.log((weights @ y) / (weights @ (1 - y))))
    np.savez_compressed(destination, bins=bins, thresholds=np.concatenate(thresholds),
                        lengths=[len(v) for v in thresholds], target=y, weight=weights,
                        initial=initial, raw_count=len(raw), rng=json.dumps(rng.bit_generator.state))


def fit(training_path, model):
    dimensions, per_split, _ = MODELS[model]
    return fit_trees(training_path, dimensions, per_split)


def fit_trees(training_path, dimensions, per_split, *, rounds=65, row_limit=48000,
              regularizer=8, step=.19, leaf_bound=3.5, gain_floor=1., logit_bound=25):
    """Fit deterministic four-level Newton trees on frozen quantile-binned observations."""
    with np.load(training_path, allow_pickle=False) as data:
        target, weights = data["target"], data["weight"]
        bins = data["bins"]
        thresholds = np.split(data["thresholds"], np.cumsum(data["lengths"])[:-1])
        initial = float(data["initial"])
        rng = np.random.default_rng(SEED)
        rng.bit_generator.state = json.loads(str(data["rng"]))
    assert bins.shape == (dimensions, len(target))
    logits = np.full(len(target), initial)
    all_ids = np.arange(len(target))
    trees = []

    for _ in range(rounds):
        probability = 1 / (1 + np.exp(-np.clip(logits, -logit_bound, logit_bound)))
        gradient = weights * (target - probability)
        curvature = weights * probability * (1 - probability)

        def grow(ids, depth):
            g = gradient[ids].sum()
            h = curvature[ids].sum()
            leaf = float(np.clip(g / (h + regularizer), -leaf_bound, leaf_bound) * step)
            if depth == 0 or len(ids) < 55:
                return leaf
            split, best = None, gain_floor
            for f in rng.choice(dimensions, per_split, replace=False):
                count = len(thresholds[f]) + 1
                indices = bins[f, ids]
                left_g = np.bincount(indices, weights=gradient[ids], minlength=count).cumsum()[:-1]
                left_h = np.bincount(indices, weights=curvature[ids], minlength=count).cumsum()[:-1]
                gain = left_g**2 / (left_h + regularizer) + (g-left_g)**2 / (h-left_h+regularizer) - g**2 / (h+regularizer)
                gain[(left_h < 4) | (h-left_h < 4)] = -999
                k = int(gain.argmax())
                if gain[k] > best:
                    best, split = gain[k], (int(f), k)
            if split is None:
                return leaf
            f, k = split
            use_left = bins[f, ids] <= k
            return [f, k, grow(ids[use_left], depth-1), grow(ids[~use_left], depth-1)]

        def update(node, ids):
            if not isinstance(node, list):
                logits[ids] += node
                return node
            f, k, left, right = node
            use_left = bins[f, ids] <= k
            return [f, float(thresholds[f][k]), update(left, ids[use_left]), update(right, ids[~use_left])]

        subsample = rng.choice(len(target), size=min(row_limit, len(target)), replace=False)
        trees.append(update(grow(subsample, 4), all_ids))
    return {"base": initial, "trees": trees}


def assemble(models):
    previous = gzip.decompress((HERE / "checkpoints/decoder-3.4.0.js.gz").read_bytes())
    if digest(previous) != "661f905c43da1215b28b411e967847346bdb0e03e5011d7d5b2089f432f779fb":
        raise ValueError("Previous decoder checkpoint mismatch")
    code = previous.decode().replace("function partition(count, edges) {",
                                    "function partition(count, edges, mail, liveAnchors) {")
    existing = "    const size = new Int32Array(count).fill(1);\n    const labels"
    prefix = """    const applyReview = Array.isArray(mail) && mail.length === count && !mail.every(Boolean);
    const pairScores = applyReview ? edges.map(e=>affinity[e.i*count+e.j]) : null;
"""
    code = code.replace(existing, prefix + existing)
    template = (HERE / "dense-review.js.in").read_text()
    for key, ensemble in models.items():
        template = template.replace("__" + key.upper() + "_MODEL__", json.dumps(ensemble, separators=(",", ":")))
    for key, value in {"GROUP_CUT": "-1.1", "CHOICE_CUT": "-5", "CHOICE_MARGIN": "1",
                       "AVAILABLE_CUT": "[-2,0.5]"}.items():
        template = template.replace("__" + key + "__", value)
    end = "    return labels;\n  }\n\n  return Object.freeze({partition, cutoff, maxDenseTabs});"
    assert code.count(end) == 1
    insertion = "    return applyReview ? reviewDense(labels, edges, pairScores, mail, liveAnchors) : labels;\n  }"
    return code.replace(end, insertion + "\n\n" + template +
                        "\n\n  return Object.freeze({partition, cutoff, maxDenseTabs});").encode()


def verify_training_inputs(directory):
    report = json.loads((HERE / "dense-review-results.json").read_text())
    corpus = report["corpus"]
    source = HERE / "data/transfer/versions.jsonl.gz"
    if digest(source.read_bytes()) != corpus["versions_sha256"]:
        raise ValueError("Source windows changed")
    if digest((source.parent / "documents.jsonl.gz").read_bytes()) != corpus["documents_sha256"]:
        raise ValueError("Source documents changed")
    with gzip.open(source, "rt") as stream:
        train = [w for line in stream if (w := json.loads(line))["split"] == "train"]
    selected = sorted(w["versionId"] for w in train if int(digest(w["versionId"].encode())[:8], 16) % 10)
    if digest(("\n".join(selected) + "\n").encode()) != corpus["fit_window_ids_sha256"]:
        raise ValueError("Dense fit window IDs changed")
    selected_set = set(selected)
    omitted = set(corpus["omitted_purposes"])
    held = [w for w in train if w["versionId"] not in selected_set]
    assert sum(any(g["label"] in omitted for g in w["groups"]) for w in held) == corpus["masked_family_diagnostic"]
    assert sum(w["family"] == "email" for w in train if w["versionId"] in selected_set) == corpus["mail_fit_windows"]
    for name, record in report["models"].items():
        tensor = directory / (name + ".npz")
        if digest(tensor.read_bytes()) != record["training_tensor_sha256"]:
            raise ValueError(f"Training observations changed for {name}")
        with np.load(tensor, allow_pickle=False) as data:
            assert int(data["raw_count"]) == record["declared_rows"]
            assert data["bins"].shape == (record["features"], record["fit_rows"])
            assert np.all(np.isfinite(data["weight"])) and np.all(data["weight"] > 0)
            assert np.all((data["target"] >= 0) & (data["target"] <= 1))
    print("Verified source splits and all three training tensors.", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, default=HERE / "data/dense")
    parser.add_argument("--pack", type=Path, help="Directory with the original fit.bin, mail-fit.bin and extra-fit.bin")
    parser.add_argument("--output", type=Path)
    parser.add_argument("--audit-only", action="store_true", help="Verify synthetic splits and frozen tensor checksums")
    args = parser.parse_args()
    args.data.mkdir(parents=True, exist_ok=True)
    if args.pack:
        for key, raw in zip(MODELS, ("fit.bin", "mail-fit.bin", "extra-fit.bin")):
            pack_training_set(args.pack / raw, args.data / (key + ".npz"), key)
    verify_training_inputs(args.data)
    if args.audit_only:
        return
    if args.output is None:
        parser.error("Supply --output for the rebuilt decoder or choose --audit-only")
    models = {}
    for key in MODELS:
        print("Fitting", key, flush=True)
        models[key] = fit(args.data / (key + ".npz"), key)
    artifact = assemble(models)
    args.output.write_bytes(artifact)
    print(digest(artifact), args.output)


if __name__ == "__main__":
    main()
