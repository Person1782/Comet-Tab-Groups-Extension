"""Fine-tune the on-device MiniLM encoder on local labeled browsing scenarios.

The first five transformer blocks are frozen. This fits selected input rows of
the sixth block's 1536x384 FFN output projection and its LayerNorm affine terms.
A two-pass gradient cache evaluates each document only once per full-batch
pairwise loss, independent of how many labeled pairs share it.
"""
import argparse
import gzip
import hashlib
import json
import platform
import shutil
from importlib import metadata as packages
from pathlib import Path

import numpy as np
import onnx
import torch
from torch import nn
from torch.nn import functional as F

from train_graph import (UPSTREAM_SHA256, GAIN, OFFSET, MATRIX, SCALE, capture,
                         digest, evaluate_export, export, weights)


def rows(path):
    with gzip.open(path, 'rt', encoding='utf-8') as f:
        yield from (json.loads(line) for line in f if line.strip())


class LastBlock(nn.Module):
    def __init__(self, initial, selected):
        super().__init__()
        self.register_buffer('base', torch.tensor(initial[MATRIX][selected], dtype=torch.float32))
        self.register_buffer('scale', torch.tensor(initial[SCALE]))
        self.delta = nn.Parameter(torch.zeros_like(self.base))
        self.gain = nn.Parameter(torch.tensor(initial[GAIN]))
        self.offset = nn.Parameter(torch.tensor(initial[OFFSET]))

    def forward(self, residual, gate, mask):
        # Straight-through quantization reproduces the integer weights written
        # into the shipped graph. Only the backward derivative uses real values.
        integer = (self.base + self.delta / self.scale).round().clamp(-64, 64)
        adjusted = (integer - self.base) * self.scale
        weight = self.delta + (adjusted - self.delta).detach()
        states = F.layer_norm(residual + gate @ weight, (384,), self.gain, self.offset, eps=1e-12)
        return F.normalize((states * mask[..., None]).sum(1), dim=1)


def dataset(data_dir):
    docs = list(rows(data_dir / 'documents.jsonl.gz'))
    ids = {d['id']: i for i, d in enumerate(docs)}
    split = {}
    for filename in ['pairs.jsonl.gz', 'challenge.jsonl.gz']:
        path = data_dir / filename
        if not path.exists():
            continue
        for pair in rows(path):
            part = 'challenge' if filename.startswith('challenge') else pair['split']
            a, b = ids[pair['a']], ids[pair['b']]
            if docs[a]['split'] != part or docs[b]['split'] != part:
                raise ValueError(f'Cross-split pair in {part}')
            split.setdefault(part, []).append((a, b, int(pair['label']), str(pair['kind'])))
    return docs, {key: (np.array([(a, b, label) for a, b, label, _ in pairs], np.int32),
                        np.array([kind for _, _, _, kind in pairs])) for key, pairs in split.items()}


def pair_scores(vec, pairs):
    scores = []
    for start in range(0, len(pairs), 4096):
        block = pairs[start:start+4096]
        scores.extend(np.einsum('ij,ij->i', vec[block[:,0]], vec[block[:,1]]))
    return np.asarray(scores, np.float64)


def text_only(kinds):
    return ~np.char.startswith(kinds, 'behavior_')


def environment_and_inputs(data):
    return {'environment': {'python':platform.python_version(), 'platform':platform.system()+' '+platform.machine(),
                            **{name:packages.version(name) for name in ['torch','onnx','onnxruntime','numpy','tokenizers']}},
            'corpus_file_sha256': {path.name:digest(path) for path in sorted(data.glob('*.jsonl.gz'))}}


