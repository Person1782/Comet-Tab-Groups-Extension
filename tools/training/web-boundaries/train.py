"""Fit the on-device webpage split scorer using fictional source documents and training windows."""

import argparse
from collections import defaultdict
import functools
import gzip
import hashlib
import itertools
import json
import math
from pathlib import Path
import random
import re
import sys

import numpy as np
from tokenizers import Tokenizer

HERE = Path(__file__).resolve().parent
TRAINING = HERE.parent
REPO = TRAINING.parent.parent
sys.path.insert(0, str(TRAINING))
from train_graph import session, feed, batches, normalize


def read_rows(split):
    with gzip.open(
        TRAINING / "data" / "open" / (split + ".jsonl.gz"), "rt", encoding="utf-8"
    ) as file:
        return [json.loads(line) for line in file]


def encode(docs, groups, work):
    # Preserve the original per-split batch ordering of the quantized model.
    e5 = REPO / "vendor" / "e5"
    weights = b"".join(
        (e5 / file).read_bytes() for file in ["model-part1.bin", "model-part2.bin"]
    )
    assert (
        hashlib.sha256(weights).hexdigest()
        == "f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193"
    )
    sess = session(weights, 2)
    tok = Tokenizer.from_file(str(e5 / "tokenizer.json"))
    tok.no_padding()
    tok.enable_truncation(max_length=96)
    names = {i.name for i in sess.get_inputs()}
    E = np.zeros((len(docs), 384), dtype="float32")
    for indices, size in groups:
        texts = [
            re.sub(r"\s*[-–—]\s*[^\s@]+@.*$", "", docs[i]["title"]).strip()
            + ". "
            + docs[i]["body"]
            for i in indices
        ]
        raw = [t.ids for t in tok.encode_batch(["query: " + s for s in texts])]
        for ids in batches(raw, range(len(raw)), size):
            ft = feed(raw, ids)
            ft["input_ids"][ft["attention_mask"] == 0] = 1
            out = sess.run(None, {k: v for k, v in ft.items() if k in names})[0]
            E[np.array(indices)[ids]] = normalize(
                (out * ft["attention_mask"][:, :, None]).sum(1)
            )
    np.save(work / "e5.npy", E)
    return E


