"""Replace open-thread vectors with the subject and active message used by the organizer."""
import argparse
import hashlib
import json
from pathlib import Path

import numpy as np

from generate_transfer import OUT, read
from train_graph import digest, evaluate_export
from transfer_embeddings import MODEL, MODEL_SHA, VOCAB


def combined(doc):
    title=(doc.get('subject') or doc['title']).strip()[:210]
    body=doc['body'].strip()[:1250]
    return title+('. '+body if body else '')


def line_hash(lines):
    h=hashlib.sha256()
    for line in lines:h.update((line+'\n').encode())
    return h.hexdigest()


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--work',type=Path,required=True)
    p.add_argument('--threads',type=int,default=4)
    args=p.parse_args()
    docs=list(read(OUT/'documents.jsonl.gz'))
    raw=json.loads((args.work/'bank.json').read_text())
    if raw['documents_sha256']!=digest(OUT/'documents.jsonl.gz') or raw['model_sha256']!=MODEL_SHA or raw['embeddings_sha256']!=digest(args.work/'bank.npy'):
        raise ValueError('Base cache does not match the source data or model')
    bank=np.load(args.work/'bank.npy')
    changed=[i for i,d in enumerate(docs) if combined(d)!=d['text']]
    replace=[dict(docs[i],text=combined(docs[i])) for i in changed]
    bank[changed]=evaluate_export(MODEL,VOCAB,replace,range(len(replace)),args.threads)
    fp=args.work/'clean-bank.npy'
    tmp=args.work/'clean-bank.partial.npy'
    np.save(tmp,bank);tmp.replace(fp)
    info={**raw,'changed_rows':len(changed),'embeddings_sha256':digest(fp),
          'input_texts_sha256':line_hash(combined(d) for d in docs),'ordered_ids_sha256':line_hash(d['id'] for d in docs)}
    (args.work/'clean-bank.json').write_text(json.dumps(info,indent=2)+'\n')
    print(info,flush=True)

if __name__=='__main__':
    main()
