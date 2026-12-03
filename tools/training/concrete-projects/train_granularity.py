"""Reproduce the five category-confidence coefficients used by Gmail recovery."""
from pathlib import Path

import numpy as np
import torch


def main():
    data = np.load(Path(__file__).with_name('granularity-training.npz'))
    features, target = [], []
    for name in ['train-authors', 'train-tasks', 'train-web']:
        source = data[name]
        rng = np.random.default_rng(901)
        selected = rng.choice(source, 1600, replace=len(source)<1600)
        features.extend(selected)
        target.extend([int(name=='train-authors')]*len(selected))
    torch.set_num_threads(1)
    torch.manual_seed(938)
    x = torch.tensor(np.asarray(features), dtype=torch.float)
    y = torch.tensor(target, dtype=torch.float)
    mean, scale = x.mean(0), x.std(0)
    normalized = (x-mean)/scale
    model = torch.nn.Linear(5,1)
    optimizer = torch.optim.AdamW(model.parameters(),lr=.03,weight_decay=.02)
    for _ in range(120):
        optimizer.zero_grad()
        loss = torch.nn.functional.binary_cross_entropy_with_logits(model(normalized).ravel(),y)
        loss.backward()
        optimizer.step()
    weight = model.weight[0]/scale
    bias = model.bias[0]-(weight*mean).sum()
    print('bias', round(bias.detach().item(),6))
    print('peak, margin, centroid, familiarity, agreement', weight.detach().numpy().round(6).tolist())


if __name__ == '__main__':
    main()
