"""Fit multilingual purpose evidence from local, training-only tab text and authored views."""
import argparse
import gzip
import hashlib
import json
from pathlib import Path

import numpy as np

from dual_encoder import FOUNDATION
from train_graph import evaluate_export
from train_purpose_head import combined, fit, quantize

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]


def file_hash(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def encoded(strings, checkpoint, vocab, cache_directory, threads):
    unique = list(dict.fromkeys(strings))
    # Batch activation ranges depend on the input strings of the entire bank.
    # Only training texts belong here. The author catalog has its own bank.
    fingerprint = hashlib.sha256((FOUNDATION + file_hash(vocab) + '\n' +
                                  json.dumps(unique, ensure_ascii=False)).encode()).hexdigest()
    output = cache_directory / (fingerprint + '.npy')
    if not output.exists():
        vectors = evaluate_export(checkpoint, vocab, [{'text': t} for t in unique], range(len(unique)), threads)
        np.save(output, vectors)
    bank = np.load(output)
    positions = {text:i for i,text in enumerate(unique)}
    return bank[[positions[text] for text in strings]]


def train(args):
    if file_hash(args.checkpoint) != FOUNDATION:
        raise ValueError('This head requires the foundation view of the packaged dual encoder')
    with gzip.open(args.data, 'rt') as stream:
        docs = [doc for line in stream if (doc := json.loads(line))['split'] == 'train' and doc.get('projectId')]
    catalog = [json.loads(line) for line in args.catalog.read_text().splitlines()]
    keys = sorted({doc['projectId'] for doc in docs})
    mapping = {key:i for i,key in enumerate(keys)}
    if set(mapping) != {row['purpose'] for row in catalog}:
        raise ValueError('Training purposes and authored examples disagree')
    display = {row['purpose']:row['name'] for row in catalog}
    labels = [display[key] for key in keys]
    texts, indices = [], []
    for row in catalog:
        views = [row['description'], *row['examples'], *row['definitions'], *row['activities'], *row['correspondence']]
        texts.extend(views)
        indices.extend([mapping[row['purpose']]] * len(views))
    args.cache.mkdir(exist_ok=True, parents=True)
    x = encoded([combined(doc) for doc in docs], args.checkpoint, args.vocab, args.cache, args.threads)
    z = encoded(texts, args.checkpoint, args.vocab, args.cache, args.threads)
    y = np.asarray([mapping[doc['projectId']] for doc in docs])
    zi = np.asarray(indices)
    # The catalog deliberately widens the range of purposes expressed by the
    # templated window texts. Give each view 16 document-equivalents of weight.
    weights, bias, centers = fit(np.vstack([x,np.tile(z,(16,1))]), np.r_[y,np.tile(zi,16)], keys, .8)
    examples = [z[zi == k] for k in range(len(keys))]
    means = np.stack([views.mean(0) for views in examples])
    model = dict(labels=labels, weights=quantize(.75*(weights+.24*centers)+.4*.45*means),
                 bias=(.75*bias).tolist(), examples=quantize(np.vstack(examples)),
                 counts=[len(views) for views in examples])
    runtime = args.template.read_text().replace('MODEL_DATA', json.dumps(model,separators=(',',':')))
    args.output.write_text(runtime)
    print(json.dumps(dict(documents=len(docs), purposes=len(keys), examples=len(texts),
                          source=file_hash(args.data), catalog=file_hash(args.catalog), model=file_hash(args.output))))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--checkpoint', required=True, type=Path)
    parser.add_argument('--cache', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--threads', type=int, default=3)
    parser.add_argument('--data', type=Path, default=HERE/'data/transfer/documents.jsonl.gz')
    parser.add_argument('--catalog', type=Path, default=HERE/'purpose_examples.jsonl')
    parser.add_argument('--vocab', type=Path, default=ROOT/'vendor/minilm/vocab.txt')
    parser.add_argument('--template', type=Path, default=HERE/'broad-purpose-runtime.js.in')
    train(parser.parse_args())
