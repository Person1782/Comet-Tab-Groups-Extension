"""Fit class agreement, semantic, usage and neighborhood evidence to local group decisions."""
import argparse
import hashlib
import json
import os
from collections import Counter
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
WIDTH = 26
FAMILIES = ('old-general', 'transfer-general', 'transfer-email')


def digest(path):
    h = hashlib.sha256()
    with Path(path).open('rb') as src:
        for chunk in iter(lambda: src.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def features(edges, count):
    i, j = edges[:, :2].astype(np.int32).T
    gap, agreement, raw, metric, words, switches, opener, same = edges[:, 2:10].T
    if len(edges) != count * (count-1) // 2:
        raise ValueError('The feature dump omitted active pairs.')
    words = np.clip(words,0,1)
    visits = np.log1p(np.clip(switches,0,10))

    def relative(values):
        matrix = np.full((count,count), -np.inf)
        matrix[i,j] = matrix[j,i] = values
        ordered = -np.sort(-matrix, axis=1)
        midpoint = np.median(ordered[:,:min(7,count-1)],axis=1)
        a, b = values-ordered[i,0], values-ordered[j,0]
        return values-(midpoint[i]+midpoint[j])/2, np.minimum(a,b), np.maximum(a,b)

    return np.column_stack([
        np.ones(len(edges)),same,np.clip(gap,-1,0),np.sqrt(np.clip(agreement,0,1)),
        raw,metric,words,visits,opener,
        *relative(metric),*relative(raw),metric*same,words*same,visits*same,opener*same,
        np.maximum(metric-.5,0),np.maximum(metric-.7,0),np.maximum(words-.35,0),np.maximum(visits-.6,0),
        np.maximum(raw-.6,0),np.minimum(2*visits,1)*np.maximum(metric,0),np.sqrt(words)*np.maximum(metric,0)
    ]).astype('float32')


def cache_train(directory, work):
    pairs_path=directory/'decoder-train.bin'
    windows_path=directory/'decoder-windows.jsonl'
    raw=np.memmap(pairs_path,dtype='<f4',mode='r').reshape(-1,11)
    out=np.lib.format.open_memmap(work/'decoder-features.npy','w+',np.float32,shape=(len(raw),WIDTH))
    y=np.empty(len(raw),np.float32)
    family=np.empty(len(raw),np.int32)
    seen={};next_start=0
    with windows_path.open() as stream:
        for line in stream:
            win=json.loads(line);name=win['versionId'];start=win['start'];end=start+win['count']
            if name in seen or '-train-' not in name or start!=next_start:raise ValueError('Incomplete or non-training rows.')
            seen[name]=win['name'];next_start=end
            edges=raw[start:end];n=len(win['labels'])
            i,j=edges[:,:2].astype(np.int32).T
            groups=np.array(win['labels'])
            truth=(groups[i]>=0)&(groups[i]==groups[j])
            if not np.array_equal(truth,edges[:,10].astype(bool)):raise ValueError(f'Wrong grouping labels in {name}.')
            out[start:end]=features(edges,n)
            y[start:end]=truth
            family[start:end]=int(win['name']=='transfer-email')
    if next_start!=len(raw) or Counter(seen.values())!={'transfer-general':10000,'transfer-email':2000}:
        raise ValueError('The fit must process all 12,000 new training windows.')
    out.flush()
    meta={'windows':dict(Counter(seen.values())),'edges':len(raw),'positive_edges':int(y.sum()),
          'window_ids_sha256':hashlib.sha256(('\n'.join(sorted(seen))+'\n').encode()).hexdigest(),
          'raw_edge_sha256':digest(pairs_path),'raw_manifests_sha256':digest(windows_path)}
    return out,y,family,meta


def fit(x,y,family,confidence_scale=1.,ridge_fraction=.0003):
    # Ridge-regularized logistic regression via streamed Newton steps. Every
    # pair contributes to each objective, score vector and Hessian update.
    coefficients=np.zeros(WIDTH)
    penalty=np.eye(WIDTH)*(len(x)*ridge_fraction)
    penalty[0,0]=.01
    steps=[]
    for _ in range(16):
        hessian=penalty.copy()
        gradient=-(penalty@coefficients)
        used=0
        for start in range(0,len(x),16384):
            stop=min(start+16384,len(x));z=np.asarray(x[start:stop],dtype=np.float64)
            target=y[start:stop]
            w=1.+2.*family[start:stop]
            if confidence_scale < 1:
                # Keep the features describing agreement on related and unrelated
                # pairs from overfitting nearly perfect in-sample category scores.
                z[:,[1,2,3,15,16,17,18]]*=confidence_scale
            prob=1/(1+np.exp(-np.clip(z@coefficients,-30,30)))
            hessian+=z.T@((w*prob*(1-prob))[:,None]*z)
            gradient+=z.T@(w*(target-prob))
            used+=len(z)
        delta=np.linalg.solve(hessian,gradient)
        coefficients+=delta
        steps.append({'edges':used,'step_norm':round(float(np.linalg.norm(delta)),9)})
        if np.linalg.norm(delta)<1e-5:break
    # Fold the training rescaling into the runtime coefficients. It acts as a
    # stronger ridge prior on potentially overconfident class-agreement terms.
    coefficients[[1,2,3,15,16,17,18]]*=confidence_scale
    return coefficients,steps


def validation_windows(path):
    data=json.loads(path.read_text());result=[]
    for win in data:
        rows=np.array(win['feats']);labels=np.array(win['labels'])
        if win['name'] not in FAMILIES:raise ValueError('Unexpected validation partition.')
        i,j=rows[:,:2].astype(np.int32).T
        result.append((win['name'],labels,i,j,features(rows,len(labels))))
    return result


def merge_records(validation, coefficients):
    # Build each complete average-link tree once; every cut reuses merge counts.
    result={f:[] for f in FAMILIES}
    positives=Counter()
    for family,gold,i,j,x in validation:
        n=len(gold);score=np.full((n,n),-np.inf)
        score[i,j]=score[j,i]=np.clip(x@coefficients,-6,6)
        groups=[{k} for k in range(n)]
        positives[family]+=int(np.sum((gold[i]>=0)&(gold[i]==gold[j])))
        for _ in range(n-1):
            a,b=np.unravel_index(np.argmax(score),score.shape)
            if a<b:a,b=b,a
            conf=score[a,b]
            if conf < -3:break
            A,B=groups[a],groups[b]
            true=sum(gold[l]>=0 and gold[l]==gold[r] for l in A for r in B)
            result[family].append((conf,true,len(A)*len(B)-true))
            with np.errstate(invalid='ignore'):
                merged=(len(A)*score[a]+len(B)*score[b])/(len(A)+len(B))
            score[:,b]=score[b,:]=merged
            score[:,a]=score[a,:]=-np.inf;score[b,b]=-np.inf
            B.update(A);groups[a]=set()
    return {f:np.array(v) for f,v in result.items()},positives


def rates(records, positives, cutoff):
    result={}
    for f,tree in records.items():
        t=tree[tree[:,0]>cutoff]
        tp,fp=t[:,1:].sum(0).astype(int);fn=positives[f]-tp
        result[f]={'precision':round(float(tp/max(1,tp+fp)),6),'recall':round(float(tp/max(1,tp+fn)),6),
                   'tp':int(tp),'fp':int(fp),'fn':int(fn)}
    return result


def export(path,coefficients,cutoff):
    code=(HERE/'decoder-runtime.js.in').read_text()
    code=code.replace('__COEFFICIENTS__',json.dumps(np.round(coefficients,8).tolist(),separators=(',',':')))
    attachment = json.loads((HERE/'checkpoints'/'sparse-attachment.json').read_text())
    code = code.replace('__ATTACHMENT_COEFFICIENTS__', json.dumps(attachment['coefficients'], separators=(',', ':')))
    code = code.replace('__ATTACHMENT_CUTOFF__', str(attachment['cutoff']))
    code = code.replace('__ATTACHMENT_MARGIN__', str(attachment['minimum_margin']))
    path.write_text(code.replace('__CUTOFF__',str(round(cutoff,6))))


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--features',type=Path,required=True)
    p.add_argument('--validation',type=Path,required=True)
    p.add_argument('--work',type=Path,required=True)
    p.add_argument('--output',type=Path,default=ROOT/'vendor/minilm/purpose-decoder.js')
    p.add_argument('--report',type=Path,default=HERE/'transfer-decoder-results.json')
    args=p.parse_args();args.work.mkdir(parents=True,exist_ok=True)
    x,y,family,coverage=cache_train(args.features,args.work)
    print('Training coverage',coverage,flush=True)
    validation=validation_windows(args.validation)
    best=-1;trials=[]
    for scale in [1.,.33,.1,.04]:
        coefs,steps=fit(x,y,family,confidence_scale=scale)
        trees,positives=merge_records(validation,coefs)
        for threshold in np.arange(-1.2,1.21,.1):
            scores=rates(trees,positives,threshold)
            worst=min(min(z['precision'],z['recall']) for z in scores.values())
            if worst>best:
                best=worst;selected=(coefs.copy(),float(threshold),scores,scale,steps)
        trials.append({'class_confidence_scale':scale,'newton_steps':steps,'best_min_rate_so_far':best})
        print('Validation',scale,best,flush=True)
    coefs,cutoff,scores,scale,steps=selected
    export(args.output,coefs,cutoff)
    report={'selection':'Maximize worst precision/recall of all three validation families. Fixed full-batch train-only regularized logistic coefficients; final diagnostics use independent test windows.',
            'coverage':coverage,'validation_input_sha256':digest(args.validation),'steps':steps,'class_confidence_scale':scale,
            'cutoff':round(cutoff,6),'quantized_coefficient_sha256':digest(args.output),'coefficients':np.round(coefs,8).tolist(),
            'validation':scores,'trials':trials,'feature_extractor_sha256':digest(Path(__file__)),
            'js_template_sha256':digest(HERE/'decoder-runtime.js.in'),
            'sparse_attachment_checkpoint_sha256':digest(HERE/'checkpoints'/'sparse-attachment.json')}
    args.report.write_text(json.dumps(report,indent=2)+'\n')
    print('Frozen',digest(args.output),report['cutoff'],scores,flush=True)


if __name__=='__main__':
    main()
