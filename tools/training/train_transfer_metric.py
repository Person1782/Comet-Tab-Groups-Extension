"""Train a compact supervised cosine metric for open-ended tab purpose matching."""
import argparse
import base64
import json
import math
from collections import Counter
from pathlib import Path

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

from clean_transfer_embeddings import combined, line_hash
from generate_transfer import OUT, SPLITS, read
from train_encoder import measures, pair_scores
from train_graph import digest
from transfer_embeddings import MODEL, MODEL_SHA, ROOT, VOCAB
from transfer_fisher import candidates

HERE=Path(__file__).parent
RAW=0.09
RANK=96
SEED=3561


def stats(scores,y,threshold):
    pred=scores>=threshold
    pos=y.astype(bool)
    tp=int(np.sum(pred & pos)); fp=int(np.sum(pred & ~pos)); fn=int(np.sum(~pred & pos))
    return dict(pairs=len(y),precision=round(tp/max(1,tp+fp),6),recall=round(tp/max(1,tp+fn),6),
                f1=round(2*tp/max(1,2*tp+fp+fn),6), accuracy=round(float(np.mean(pred==pos)),6),tp=tp,fp=fp,fn=fn)


def validate(bank, data, do_select, threshold=0):
    scores=pair_scores(bank,data[:,:3])
    selection=np.zeros(len(data),dtype=bool)
    if do_select:
        # Optimize the worse of four validation rates at one common threshold.
        labels=data[:,2].astype(bool)
        candidates=np.arange(.10,.851,.005)
        quality=[]
        for t in candidates:
            affected=[stats(scores[data[:,3]==group],labels[data[:,3]==group],t) for group in [0,1]]
            quality.append(min(min(q['precision'],q['recall']) for q in affected))
        threshold=float(candidates[np.argmax(quality)])
    report={}
    for i,group in enumerate(['general','email']):
        selection=data[:,3]==i
        s,y=scores[selection],data[selection,2]
        z=stats(s,y,threshold)
        z['roc_auc']=measures(s,data[selection,:3],threshold)['roc_auc']
        report[group]=z
    return threshold,report


def load_training(docs):
    table={d['id']:i for i,d in enumerate(docs)}
    windows={r['versionId']:r for r in read(OUT/'versions.jsonl.gz')}
    split={k:[] for k in SPLITS}
    names={k:[] for k in SPLITS}
    for row in read(OUT/'versions-pairs.jsonl.gz'):
        s=row['split']; name=row['versionId']; window=windows[name]
        if window['split']!=s or row['family']!=window['family']:raise ValueError(name)
        a,b=[table[row[k]] for k in ('a','b')]
        if docs[a]['split']!=s or docs[b]['split']!=s:raise ValueError('Split leakage')
        split[s].append([a,b,row['label'],int(row['family']=='email')])
        names[s].append(name)
    for s in SPLITS:
        if set(Counter(names[s]).values())!={12}:raise ValueError('Incomplete window pairing')
    return {s:np.array(x,np.int64) for s,x in split.items()},names


def export(weight,cutoff,path):
    code=(HERE/'metric-runtime.js.in').read_text().replace('__RANK__',str(weight.shape[0])).replace('__RAW__',str(RAW)).replace('__CUTOFF__',str(round(cutoff,6)))
    encoded=base64.b64encode(weight.astype('<f4').tobytes()).decode('ascii')
    path.write_text(code.replace('__WEIGHTS__',encoded))


def full_bank(base,w):
    learned=base @ w.T
    learned/=np.maximum(np.linalg.norm(learned,axis=1,keepdims=True),1e-8)
    return np.concatenate([learned*math.sqrt(1-RAW),base*math.sqrt(RAW)],axis=1)


