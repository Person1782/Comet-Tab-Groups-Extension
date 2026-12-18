"""Train topic and intent classifiers and measure their contribution to tab grouping."""

import argparse
import base64
import csv
import hashlib
import importlib
import json
import random
import re
import subprocess
from collections import Counter, defaultdict
from pathlib import Path
from urllib.parse import urlsplit

import numpy as np
import train
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.preprocessing import normalize

review = importlib.import_module("prepare-review")
MTOP = "https://huggingface.co/datasets/mteb/mtop_intent/resolve/9a200bf94b01afa0438a39c54f6a3aceaf78856f/"
NEWS = "https://huggingface.co/datasets/heegyu/news-category-dataset/resolve/304a05a55bc6abc0446d8fae0d0771716b6a271a/data.json"
FILES = {
    "mtop-en.jsonl": (
        MTOP + "en/train.jsonl",
        "1418a58e601d0d0352f7a409242e3b35e9c8c74d94002c36c81379b36d793ca8",
    ),
    "mtop-es.jsonl": (
        MTOP + "es/train.jsonl",
        "b5288b1c700935c36625f4e3550e4780fabca12e94630bf46b6d7a887bc1eebe",
    ),
    "news-category.json": (
        NEWS,
        "2cfc51fa4a82a96ecbe251fa383737aa1dea2e0a517f61dece633fcc25a4a065",
    ),
}


MOZILLA_DATA = "https://raw.githubusercontent.com/mozilla/smart-tab-grouping/"
EXTRA_SESSIONS = {
    "gen_test_set_1__10_4.csv": (
        "900df1a0c131ef612d3cb9cbe174ec9ddc5c4082/data/synthetic_datasets/",
        "e3075760f845b4c70defaca4d232da8272c0e6c6231789a46d4dcc13f02c02ca",
    ),
    "gen_test_set_3_12_9_user_locs.csv": (
        "900df1a0c131ef612d3cb9cbe174ec9ddc5c4082/data/synthetic_datasets/",
        "3892932dc38280e523bf7c33545bc7504050519b38b6a27f1b2b649d44abc572",
    ),
    "augmented_processed.csv": (
        "de912a2f6ff267024133787716fb7fded82e3ec6/data/",
        "60533a7f6aebad1d0fc0c09449634cdf4c6d6766e7540c832be8af97c0be6bc6",
    ),
}


def verified_input(cache, name, url, digest):
    path = cache / name
    if not path.exists():
        subprocess.run(
            ["curl", "-fLsS", "--retry", "3", url, "-o", str(path)], check=True
        )
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError("Invalid input checksum for " + name)
    return path


def additional_sessions(cache, reserved):
    windows, urls, counts = [], {}, {}
    for name, (location, digest) in EXTRA_SESSIONS.items():
        path = verified_input(cache, name, MOZILLA_DATA + location + name, digest)
        groups = defaultdict(list)
        with path.open() as f:
            for row in csv.DictReader(f):
                title = row["title"].strip()
                normalized = tuple(train.tokens(title))
                if not normalized or normalized in reserved:
                    continue
                reserved.add(normalized)
                key = name + "-" + row["test_set_id"]
                groups[key].append((title, row.get("task_id") or row["task"]))
                urls.setdefault(key, {})[title] = row["url"]
        valid = [(key, tabs) for key, tabs in groups.items() if len(tabs) >= 2]
        windows.extend(("Mozilla", "train", key, tabs) for key, tabs in valid)
        counts[name] = sum(len(tabs) for _, tabs in valid)
    return windows, urls, counts


