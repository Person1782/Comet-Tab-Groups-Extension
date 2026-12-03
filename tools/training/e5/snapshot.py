import argparse, json
from pathlib import Path
import numpy as np

p = argparse.ArgumentParser()
p.add_argument("--edges", type=Path, required=True)
p.add_argument("--scenarios", type=Path, required=True)
p.add_argument("--e5-neighborhood", type=Path, required=True)
p.add_argument("--output", type=Path, required=True)
args = p.parse_args()
windows = [json.loads(s) for s in args.scenarios.read_text().splitlines() if s]
train = [row for row in windows if row["src"] in ("train-authors", "train-tasks")]
assert [
    (source, sum(w["src"] == source for w in train))
    for source in ("train-authors", "train-tasks")
] == [("train-authors", 2800), ("train-tasks", 1800)]
assert all(
    w["src"] == windows[i]["src"] and w["k"] == windows[i]["k"]
    for i, w in enumerate(train)
)
assert all(
    w["offset"] == (0 if i == 0 else train[i - 1]["offset"] + train[i - 1]["count"])
    for i, w in enumerate(train)
)
counts = np.array([w["count"] for w in train])
sizes = np.array([w["n"] for w in train])
end = counts.sum()
edges = np.memmap(args.edges, dtype="f", mode="r").reshape(-1, 38)[:end]
cols = list(range(14)) + [20, 21] + list(range(22, 35))
x = np.column_stack(
    [edges[:, 2:-1][:, cols], np.load(args.e5_neighborhood, mmap_mode="r")[:end]]
)
np.savez_compressed(
    args.output,
    x=x,
    ij=edges[:, :2].astype("u1"),
    labels=edges[:, -1].astype("u1"),
    sizes=sizes,
    counts=counts,
)