def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--work',type=Path,required=True)
    ap.add_argument('--output',type=Path,default=ROOT/'vendor/minilm/purpose-metric.js')
    ap.add_argument('--report',type=Path,default=HERE/'transfer-metric-results.json')
    ap.add_argument('--epochs',type=int,default=22)
    ap.add_argument('--device',default='mps' if torch.backends.mps.is_available() else 'cpu')
    args=ap.parse_args();torch.manual_seed(SEED);rng=np.random.RandomState(SEED)
    docs=list(read(OUT/'documents.jsonl.gz'))
    base=np.load(args.work/'clean-bank.npy')
    cache=json.loads((args.work/'clean-bank.json').read_text())
    if cache['embeddings_sha256']!=digest(args.work/'clean-bank.npy') or cache['documents_sha256']!=digest(OUT/'documents.jsonl.gz') or cache['model_sha256']!=MODEL_SHA or digest(MODEL)!=MODEL_SHA or cache['ordered_ids_sha256']!=line_hash(d['id'] for d in docs) or cache['input_texts_sha256']!=line_hash(combined(d) for d in docs):
        raise ValueError('Cached embeddings or source data changed.')
    parts,names=load_training(docs)
    train=parts['train']
    expected=set(names['train'])
    if Counter(n.split('-')[1] for n in expected)!=Counter(general=10000,email=2000):raise ValueError('Training family coverage mismatch')
    distinct=sorted({d['projectId'] or '~inbox' for d in docs if d['split']=='train'})
    gold={id:i for i,id in enumerate(distinct)}
    classes=torch.tensor([gold[d['projectId'] or '~inbox'] for d in docs],device=args.device)
    vectors=torch.from_numpy(base).to(args.device)
    linear=nn.Linear(384,RANK,bias=False)
    nn.init.orthogonal_(linear.weight)
    linear=linear.to(args.device)
    anchors=nn.Parameter(torch.randn(len(gold),RANK,device=args.device)*0.1)
    optimizer=torch.optim.AdamW([linear.weight,anchors],lr=.0018,weight_decay=.004)
    baseline_cutoff,baseline_validation=validate(base,parts['validation'],True)
    best=-1;trace=[];checkpoint=None
    # Account for family frequency without reducing any window's contribution.
    importance=np.where(train[:,3]==1,3.,1.).astype(np.float32)
    print('Frozen encoder baseline validation',baseline_validation,flush=True)
    for epoch in range(1,args.epochs+1):
        perm=rng.permutation(len(train))
        actual=Counter()
        total=0
        for start in range(0,len(perm),1024):
            ids=perm[start:start+1024];batch=train[ids]
            a=torch.from_numpy(batch[:,0]).to(args.device);b=torch.from_numpy(batch[:,1]).to(args.device)
            y=torch.from_numpy(batch[:,2].astype(np.float32)).to(args.device)
            w=torch.from_numpy(importance[ids]).to(args.device)
            u,v=vectors[a],vectors[b]
            x,z=F.normalize(linear(u),dim=1),F.normalize(linear(v),dim=1)
            sim=(1-RAW)*(x*z).sum(1)+RAW*(u*v).sum(1)
            loss=(F.binary_cross_entropy_with_logits(12*(sim-.40),y,reduction='none')*w).sum()/w.sum()
            # Auxiliary train-only purpose targets give rare and multilingual phrasings
            # a shared direction; anchors are discarded from the open-set metric.
            ref=F.normalize(anchors,dim=1)
            aux=.5*(F.cross_entropy(18*x@ref.T,classes[a])+F.cross_entropy(18*z@ref.T,classes[b]))
            objective=loss+.37*aux
            optimizer.zero_grad();objective.backward();optimizer.step()
            total+=float(objective.detach().cpu())*len(batch)
            actual.update(names['train'][i] for i in ids)
        if set(actual)!=expected or set(actual.values())!={12}:raise ValueError('Missing optimizer updates')
        W=linear.weight.detach().cpu().numpy().copy()
        cutoff,validation=validate(full_bank(base,W),parts['validation'],True)
        score=min(min(z['precision'],z['recall']) for z in validation.values())
        info={'epoch':epoch,'loss':round(total/len(train),6),'by_family_windows':dict(Counter(n.split('-')[1] for n in actual)),
              'window_ids_sha256':line_hash(sorted(actual)),'applied_pairs':sum(actual.values()),'validation':validation,'cutoff':round(cutoff,6)}
        trace.append(info)
        print(epoch,'score',score,'val',[(s,validation[s]['precision'],validation[s]['recall']) for s in validation],flush=True)
        if score>best:best=score;checkpoint=(epoch,W,cutoff,validation)
    epoch,W,cutoff,validation=checkpoint
    method={'family':'gradient_metric','epoch':epoch}
    trials=[]
    for params,candidate,fit_coverage in candidates(base,train,names['train'],W.copy()):
        threshold,vals=validate(full_bank(base,candidate),parts['validation'],True)
        score=min(min(g['precision'],g['recall']) for g in vals.values())
        trials.append({**params,'validation_minimum':score,'threshold':round(threshold,6)})
        if score>best:
            best=score;W=candidate;cutoff=threshold;validation=vals;method=params
    export(W,cutoff,args.output)
    sha=digest(args.output)
    selection=dict(selected_method=method,gradient_selected_epoch=epoch,cutoff=round(cutoff,6),metric_sha256=sha,validation=validation)
    (args.work/'frozen-metric.json').write_text(json.dumps(selection,indent=2)+'\n')
    print('Frozen',sha,method,flush=True)
    transformed=full_bank(base,W)
    np.save(args.work/'projected-bank.npy',transformed)
    np.save(args.work/'selected-weight.npy',W)
    _,baseline_test=validate(base,parts['test'],False,baseline_cutoff)
    _,test=validate(transformed,parts['test'],False,cutoff)
    data={**selection,'raw_model_sha256':MODEL_SHA,'cache':cache,
          'data_gzip_sha256':{p.name:digest(p) for p in sorted(OUT.glob('*.jsonl.gz'))},
          'code_sha256':{f:digest(HERE/f) for f in ['generate_transfer.py','transfer_catalog.py','transfer_embeddings.py','clean_transfer_embeddings.py','train_transfer_metric.py','metric-runtime.js.in','transfer_fisher.py']},
          'selection':'Maximize worst precision/recall across general and email validation at one pooled decision cutoff; freeze before test.',
          'baseline':{'cutoff':round(baseline_cutoff,6),'validation':baseline_validation,'test':baseline_test},
          'test':test,'discriminant_trials':trials,'discriminant_fit_coverage':fit_coverage,'epochs':trace,'settings':{'seed':SEED,'device':args.device,'gradient_rank':RANK,'base_similarity_fraction':RAW,'epochs':args.epochs,
          'exported_parameters':int(W.size),'optimizer':'AdamW','lr':.0018,'weight_decay':.004,'email_pair_weight':3,'source':'synthetic train split only'}}
    args.report.write_text(json.dumps(data,indent=2)+'\n')
    print('Final test',test,flush=True)

if __name__=='__main__':
    main()
