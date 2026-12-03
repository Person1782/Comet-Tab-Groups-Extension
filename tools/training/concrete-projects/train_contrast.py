"""Refit window, boundary and email-reference models from frozen synthetic training features."""
import argparse
import json
from pathlib import Path

import numpy as np
import torch
from torch import nn

HERE = Path(__file__).resolve().parent
BANKS = ("train-web", "train-authors", "train-tasks")


def fit_membership(data):
    # Hold out the final fifth of each window bank before sampling pair features.
    torch.manual_seed(19873)
    rng = np.random.default_rng(1389)
    inputs, targets = [], []
    for bank in BANKS:
        offsets = data[bank + "_offsets"]
        count = offsets[int(0.8 * (len(offsets) - 1))]
        selection = rng.choice(count, 8000, replace=count < 8000)
        inputs.append(data[bank + "_pairs"][selection])
        targets.append(data[bank + "_labels"][selection])

    x = torch.from_numpy(np.vstack(inputs))
    y = torch.tensor(np.concatenate(targets), dtype=torch.float32)
    mean, scale = x.mean(0), x.std(0).clamp(min=0.04)
    x = ((x - mean) / scale).clamp(-5, 5)
    model = nn.Sequential(nn.Linear(x.shape[1], 24), nn.Tanh(), nn.Linear(24, 1))
    optimizer = torch.optim.AdamW(model.parameters(), lr=0.0023, weight_decay=0.025)
    for _ in range(9):
        for batch in torch.randperm(len(x)).split(384):
            augmented = x[batch] + torch.randn_like(x[batch]) * 0.045
            optimizer.zero_grad()
            loss = nn.functional.binary_cross_entropy_with_logits(model(augmented).ravel(), y[batch])
            loss.backward()
            optimizer.step()

    def values(tensor):
        return tensor.detach().numpy().astype(float).round(7).tolist()

    return dict(mean=values(mean), scale=values(scale), w=values(model[0].weight),
                b=values(model[0].bias), v=values(model[2].weight[0]), a=values(model[2].bias[0]))


def fit_scope(data):
    torch.manual_seed(237)
    rng = np.random.default_rng(734)
    inputs, targets = [], []
    for bank in ("train-authors", "train-tasks", "train-web"):
        features = data[bank + "_scope"]
        inputs.extend(features[rng.choice(len(features), 400, replace=True)])
        targets.extend([int(bank != "train-authors")] * 400)
    x = torch.tensor(np.asarray(inputs), dtype=torch.float32)
    y = torch.tensor(targets, dtype=torch.float32)
    mean, scale = x.mean(0), x.std(0).clamp(min=0.03)
    x = (x - mean) / scale
    model = nn.Linear(x.shape[1], 1)
    optimizer = torch.optim.AdamW(model.parameters(), lr=0.03, weight_decay=0.05)
    for _ in range(160):
        optimizer.zero_grad()
        loss = nn.functional.binary_cross_entropy_with_logits(model(x).ravel(), y)
        loss.backward()
        optimizer.step()
    weight = model.weight[0].detach() / scale
    return dict(w=weight.tolist(), b=float(model.bias.detach() - weight @ mean))


def fit_reference(data):
    # Train only on cross-format pairs the concrete-task verifier found difficult.
    # Balancing both labels in each source prevents the far larger broad bank
    # from deciding how to handle unfamiliar specific projects.
    columns = [0, 12, 17, 18, 19, 21, 22, 23]
    inputs, targets = [], []
    for bank in ("train-authors", "train-tasks"):
        x, y = data[bank + "_pairs"], data[bank + "_labels"]
        offsets = data[bank + "_offsets"]
        limit = offsets[int(0.8 * (len(offsets) - 1))]
        eligible = np.flatnonzero((x[:limit, 20] == 1) & (x[:limit, 0] < -2))
        rng = np.random.default_rng(5404)
        for label in (0, 1):
            sample = rng.choice(eligible[y[eligible] == label], 6000, replace=True)
            inputs.append(x[sample][:, columns])
            targets.append(y[sample])

    torch.manual_seed(2512)
    x = torch.tensor(np.vstack(inputs))
    y = torch.tensor(np.concatenate(targets), dtype=torch.float32)
    mean, scale = x.mean(0), x.std(0).clamp(min=0.04)
    x = (x - mean) / scale
    model = nn.Linear(x.shape[1], 1)
    optimizer = torch.optim.AdamW(model.parameters(), lr=0.035, weight_decay=0.06)
    for _ in range(180):
        optimizer.zero_grad()
        loss = nn.functional.binary_cross_entropy_with_logits(model(x).ravel(), y)
        loss.backward()
        optimizer.step()
    weight = model.weight[0].detach() / scale
    return dict(w=weight.tolist(), b=float(model.bias.detach() - weight @ mean))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, default=HERE / "contrast-fitting.npz")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    torch.set_num_threads(1)
    with np.load(args.data, allow_pickle=False) as data:
        weights = dict(scope=fit_scope(data), member=fit_membership(data), reference=fit_reference(data))
    payload = json.dumps(weights, separators=(",", ":"))
    args.out.write_text("globalThis.LocalProjectContrast=" + payload + ";\n")


if __name__ == "__main__":
    main()
