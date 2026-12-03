"""Recreate the E5 model parts and local tokenizer from pinned upstream files."""

import argparse
import hashlib
import json
from pathlib import Path


def verified(data, expected):
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError(
            "Asset differs from the pinned version with SHA-256 " + expected
        )
    return data


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument(
    "--weights", type=Path, required=True, help="Xenova onnx/model_quantized.onnx"
)
parser.add_argument(
    "--tokenizer-data", type=Path, required=True, help="Xenova tokenizer.json"
)
parser.add_argument(
    "--tokenizer-library",
    type=Path,
    required=True,
    help="tokenizers 0.2.0 dist/tokenizers.min.cjs",
)
parser.add_argument("--output", type=Path, required=True, help="New or empty directory")
args = parser.parse_args()
weights = verified(
    args.weights.read_bytes(),
    "f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193",
)
original_data = verified(
    args.tokenizer_data.read_bytes(),
    "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39",
)
library = verified(
    args.tokenizer_library.read_bytes(),
    "823659581561e4845b2f5b08b86d2289614dc2a392be35ae6b49a45e284966a6",
)
vocabulary = json.dumps(
    json.loads(original_data), ensure_ascii=False, separators=(",", ":")
).encode()
script = (
    b"globalThis.HFTokenizer=(()=>{const module={exports:{}};"
    + library
    + b"\nreturn module.exports;})();"
)
chunk = 64 * 1024 * 1024
assets = {
    "model-part1.bin": (
        weights[:chunk],
        "737dbc67ce5d8d10076d4375d5ce46812fbe5a8bbe743e5b44a7d021966aa9e3",
    ),
    "model-part2.bin": (
        weights[chunk:],
        "d45508c56cfc26b39f8adf8b94538525b13c6fffa6162dd5caebf1a9f3bec53c",
    ),
    "tokenizer.js": (
        script,
        "625d00b7830ab0345c076457ea593b80e63babd2aa7a0a7c53637e14af5b9c78",
    ),
    "tokenizer.json": (
        vocabulary,
        "24845927c35eb41a075cf0a3fb8a7a0f81e7a8518c9e01dafdf7c90deac679c3",
    ),
}
args.output.mkdir(exist_ok=True, parents=True)
if any(args.output.iterdir()):
    raise ValueError("Choose a new or empty output directory")
for name, (content, digest) in assets.items():
    (args.output / name).write_bytes(verified(content, digest))