def training_labels(cache, windows):
    seen = {tuple(train.tokens(t)) for w in windows for t, _ in w[3]}
    heads = defaultdict(list)
    sizes = {}
    for name, (url, digest) in FILES.items():
        path = verified_input(cache, name, url, digest)
        with path.open() as stream:
            records = [json.loads(line) for line in stream]
        random.Random(804).shuffle(records)
        counts = Counter()
        for row in records:
            news = name == "news-category.json"
            title, label = (
                (row["headline"], row["category"])
                if news
                else (row["text"], row["label_text"])
            )
            key = tuple(train.tokens(title))
            if not key or key in seen or counts[label] >= (500 if news else 400):
                continue
            seen.add(key)
            counts[label] += 1
            heads["news" if news else "intent"].append((title, label))
        sizes[name] = sum(counts.values())

    # Fit the browser-task head on separate windows from pair-classifier calibration.
    allowed = {
        (w[2], title)
        for w in train.clean_windows(windows)
        if w[:2] == ("Mozilla", "train") and train.bucket("fit-" + w[2]) < 85
        for title, _ in w[3]
    }
    with (cache / "mozilla.csv").open() as stream:
        heads["browser tasks"] = [
            (r["title"], r["task"])
            for r in csv.DictReader(stream)
            if (r["test_set_id"], r["title"]) in allowed
        ]
    # Hosts can indicate a browsing activity even when its title only says "Home".
    # Fit these priors exclusively on the task-head training partition.
    head = heads["browser tasks"]

    def family(task):
        return re.split(r"\b(?:about|for|related to)\b", task, flags=re.IGNORECASE)[
            0
        ].strip()

    heads["activities"] = [(title, family(task)) for title, task in head]
    families = sorted({label for _, label in heads["activities"]})
    counts = defaultdict(lambda: np.zeros(len(families)))
    with (cache / "mozilla.csv").open() as stream:
        for row in csv.DictReader(stream):
            if (row["test_set_id"], row["title"]) in allowed:
                host = (urlsplit(row["url"]).hostname or "").removeprefix("www.")
                counts[host][families.index(family(row["task"]))] += 1
    domains = {
        k: (v / (v.sum() + 2)).round(5).tolist()
        for k, v in counts.items()
        if v.sum() >= 2
    }
    return heads, sizes, domains, seen


def fit_heads(heads, bank):
    fitted = []
    for records in heads.values():
        labels = sorted({label for _, label in records})
        target = {v: i for i, v in enumerate(labels)}
        x = np.array([bank[t] for t, _ in records])
        y = np.array([target[label] for _, label in records])
        # Whiten the class means with a regularized within-corpus covariance.
        means = np.zeros((len(labels), x.shape[1]))
        np.add.at(means, y, x)
        means /= np.bincount(y)[:, None]
        residual = x - means[y]
        cov = residual.T @ residual / len(x)
        directions = normalize(
            np.linalg.solve(cov + np.eye(x.shape[1]) * 0.0025, means.T).T
        )
        fitted.append(np.rint(127 * directions).astype("i1"))
    return fitted


def export_trees(learner):
    trees = []
    for (predictor,) in learner._predictors:
        trees.append(
            [
                [float(n["value"])]
                if n["is_leaf"]
                else [
                    int(n["feature_idx"]),
                    float(n["num_threshold"]),
                    int(n["left"]),
                    int(n["right"]),
                ]
                for n in predictor.nodes
            ]
        )
    return {"intercept": float(learner._baseline_prediction[0, 0]), "trees": trees}


def predict_trees(model, values):
    result = np.full(len(values), model["intercept"])
    for tree in model["trees"]:

        def visit(node, rows, tree=tree):
            if not len(rows):
                return
            if len(node) == 1:
                result[rows] += node[0]
                return
            select = values[rows, node[0]] <= node[1]
            visit(tree[node[2]], rows[select])
            visit(tree[node[3]], rows[~select])

        visit(tree[0], np.arange(len(values)))
    return result


def topic_features(window, mini, heads, domains=None, urls=None):
    x = np.stack([mini[t] for t, _ in window[3]])
    left, right = np.triu_indices(len(x), 1)
    features = []
    for head in heads:
        scores = x @ (head.astype("f").T / 127)
        best = scores.argmax(axis=1)
        prob = np.exp(14 * (scores - scores.max(axis=1, keepdims=True)))
        probs = prob / prob.sum(axis=1, keepdims=True)
        affinity = normalize(probs) @ normalize(probs).T
        agreement = np.minimum(scores[left, best[right]], scores[right, best[left]])
        features.extend([affinity[left, right], agreement, best[left] == best[right]])
    if domains is None:
        return np.stack(features, axis=1)
    activities = np.array(
        [
            domains.get(
                (urlsplit(urls.get(t, "")).hostname or "").removeprefix("www."),
                [0] * len(heads[-1]),
            )
            for t, _ in window[3]
        ]
    )
    for signals in (activities, activities + probs):
        affinity = signals @ signals.T
        features.extend(
            [
                affinity[left, right],
                np.minimum(signals.max(axis=1)[left], signals.max(axis=1)[right]),
            ]
        )
    return np.stack(features, axis=1)


