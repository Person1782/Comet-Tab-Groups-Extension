"""Incremental MiniLM training on labeled pairs drawn from whole browser windows."""
import hashlib
import json
import shutil
from collections import Counter
from pathlib import Path

import numpy as np
import onnx
import torch
from torch.nn import functional as F

from train_encoder import environment_and_inputs, evaluate, measures, pair_scores, retrieval, rows, text_only
from train_graph import GAIN, MATRIX, OFFSET, SCALE, UPSTREAM_SHA256, digest, evaluate_export, export, weights

SHIPPED_SHA256 = 'b2d3db23f98513642ed91d9a7c5e97707bee8edf33bdaee6e6f130dd23a84361'
EXPECTED = {'train': 10000, 'validation': 1000, 'test': 1000}


def id_hash(ids):
    return hashlib.sha256(('\n'.join(sorted(ids))+'\n').encode()).hexdigest()


def provenance(data, vocab):
    directory = Path(__file__).parent
    texts = {}
    for doc in rows(data/'documents.jsonl.gz'):
        texts.setdefault(doc['split'], set()).add(' '.join(doc['text'].casefold().split()))
    return {'vocab_sha256':digest(vocab),
            'shared_normalized_full_texts_between_splits':{
                a+'__'+b:len(texts[a] & texts[b]) for a in sorted(texts) for b in sorted(texts) if a < b},
            'training_code_sha256':{name:digest(directory/name) for name in
               ['train_encoder.py','train_versions.py','train_graph.py','generate_versions.py','train-requirements.txt']}}


def corpus(data, docs):
    doc_index = {doc['id']: i for i, doc in enumerate(docs)}
    versions = {split: [] for split in EXPECTED}
    lookup = {}
    for row in rows(data/'versions.jsonl.gz'):
        split = row['split']
        vid = row['versionId']
        tabs = row['tabs']
        ids = np.array([doc_index[tab] for tab in tabs], dtype=np.int32)
        if vid in lookup or len(set(tabs)) != len(tabs) or any(docs[i]['split'] != split for i in ids):
            raise ValueError(f'Duplicate version, repeated tab or cross-split document in {vid}')
        # Every ungrouped distractor is its own singleton for co-membership.
        groups = {tab: -i-1 for i, tab in enumerate(tabs)}
        for label, group in enumerate(row['groups']):
            for tab in group['tabs']:
                if tab not in groups or groups[tab] >= 0:
                    raise ValueError(f'Invalid or overlapping gold grouping in {vid}')
                groups[tab] = label
        contextual = set(row.get('contextual', []))
        labels = np.array([groups[tab] for tab in tabs], dtype=np.int32)
        ignore = np.array([tab in contextual for tab in tabs], dtype=bool)
        index = len(versions[split])
        versions[split].append((vid, ids, labels, ignore))
        lookup[vid] = (split, index, groups, contextual)
    parts = {split: [] for split in EXPECTED}
    repeats = {split: Counter() for split in EXPECTED}
    classes = {split: {} for split in EXPECTED}
    for row in rows(data/'versions-pairs.jsonl.gz'):
        vid = row['versionId']
        split, index, groups, contextual = lookup[vid]
        left, right = row['a'], row['b']
        if split != row['split'] or left == right or left in contextual or right in contextual:
            raise ValueError(f'Invalid text-only observation in {vid}')
        a, b = sorted((doc_index[left], doc_index[right]))
        key = (a,b)
        label = int(row['label'])
        if label != int(groups[left] == groups[right]) or classes[split].get(key,label) != label:
            raise ValueError(f'Conflicting labels for {key} in {vid}')
        classes[split][key] = label
        repeats[split][key] += 1
        parts[split].append((a,b,label,index))
    coverage = {}
    for split in EXPECTED:
        parts[split] = arr = np.asarray(parts[split], dtype=np.int32)
        n = len(versions[split])
        visits = np.bincount(arr[:,3], minlength=n)
        positives = np.bincount(arr[arr[:,2] == 1,3], minlength=n)
        if n != EXPECTED[split] or np.any(visits != 12) or np.any(positives != 6):
            raise ValueError(f'Incomplete or imbalanced scenario observations in {split}')
        coverage[split] = {'version_count': n, 'sorted_version_ids_sha256': id_hash(v[0] for v in versions[split]),
                           'pairs': len(arr), 'unique_unordered_pairs': len(repeats[split]),
                           'unique_pair_documents': int(len(np.unique(arr[:,:2]))),
                           'unique_window_documents': len(set(i for _,ids,_,_ in versions[split] for i in ids)),
                           'minimum_pairs_per_version': int(visits.min()), 'maximum_pairs_per_version': int(visits.max()),
                           'positive_pairs_per_version': 6, 'negative_pairs_per_version': 6}
    if set(repeats['train']).intersection(repeats['validation']) or set(repeats['train']).intersection(repeats['test']):
        raise ValueError('A held-out pair also occurs during training')
    a = parts['train']
    unique = np.bincount(list(classes['train'].values()), minlength=2)
    observation_weights = np.array([0.5 / (unique[y] * repeats['train'][(i,j)]) for i,j,y,_ in a], dtype=np.float32)
    if not np.isclose(observation_weights.sum(), 1):
        raise ValueError('Unexpected duplicate-adjusted training mass')
    return versions, parts, observation_weights, coverage