def measures(scores, pairs, threshold=None):
    labels = pairs[:,2]
    order = np.argsort(-scores, kind='stable')
    selected = labels[order]
    true = np.cumsum(selected)
    false = np.arange(1, len(labels)+1) - true
    # Equal scores share one threshold, including all exact-text duplicates.
    boundaries = np.r_[scores[order][1:] != scores[order][:-1], True]
    tpr = true[boundaries] / max(1, int(true[-1]))
    fpr = false[boundaries] / max(1, int(false[-1]))
    cutoffs = scores[order][boundaries]
    if threshold is None:
        threshold = float(cutoffs[np.argmax(tpr - fpr)])
    pred = scores >= threshold
    pos = labels == 1
    tpos = np.count_nonzero(pred & pos)
    tneg = np.count_nonzero(~pred & ~pos)
    return {'pairs': int(len(scores)), 'positives': int(pos.sum()), 'threshold': round(threshold, 6),
            'roc_auc': round(float(np.trapz(np.r_[0., tpr], np.r_[0., fpr])), 5),
            'balanced_accuracy': round(0.5*(tpos/max(1,pos.sum()) + tneg/max(1,(~pos).sum())), 5)}


def retrieval(scores, pairs):
    """Rank neighbors within each anchor's explicitly labeled candidate list."""
    neighbors = {}
    for (a,b,label), score in zip(pairs, scores):
        neighbors.setdefault(a, []).append((score,b,label))
        neighbors.setdefault(b, []).append((score,a,label))
    first, reciprocal = [], []
    for candidates in neighbors.values():
        if len({c[2] for c in candidates}) != 2:
            continue
        candidates.sort(key=lambda c: (-c[0], c[1]))
        rank = next(i for i,c in enumerate(candidates, start=1) if c[2])
        first.append(rank == 1)
        reciprocal.append(1/rank)
    return {'anchors':len(first), 'top_one':round(float(np.mean(first)),5) if first else None,
            'mean_reciprocal_rank':round(float(np.mean(reciprocal)),5) if first else None}


def evaluate(bank, partitions):
    validation, kinds = partitions['validation']
    choose = text_only(kinds)
    pick = measures(pair_scores(bank, validation[choose]), validation[choose])['threshold']
    result = {}
    for split, (pairs, kinds) in partitions.items():
        if split == 'train':
            continue
        scores = pair_scores(bank, pairs)
        masks = {'all': np.ones(len(pairs), bool), 'text_resolvable': text_only(kinds)}
        masks.update({k: kinds == k for k in sorted(set(kinds))})
        result[split] = {key: measures(scores[mask], pairs[mask], pick) for key,mask in masks.items()
                         if np.any(mask) and len(set(pairs[mask,2])) == 2}
        mask = masks['text_resolvable']
        result[split]['text_neighbor_retrieval'] = retrieval(scores[mask],pairs[mask])
        result[split]['accuracy_by_pair_kind'] = {
            k: {'pairs':len(scores[kinds == k]), 'accuracy':round(float(np.mean((scores[kinds == k]>=pick) == pairs[kinds == k,2])),5)}
            for k in sorted(set(kinds))}
    return result


def parse():
    p = argparse.ArgumentParser(description=__doc__)
    root = Path(__file__).resolve().parents[2]
    p.add_argument('--data', type=Path, default=root/'tools/training/data')
    p.add_argument('--baseline', type=Path, required=True)
    p.add_argument('--vocab', type=Path, default=root/'vendor/minilm/vocab.txt')
    p.add_argument('--work', type=Path, required=True)
    p.add_argument('--activation-cache', type=Path, help='Reuse frozen upstream activations in this directory')
    p.add_argument('--scenario-versions', action='store_true', help='Fine-tune the shipped model on the 10,000-window scenario corpus')
    p.add_argument('--shipped', type=Path, help='Exact v3.3.2 ONNX checkpoint for scenario training')
    p.add_argument('--output', type=Path, required=True)
    p.add_argument('--metrics', type=Path, required=True)
    p.add_argument('--device', default='mps' if torch.backends.mps.is_available() else 'cpu')
    p.add_argument('--threads', type=int, default=4)
    p.add_argument('--seed', type=int, default=285)
    p.add_argument('--channels', type=int, default=96)
    p.add_argument('--epochs', type=int, default=14)
    p.add_argument('--lr', type=float, default=0.017)
    p.add_argument('--doc-batch', type=int, default=160)
    return p.parse_args()


