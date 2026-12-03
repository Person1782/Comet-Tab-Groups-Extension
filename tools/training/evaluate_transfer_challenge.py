"""Evaluate the two frozen metrics on all pairs from reserved human-written synthetic scenes."""
import argparse
import json
from itertools import combinations
from pathlib import Path

import numpy as np

from clean_transfer_embeddings import combined
from generate_transfer import OUT
from train_graph import digest, evaluate_export
from train_transfer_metric import HERE, full_bank, stats
from transfer_embeddings import MODEL, ROOT, VOCAB


def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--work',type=Path,required=True)
    args=ap.parse_args()
    report=json.loads((HERE/'transfer-metric-results.json').read_text())
    if digest(ROOT/'vendor/minilm/purpose-metric.js')!=report['metric_sha256']:raise ValueError('Candidate has changed since selection')
    path=OUT/'handwritten.json'
    challenge=json.loads(path.read_text())
    docs=[dict(d,text=combined(d)) for d in challenge['documents']]
    by_id={d['id']:i for i,d in enumerate(docs)}
    bank=evaluate_export(MODEL,VOCAB,docs,range(len(docs)),4)
    learned=full_bank(bank,np.load(args.work/'selected-weight.npy'))
    labels=[];scores={'fixed_backbone':[],'trained_metric':[]}
    scenes={}
    for win in challenge['versions']:
        owner={t:g['purpose'] for g in win['groups'] for t in g['tabs']}
        rows=[(by_id[a],by_id[b],int(bool(owner.get(a)) and owner.get(a)==owner.get(b))) for a,b in combinations(win['tabs'],2)]
        ys=np.array([label for _,_,label in rows]);labels.extend(ys.tolist())
        scenes[win['versionId']]={}
        for key,emb,cutoff in [('fixed_backbone',bank,report['baseline']['cutoff']),('trained_metric',learned,report['cutoff'])]:
            ss=np.array([np.dot(emb[i],emb[j]) for i,j,_ in rows])
            scores[key].extend(ss.tolist())
            scenes[win['versionId']][key]=stats(ss,ys,cutoff)
    final={k:stats(np.array(s),np.array(labels),report['cutoff'] if k=='trained_metric' else report['baseline']['cutoff']) for k,s in scores.items()}
    out={'windows':len(scenes),'tabs':len(docs),'pairs':len(labels),'challenge_sha256':digest(path),'metric_sha256':report['metric_sha256'],
         'comparison':final,'by_window':scenes,'method':'All unordered pairs including ungrouped singletons; frozen validation thresholds. All examples are synthetic.'}
    (HERE/'transfer-handwritten-results.json').write_text(json.dumps(out,indent=2)+'\n')
    print(final,flush=True)

if __name__=='__main__':
    main()
