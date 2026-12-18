"""Context for a second classifier trained on out-of-fold pair predictions."""

import numpy as np
from scipy.spatial.distance import squareform
from scipy.special import expit


def features(scores):
    logits = squareform(scores)
    n = len(logits)
    left, right = np.triu_indices(n, 1)
    p = expit(logits)
    np.fill_diagonal(p, 1)
    a, b = p[left], p[right]
    overlap = np.minimum(a, b).sum(1)
    total = np.maximum(a, b).sum(1)
    strength = p.sum(1)
    shared = (a * b).sum(1)
    common = np.minimum(a, b)
    conflict = np.abs(a - b)
    at = np.arange(len(scores))
    for matrix in [common, conflict]:
        matrix[at, left] = 0
        matrix[at, right] = 0
    features = [
        scores,
        np.full(len(scores), n),
        np.full(len(scores), scores.mean()),
        np.full(len(scores), scores.std()),
        shared,
        shared / np.sqrt(strength[left] * strength[right]),
        overlap,
        overlap / total,
        common.max(1),
        conflict.max(1),
        conflict.sum(1),
    ]
    for v in (
        strength,
        (p > 0.8).sum(1),
        (p * (1 - p)).sum(1),
        logits.mean(1),
        logits.max(1),
    ):
        features.extend([np.minimum(v[left], v[right]), np.maximum(v[left], v[right])])
    return np.column_stack(features)


def continuity(scores):
    """Detect a change in subject by comparing local page similarities across a gap."""
    p = squareform(expit(scores))
    n = len(p)
    near = np.diag(p, 1)
    average = expit(scores).mean()
    # For each break in the tab strip, compare up to three pages on each side.
    across = []
    for gap in range(1, n):
        a = slice(max(0, gap - 3), gap)
        b = slice(gap, gap + 3)
        cross = p[a, b]
        within = p[a, a].sum() + p[b, b].sum()
        count = sum(k * (k - 1) for k in cross.shape)
        across.append(
            [
                near[gap - 1],
                cross.mean(),
                cross.max(),
                cross.mean() - within / max(1, count),
                min(cross[-1].mean(), cross[:, 0].mean()),
            ]
        )
    # Only semantic evidence goes into this stage, never task IDs or a tab index.
    across = np.array(across)
    weakest = np.concatenate(
        [np.minimum.accumulate(across[i:], axis=0) for i in range(n - 1)]
    )
    return np.column_stack([np.full(len(scores), near.mean() - average), weakest])
