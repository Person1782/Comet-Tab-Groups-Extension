"""Rebuild the frozen browser scorer from the fitted checkpoint plus its training normalization."""

import argparse
import hashlib
import json
from pathlib import Path
import numpy as np

EXPECTED = "2880fcc1ae7b17141f1b0513b2486a2833a9b9f264b966b3afbefeaec732e186"


def restore(checkpoint, template, output):
    with np.load(checkpoint, allow_pickle=False) as data:
        parameters = {
            key: data[key].round(7).tolist()
            for key in data.files
            if key not in ("mu", "sd")
        }
        groups = {
            "cols": list(range(14)) + [20, 21] + list(range(22, 35)),
            "mu": data["mu"].round(7).tolist(),
            "sd": data["sd"].round(7).tolist(),
            "net": parameters,
        }
    source = (
        template.read_text()
        .replace("MODEL", json.dumps(groups, separators=(",", ":")))
        .encode()
    )
    digest = hashlib.sha256(source).hexdigest()
    if digest != EXPECTED:
        raise ValueError("Different frozen model: " + digest)
    output.write_bytes(source)
    print(digest)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--output", required=True, type=Path)
    p.add_argument(
        "--checkpoint",
        type=Path,
        default=Path(__file__).with_name("frozen-weights.npz"),
    )
    args = p.parse_args()
    restore(
        args.checkpoint, Path(__file__).with_name("edge-runtime.js.in"), args.output
    )
