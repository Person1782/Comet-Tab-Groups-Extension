from pathlib import Path
import argparse, json
import numpy as np, torch
from torch import nn
from torch.nn import functional as F

torch.set_num_threads(2)
torch.set_num_interop_threads(1)
torch.manual_seed(2341)
rng = np.random.default_rng(911)
parser = argparse.ArgumentParser(
    description="Refit the E5 neighborhood graph on synthetic tab windows"
)
parser.add_argument("--data", type=Path, required=True)
parser.add_argument("--output", type=Path, required=True)
parser.add_argument("--checkpoint", type=Path)
args = parser.parse_args()
records = np.load(args.data)
assert set(records.files) == {"x", "ij", "labels", "sizes", "counts"}
x = records["x"]
ij = records["ij"]
targets = records["labels"]
sizes, counts = records["sizes"], records["counts"]
assert len(sizes) == 4600 and len(x) == sum(counts) == 399389
assert np.array_equal(counts, sizes * (sizes - 1) // 2) and len(ij) == len(
    targets
) == len(x)
mu = x.mean(0, dtype=np.float64)
sd = x.std(0, dtype=np.float64).clip(0.025, None)
x = np.clip((x - mu.astype("f")) / sd.astype("f"), -7, 7)
tri = 6
data = []
dim = x.shape[1]
offset = 0
for n, k in zip(sizes, counts):
    stop = offset + k
    i, j = ij[offset:stop].T
    values = np.zeros((n, n, dim), "f")
    values[i, j] = values[j, i] = x[offset:stop]
    labels = np.zeros((n, n), "f")
    labels[i, j] = labels[j, i] = targets[offset:stop]
    data.append((values, labels))
    offset = stop


def batch(sample):
    n = max(sizes[i] for i in sample)
    B = len(sample)
    X = np.zeros((B, n, n, dim), "f")
    Y = np.zeros((B, n, n), "f")
    M = np.zeros((B, n, n), bool)
    for h, i in enumerate(sample):
        q, y = data[i]
        k = len(y)
        X[h, :k, :k] = q
        Y[h, :k, :k] = y
        M[h, :k, :k] = ~np.eye(k, dtype=bool)
    return map(torch.from_numpy, (X, Y, M))


def lin(a, b):
    return nn.Sequential(nn.Linear(a, b), nn.SiLU(), nn.Dropout(0.08))


class Network(nn.Module):
    def __init__(self):
        super().__init__()
        self.enc = nn.Sequential(lin(dim, 40), lin(40, 24))
        self.factors = nn.Linear(24, tri)
        self.base = nn.Linear(24, 1)
        self.refine = nn.Sequential(lin(24 + tri * 5, 28), nn.Linear(28, 1))

    def forward(self, x, m):
        h = self.enc(x)
        old = self.base(h).squeeze(-1)
        s = self.factors(h).clamp(-8, 8)
        # For every pair of tabs, compare how both endpoints relate to each other available page.
        a = s.unsqueeze(2)
        b = s.unsqueeze(1)
        mask = (m.unsqueeze(2) & m.unsqueeze(1)).unsqueeze(-1)
        common = torch.minimum(a, b)
        top = common.masked_fill(~mask, -10).topk(2, dim=3).values
        shared = torch.sigmoid(common).masked_fill(~mask, 0).sum(3) / mask.sum(
            3
        ).clamp_min(1)
        separate = (
            (torch.sigmoid(torch.maximum(a, b)) - torch.sigmoid(common))
            .masked_fill(~mask, 0)
            .amax(3)
        )
        contrast = (a - b).abs().masked_fill(~mask, 0).amax(3)
        context = torch.cat(
            [h, top[:, :, :, 0], top[:, :, :, 1], shared, separate, contrast], dim=-1
        )
        return old + self.refine(context).squeeze(-1), old


model = Network()
opt = torch.optim.AdamW(model.parameters(), lr=0.002, weight_decay=0.026)


def loss(log, y, m):
    w = (1 + 2.0 * y) * m
    return (
        F.binary_cross_entropy_with_logits(log, y, reduction="none") * w
    ).sum() / w.sum()


for ep in () if args.checkpoint else range(1, 9):
    model.train()
    order = rng.permutation(np.arange(len(sizes)))
    for j in range(0, len(order), 40):
        xx, y, m = batch(order[j : j + 40])
        a, b = model(xx, m)
        L = loss(a, y, m) + 0.3 * loss(b, y, m)
        opt.zero_grad()
        L.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 2)
        opt.step()

    print(f"epoch {ep} / 8", flush=True)
if args.checkpoint:
    model.load_state_dict(
        torch.load(args.checkpoint, weights_only=True, map_location="cpu")
    )


def dump(a):
    return np.asarray(a).round(7).tolist()


cols = list(range(14)) + [20, 21] + list(range(22, 35))
state = {
    "cols": cols,
    "mu": dump(mu),
    "sd": dump(sd),
    "net": {name: dump(value.numpy()) for name, value in model.state_dict().items()},
}
template = Path(__file__).with_name("edge-runtime.js.in").read_text()
args.output.write_text(
    template.replace("MODEL", json.dumps(state, separators=(",", ":")))
)
