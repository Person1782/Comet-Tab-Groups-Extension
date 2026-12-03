"""Cache the exact shipped MiniLM's normalized vectors for synthetic transfer training."""
import argparse
import os
import json
from pathlib import Path

import numpy as np

from generate_transfer import OUT, read
from train_graph import digest, evaluate_export

ROOT = Path(__file__).resolve().parents[2]
MODEL = Path(os.environ.get('COMET_TRAINING_ENCODER', ROOT / 'vendor/minilm/model_quantized.onnx'))
VOCAB = ROOT/'vendor/minilm/vocab.txt'
MODEL_SHA = 'ef8919c21a9c8aced28e60ba912168b8f5b591f2131e772ea0adfb1116aad845'


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--work',type=Path,required=True)
    p.add_argument('--threads',type=int,default=4)
    args=p.parse_args()
    args.work.mkdir(exist_ok=True,parents=True)
    if digest(MODEL)!=MODEL_SHA:raise ValueError('Wrong backing MiniLM checkpoint')
    docs=list(read(OUT/'documents.jsonl.gz'))
    for doc in docs:
        text=doc['title'][:210]+'. '+doc['body'][:1250]
        if text!=doc['text']:raise ValueError(f'Document {doc["id"]} has a different pooled text.')
    bank=evaluate_export(MODEL,VOCAB,docs,range(len(docs)),args.threads)
    tmp=args.work/'bank.partial.npy'
    np.save(tmp,bank)
    tmp.replace(args.work/'bank.npy')
    (args.work/'bank.json').write_text(json.dumps({'rows':len(docs),'documents_sha256':digest(OUT/'documents.jsonl.gz'),'model_sha256':digest(MODEL),'vocab_sha256':digest(VOCAB),'embeddings_sha256':digest(args.work/'bank.npy')},indent=2)+'\n')
    print('Bank ready',len(bank),flush=True)

if __name__=='__main__':
    main()
