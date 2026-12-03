"""Build the numeric training observations from the checked-in fictional windows and offline encoders."""

import argparse, gzip, hashlib, json, os, re, shutil, subprocess, sys
from pathlib import Path
import numpy as np
from tokenizers import Tokenizer

p = argparse.ArgumentParser()
p.add_argument("--repository", type=Path, default=Path(__file__).resolve().parents[3])
p.add_argument(
    "--stage",
    type=Path,
    help="Optional frozen E5 stage; defaults to bundled split weights.",
)
p.add_argument("--work", type=Path, required=True)
p.add_argument(
    "--saved-banks",
    type=Path,
    help="Optional directory with bank.bin, strings.json and e5-open-pairs.f32",
)
args = p.parse_args()
root = args.repository.resolve()
here = Path(__file__).resolve().parent
work = args.work.resolve()
stage = args.stage.resolve() if args.stage else root
work.mkdir(parents=True, exist_ok=True)
sys.path.insert(0, str(root / "tools/training"))
from train_graph import inputs, session, normalize, batches, feed
import tempfile

runtime_dir = tempfile.TemporaryDirectory(prefix="comet-e5-training-")
subprocess.run(
    ["node", str(here.parent / "frozen-runtime.cjs"), "3.4.2", runtime_dir.name],
    check=True,
)
env = {**os.environ, "OPEN_WORK": str(work), "OPEN_RUNTIME": runtime_dir.name}


def node(*parts):
    subprocess.run(["node", *parts], cwd=root, env=env, check=True)


def digest(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


def read_rows(name):
    with gzip.open(root / "tools/training/data/open" / (name + ".jsonl.gz"), "rt") as f:
        return [json.loads(line) for line in f]


docs = read_rows("documents")
(work / "documents.json").write_text(json.dumps(docs))
for split in ("train-authors", "train-tasks"):
    with gzip.open(
        root / "tools/training/data/open" / (split + ".jsonl.gz"), "rb"
    ) as f:
        (work / (split + ".jsonl")).write_bytes(f.read())
node(here / "encoding_keys.cjs")
if args.saved_banks:
    cache = args.saved_banks
    assert (work / "strings.json").read_bytes() == (cache / "strings.json").read_bytes()
    shutil.copyfile(cache / "bank.bin", work / "bank.bin")
    if (cache / "e5-open-docs.npy").is_file():
        shutil.copyfile(cache / "e5-open-docs.npy", work / "e5-open-docs.npy")
    sims = np.memmap(
        cache / "e5-open-pairs.f32", "f", "r", shape=(len(docs), len(docs))
    )
else:
    strings = json.loads((work / "strings.json").read_text())
    tokens = inputs(root / "vendor/minilm/vocab.txt", [dict(text=t) for t in strings])
    engine = session(str(root / "vendor/minilm/model_quantized.onnx"), 2)
    dual = np.zeros((len(strings), 2, 384), "f")
    for ids in batches(tokens, range(len(tokens)), 20):
        data = feed(tokens, ids)
        for slot, y in enumerate(engine.run(None, data)):
            dual[ids, slot] = normalize(
                np.sum(y * data["attention_mask"][:, :, None], axis=1)
            )
    dual.tofile(work / "bank.bin")
    e5 = stage / "vendor/e5"
    tokenizer = Tokenizer.from_file(str(e5 / "tokenizer.json"))
    tokenizer.no_padding()
    tokenizer.enable_truncation(max_length=96)
    if (e5 / "model.onnx").exists():
        e5_weights = (e5 / "model.onnx").read_bytes()
    else:
        e5_weights = b"".join(
            (e5 / name).read_bytes() for name in ("model-part1.bin", "model-part2.bin")
        )
    assert (
        hashlib.sha256(e5_weights).hexdigest()
        == "f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193"
    )
    enc = session(e5_weights, 2)
    names = {v.name for v in enc.get_inputs()}
    docvec = np.zeros((len(docs), 384), "f")
    for split in ("train-tasks", "dev-tasks", "train-authors", "dev-authors"):
        group = [d for d in docs if d["split"] == split]
        texts = [
            (
                re.sub(r"\s*[-–—]\s*[^\s@]+@.*$", "", d["title"]).strip()
                + ". "
                + d["body"]
            ).strip()
            for d in group
        ]
        codes = [t.ids for t in tokenizer.encode_batch(["query: " + t for t in texts])]
        for ids in batches(codes, range(len(group)), 12):
            values = feed(codes, ids)
            mask = values["attention_mask"]
            values["input_ids"][mask == 0] = 1
            y = enc.run(None, {k: v for k, v in values.items() if k in names})[0]
            docvec[[group[i]["docId"] for i in ids]] = normalize(
                np.sum(y * mask[:, :, None], axis=1)
            )
    np.save(work / "e5-open-docs.npy", docvec)
    sims = docvec @ docvec.T
node(here / "extract_edges.cjs", "train-authors", "train-tasks")
index = [
    json.loads(line) for line in (work / "open-index.jsonl").read_text().splitlines()
]
edges = np.memmap(work / "open-edges.bin", "f", "r").reshape(-1, 38)
additional = np.zeros((len(edges), 7), "f")
for w in index:
    i = w["offset"]
    j = i + w["count"]
    a, b = edges[i:j, :2].astype(int).T
    sim = sims[np.ix_(w["docs"], w["docs"])].copy()
    np.fill_diagonal(sim, -1000)
    rank = np.sort(sim, axis=1)[:, ::-1]
    raw = sim[a, b]
    cols = [raw]
    for s in (
        rank[:, 0],
        rank[:, min(1, len(sim) - 2)],
        np.median(rank[:, :-1], axis=1),
    ):
        cols.extend(
            [np.minimum(raw - s[a], raw - s[b]), np.maximum(raw - s[a], raw - s[b])]
        )
    additional[i:j] = np.column_stack(cols)
np.save(work / "extra.npy", additional)
subprocess.run(
    [
        sys.executable,
        str(here / "snapshot.py"),
        "--edges",
        str(work / "open-edges.bin"),
        "--scenarios",
        str(work / "open-index.jsonl"),
        "--e5-neighborhood",
        str(work / "extra.npy"),
        "--output",
        str(work / "train-only.npz"),
    ],
    check=True,
)
result = digest(work / "train-only.npz")
print("Training observation digest:", result)
if result != "8c3c0fe8252b40e9001c08a632facff1e6f09c085ae9169017312d0d9b1cfe80":
    raise ValueError(
        "Training observations differ from the recorded release; check dependency versions and CPU provider."
    )
runtime_dir.cleanup()
