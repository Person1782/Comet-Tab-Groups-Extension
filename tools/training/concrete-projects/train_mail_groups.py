"""Fit the group-level Gmail recovery head using only the synthetic training splits."""
from collections import defaultdict
from functools import lru_cache
import argparse
import gzip
import hashlib
import json
from pathlib import Path
import random

import numpy as np
import torch

HERE = Path(__file__).resolve().parent
DATA = HERE.parent / "data" / "open"
VENDOR = HERE.parents[2] / "vendor" / "minilm"


def records(name):
    with gzip.open(DATA / (name + ".jsonl.gz"), "rt") as source:
        return [json.loads(line) for line in source]


class ReferenceFeatures:
    def __init__(self):
        archive = np.load(HERE / "mail-group-vectors.npz", allow_pickle=False)
        doc_hash = hashlib.sha256((DATA / "documents.jsonl.gz").read_bytes()).hexdigest()
        if archive["input_sha256"].item() != doc_hash:
            raise ValueError("The vector bank does not match the original documents")
        self.documents = records("documents")
        self.adapted = archive["adapted_class"]
        self.broad = archive["broad_class"]
        self.category = archive["category"]  # adapted peak, margin, centroid, broad familiarity
        weights = json.loads((VENDOR / "purpose-concrete.js").read_text().split(" = ")[1].strip()[:-1])
        self.views = []
        for name, center in zip(["adapted", "foundation", "e5"], weights["centers"]):
            vectors = archive[name]
            shifted = vectors - np.asarray(center, dtype=np.float32)
            norms = np.maximum(np.linalg.norm(shifted, axis=1, keepdims=True), .001)
            self.views.extend([vectors, shifted / norms])

    @lru_cache(maxsize=200000)
    def pair(self, query, reference):
        values = [view[query] @ view[reference] for view in self.views]
        values.extend([self.broad[query] == self.broad[reference], self.adapted[query] == self.adapted[reference]])
        return np.asarray(values, dtype=np.float32)

    @lru_cache(maxsize=200000)
    def group(self, query, references):
        pairs = np.stack([self.pair(query, ref) for ref in references])
        return np.concatenate([pairs.max(axis=0), pairs.mean(axis=0), np.array([min(len(references),4)/4], dtype=np.float32)])

    def scenarios(self, split):
        rng = random.Random(555)
        features, targets, events = [], [], []
        for window in records(split):
            members = window["docs"]
            assert all(self.documents[i]["split"] == split for i in members)
            groups = defaultdict(list)
            for i in members:
                doc = self.documents[i]
                if not doc["mail"] and doc["topic"] is not None:
                    groups[doc["topic"]].append(i)
            for query in members:
                thread = self.documents[query]
                if not thread["mail"]:
                    continue
                for hide_match in [False, True]:
                    candidates = [(topic, tuple(refs)) for topic, refs in groups.items()
                                  if not (hide_match and topic == thread["topic"])]
                    if not candidates:
                        continue
                    # A real reference group can be incomplete or already contain a stray page.
                    if rng.random() < .35:
                        n = rng.randrange(len(candidates))
                        topic, refs = candidates[n]
                        candidates[n] = (topic, (rng.choice(refs),))
                    if len(candidates) > 1 and rng.random() < .18:
                        a, b = rng.sample(range(len(candidates)), 2)
                        candidates[a] = (candidates[a][0], candidates[a][1] + (rng.choice(candidates[b][1]),))
                    values = [self.group(query, refs) for _, refs in candidates]
                    event = []
                    for n, ((topic, _), group) in enumerate(zip(candidates, values)):
                        rivals = [v for j, v in enumerate(values) if j != n]
                        closest = np.max(rivals, axis=0) if rivals else group
                        peak, margin, centroid, familiarity = self.category[query]
                        features.append(np.concatenate([group, group[:16]-closest[:16],
                            [np.log2(len(candidates)), familiarity, peak, margin, centroid]]))
                        targets.append(int(thread["topic"] is not None and thread["topic"] == topic))
                        event.append(len(targets)-1)
                    events.append(event)
        return np.asarray(features, dtype=np.float32), np.asarray(targets, dtype=np.float32), events


def fit(source):
    torch.set_num_threads(2)
    torch.manual_seed(3420)
    partitions = [source.scenarios(name) for name in ["train-tasks", "train-authors"]]
    x = torch.from_numpy(np.vstack([r[0] for r in partitions]))
    y = torch.from_numpy(np.concatenate([r[1] for r in partitions]))
    mean, scale = x.mean(0), x.std(0).clamp(min=.05)
    x = ((x-mean)/scale).clamp(-6,6)
    model = torch.nn.Sequential(torch.nn.Linear(x.shape[1],32), torch.nn.Tanh(), torch.nn.Linear(32,1))
    optimizer = torch.optim.AdamW(model.parameters(), lr=.003, weight_decay=.005)
    for _ in range(10):
        for ix in torch.randperm(len(x)).split(512):
            optimizer.zero_grad()
            loss = torch.nn.functional.binary_cross_entropy_with_logits(model(x[ix]).ravel(), y[ix])
            loss.backward()
            optimizer.step()
    return model, mean, scale, len(x)


def measure(source, model, mean, scale, split):
    data, target, events = source.scenarios(split)
    normalized = ((torch.from_numpy(data)-mean)/scale).clamp(-6,6)
    with torch.no_grad():
        logits = model(normalized).ravel().numpy()
    output = []
    for cutoff in range(6):
        correct = wrong = missed = 0
        for event in events:
            scores = logits[event]
            best = int(np.argmax(scores))
            accepted = scores[best] > cutoff and (len(scores)==1 or scores[best]-np.partition(scores,-2)[-2]>.8)
            matched = accepted and target[event[best]]
            correct += int(matched)
            wrong += int(accepted and not matched)
            missed += int(bool(target[event].any()) and not matched)
        output.append(dict(cutoff=cutoff, correct=correct, wrong=wrong, missed=missed,
            precision=correct/max(1,correct+wrong), recall=correct/max(1,correct+missed)))
    return output


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="Destination for the browser's group-level head")
    parser.add_argument("--validation", type=Path, help="Optional development-split calibration report")
    args = parser.parse_args()
    source = ReferenceFeatures()
    model, mean, scale, count = fit(source)
    def packed(tensor):
        return tensor.detach().numpy().astype(float).round(7).tolist()
    head = dict(mean=packed(mean),scale=packed(scale),w=packed(model[0].weight),b=packed(model[0].bias),
                v=packed(model[2].weight[0]),a=packed(model[2].bias[0]))
    args.output.write_text("globalThis.LocalMailGroupWeights = "+json.dumps(head,separators=(",",":"))+";\n")
    if args.validation:
        report = {s:measure(source,model,mean,scale,s) for s in ["dev-authors","dev-tasks"]}
        args.validation.write_text(json.dumps({"training_candidates":count, "development":report},indent=2)+"\n")


if __name__ == "__main__":
    main()