def main(cache, out, encoder, extra_sessions):
    windows = train.load(cache)
    heads, sizes, domains, reserved = training_labels(cache, windows)
    print("New training records", sizes, flush=True)
    encode = train.encode_e5 if encoder == "e5" else train.encode_titles
    bank = encode((t for records in heads.values() for t, _ in records), cache)
    heads = fit_heads(heads, bank)
    del bank
    windows = [
        w
        for w in train.clean_windows(windows)
        if w[0] in ("Mozilla", "TabCrew")
        and (w[1] != "train" or train.bucket("fit-" + w[2]) >= 85)
    ]
    titles = [t for w in windows for t, _ in w[3]]
    mini = train.encode_titles(titles, cache)
    e5 = train.encode_e5(titles, cache)
    base, args, projection = review.compact_model()
    urls = train.page_urls(cache)
    if extra_sessions:
        new, paths, counts = additional_sessions(cache, reserved)
        added_titles = [t for w in new for t, _ in w[3]]
        mini.update(train.encode_titles(added_titles, cache))
        e5.update(train.encode_e5(added_titles, cache))
        urls.update(paths)
        windows.extend(new)
        sizes.update(counts)
        print("Additional labeled tab windows", len(new), counts, flush=True)
    features, truth = [], []
    for w in windows:
        x, y = train.features([w], *args, mini, e5, projection, urls)
        original = predict_trees(base, x)
        features.append(
            np.column_stack(
                [
                    original,
                    x,
                    topic_features(
                        w, e5 if encoder == "e5" else mini, heads, domains, urls[w[2]]
                    ),
                ]
            )
        )
        truth.append(y)

    def subset(source, split):
        idx = [i for i, w in enumerate(windows) if w[:2] == (source, split)]
        return (
            [windows[i] for i in idx],
            np.concatenate([features[i] for i in idx]),
            np.concatenate([truth[i] for i in idx]),
        )

    batches = [subset(s, "train")[1:] for s in ("Mozilla", "TabCrew")]
    x, y = (np.concatenate(v) for v in zip(*batches))
    weights = np.concatenate(
        [np.full(len(labels), len(y) / (2 * len(labels))) for _, labels in batches]
    )
    learner = HistGradientBoostingClassifier(
        max_iter=110, max_leaf_nodes=15, l2_regularization=8, random_state=42
    )
    learner.fit(x, y, sample_weight=weights)

    class Blended:
        def __init__(self, strength):
            self.strength = strength

        def decision_function(self, x):
            return (
                x[:, 0]
                if self.strength == 0
                else (1 - self.strength) * x[:, 0]
                + self.strength * learner.decision_function(x)
            )

    strengths = (0, 0.25, 0.5, 0.75, 1)
    report = {"newTrainingRecords": sizes, "validation": {}, "heldOut": {}}
    for src in ("Mozilla", "TabCrew"):
        w, x, y = subset(src, "val")
        report["validation"][src] = {
            str(v): train.score_partitions(w, x, y, Blended(v), base["partitionPolicy"])
            for v in strengths
        }

    def objective(v):
        return np.mean(
            [report["validation"][src][str(v)]["f1"] for src in ("Mozilla", "TabCrew")]
        )

    strength = max(strengths, key=objective)
    for src in ("Mozilla", "TabCrew"):
        w, x, y = subset(src, "test")
        report["heldOut"][src] = {
            k: train.score_partitions(w, x, y, Blended(v), base["partitionPolicy"])
            for k, v in (("installed", 0), ("candidate", strength))
        }
    report["strength"] = strength
    out.mkdir(exist_ok=True, parents=True)
    (out / "topic-results.json").write_text(json.dumps(report, indent=2) + "\n")
    weights = {
        "encoder": encoder,
        "domains": domains,
        "strength": strength,
        "heads": [base64.b64encode(h.tobytes()).decode() for h in heads],
        **export_trees(learner),
    }
    (out / "topic-weights.json").write_text(
        json.dumps(weights, separators=(",", ":")) + "\n"
    )
    (out / "topic-affinity.js").write_text(
        "// Generated by train-topics.py. See the public training notes.\n"
        + "globalThis.PublicTopicWeights = "
        + json.dumps(weights, separators=(",", ":"))
        + ";\n"
    )
    print(report["heldOut"], flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("cache", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--encoder", choices=["minilm", "e5"], default="minilm")
    parser.add_argument("--extra-sessions", action="store_true")
    args = parser.parse_args()
    main(args.cache, args.output, args.encoder, args.extra_sessions)
