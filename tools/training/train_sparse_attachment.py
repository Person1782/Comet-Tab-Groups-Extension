"""Reproduce the sparse-window singleton fit from the archived train-only observations."""
import argparse
import hashlib
import json
from collections import Counter
from pathlib import Path

import numpy as np

from generate_versions import read

HERE = Path(__file__).resolve().parent
DATA = HERE / 'data/large'
WIDTH = 23


def file_hash(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def fit(data):
    windows = {row['versionId']: row for row in read(data/'windows.jsonl.gz')}
    if len(windows) != 192 or any(row['split'] != 'train' for row in windows.values()):
        raise ValueError('Expected the 192 large training windows.')
    rows, targets, weights = [], [], []
    seen = set()
    for case in read(data/'attachment-observations.jsonl.gz'):
        key = case['versionId']
        if key in seen or key not in windows:
            raise ValueError('A training window was duplicated or is missing its provenance.')
        seen.add(key)
        gold, partition = case['gold'], case['baseline']
        membership = Counter(zip(partition, gold))
        sizes = Counter(partition)
        for single, group, features in case['candidates']:
            if sizes[partition[single]] != 1 or sizes[group] < 2 or len(features) != WIDTH:
                raise ValueError('Invalid singleton, destination or feature width.')
            purity = membership[group, gold[single]] / sizes[group] if gold[single] >= 0 else 0
            rows.append(features)
            targets.append(purity)
            weights.append(sizes[group] ** .65)
    if seen != set(windows):
        raise ValueError('Some source windows were never processed.')
    x = np.asarray(rows, dtype=np.float64)
    y = np.asarray(targets)
    weights = np.asarray(weights)
    mean, scale = x.mean(0), np.maximum(x.std(0), .01)
    mean[0], scale[0] = 0, 1
    normalized = (x - mean) / scale
    # Validation selected a ridge penalty of 40. The model predicts the fraction
    # of a destination group's members sharing the singleton's intended purpose.
    penalty = 40 * np.eye(WIDTH)
    penalty[0, 0] = .01
    coefficients = np.zeros(WIDTH)
    for step in range(30):
        p = 1 / (1 + np.exp(-np.clip(normalized @ coefficients, -25, 25)))
        gradient = normalized.T @ (weights * (y-p)) - penalty @ coefficients
        information = normalized.T @ ((weights*p*(1-p))[:,None] * normalized) + penalty
        change = np.linalg.solve(information, gradient)
        coefficients += change
        if np.linalg.norm(change) < 1e-6:
            break
    coefficients /= scale
    coefficients[0] -= mean @ coefficients
    return {
        'coefficients':coefficients.tolist(), 'cutoff':.5, 'minimum_margin':.3, 'ridge':40,
        'windows':len(seen), 'tab_count_range':[min(len(w['tabs']) for w in windows.values()),
                                               max(len(w['tabs']) for w in windows.values())],
        'unique_documents':len({tab for w in windows.values() for tab in w['tabs']}),
        'observations':len(targets), 'majority_matching_candidates':int(sum(y > .5)),
        'optimizer_iterations':step+1,
        'input_sha256':{file.name:file_hash(file) for file in sorted(data.glob('*.jsonl.gz'))}
    }


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--data', type=Path, default=DATA)
    parser.add_argument('--output', type=Path, default=HERE/'checkpoints'/'sparse-attachment.json')
    args = parser.parse_args()
    result = fit(args.data)
    args.output.parent.mkdir(exist_ok=True, parents=True)
    args.output.write_text(json.dumps(result, indent=2)+'\n')
    print(f"Fit {result['observations']} singleton-to-group alternatives from {result['windows']} training windows.")