def main():
    a = parse()
    if digest(a.baseline) != UPSTREAM_SHA256:
        raise ValueError('Use the original pinned MiniLM encoder as the baseline.')
    if a.output.resolve() == a.baseline.resolve():
        raise ValueError('Choose a separate output path.')
    a.work.mkdir(parents=True, exist_ok=True)
    a.output.parent.mkdir(parents=True, exist_ok=True)
    a.metrics.parent.mkdir(parents=True, exist_ok=True)
    torch.set_num_threads(a.threads)
    torch.manual_seed(a.seed)
    rng = np.random.default_rng(a.seed)
    selected = np.sort(rng.choice(1536, a.channels, replace=False)).astype(np.int64)
    docs, partitions = dataset(a.data)
    identity = hashlib.sha256(json.dumps([(d['id'], d['text']) for d in docs],ensure_ascii=False).encode()).hexdigest()
    key = {'documents': identity, 'seed': a.seed, 'channels': a.channels, 'upstream': UPSTREAM_SHA256,
           'vocab': digest(a.vocab), 'capture': digest(Path(__file__).with_name('train_graph.py'))}
    cache = a.activation_cache or a.work
    cache.mkdir(parents=True, exist_ok=True)
    stamp = cache/'cache.json'
    if not stamp.exists() or json.loads(stamp.read_text()) != key:
        capture(a.baseline, a.vocab, docs, cache, selected, a.threads)
        stamp.write_text(json.dumps(key))
    residual, gates, lengths = [np.load(cache/n, mmap_mode='r') for n in ['residual.npy','features.npy','lengths.npy']]
    baseline = np.load(cache/'baseline.npy')
    initial = weights(onnx.load(a.baseline))
    head = LastBlock(initial, selected).to(a.device)
    optimizer = torch.optim.AdamW([{'params':[head.delta], 'lr':a.lr}, {'params':[head.gain,head.offset], 'lr':a.lr*0.3}], weight_decay=0.)
    train, kinds = partitions['train']
    # Exclude indistinguishable product listings labeled differently solely
    # by switching behavior: the extension uses its separate usage signal.
    train = train[text_only(kinds)]
    classes = np.bincount(train[:,2], minlength=2)
    class_weight = torch.tensor(len(train)/(2*classes), device=a.device, dtype=torch.float32)
    ids = np.unique(train[:,:2])
    valpairs, valkinds = partitions['validation']
    valpairs = valpairs[text_only(valkinds)]
    valid = np.unique(valpairs[:,:2])
    baseline_auc = measures(pair_scores(baseline, valpairs), valpairs)['roc_auc']
    best_auc = baseline_auc
    best = None
    trace = []
    def blocks(indices):
        order = indices[np.argsort(lengths[indices], kind='stable')]
        for start in range(0,len(order),a.doc_batch):
            batch = order[start:start+a.doc_batch]
            width = int(lengths[batch].max())
            before = torch.from_numpy(residual[batch,:width].astype('float32')).to(a.device)
            feature = torch.from_numpy(gates[batch,:width].astype('float32')).to(a.device)
            mask = torch.from_numpy(np.arange(width) < lengths[batch,None]).to(a.device)
            yield batch, head(before,feature,mask)
    def embed(indices):
        with torch.no_grad():
            out = np.zeros_like(baseline)
            for batch, vectors in blocks(indices):
                out[batch] = vectors.cpu().numpy()
        return out
    if a.scenario_versions:
        from train_versions import run
        return run(a, docs, partitions, selected, initial, head, blocks, embed, identity)
    print(f'{len(docs)} docs, {len(train)} train pairs, {len(ids)} train docs, device={a.device}; validation baseline AUC={baseline_auc}', flush=True)
    for epoch in range(a.epochs):
        optimizer.zero_grad(set_to_none=True)
        bank = torch.tensor(embed(ids), device=a.device).requires_grad_()
        # Full-batch contrastive supervision. Accumulate sentence gradients
        # first, then differentiate the true final Transformer block per document.
        loss_sum = 0.
        for start in range(0,len(train),4096):
            block = torch.from_numpy(train[start:start+4096].astype('int64')).to(a.device)
            cos = (bank[block[:,0]] * bank[block[:,1]]).sum(1)
            target = block[:,2]
            loss = F.binary_cross_entropy_with_logits((cos-0.50)*10, target.float(),
                       weight=class_weight[target], reduction='sum') / len(train)
            loss.backward()
            loss_sum += float(loss.detach().cpu())
        # Preserve the upstream latent space so fine-tuning plain text does not
        # overwhelm the product's project, URL and co-usage evidence.
        reference = torch.tensor(baseline[ids], device=a.device)
        train_ids = torch.tensor(ids.astype('int64'), device=a.device)
        (0.35*(1 - (bank[train_ids]*reference).sum(1)).mean()).backward()
        gradient = bank.grad.detach().cpu().numpy()
        del bank, reference
        for batch,vectors in blocks(ids):
            vectors.backward(torch.tensor(gradient[batch], device=a.device))
        optimizer.step()
        score = measures(pair_scores(embed(valid),valpairs),valpairs)['roc_auc']
        trace.append({'epoch':epoch+1,'train_loss':round(loss_sum,6),'validation_roc_auc':score})
        print(trace[-1],flush=True)
        if score > best_auc:
            best_auc = score
            best = (epoch+1, head.delta.detach().cpu().numpy().copy(),head.gain.detach().cpu().numpy().copy(),head.offset.detach().cpu().numpy().copy())
            np.savez(a.work/'best.npz',epoch=best[0],delta=best[1],gain=best[2],offset=best[3])
    if best is None:
        raise RuntimeError('No validation improvement over upstream; no candidate exported.')
    candidate = a.work/'candidate.onnx'
    export(a.baseline,candidate,selected,*best[1:])
    held_out = np.unique(np.concatenate([t[:,:2].ravel() for key,(t,_) in partitions.items() if key != 'train']))
    # Run both real exported ONNX graphs, including the newly quantized matrix.
    comparison = {}
    for name, path in [('upstream',a.baseline),('fine_tuned',candidate)]:
        comparison[name] = evaluate(evaluate_export(path,a.vocab,docs,held_out,a.threads),partitions)
    meta = {'seed':a.seed, 'train_pairs_used':int(len(train)), 'train_pairs_available':len(kinds), 'documents':len(docs),
            'document_fingerprint':identity, 'source_sha256': UPSTREAM_SHA256,'candidate_sha256':digest(candidate),
            'split_pair_counts':{k:len(v[0]) for k,v in partitions.items()},
            'epochs':a.epochs,'selected_epoch':best[0],'ffn_input_channels':a.channels,'final_block_parameters_trained':a.channels*384+768,
            'learning_rate':a.lr,'objective':'Class-balanced cosine logistic loss with upstream representation retention',
            'scope':'sixth transformer block output FFN rows and LayerNorm gain/bias; original tokenizer and graph operators unchanged',
            'validation_trace':trace, 'post_quantization':comparison, **environment_and_inputs(a.data)}
    passes = all(comparison['fine_tuned'][s]['text_resolvable']['roc_auc'] >= comparison['upstream'][s]['text_resolvable']['roc_auc']
                 for s in ['validation','test'])
    meta['passed_export_gate'] = passes
    a.metrics.write_text(json.dumps(meta, indent=2)+'\n')
    print(json.dumps({n:{s:v['text_resolvable'] for s,v in scores.items()} for n,scores in comparison.items()},indent=2),flush=True)
    if not passes:
        raise RuntimeError('Post-quantization score regressed; kept upstream.')
    shutil.copyfile(candidate, a.output)


if __name__ == '__main__':
    main()
