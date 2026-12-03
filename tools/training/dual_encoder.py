"""Build a two-view MiniLM, or recover either byte-identical single-view checkpoint."""
import argparse
from copy import deepcopy
from hashlib import sha256
from pathlib import Path

import onnx

ADAPTED = 'ef8919c21a9c8aced28e60ba912168b8f5b591f2131e772ea0adfb1116aad845'
FOUNDATION = 'afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1'
PREFIX = 'foundation/'


def load(path, expected):
    data = path.read_bytes()
    if sha256(data).hexdigest() != expected:
        raise ValueError(f'Unexpected checkpoint in {path}')
    return onnx.load_model_from_string(data)


def combined(adapted, foundation):
    model = load(adapted, ADAPTED)
    base = load(foundation, FOUNDATION)
    initial = {p.name: p for p in model.graph.initializer}
    replacements = {}
    for tensor in base.graph.initializer:
        name = tensor.name
        if tensor.SerializeToString() != initial[name].SerializeToString():
            replacements[name] = PREFIX + name
            other = deepcopy(tensor)
            other.name = replacements[name]
            model.graph.initializer.append(other)
    for node in base.graph.node:
        if any(name in replacements for name in node.input):
            branch = deepcopy(node)
            branch.name = PREFIX + node.name
            for i, name in enumerate(node.input):
                branch.input[i] = replacements.get(name, name)
            for i, name in enumerate(node.output):
                replacements[name] = PREFIX + name
                branch.output[i] = replacements[name]
            model.graph.node.append(branch)
    alternate = deepcopy(base.graph.output[0])
    alternate.name = replacements[alternate.name]
    model.graph.output.append(alternate)
    return model


def extracted(dual, target):
    model = onnx.load(dual)
    graph = model.graph
    alternate = {v.name[len(PREFIX):]: deepcopy(v) for v in graph.initializer if v.name.startswith(PREFIX)}
    for items in (graph.node, graph.output, graph.initializer):
        for i in reversed(range(len(items))):
            if items[i].name.startswith(PREFIX):
                del items[i]
    if target == 'foundation':
        for tensor in graph.initializer:
            if tensor.name in alternate:
                name = tensor.name
                tensor.CopyFrom(alternate[name])
                tensor.name = name
    expected = FOUNDATION if target == 'foundation' else ADAPTED
    if sha256(model.SerializeToString()).hexdigest() != expected:
        raise ValueError(f'The selected model cannot reconstruct the original {target} checkpoint')
    return model


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='cmd', required=True)
    build = commands.add_parser('build')
    build.add_argument('adapted', type=Path)
    build.add_argument('foundation', type=Path)
    strip = commands.add_parser('extract')
    strip.add_argument('dual', type=Path)
    strip.add_argument('target', choices=['adapted', 'foundation'])
    for cmd in (build, strip):
        cmd.add_argument('output', type=Path)
    args = parser.parse_args()
    model = combined(args.adapted, args.foundation) if args.cmd == 'build' else extracted(args.dual, args.target)
    onnx.checker.check_model(model)
    onnx.save(model, args.output)
    print(sha256(args.output.read_bytes()).hexdigest())
