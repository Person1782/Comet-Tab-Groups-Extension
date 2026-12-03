"""Audit the relationship of new window supervision to the two earlier corpora."""
import json
from collections import Counter
from itertools import combinations

from generate_transfer import COUNTS, OUT, ROOT, SPLITS, canon, digest_ids, key, read


def main():
    docs={d['id']:d for d in read(OUT/'documents.jsonl.gz')}
    old_pairs={key(p['a'],p['b']) for stem in ['pairs','versions-pairs'] for p in read(ROOT/(stem+'.jsonl.gz'))}
    prior=list(read(ROOT/'versions.jsonl.gz'))
    signatures={v['signature'] for v in prior}
    task_sets={tuple(sorted(g['purpose'] for g in v['groups'])) for v in prior}
    versions={}
    counts={s:{f:Counter() for f in ['general','email']} for s in SPLITS}
    for v in read(OUT/'versions.jsonl.gz'):
        tasks=tuple(sorted(g['purpose'] for g in v['groups']))
        sig=digest_ids(v['tabs'])
        assert sig==v['signature'] and sig not in signatures and tasks not in task_sets
        assert v['versionId'] not in versions and all(docs[i]['split']==v['split'] for i in v['tabs'])
        parts={t:g['purpose'] for g in v['groups'] for t in g['tabs']}
        assert len(parts)+len(v['distractors'])==len(set(v['tabs']))==len(v['tabs'])
        vs={t:docs[t] for t in v['tabs']}
        thread_purposes={parts[t] for t,d in vs.items() if d['pageType']=='email'}
        c=counts[v['split']][v['family']]
        c['versions']+=1
        c['cross_project_threads_in_same_window']+=len(thread_purposes)>=2
        c['medical_physics_with_another_medical_purpose']+=('medical-physics' in tasks and any(p in tasks for p in ['clinic-scheduling','imaging','medical-billing','oncology-literature','clinic-admin','personal-wellbeing','radiation-monitoring']))
        if v['family']=='email':
            assert len(thread_purposes)>=2
            assert any(docs[t]['pageType']=='mailbox' for t in v['distractors'])
            for g in v['groups']:
                assert {'email','web'} <= {('email' if docs[t]['pageType']=='email' else 'web') for t in g['tabs']}
        signatures.add(sig);task_sets.add(tasks)
        versions[v['versionId']]=(v['split'],v['family'],parts,set(v['tabs']))
    new_pairs=set(); observed=Counter()
    for p in read(OUT/'versions-pairs.jsonl.gz'):
        name=p['versionId'];s,f,parts,tabs=versions[name];a,b=p['a'],p['b'];edge=key(a,b)
        assert s==p['split'] and f==p['family'] and a!=b and a in tabs and b in tabs
        assert edge not in new_pairs and edge not in old_pairs
        y=p['label']
        assert y==int(parts.get(a) is not None and parts.get(a)==parts.get(b))
        observed[name,y]+=1;new_pairs.add(edge)
        c=counts[s][f];c['pairs']+=1;c['positive' if y==1 else 'negative']+=1
        c['cross_host_positive']+=bool(y and docs[a]['host']!=docs[b]['host'])
        c['same_host_negative']+=bool(not y and docs[a]['host']==docs[b]['host'])
        c['different_thread_negative']+=bool(not y and docs[a]['pageType']==docs[b]['pageType']=='email')
    assert all(observed[n,y]==6 for n in versions for y in (0,1))
    for s,(general,email) in zip(SPLITS,COUNTS):
        assert counts[s]['general']['versions']==general and counts[s]['email']['versions']==email
    overlap={}
    for field in ('title','body','text','subject'):
        subsets=[{canon(d[field]) for d in docs.values() if d['split']==s and d['pageType']=='email'} for s in SPLITS]
        overlap[field]={'__'.join([SPLITS[i],SPLITS[j]]):len(subsets[i]&subsets[j]) for i,j in combinations(range(3),2)}
    assert all(not v for field in overlap.values() for v in field.values())
    # Some distinct training raw account titles normalize to the same pooled text;
    # no normalized email thread is shared between supervised partitions.
    norms={s:{canon((d.get('subject') or d['title'])+'. '+d['body']) for d in docs.values() if d['split']==s} for s in SPLITS}
    overlap_clean={a+'__'+b:len(norms[a]&norms[b]) for a,b in combinations(SPLITS,2)}
    assert not any(overlap_clean.values())
    report={'counts':counts,'documents':len(docs),'thread_documents':dict(Counter(d['split'] for d in docs.values() if d['pageType']=='email')),
            'thread_documents_with_non_english_sentences':dict(Counter(d['split'] for d in docs.values() if d.get('multilingual'))),
            'cross_split_thread_overlap':overlap,'cross_split_combined_input_overlap':overlap_clean,'pairs_in_both_new_and_prior_sources':0,
            'shared_old_new_tab_sets':0,'shared_old_new_purpose_sets':0,
            'distinct_pairs_per_window':{'positive':6,'negative':6},'distinct_new_unordered_pairs':len(new_pairs)}
    (OUT/'audit.json').write_text(json.dumps(report,indent=2)+'\n')
    print('Audited',len(versions),'windows,',len(new_pairs),'distinct unordered supervision pairs',flush=True)


if __name__=='__main__':
    main()
