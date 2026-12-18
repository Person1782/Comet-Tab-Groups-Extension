"""Recompute the public observations used to calibrate native and compact tab predictions."""

import argparse
import base64
import csv
import gzip
import hashlib
import importlib
import json
import sys
from collections import defaultdict
from pathlib import Path
from urllib.parse import urlsplit

import activity
import neighborhood
import numpy as np
import train

sys.path.insert(0, str(train.HERE / "native"))
import host


def selected_windows(cache):
    windows = train.clean_windows(train.load(cache))
    selected = []
    for source in ("TabCrew", "Mozilla"):
        for split, limit in (("train", 48), ("val", 20)):
            group = [
                w for w in windows if w[:2] == (source, split) and 2 <= len(w[3]) <= 30
            ]
            group.sort(
                key=lambda w: hashlib.sha256(("review-v1-" + w[2]).encode()).digest()
            )
            selected.extend(group[:limit])
    return selected


def public_urls(cache):
    urls = {}
    for split in ("train", "validation"):
        for line in (cache / (split + ".jsonl")).read_text().splitlines():
            row = json.loads(line)
            urls[row["id"]] = (
                row["locale"],
                {t["title"]: t["url"] for t in row["tabs"]},
            )
    moz = defaultdict(dict)
    with (cache / "mozilla.csv").open() as data:
        for row in csv.DictReader(data):
            moz[row["test_set_id"]][row["title"]] = row["url"]
    urls.update({key: ("en", pages) for key, pages in moz.items()})
    return urls


def compact_model():
    script = (train.ROOT / "vendor/minilm/public-tab-affinity.js").read_text()
    model = json.loads(script.split("globalThis.PublicTabWeights = ")[1].rstrip(";\n"))
    scales = np.asarray(model["axisScales"], dtype="f")

    def matrix(key, width):
        return np.frombuffer(base64.b64decode(model[key]), dtype="i1").reshape(
            -1, width
        )

    arguments = (
        dict(zip(model["terms"], range(len(model["terms"])))),
        np.array(model["idf"], dtype="f"),
        matrix("data", model["dim"]),
    )
    return model, arguments, matrix("projection", len(scales)).astype("f") * scales


def pair_scores(model, features):
    raw = np.full(len(features), model["intercept"])
    for i, values in enumerate(features):
        for tree in model["trees"]:
            node = tree[0]
            while len(node) > 1:
                feature, cutoff, left, right = node
                node = tree[left if values[feature] <= cutoff else right]
            raw[i] += node[0]
    return raw.round(6).tolist()


def main(cache, host_dir, output, proposals=None):
    host.HOME_DIR = host_dir
    windows = selected_windows(cache)
    urls = public_urls(cache)
    titles = [t for w in windows for t, _ in w[3]]
    mini = train.encode_titles(titles, cache)
    e5 = train.encode_e5(titles, cache)
    model, arguments, projection = compact_model()
    paths = train.page_urls(cache)
    topic_path = train.ROOT / "vendor/minilm/topic-affinity.js"
    topics = None
    if topic_path.exists():
        topic_fit = importlib.import_module("train-topics")
        topics = json.loads(
            topic_path.read_text()
            .split("globalThis.PublicTopicWeights = ")[1]
            .rstrip(";\n")
        )
        heads = [
            np.frombuffer(base64.b64decode(data), dtype="i1").reshape(-1, 384)
            for data in topics["heads"]
        ]
        if "activity" in topics:
            predict_activity = activity.predictor(topics["activity"])
    published = {}
    if proposals:
        published = {
            r["id"]: r for r in json.loads(gzip.decompress(proposals.read_bytes()))
        }
    observations = []
    for source, split, key, tabs in windows:
        locale, pages = urls[key]
        task_ids = {}
        reference = [task_ids.setdefault(label, len(task_ids)) for _, label in tabs]
        if proposals:
            row = published[key]
            if (row["source"], row["split"], row["reference"]) != (
                source,
                split,
                reference,
            ):
                raise ValueError(f"Saved proposal does not match window {key}")
            proposal, reverse = row["proposed"], row["reverse"]
        else:
            request = []
            for title, _ in tabs:
                url = urlsplit(pages[title])
                request.append(
                    {
                        "title": title[:280],
                        "url": (url.scheme + "://" + (url.hostname or "") + url.path)[
                            :180
                        ],
                    }
                )
            proposal = host.request({"locale": locale, "tabs": request})["labels"]
            try:
                reverse = host.request({"locale": locale, "tabs": request[::-1]})[
                    "labels"
                ][::-1]
            except (ValueError, KeyError):
                reverse = None
        values, _ = train.features(
            [(source, split, key, tabs)], *arguments, mini, e5, projection, paths
        )
        if topics:
            window = (source, split, key, tabs)
            raw = topic_fit.predict_trees(model, values)
            extra = topic_fit.topic_features(
                window,
                e5 if topics.get("encoder") == "e5" else mini,
                heads,
                topics.get("domains"),
                paths[key],
            )
            if "activity" in topics:
                probs = predict_activity(window, mini, paths[key])
                extra = np.column_stack([extra, activity.features(probs)])
            refined = topic_fit.predict_trees(
                topics, np.column_stack([raw, values, extra])
            )
            if "context" in topics:
                graph = neighborhood.features(refined)
                local = neighborhood.continuity(refined)
                refined = topic_fit.predict_trees(
                    topics["context"], np.column_stack([graph, local])
                )
            odds = (
                ((1 - topics["strength"]) * raw + topics["strength"] * refined)
                .round(6)
                .tolist()
            )
        else:
            odds = pair_scores(model, values)
        observations.append(
            {
                "source": source,
                "split": split,
                "id": key,
                "reference": reference,
                "proposed": proposal,
                "reverse": reverse,
                "logits": odds,
            }
        )
    output.write_bytes(
        gzip.compress(json.dumps(observations, separators=(",", ":")).encode(), mtime=0)
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("cache", type=Path)
    parser.add_argument(
        "--host-dir",
        type=Path,
        default=Path.home()
        / "Library/Application Support/Comet Tab Archive/b13435-q5-1",
    )
    parser.add_argument(
        "--output", type=Path, default=train.HERE / "review-observations.json.gz"
    )
    parser.add_argument(
        "--reuse-proposals",
        type=Path,
        help="Reuse native predictions from a matching observation archive.",
    )
    args = parser.parse_args()
    main(args.cache, args.host_dir, args.output, args.reuse_proposals)