def warm_start(a, initial, head, channels):
    if a.shipped is None or digest(a.shipped) != SHIPPED_SHA256:
        raise ValueError('Scenario training requires the exact released v3.3.2 encoder.')
    if a.output.resolve() in (a.shipped.resolve(), a.baseline.resolve()):
        raise ValueError('Export to a separate candidate file.')
    original = onnx.load(a.baseline)
    shipped = onnx.load(a.shipped)
    if original.graph.node != shipped.graph.node:
        raise ValueError('An altered graph cannot reuse the upstream activation cache.')
    for x,y in zip(original.graph.initializer, shipped.graph.initializer):
        if x.name != y.name or (x.name not in (MATRIX,GAIN,OFFSET) and x != y):
            raise ValueError('A frozen upstream initializer changed.')
    release = weights(shipped)
    frozen = np.ones(initial[MATRIX].shape[0], dtype=bool)
    frozen[channels] = False
    if not np.array_equal(initial[MATRIX][frozen], release[MATRIX][frozen]):
        raise ValueError('The shipped FFN changed outside the cached training channels.')
    # residual contains the complete upstream transform. Add the released
    # integer row differences using the unchanged per-output weight scales.
    delta = (release[MATRIX][channels].astype(np.float32)-initial[MATRIX][channels].astype(np.float32))*initial[SCALE]
    with torch.no_grad():
        for param, value in [(head.delta,delta),(head.gain,release[GAIN]),(head.offset,release[OFFSET])]:
            param.copy_(torch.from_numpy(value.copy()))


def partition_window(vectors, cutoff):
    """Complete-link agglomeration over the encoder's cosine similarities."""
    n = len(vectors)
    aff = vectors @ vectors.T
    np.fill_diagonal(aff, -np.inf)
    labels = np.arange(n)
    while True:
        i,j = np.unravel_index(np.argmax(aff), aff.shape)
        if aff[i,j] < cutoff:
            break
        labels[labels == j] = i
        neighbors = np.minimum(aff[i], aff[j])
        aff[i] = neighbors
        aff[:,i] = neighbors
        aff[i,i] = -np.inf
        aff[j] = -np.inf
        aff[:,j] = -np.inf
    return labels


def whole_window(bank, versions, cutoff, include_contextual):
    exact = []
    f1 = []
    pn = np.zeros(3, dtype=np.int64)
    for _,ids,labels,context in versions:
        mask = np.ones(len(ids), bool) if include_contextual else ~context
        labels = labels[mask]
        predicted = partition_window(bank[ids[mask]],cutoff)
        i,j = np.triu_indices(len(labels),1)
        same, assigned = labels[i] == labels[j], predicted[i] == predicted[j]
        tp, fp, fn = int((same & assigned).sum()), int((~same & assigned).sum()), int((same & ~assigned).sum())
        pn += [tp,fp,fn]
        f1.append(2*tp/max(1,2*tp+fp+fn))
        exact.append(fp + fn == 0)
    tp,fp,fn = map(int,pn)
    return {'windows':len(versions), 'exact_partition_accuracy':round(float(np.mean(exact)),5),
            'mean_pair_f1':round(float(np.mean(f1)),5), 'co_membership_micro_f1':round(2*tp/max(1,2*tp+fp+fn),5),
            'precision': round(tp/max(1,tp+fp),5),'recall':round(tp/max(1,tp+fn),5),
            'tp':tp,'fp':fp,'fn':fn}


