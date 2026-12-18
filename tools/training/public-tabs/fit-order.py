"""Fit a conditional second grouping pass on public train and validation windows."""

import gzip
import itertools
import json
from collections import defaultdict
from pathlib import Path

import numpy as np
from scipy.cluster.hierarchy import fcluster, linkage
from scipy.special import expit

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
sources = ("Mozilla", "TabCrew")
COMPACT_CUTOFFS = (-0.8, 0, 0.25, 0.5)


def join_counts(scores, cutoff, left, right, truth):
    peak = scores.max()
    tree = linkage(np.maximum(0, peak - scores), method="average")
    groups = fcluster(tree, peak - cutoff, criterion="distance")
    same = groups[left] == groups[right]
    return np.array(
        [(same & truth).sum(), (same & ~truth).sum(), (~same & truth).sum()]
    )


def metrics(counts):
    joined, wrong, missed = counts
    return np.array(
        [
            joined / max(1, joined + wrong),
            joined / max(1, joined + missed),
            2 * joined / max(1, 2 * joined + wrong + missed),
        ]
    )


def fit_continuity(validation, selected, baseline):
    # A run of related pages may already have clear boundaries. Only replace
    # the vote when this improves validation without costing precision or recall.
    candidates = []
    for gap, cutoff in itertools.product((0.2, 0.25, 0.3, 0.35, 0.4), COMPACT_CUTOFFS):
        totals = np.zeros((len(sources), 3), dtype=int)
        used = 0
        for source, strength, compact, combined in validation:
            if strength > gap:
                totals[source] += compact[cutoff]
                used += 1
            else:
                totals[source] += combined[selected]
        scores = np.stack([metrics(row) for row in totals])
        if (scores[:, :2] >= baseline[:, :2]).all() and scores[:, 2].mean() > baseline[
            :, 2
        ].mean():
            candidates.append((scores[:, 2].mean(), gap, cutoff, used, scores))
    if not candidates:
        return None
    _, gap, cutoff, used, scores = max(candidates, key=lambda v: (v[0], v[1]))
    return {
        "weights": {"gap": gap, "cutoff": cutoff},
        "validationWindowsUsingCompact": used,
        "validation": {
            src: dict(zip(("precision", "recall", "f1"), values.round(4).tolist()))
            for src, values in zip(sources, scores)
        },
    }


def fit():
    results_path = HERE / "review-results.json"
    results = json.loads(results_path.read_text())
    weights = {name: results[name] for name in ("vote", "cutoff")}
    rows = json.loads(
        gzip.decompress((HERE / "review-observations.json.gz").read_bytes())
    )
    actions = list(
        itertools.product(
            (0, 0.05, 0.12, 0.22, 0.35),
            (1.5, 2.5, 4, 6),
            (0.25, 0.5, 0.75),
            (-1.25, -0.5, 0.25),
        )
    )
    totals = defaultdict(lambda: np.zeros((len(actions) + 1, 3), dtype=int))
    attempted = np.zeros(len(actions), dtype=int)
    validation = []
    for row in rows:
        labels = np.asarray(row["proposed"])
        reference = np.asarray(row["reference"])
        left, right = np.triu_indices(len(labels), 1)
        truth = reference[left] == reference[right]
        same = labels[left] == labels[right]
        first = np.where(same, 1.0, -1.0)
        odds = np.asarray(row["logits"])
        disagreement = (same != (odds >= 0)).mean()
        baseline = join_counts(
            odds + weights["vote"] * first, weights["cutoff"], left, right, truth
        )
        counts = np.zeros((len(actions) + 1, 3), dtype=int)
        counts[-1] += baseline
        reverse = row["reverse"]
        if reverse is not None:
            reverse = np.asarray(reverse)
            second = np.where(reverse[left] == reverse[right], 1.0, -1.0)
        partitions = {}
        for index, (gate, vote, fraction, cutoff) in enumerate(actions):
            if disagreement < gate:
                counts[index] += baseline
                continue
            attempted[index] += 1
            if reverse is None:
                counts[index] += baseline
                continue
            key = vote, fraction, cutoff
            if key not in partitions:
                score = odds + vote * ((1 - fraction) * first + fraction * second)
                partitions[key] = join_counts(score, cutoff, left, right, truth)
            counts[index] += partitions[key]
        totals[row["split"], row["source"]] += counts
        if row["split"] == "val":
            p = expit(odds)
            strength = p[right == left + 1].mean() - p.mean()
            compact = {
                cutoff: join_counts(odds, cutoff, left, right, truth)
                for cutoff in COMPACT_CUTOFFS
            }
            validation.append((sources.index(row["source"]), strength, compact, counts))

    def scores(split, action):
        return np.stack([metrics(totals[split, src][action]) for src in sources])

    shortlist = []
    for gate in sorted({a[0] for a in actions}):
        eligible = [i for i, a in enumerate(actions) if a[0] == gate]
        shortlist.extend(
            sorted(
                eligible, key=lambda i: scores("train", i)[:, 2].mean(), reverse=True
            )[:12]
        )
    baseline = scores("val", -1)
    candidates = [
        i for i in shortlist if (scores("val", i)[:, :2] >= baseline[:, :2]).all()
    ]
    selected = -1
    if candidates:
        selected = max(
            candidates, key=lambda i: (scores("val", i)[:, 2].mean(), -attempted[i])
        )
        if scores("val", selected)[:, 2].mean() > baseline[:, 2].mean():
            weights["order"] = dict(
                zip(("conflict", "vote", "fraction", "cutoff"), actions[selected])
            )
        else:
            selected = -1
    results["orderReview"] = {
        "weights": weights.get("order"),
        "attemptedWindows": 0 if selected < 0 else int(attempted[selected]),
        "validation": {
            src: dict(zip(("precision", "recall", "f1"), values.round(4).tolist()))
            for src, values in zip(sources, scores("val", selected))
        },
    }
    continuity = fit_continuity(validation, selected, scores("val", selected))
    results["continuity"] = continuity
    if continuity:
        weights["continuity"] = continuity["weights"]
    results_path.write_text(json.dumps(results, indent=2) + "\n")
    (ROOT / "vendor/minilm/window-review.js").write_text(
        "// Generated by the public tab review fitters.\n"
        + "globalThis.WindowReviewWeights = "
        + json.dumps(weights)
        + ";\n"
    )


if __name__ == "__main__":
    fit()
