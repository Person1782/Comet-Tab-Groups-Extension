"""Fit a compact tab-pair scorer from the original training partitions only."""
from functools import lru_cache
import gzip
import itertools
import json
import math
from pathlib import Path
import random
import re
import sys

import numpy as np
from tokenizers import Tokenizer
import torch

HERE = Path(__file__).resolve().parent
TRAINING = HERE.parent
ROOT = TRAINING.parent.parent
sys.path.insert(0, str(TRAINING))
from train_graph import session, inputs, normalize, feed, batches

STOP = set("and our for are next this that the was been from for has what using new with not then these after before some today where were when they their them one two how any you your would might same have while instead just than can".split())
MODEL_ORDER = ["adapted", "foundation", "e5"]


def rows(name):
    with gzip.open(TRAINING / "data" / "open" / (name + ".jsonl.gz"), "rt") as file:
        return [json.loads(line) for line in file]


def training_set():
    docs, index = [], {}
    def add(title, body, mail=False):
        title = re.sub(r"\s*[-–—]\s*[^\s@]+@.*$", "", title).strip()
        record = (title, body.strip(), mail)
        if record not in index:
            index[record] = len(docs)
            docs.append(record)
        return index[record]

    original = rows("documents")
    splits = {}
    for name in ["train-tasks", "train-authors"]:
        windows = []
        for row in rows(name):
            members = [original[i] for i in row["docs"]]
            assert all(d["split"] == name for d in members)
            ids = [add(d["title"], d["body"], d["mail"]) for d in members]
            edges = {tuple(sorted((a,b))): visits for a,b,visits,_ in row["edges"]}
            counts = [edges.get(tuple(sorted(pair)),0) for pair in itertools.combinations(row["docs"],2)]
            windows.append((ids, [d["topic"] for d in members], counts))
        splits[name] = windows
    source = (TRAINING / "web-boundaries" / "sibling-projects.txt").read_text().strip().splitlines()
    groups = {n: [add(*line.split("|")) for line in source[4*n+1:4*n+4]]
              for n in range(len(source)//4) if (n//2)%4 != 2}
    windows = []
    for n in range(400):
        rng = random.Random(n + 2154)
        a = rng.choice(list(groups))
        neighbors = [a, a^1] + rng.sample([i for i in groups if i not in (a,a^1)],3)
        ids, truth = [], []
        for t in neighbors:
            selected = rng.sample(groups[t],rng.choice([1,2,2,3]))
            ids.extend(selected)
            truth.extend([t] * len(selected))
        windows.append((ids, truth, [0] * (len(ids)*(len(ids)-1)//2)))
    splits["train-web"] = windows
    assert len(docs) == len(index)
    return docs, splits


def vectors(docs):
    texts = [title + ". " + body for title,body,_ in docs]
    result = {}
    vocab = str(ROOT / "vendor/minilm/vocab.txt")
    for multi in [False, True]:
        if multi:
            folder = ROOT / "vendor/e5"
            weights = b"".join((folder/f).read_bytes() for f in ["model-part1.bin","model-part2.bin"])
            net = session(weights, 2)
            tokenizer = Tokenizer.from_file(str(folder/"tokenizer.json"))
            tokenizer.no_padding()
            tokenizer.enable_truncation(max_length=96)
            ids = [e.ids for e in tokenizer.encode_batch(["query: "+s for s in texts])]
            outputs = ["last_hidden_state"]
            names = ["e5"]
        else:
            net = session(str(ROOT/"vendor/minilm/model_quantized.onnx"),2)
            ids = inputs(vocab,[dict(text=s) for s in texts])
            outputs = ["last_hidden_state","foundation/last_hidden_state"]
            names = MODEL_ORDER[:2]
        for name in names:
            result[name] = np.zeros((len(docs),384),"f")
        feeds = {i.name for i in net.get_inputs()}
        for batch in batches(ids,range(len(ids)),8):
            f = feed(ids,batch)
            if multi: f["input_ids"][f["attention_mask"]==0] = 1
            for name, hidden in zip(names,net.run(outputs,{k:v for k,v in f.items() if k in feeds})):
                result[name][batch] = normalize((hidden*f["attention_mask"][:,:,None]).sum(1))
    return result


def terms(text):
    return {w[:-1] if len(w)>4 and w.endswith("s") else w
            for w in re.findall(r"[^\W_]{3,}",text.lower()) if w not in STOP}


def fit():
    torch.set_num_threads(2)
    torch.manual_seed(677)
    docs, splits = training_set()
    embedded = vectors(docs)
    centers = []
    vector_views = []
    for key in MODEL_ORDER:
        v = embedded[key]
        mean = v.mean(0)
        centers.append(mean)
        vector_views.extend([v,normalize(v-mean)])
    termsets = [(terms(title),terms(body)) for title,body,_ in docs]

    @lru_cache(maxsize=65536)
    def lexical(a,b):
        t,u = termsets[a]
        v,w = termsets[b]
        def overlap(A,B):
            return len(A&B)/math.sqrt(max(1,len(A)*len(B)))
        return [overlap(t|u,v|w),overlap(t,v),overlap(u,w),max(overlap(t,w),overlap(u,v))]

    def window(item):
        ids,truth,switches = item
        n = len(ids)
        i,j = np.triu_indices(n,1)
        mail = np.array([int(docs[k][2]) for k in ids])
        columns = [mail[i]+mail[j],np.log2(n),np.log1p(np.minimum(8,switches))]
        for view in vector_views:
            v = view[ids]
            mat = v @ v.T
            np.fill_diagonal(mat,-2)
            score = mat[i,j]
            sorted_values = np.sort(mat,axis=1)[:,::-1]
            first = sorted_values[:,0]
            middle = sorted_values[:,min(n-2,(n-1)//2)]
            alternative = np.where(mat>=first[:,None],sorted_values[:,1:2],first[:,None])
            left, right = score-alternative[i,j], score-alternative[j,i]
            shared = np.max(np.minimum(mat[i,:],mat[j,:]),axis=1) if n>2 else score
            if n==2: left=right=np.zeros_like(left)
            columns += [score,np.minimum(left,right),np.maximum(left,right),
                        score-(middle[i]+middle[j])*.5,score-shared]
        columns += np.asarray([lexical(min(ids[a],ids[b]),max(ids[a],ids[b])) for a,b in zip(i,j)]).T.tolist()
        x = np.column_stack([np.broadcast_to(col,len(i)) for col in columns]).astype("f")
        return x,np.asarray([truth[a]==truth[b] for a,b in zip(i,j)])

    rng = np.random.default_rng(990)
    features, targets = [], []
    for name, windows in splits.items():
        data = [window(w) for w in windows]
        x = np.vstack([x for x,_ in data])
        y = np.concatenate([y for _,y in data])
        ids = rng.choice(len(x),min(len(x),50000),replace=False)
        features.append(x[ids])
        targets.append(y[ids])
    x = torch.from_numpy(np.vstack(features))
    y = torch.from_numpy(np.concatenate(targets).astype("f"))
    mean,scale = x.mean(0),x.std(0).clamp(min=.05)
    standardized = ((x-mean)/scale).clamp(-5,5)
    model = torch.nn.Sequential(torch.nn.Linear(x.shape[1],32),torch.nn.Tanh(),torch.nn.Linear(32,1))
    optimizer = torch.optim.AdamW(model.parameters(),lr=.004,weight_decay=.005)
    for _ in range(7):
        for ix in torch.randperm(len(x)).split(1024):
            logits = model(standardized[ix]).ravel()
            loss = torch.nn.functional.binary_cross_entropy_with_logits(logits,y[ix])
            optimizer.zero_grad()
            loss.backward()
            optimizer.step()
    def compact(a):
        if isinstance(a,torch.Tensor): a=a.detach().numpy()
        return np.asarray(a,dtype="f").astype(float).round(7).tolist()
    params = dict(centers=compact(centers),xmean=compact(mean),xscale=compact(scale),
                  w=compact(model[0].weight),b=compact(model[0].bias),
                  v=compact(model[2].weight[0]),a=compact(model[2].bias[0]))
    emit = "globalThis.ConcretePairWeights = "+json.dumps(params,separators=(",",":"))+";\n"
    return emit


if __name__=="__main__":
    Path(sys.argv[1]).write_text(fit())
