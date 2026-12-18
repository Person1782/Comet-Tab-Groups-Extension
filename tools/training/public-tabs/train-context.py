"""Train the local subject, activity and window classifiers on public data."""

import argparse
import base64
import importlib
import json
from pathlib import Path

import activity
import neighborhood
import numpy as np
import subjects
import train
from scipy.spatial.distance import squareform
from sklearn.ensemble import HistGradientBoostingClassifier
from threadpoolctl import threadpool_limits

topics = importlib.import_module("train-topics")
FOLDS = 4


def fold(key):
    return train.bucket("fold-" + key) % FOLDS


def load(cache):
    original = train.load(cache)
    labels, _, _, reserved = topics.training_labels(cache, original)
    extra, paths, _ = topics.additional_sessions(cache, reserved)
    new = subjects.load_subjects(cache, reserved, topics.verified_input)
    sizes = {name: len(examples) for name, examples in new.items()}
    print("Additional records", sizes, flush=True)
    heads = []
    for group in (new, labels):
        bank = train.encode_titles(
            (t for examples in group.values() for t, _ in examples), cache
        )
        # The new activity classifier replaces both older Mozilla heads.
        external = {
            k: v for k, v in group.items() if k not in ("browser tasks", "activities")
        }
        heads.extend(topics.fit_heads(external, bank))
        del bank
    clean = train.clean_windows(original)
    calibration = [
        w
        for w in clean
        if w[0] in ("Mozilla", "TabCrew")
        and (w[1] != "train" or train.bucket("fit-" + w[2]) >= 85)
    ]
    remaining = [
        w
        for w in clean
        if w[:2] == ("Mozilla", "train") and train.bucket("fit-" + w[2]) < 85
    ]
    urls = train.page_urls(cache)
    urls.update(paths)
    mini, e5 = {}, {}
    for batch in (calibration, extra, remaining):
        titles = [t for w in batch for t, _ in w[3]]
        mini.update(train.encode_titles(titles, cache))
        e5.update(train.encode_e5(titles, cache))
    return calibration + extra + remaining, urls, mini, e5, heads, sizes


def pair_features(cache, windows, urls, mini, e5, heads):
    base, args, projection = topics.review.compact_model()
    records = activity.labels(cache, windows)
    predictors = []
    for index in range(FOLDS + 1):
        model = activity.fit([r for r in records if fold(r[0]) != index], mini)
        predictors.append(activity.predictor(model))
    values, truth = [], []
    for w in windows:
        x, y = train.features([w], *args, mini, e5, projection, urls)
        predict = predictors[fold(w[2])] if w[1] == "train" else predictors[-1]
        probs = predict(w, mini, urls[w[2]])
        extra = topics.topic_features(w, mini, heads)
        values.append(np.column_stack([x, extra, activity.features(probs)]).astype("f"))
        truth.append(y)
    raw = topics.predict_trees(base, np.vstack(values))
    starts = np.cumsum(list(map(len, values)))[:-1]
    inputs = [
        np.column_stack([r, x]).astype("f")
        for r, x in zip(np.split(raw, starts), values)
    ]
    return inputs, truth, model, base["partitionPolicy"]


def fit_pairs(windows, values, truth):
    # A window's own labels cannot supply its first-stage scores to the second stage.
    splits = [fold(w[2]) if w[1] == "train" else FOLDS for w in windows]
    scores = [None] * len(windows)
    for index in range(FOLDS + 1):
        fit = [i for i, k in enumerate(splits) if k != index and k != FOLDS]
        held = [i for i, k in enumerate(splits) if k == index]
        weights = np.concatenate(
            [
                np.full(len(truth[i]), 0.6 if ".csv-" in windows[i][2] else 1.0)
                for i in fit
            ]
        )
        model = HistGradientBoostingClassifier(
            max_iter=145,
            max_leaf_nodes=18,
            l2_regularization=8,
            random_state=42,
            early_stopping=False,
        )
        model.fit(
            np.vstack([values[i] for i in fit]),
            np.concatenate([truth[i] for i in fit]),
            sample_weight=weights,
        )
        results = model.decision_function(np.vstack([values[i] for i in held]))
        starts = np.cumsum([len(values[i]) for i in held])[:-1]
        for i, part in zip(held, np.split(results, starts)):
            scores[i] = part
    return model, scores


