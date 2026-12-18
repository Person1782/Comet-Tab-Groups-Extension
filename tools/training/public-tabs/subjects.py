"""Load disjoint auxiliary training examples from pinned public sources."""

import csv
import gzip
import json
import random
import re
from collections import Counter, defaultdict

import train
from pyarrow import parquet


def examples(path):
    name = path.name
    if name.endswith(".txt"):
        source, subject = path.stem.split("-", 1)
        for title in path.read_text().splitlines():
            yield source, title, subject, 450
    elif name == "hints.csv":
        with path.open() as stream:
            for row in csv.DictReader(stream):
                for title in row["input_titles"].splitlines():
                    yield "Mozilla topics", title, row["assigned_topic"], 200
    elif name == "support.csv":
        with path.open() as stream:
            for row in csv.DictReader(stream):
                title = re.sub(r"\{\{.*?\}\}", "", row["instruction"])
                yield "Bitext", title, row["intent"], 300
    elif name == "20ng.jsonl":
        with path.open() as stream:
            for row in map(json.loads, stream):
                text = " ".join(row["text"].split()[:22])
                yield "20 Newsgroups", text, row["label_text"], 300
    elif name.endswith(".parquet"):
        columns = ["label", "title"] if name == "db.parquet" else None
        for batch in parquet.ParquetFile(path).iter_batches(columns=columns):
            for row in batch.to_pylist():
                if name == "db.parquet":
                    yield "DBpedia", row["title"], row["label"], 600
                elif name == "ag.parquet":
                    title = row["text"].split(" (")[0]
                    yield "AG News", " ".join(title.split()[:15]), row["label"], 2500
                elif name == "snips.parquet":
                    yield "SNIPS", row["text"], row["category"], 700
    else:
        with gzip.open(path, "rt") as stream:
            for row in map(json.loads, stream):
                if name.startswith("massive-"):
                    yield "MASSIVE", row["text"], row["label_text"], 100
                elif name == "arxiv.gz":
                    yield "arXiv", row["title"], row["categories"].split()[0], 90
                else:
                    source = {"bio.gz": "bioRxiv", "med.gz": "medRxiv"}[name]
                    yield source, row["title"], row["category"], 150


def load_subjects(cache, reserved, verified_input):
    inputs = json.loads((train.HERE / "subject-inputs.json").read_text())
    heads = defaultdict(list)
    for name, (url, digest) in inputs.items():
        path = verified_input(cache, name, url, digest)
        records = list(examples(path))
        random.Random(905).shuffle(records)
        counts = Counter()
        for source, title, label, limit in records:
            if counts[label] >= limit or label in (None, "", "-1"):
                continue
            title = " ".join(title.split())
            key = tuple(train.tokens(title))
            if not key or key in reserved:
                continue
            reserved.add(key)
            counts[label] += 1
            heads[source].append((title, str(label)))
    return heads
