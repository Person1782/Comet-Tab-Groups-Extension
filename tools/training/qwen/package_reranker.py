"""Rebuild the browser graph from the pinned Qwen3 4-bit ONNX export."""
import argparse
import hashlib
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper
from tokenizers import Tokenizer

SOURCE = "787193952a9aa58374381ec7647b160ac6c200a386dbfc3bc998a3c458081330"
TOKENIZER = "aeb13307a71acd8fe81861d94ad54ab689df773318809eed3cbe794b4492dae4"
RESULT = "0b63ad52f087ba13e61d5dcbc39374ea4deb8cd04fbec816a0044a06d8b39c72"


def sha(path):
    with path.open("rb") as source:
        result = hashlib.sha256()
        for block in iter(lambda: source.read(8 * 1024**2), b""):
            result.update(block)
        return result.hexdigest()


def package(weights, tokenizer, output):
    if sha(weights) != SOURCE or sha(tokenizer) != TOKENIZER:
        raise ValueError("The model or tokenizer differs from the pinned upstream export")
    if output.exists() and any(output.iterdir()):
        raise ValueError("Use an empty output directory")
    output.mkdir(parents=True, exist_ok=True)
    model = onnx.load(weights)
    graph = model.graph
    present_outputs = list(graph.output[1:])
    original = {v.name: v for v in graph.initializer}
    head = graph.node[-1]
    vocab = Tokenizer.from_file(str(tokenizer))
    token_ids = [vocab.token_to_id(word) for word in ["no", "yes"]]
    packed = numpy_helper.to_array(original[head.input[1]])[token_ids]
    scales = numpy_helper.to_array(original[head.input[2]]).reshape(-1, 32)[token_ids]
    quant = np.stack((packed & 15, packed >> 4), -1).reshape(2, 32, 32).astype("f") - 8
    classes = (quant * scales[:, :, None]).reshape(2, 1024)
    classifier = (classes[1] - classes[0]).reshape(-1, 1)

    table = "model.embed_tokens.weight"
    embed = numpy_helper.to_array(original[table])
    scale = np.maximum(np.max(np.abs(embed), axis=1, keepdims=True) / 127, 1e-9)
    nodes = []
    for node in graph.node[:-1]:
        if table not in node.input:
            nodes.append(node)
            continue
        if node.op_type != "Gather":
            raise ValueError("Unexpected use of base token embeddings")
        index = node.input[1]
        nodes.extend([
            helper.make_node("Gather", ["token.weights", index], ["token.quant"]),
            helper.make_node("Gather", ["token.scale", index], ["token.factors"]),
            helper.make_node("Cast", ["token.quant"], ["token.cast"], to=TensorProto.FLOAT),
            helper.make_node("Mul", ["token.cast", "token.factors"], [node.output[0]]),
        ])
    nodes.extend([
        helper.make_node("Gather", [head.input[0], "last.step"], ["last.h"], axis=1),
        helper.make_node("MatMul", ["last.h", "match.weights"], ["matches"]),
    ])
    del graph.node[:]
    graph.node.extend(nodes)
    for label in [table, head.input[1], head.input[2]]:
        graph.initializer.remove(original[label])
    for name, value in [
        ("token.weights", np.rint(embed / scale).astype("int8")), ("token.scale", scale.astype("f")),
        ("last.step", np.array([-1], np.int64)), ("match.weights", classifier),
    ]:
        graph.initializer.append(numpy_helper.from_array(value, name))
    del graph.output[:]
    graph.output.append(helper.make_tensor_value_info("matches", TensorProto.FLOAT, ["batch", 1, 1]))
    graph.output.extend(present_outputs)
    data = model.SerializeToString()
    if hashlib.sha256(data).hexdigest() != RESULT:
        raise ValueError("Derived graph differs from the measured browser checkpoint")
    width = 48 * 1024**2
    for offset in range(0, len(data), width):
        (output / f"rank-{offset // width + 1:02}.bin").write_bytes(data[offset:offset + width])


if __name__ == "__main__":
    args = argparse.ArgumentParser()
    args.add_argument("weights", type=Path)
    args.add_argument("tokenizer", type=Path)
    args.add_argument("output", type=Path)
    opts = args.parse_args()
    package(opts.weights, opts.tokenizer, opts.output)