def parsed():
    ss = (HERE / "sibling-projects.txt").read_text().splitlines()
    docs = []
    for i in range(0, len(ss), 4):
        for q in ss[i + 1 : i + 4]:
            title, body = q.split("|")
            docs.append(
                dict(
                    topic=ss[i],
                    family=i // 8,
                    split="dev" if (i // 8) % 4 == 2 else "train",
                    title=title,
                    body=body,
                    mail=False,
                )
            )
    return docs


def terms(x):
    s = " ".join(x.lower().split())
    a = set(re.findall(r"[^\W_]{3,}", s, re.UNICODE))
    return a - {
        *"also from with where this that there have does here should these into they them about more helps first through together compare next what which when would another information add then page edit google sheets docs can use using new you how some your the for and".split()
    }


def cosine(a, b):
    return len(a & b) / (max(1, len(a) * len(b)) ** 0.5)


def describe(t):
    return terms(t["title"]), terms(t.get("body", t.get("pageContent", "")))


class Features:
    def __init__(self, d, e):
        self.v = list(map(describe, d))
        self.e = e

    @functools.lru_cache(maxsize=65536)
    def obs(self, i, j):
        v, w = self.v[i], self.v[j]
        s = float(self.e[i] @ self.e[j])
        return (
            s,
            cosine(v[0] | v[1], w[0] | w[1]),
            cosine(v[0], w[0]),
            max(cosine(v[0], w[1]), cosine(w[0], v[1])),
        )

    def pair(self, i, j):
        return self.obs(*sorted((i, j)))

    def prop(self, ids, edges):
        n = len(ids)
        pb = [[-1.0] * n for i in ids]
        for i, j in itertools.combinations(range(n), 2):
            s, l, t, m = self.pair(ids[i], ids[j])
            pb[i][j] = pb[j][i] = (
                s
                + 0.12 * l
                + 0.025 * t
                + 0.03 * m
                + 0.055 * edges.get(tuple(sorted((ids[i], ids[j]))), 0.0)
            )
        gs = [[i] for i in range(n)]
        while len(gs) > 2:

            def affinity(ab):
                a, b = ab
                links = [pb[i][j] for i in a for j in b]
                return 0.66 * sum(links) / len(links) + 0.34 * min(
                    max(pb[i][j] for j in other)
                    for group, other in [(a, b), (b, a)]
                    for i in group
                )

            a, b = max(itertools.combinations(gs, 2), key=affinity)
            gs.remove(a)
            gs.remove(b)
            gs.append(a + b)
        a, b = gs
        ra = [ids[i] for i in a]
        rb = [ids[i] for i in b]
        within = lambda g: list(itertools.combinations(g, 2))
        outer = list(itertools.product(ra, rb))
        X = [math.log(n), min(len(a), len(b)) / n, len(a) > 1 and len(b) > 1]
        for col in range(5):

            def obs(i, j):
                return (
                    edges.get(tuple(sorted((i, j))), 0.0)
                    if col == 4
                    else self.pair(i, j)[col]
                )

            v = sorted(obs(i, j) for i, j in outer)
            inn = [obs(i, j) for i, j in within(ra) + within(rb)]
            med = sum(v) / len(v)
            stat = []
            for g, h in [(ra, rb), (rb, ra)]:
                for i in g:
                    ext = max(obs(i, j) for j in h)
                    own = max((obs(i, j) for j in g if j != i), default=ext)
                    stat.append((ext, own - ext))
            inside = [obs(i, j) for i, j in within(ra)] + [
                obs(i, j) for i, j in within(rb)
            ]
            X.extend(
                [
                    v[0],
                    med,
                    v[-1],
                    min(t[0] for t in stat),
                    max(t[1] for t in stat),
                    sum(t[1] for t in stat) / len(stat),
                    min(t[1] for t in stat),
                    (sum(inside) / len(inside) - med) if inside else 0.0,
                ]
            )
        return ra, rb, X


def sampled(name, d, encoder, seed):
    rng = random.Random(seed)
    windows = read_rows(name)
    uniq = set()
    out = []
    for w in windows:
        a = [i for i in w["docs"] if not d[i]["mail"]]
        by = {}
        for i in a:
            by.setdefault(d[i]["topic"], []).append(i)
        edges = {
            tuple(sorted((a, b))): min(1, (s + 2 * op) / 4)
            for a, b, s, op in w["edges"]
        }
        if not by:
            continue
        for j in range(10):
            gr = list(by.values())
            left = rng.choice(gr)
            if j % 3 and len(gr) > 1:
                right = rng.choice([g for g in gr if g is not left])
                ids = rng.sample(left, rng.randint(1, min(5, len(left)))) + rng.sample(
                    right, rng.randint(1, min(4, len(right)))
                )
            else:
                ids = rng.sample(
                    left, rng.randint(min(2, len(left)), min(8, len(left)))
                )
            if len(ids) < 2:
                continue
            if rng.random() < 0.3:
                edges = {}
            rng.shuffle(ids)
            k = (
                tuple(sorted(ids)),
                tuple(
                    sorted(
                        key
                        for key, v in edges.items()
                        if v and key[0] in ids and key[1] in ids
                    )
                ),
            )
            if k in uniq:
                continue
            uniq.add(k)
            ra, rb, X = encoder.prop(ids, edges)
            true = sum(d[i]["topic"] == d[j]["topic"] for i in ra for j in rb)
            false = len(ra) * len(rb) - true
            out.append((X, true, false))
    return out


def examples(idx, docs, enc, seed, split, ntrial=15000):
    rng = random.Random(seed)
    by = defaultdict(list)
    for i in idx:
        if docs[i]["split"] == split and not docs[i]["mail"]:
            by[docs[i]["topic"]].append(i)
    pairs = {}
    gr = list(by.values())
    out = []
    for j in range(ntrial):
        left = rng.choice(gr)
        rest = [g for g in gr if g is not left]
        if rng.random() < 0.72:
            sib = [g for g in rest if docs[g[0]]["family"] == docs[left[0]]["family"]]
            if sib:
                rest = sib
        right = rng.choice(rest)
        ids = rng.sample(left, rng.randint(1, min(5, len(left))))
        if j % 4 == 0:
            ids = rng.sample(left, rng.randint(2, min(6, len(left))))
        else:
            ids += rng.sample(right, rng.randint(1, min(5, len(right))))
        k = tuple(sorted(ids))
        if k in pairs:
            continue
        pairs[k] = 1
        edges = {}
        if rng.random() < 0.28:
            for a, b in itertools.combinations(ids, 2):
                if (
                    docs[a]["topic"] == docs[b]["topic"]
                    and rng.random() < 0.45
                    or rng.random() < 0.014
                ):
                    edges[tuple(sorted((a, b)))] = rng.uniform(0.25, 1.0)
        ra, rb, X = enc.prop(ids, edges)
        true = sum(docs[i]["topic"] == docs[j]["topic"] for i in ra for j in rb)
        false = len(ra) * len(rb) - true
        out.append((X, true, false))
    return out


def forest(x, t, f):
    rng = np.random.default_rng(1058)
    dims = x.shape[1]
    q = np.percentile(
        x, [2, 4, 6, 9, 13, 18, 25, 33, 43, 53, 65, 75, 84, 90, 95, 98], axis=0
    )
    ts = [np.unique(z).astype("f") for z in q.T]
    bins = np.array(
        [np.searchsorted(s, x[:, j], side="right") for j, s in enumerate(ts)], "B"
    )
    base = float(np.log(f.sum() / t.sum()))
    log = np.full(len(x), base)
    trees = []

    def build(ids, depth):
        gram = G[ids].sum()
        h = H[ids].sum()
        leaf = float(np.clip(gram / (h + 18), -3, 3) * 0.16)
        if depth == 0 or len(ids) < 100:
            return leaf
        best = 3
        split = None
        for j in rng.choice(dims, 24, replace=False):
            b = bins[j, ids]
            cnt = len(ts[j]) + 1
            lg = np.bincount(b, weights=G[ids], minlength=cnt).cumsum()[:-1]
            lh = np.bincount(b, weights=H[ids], minlength=cnt).cumsum()[:-1]
            sc = (
                lg**2 / (lh + 18)
                + (gram - lg) ** 2 / (h - lh + 18)
                - gram**2 / (h + 18)
            )
            sc[(lh < 10) | (h - lh < 10)] = -100
            k = sc.argmax()
            if sc[k] > best:
                best = sc[k]
                split = (j, k)
        if not split:
            return leaf
        j, k = split
        take = bins[j, ids] <= k
        return [int(j), k, build(ids[take], depth - 1), build(ids[~take], depth - 1)]

    def update(node, ids):
        if type(node) != list:
            log[ids] += node
            return node
        j, k, l, r = node
        s = bins[j, ids] <= k
        return [j, float(ts[j][k]), update(l, ids[s]), update(r, ids[~s])]

    ids = np.arange(len(x))
    for it in range(70):
        prob = 1 / (1 + np.exp(-log))
        G = f - (f + t) * prob
        H = (f + t) * prob * (1 - prob)
        trees.append(
            update(
                build(rng.choice(len(x), size=min(25000, len(x)), replace=False), 4),
                ids,
            )
        )
    return [base, trees]


def predict(c, x):
    base, trees = c
    for t in trees:
        while isinstance(t, list):
            j, q, l, r = t
            t = r if x[j] >= q else l
        base += t
    return base


def stack(v):
    x, t, f = zip(*v)
    return np.array(x, float), np.array(t), np.array(f)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--work", type=Path, required=True)
    args = parser.parse_args()
    work = args.work.resolve()
    work.mkdir(parents=True, exist_ok=True)
    did = read_rows("documents")
    index = len(did)
    d = did + parsed()
    groups = [
        ([i for i, doc in enumerate(did) if doc["split"] == split], 12)
        for split in ["train-tasks", "dev-tasks", "train-authors", "dev-authors"]
    ]
    groups.append((list(range(index, len(d))), 8))
    E = encode(d, groups, work)
    enc = Features(d, E)
    a = sampled("train-authors", d, enc, 918)
    b = sampled("train-tasks", d, enc, 441)
    extras = examples(range(index, len(d)), d, enc, 711, "train")
    near = examples(range(index), d, enc, 548, "train-tasks")
    tr = a + b * 3 + extras * 4 + near * 2
    random.Random(2042).shuffle(tr)
    va = {
        "familiar": sampled("dev-authors", d, enc, 71),
        "fine": sampled("dev-tasks", d, enc, 95),
        "new": examples(range(index, len(d)), d, enc, 993, "dev"),
    }
    print(
        "sizes",
        list(map(len, [a, b, extras, near])),
        {k: len(v) for k, v in va.items()},
        flush=True,
    )
    c = forest(*stack(tr))
    levels = {}
    for name, v in va.items():
        x, t, f = stack(v)
        p = np.array([predict(c, row) for row in x])
        print(name)
        for budget in [0.02, 0.05, 0.08]:
            for threshold in sorted(set(p)):
                erase = p > threshold
                if t[erase].sum() / t.sum() <= budget:
                    break
            print(budget, round(threshold, 3), round(f[erase].sum() / f.sum(), 3))
            levels[name + "-" + str(budget)] = threshold
    # Separate operating points for topical groups familiar to the primary model and genuinely new topics.
    # Ordinary groups use the 98% retention budget, unfamiliar groups the stricter of both new-domain 95% budgets.
    out = {
        "forest": c,
        "familiar": levels["familiar-0.02"],
        "unfamiliar": max(levels["fine-0.05"], levels["new-0.05"]),
    }
    (work / "parameters.json").write_text(json.dumps(out))
    print("selected", out["familiar"], out["unfamiliar"], flush=True)