def layout(w, scores, grouped=False):
    """Only the training augmentation can construct a layout from labels."""
    rng = np.random.default_rng(train.bucket("layout-" + w[2]))
    n = len(w[3])
    order = rng.permutation(n)
    if grouped:
        assert w[1] == "train"
        labels = [g for _, g in w[3]]
        tasks = list(dict.fromkeys(labels))
        rng.shuffle(tasks)
        order = sorted(order, key=lambda i: tasks.index(labels[i]))
    pair_ids = squareform(np.arange(len(scores)))[np.ix_(order, order)][
        np.triu_indices(n, 1)
    ]
    # Map back to the same pair IDs, so metrics use identical reference pairs.
    return neighborhood.continuity(scores[pair_ids])[np.argsort(pair_ids)]


def fit_context(windows, scores, truth):
    values, labels = [], []
    for w, s, y in zip(windows, scores, truth):
        if w[1] != "train":
            continue
        graph = neighborhood.features(s)
        original = neighborhood.continuity(s)
        # Mozilla supplies contiguous tasks and TabCrew interleaves them. Give
        # both sources both layouts so a source cannot stand in for continuity.
        variants = (
            (original, layout(w, s))
            if w[0] == "Mozilla"
            else (layout(w, s, grouped=True), original)
        )
        for variant in variants:
            values.append(np.column_stack([graph, variant]))
            labels.append(y)
    model = HistGradientBoostingClassifier(
        max_iter=190,
        max_leaf_nodes=20,
        l2_regularization=8,
        random_state=42,
        early_stopping=False,
    )
    return model.fit(np.vstack(values), np.concatenate(labels))


def evaluate(windows, scores, truth, model, policy):
    report = {}
    for split in ("val", "test"):
        report[split] = {}
        for source in ("Mozilla", "TabCrew"):
            indices = [i for i, w in enumerate(windows) if w[:2] == (source, split)]
            subset = [windows[i] for i in indices]
            y = np.concatenate([truth[i] for i in indices])
            result = {}
            for kind in ("original", "shuffled"):
                values = []
                for i in indices:
                    s = scores[i]
                    local = (
                        neighborhood.continuity(s)
                        if kind == "original"
                        else layout(windows[i], s)
                    )
                    values.append(np.column_stack([neighborhood.features(s), local]))
                result[kind] = train.score_partitions(
                    subset, np.vstack(values), y, model, policy
                )
            report[split][source] = result
            print(split, source, result, flush=True)
    return report


def main(cache, out):
    windows, urls, mini, e5, heads, sizes = load(cache)
    values, truth, activity_model, policy = pair_features(
        cache, windows, urls, mini, e5, heads
    )
    pair_model, scores = fit_pairs(windows, values, truth)
    model = fit_context(windows, scores, truth)
    weights = {
        "encoder": "minilm",
        "strength": 1,
        "heads": [base64.b64encode(h.tobytes()).decode() for h in heads],
        "activity": activity_model,
        **topics.export_trees(pair_model),
        "context": topics.export_trees(model),
    }
    report = {
        "additionalExamples": sizes,
        "trainingWindows": sum(w[1] == "train" for w in windows),
        "compact": evaluate(windows, scores, truth, model, policy),
    }
    out.mkdir(parents=True, exist_ok=True)
    (out / "context-results.json").write_text(json.dumps(report, indent=2) + "\n")
    (out / "topic-affinity.js").write_text(
        "// Generated by train-context.py. See the public training notes.\n"
        + "globalThis.PublicTopicWeights = "
        + json.dumps(weights, separators=(",", ":"))
        + ";\n"
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("cache", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    with threadpool_limits(3):
        main(args.cache, args.output)
