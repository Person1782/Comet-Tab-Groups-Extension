"""Reconstruct the previous shipped MiniLM exactly for training or comparison."""
import argparse
import os
import tempfile
from pathlib import Path

import numpy as np
import onnx

from train_graph import SCALE, UPSTREAM_SHA256, digest, export, weights


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--upstream', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    if digest(args.upstream) != UPSTREAM_SHA256 or args.upstream.resolve() == args.output.resolve():
        parser.error('Use the pinned upstream encoder and a separate output path.')
    expected = 'b2d3db23f98513642ed91d9a7c5e97707bee8edf33bdaee6e6f130dd23a84361'
    scale = weights(onnx.load(args.upstream))[SCALE]
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=args.output.parent) as temporary:
        restored = Path(temporary) / 'restored.onnx'
        checkpoint = Path(__file__).with_name('checkpoints') / 'minilm-3.3.2.npz'
        with np.load(checkpoint, allow_pickle=False) as patch:
            export(args.upstream, restored, patch['rows'], patch['steps'] * scale, patch['gain'], patch['offset'])
        if digest(restored) != expected:
            raise ValueError('The reconstructed encoder differs from the shipped 3.3.2 model.')
        os.replace(restored, args.output)
    print(expected, args.output)


if __name__ == '__main__':
    main()
