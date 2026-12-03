"""Cache actual final-block activations and export trained weights into the stock int8 graph."""
import hashlib
from pathlib import Path

import numpy as np
import onnx
import onnxruntime as ort
from onnx import TensorProto, helper, numpy_helper
from tokenizers import BertWordPieceTokenizer

UPSTREAM_SHA256 = 'afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1'
BASE = '/encoder/layer.5/'
RESIDUAL = BASE + 'output/Add_output_0'
GELU = BASE + 'intermediate/intermediate_act_fn/Mul_1_output_0'
MATRIX = 'onnx::MatMul_864_quantized'
SCALE = 'onnx::MatMul_864_scale'
GAIN = 'encoder.layer.5.output.LayerNorm.weight'
OFFSET = 'encoder.layer.5.output.LayerNorm.bias'
WIDTH = 384
MAX_TOKENS = 80


def digest(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def session(model, threads):
    options = ort.SessionOptions()
    options.intra_op_num_threads = threads
    options.inter_op_num_threads = 1
    return ort.InferenceSession(model, sess_options=options, providers=['CPUExecutionProvider'])


def inputs(vocab, docs):
    tokenizer = BertWordPieceTokenizer(str(vocab), lowercase=True, strip_accents=True)
    tokenizer.enable_truncation(max_length=MAX_TOKENS)
    return [row.ids for row in tokenizer.encode_batch([doc['text'][:2000] for doc in docs])]


def batches(tokens, indices, size):
    ordered = sorted(indices, key=lambda i: len(tokens[i]))
    for start in range(0, len(ordered), size):
        yield np.array(ordered[start:start + size])


def feed(tokens, indices):
    block = [tokens[i] for i in indices]
    width = max(map(len, block))
    ids = np.zeros((len(block), width), dtype=np.int64)
    mask = np.zeros_like(ids)
    for i, row in enumerate(block):
        ids[i, :len(row)] = row
        mask[i, :len(row)] = 1
    return {'input_ids': ids, 'attention_mask': mask, 'token_type_ids': np.zeros_like(ids)}


def normalize(x):
    return x / np.maximum(1e-12, np.linalg.norm(x, axis=-1, keepdims=True))


def weights(model):
    initial = {t.name: t for t in model.graph.initializer}
    return {k: numpy_helper.to_array(initial[k]).copy() for k in [MATRIX, SCALE, GAIN, OFFSET]}


def capture(baseline, vocab, docs, cache, channels, threads, batch=32):
    model = onnx.load(baseline)
    row = numpy_helper.from_array(channels, name='training_selected_ffn_inputs')
    model.graph.initializer.append(row)
    # Reconstruct the same activation values the quantized FFN actually
    # multiplies. Gathering before dequantization avoids a full extra tensor.
    model.graph.node.extend([
        helper.make_node('Gather', [GELU+'_quantized', row.name], ['selected_int'], axis=2),
        helper.make_node('Cast', ['selected_int'], ['selected_float'], to=TensorProto.FLOAT),
        helper.make_node('Cast', [GELU+'_zero_point'], ['training_zero'], to=TensorProto.FLOAT),
        helper.make_node('Sub', ['selected_float', 'training_zero'], ['selected_centered']),
        helper.make_node('Mul', ['selected_centered', GELU+'_scale'], ['selected_gelu']),
    ])
    for name, width in [(RESIDUAL, WIDTH), ('selected_gelu', len(channels))]:
        model.graph.output.append(helper.make_tensor_value_info(name, TensorProto.FLOAT, ['batch','tokens',width]))
    engine = session(model.SerializeToString(), threads)
    tokens = inputs(vocab, docs)
    lengths = np.array(list(map(len, tokens)), dtype=np.int32)
    paths = [cache / n for n in ['residual.npy', 'features.npy', 'baseline.npy']]
    residual, features = [np.lib.format.open_memmap(p, mode='w+', dtype=np.float16,
                         shape=(len(docs), int(max(lengths)), width))
                         for p, width in zip(paths[:2], [WIDTH, len(channels)])]
    vectors = np.empty((len(docs), WIDTH), np.float32)
    for step, ids in enumerate(batches(tokens, range(len(docs)), batch)):
        data = feed(tokens, ids)
        hidden, before_norm, gate = engine.run(['last_hidden_state', RESIDUAL, 'selected_gelu'], data)
        n = gate.shape[1]
        residual[ids, :n, :] = before_norm
        features[ids, :n, :] = gate
        vectors[ids] = normalize((hidden * data['attention_mask'][..., None]).sum(1))
        if step % 100 == 0:
            print(f'Cached encoder batches {step + 1}/{(len(docs) + batch - 1)//batch}', flush=True)
    residual.flush()
    features.flush()
    np.save(paths[2], vectors)
    np.save(cache / 'lengths.npy', lengths)


def export(baseline, output, channels, delta, gain, offset):
    model = onnx.load(baseline)
    original = weights(model)
    matrix = original[MATRIX]
    scale = original[SCALE]
    # The original reduces int8 range to 7 bits for U8S8 dot products.
    # Keep its per-output-channel scales and every frozen row bit-identical.
    matrix[channels] = np.clip(np.rint(matrix[channels] + delta / scale), -64, 64).astype(np.int8)
    replacement = {MATRIX: matrix, GAIN: gain.astype('float32'), OFFSET: offset.astype('float32')}
    for t in model.graph.initializer:
        if t.name in replacement:
            t.CopyFrom(numpy_helper.from_array(replacement[t.name], name=t.name))
    onnx.checker.check_model(model)
    onnx.save(model, output)


def evaluate_export(path, vocab, docs, ids, threads):
    engine = session(str(path), threads)
    tokens = inputs(vocab, docs)
    bank = np.zeros((len(docs), WIDTH), dtype=np.float32)
    for batch in batches(tokens, ids, 32):
        data = feed(tokens, batch)
        hidden, = engine.run(['last_hidden_state'], data)
        bank[batch] = normalize((hidden * data['attention_mask'][..., None]).sum(1))
    return bank