def results(bank, versions, observations, legacy):
    val = observations['validation'][:,:3]
    cutoff = measures(pair_scores(bank,val),val)['threshold']
    score = {}
    for split in ['validation','test']:
        pairs = observations[split][:,:3]
        similarities = pair_scores(bank, pairs)
        score[split] = {'pairs':measures(similarities,pairs,cutoff),'retrieval':retrieval(similarities,pairs),
                        'text_only_windows':whole_window(bank,versions[split],cutoff,False),
                        'all_windows_without_usage':whole_window(bank,versions[split],cutoff,True)}
    return {'scenario':score,'legacy_pairs':evaluate(bank,legacy)}


def run(a, docs, legacy, selected, initial, head, blocks, embed, identity):
    warm_start(a,initial,head,selected)
    versions, splits, observation_weights, coverage = corpus(a.data, docs)
    train = splits['train']
    ids = np.unique(train[:,:2])
    val = splits['validation'][:,:3]
    old_val, kinds = legacy['validation']
    old_val = old_val[text_only(kinds)]
    val_ids = np.unique(np.concatenate([val[:,:2].ravel(),old_val[:,:2].ravel()]))
    # Only training documents contribute gradients. Validation embeddings are
    # inspected solely to score checkpoints; test data is scored after export.
    released = embed(np.unique(np.r_[ids,val_ids]))
    baseline_val = measures(pair_scores(released,val),val)['roc_auc']
    old_baseline = measures(pair_scores(released,old_val),old_val)['roc_auc']
    train_measure = measures(pair_scores(released,train[:,:3]),train[:,:3])
    midpoint = train_measure['threshold']
    reference = torch.tensor(released[ids], device=a.device)
    train_ids = torch.tensor(ids.astype('int64'),device=a.device)
    optimizer = torch.optim.AdamW([{'params':[head.delta],'lr':a.lr},{'params':[head.gain,head.offset],'lr':a.lr*0.3}],weight_decay=0.)
    trace = []
    best = None
    best_auc = -1.
    version_ids = [v[0] for v in versions['train']]
    old_train = {(min(i,j),max(i,j)) for i,j,_ in legacy['train'][0]}
    overlap = len({(a,b) for a,b,_,_ in train} & old_train)
    print(f'Warm-started {SHIPPED_SHA256}, {len(version_ids)} train scenarios / {len(train)} observations; '
          f'baseline scenario validation AUC={baseline_val}, legacy validation AUC={old_baseline}, training midpoint={midpoint}', flush=True)
    for epoch in range(a.epochs):
        optimizer.zero_grad(set_to_none=True)
        bank = torch.tensor(embed(ids),device=a.device).requires_grad_()
        visits = np.zeros(len(version_ids), np.int32)
        total_loss = 0.
        for start in range(0,len(train),4096):
            batch = train[start:start+4096]
            vec = torch.from_numpy(batch[:,:3].astype('int64')).to(a.device)
            w = torch.from_numpy(observation_weights[start:start+len(batch)]).to(a.device)
            sim = (bank[vec[:,0]] * bank[vec[:,1]]).sum(1)
            loss = F.binary_cross_entropy_with_logits((sim-midpoint)*12,vec[:,2].float(),weight=w,reduction='sum')
            loss.backward()
            total_loss += float(loss.detach().cpu())
            visits += np.bincount(batch[:,3], minlength=len(visits))
        if np.any(visits != 12):
            raise RuntimeError('An optimizer epoch omitted or repeated scenario observations')
        (0.5*(1 - (bank[train_ids]*reference).sum(1)).mean()).backward()
        grad = bank.grad.detach().cpu().numpy()
        del bank
        for batch,out in blocks(ids):
            out.backward(torch.from_numpy(grad[batch]).to(a.device))
        optimizer.step()
        validation = embed(val_ids)
        auc = measures(pair_scores(validation,val),val)['roc_auc']
        prior_auc = measures(pair_scores(validation,old_val),old_val)['roc_auc']
        info = {'epoch':epoch+1,'train_loss':round(total_loss,6),'scenario_validation_auc':auc,'legacy_validation_auc':prior_auc,
                'versions_consumed':int(np.count_nonzero(visits)), 'pair_observations':int(visits.sum()),
                'sorted_version_ids_sha256':id_hash(version_ids[i] for i in np.flatnonzero(visits))}
        trace.append(info)
        print(info,flush=True)
        # The checkpoint selector sees only validation data. The legacy
        # validation guard allows up to 0.003 AUC drift from the release.
        if auc > best_auc and prior_auc >= old_baseline - 0.003:
            best_auc = auc
            best = (epoch+1,head.delta.detach().cpu().numpy().copy(),head.gain.detach().cpu().numpy().copy(),head.offset.detach().cpu().numpy().copy())
    if best is None:
        raise RuntimeError('No checkpoint retained the shipped legacy validation performance')
    frozen = a.work/'selected.onnx'
    export(a.baseline,frozen,selected,*best[1:])
    frozen_sha = digest(frozen)
    # Record the candidate identity and chosen epoch before inspecting tests.
    decision = {'candidate_sha256':frozen_sha,'selected_epoch':best[0], 'baseline_validation_roc_auc':baseline_val,'chosen_validation_roc_auc':best_auc}
    (a.work/'validation-selection.json').write_text(json.dumps(decision,indent=2)+'\n')
    print(f'Frozen candidate {frozen_sha}, epoch {best[0]}; now evaluating held-out windows.',flush=True)
    held_out = np.array(sorted({i for s in ('validation','test') for _,ii,_,_ in versions[s] for i in ii} |
                            {i for s,(p,_) in legacy.items() if s != 'train' for i in p[:,:2].ravel()}),dtype=np.int32)
    comparison = {}
    for name,path in [('shipped_v3_3_2',a.shipped),('candidate',frozen)]:
        observ = evaluate_export(path,a.vocab,docs,held_out,a.threads)
        comparison[name] = results(observ,versions,splits,legacy)
    old, new = [comparison[k]['scenario']['validation']['pairs'] for k in ['shipped_v3_3_2','candidate']]
    passes = new['roc_auc'] > old['roc_auc'] and comparison['candidate']['legacy_pairs']['validation']['text_resolvable']['roc_auc'] >= comparison['shipped_v3_3_2']['legacy_pairs']['validation']['text_resolvable']['roc_auc'] - 0.003
    report = {**decision,'post_quantization_validation_gate':passes,'shipped_sha256':digest(a.shipped),'upstream_sha256':UPSTREAM_SHA256,
              'documents_fingerprint':identity,'scenario_coverage':coverage,'old_training_pairs_repeated_in_new_observations':overlap,
              'old_training_rows_appended':0,'pair_weighting':'Each canonical unordered text pair receives a single total class-balanced weight divided across every occurrence.',
              'checkpoint_selection':'Maximize signed-off scenario validation ROC AUC subject to legacy validation AUC within 0.003 of the shipped model. Freeze before opening test and challenge scores.',
              'whole_window_method':'Complete-link cosine clustering of document embeddings at scenario-validation calibrated pair threshold. Distractors are gold singletons. Text-only excludes contextual supplies; all windows includes them with no usage signal.',
              'settings':{'seed':a.seed,'epochs':a.epochs,'lr':a.lr,'ffn_input_channels':a.channels,'parameters_optimized':a.channels*384+768,'warm_start':'Dequantized released integer differences relative to original frozen activations','loss_midpoint_train_only':midpoint,'logistic_temperature':12,'geometry_retention':0.5},
              'training_epochs':trace,'post_quantization':comparison,**environment_and_inputs(a.data),**provenance(a.data,a.vocab)}
    a.metrics.write_text(json.dumps(report,indent=2)+'\n')
    # Preserve even a gated candidate for local audit, never deploy from trainer.
    shutil.copyfile(frozen,a.output)
    print('Final validation gate:',passes, 'Candidate:',a.output,'Report:',a.metrics,flush=True)
