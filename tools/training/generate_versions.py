"""Generate independently scored multi-task browsing windows over the frozen tab corpus."""
import argparse
import gzip
import hashlib
import json
import random
from collections import Counter, defaultdict
from itertools import combinations
from pathlib import Path

from generate_corpus import AMBIGUOUS
from corpus_catalog import SCENARIOS

ROOT = Path(__file__).parent / "data"
SIZES = {"train": 10000, "validation": 1000, "test": 1000}
SEED = 20261204
DISPLAY = {
    "world-history": "History", "english-class": "English", "assigned-reading": "Reading",
    "leisure-books": "Outside reading", "reading-club": "Book club", "math": "Math",
    "biology": "Biology", "chemistry": "Chemistry", "physics": "Physics", "spanish": "Spanish",
    "economics": "Economics", "programming-course": "Computer science", "hackathons": "Hackathons",
    "tech-meetups": "Technology meetups", "concerts": "Concerts", "weddings": "Wedding planning",
    "grocery-run": "Shopping · Groceries", "home-furniture": "Shopping · Home", "clothing": "Shopping · Clothing",
    "consumer-electronics": "Shopping · Electronics", "gift-shopping": "Shopping · Gifts",
    "vex-robot": "VEX robotics", "conrad-optics": "Wearable optics", "track-team": "Track team",
    "soccer": "Soccer", "basketball": "Basketball", "swimming": "Swimming", "ceramics": "Ceramics",
    "stage-production": "Theater production", "debate": "Debate", "woodworking": "Woodworking",
    "gardening": "Gardening", "meal-planning": "Cooking", "travel": "Travel", "hiking": "Hiking",
    "video-games": "Games", "film-night": "Film", "software-maintenance": "Software development",
    "research-lab": "Research", "job-search": "Job applications", "budgeting": "Budgeting",
    "photography": "Photography", "browser-help": "Browser support", "life-hacks": "Household tips",
}
# Plausible neighboring tasks in a single window. Every generated window has
# at least one of these confusable task pairs; additional tasks vary freely.
CONFUSERS = [
    ["world-history", "browser-help", "english-class", "assigned-reading"],
    ["english-class", "assigned-reading", "leisure-books", "reading-club"],
    ["hackathons", "tech-meetups", "programming-course", "life-hacks", "software-maintenance"],
    ["hackathons", "concerts", "job-search", "debate", "tech-meetups"],
    ["vex-robot", "conrad-optics", "consumer-electronics", "photography", "woodworking"],
    ["vex-robot", "hiking", "stage-production", "gardening"],
    ["swimming", "soccer", "basketball", "track-team", "clothing"],
    ["biology", "chemistry", "physics", "research-lab", "math"],
    ["world-history", "economics", "debate", "spanish"],
    ["weddings", "gift-shopping", "clothing", "photography", "concerts"],
    ["home-furniture", "woodworking", "budgeting", "consumer-electronics"],
    ["grocery-run", "meal-planning", "gardening", "gift-shopping"],
    ["travel", "hiking", "concerts", "budgeting", "photography"],
    ["stage-production", "film-night", "concerts", "ceramics"],
    ["software-maintenance", "programming-course", "video-games", "browser-help"],
    ["job-search", "research-lab", "hackathons", "tech-meetups"],
]
STATES = ["freshly-opened", "focused-session", "switching-tasks", "returning-after-a-break"]

def json_line(value):
    return (json.dumps(value, separators=(",", ":"), ensure_ascii=False) + "\n").encode()

def read(path):
    with gzip.open(path, "rt", encoding="utf-8") as stream:
        yield from map(json.loads, stream)

def write(path, data):
    digest = hashlib.sha256()
    with path.open("wb") as raw, gzip.GzipFile(filename="", fileobj=raw, mode="wb", compresslevel=6, mtime=0) as out:
        for row in data:
            line = json_line(row)
            digest.update(line)
            out.write(line)
    return digest.hexdigest()

def purpose(key):
    return "math" if key in {"algebra", "calculus", "statistics"} else key

def digest_ids(ids):
    return hashlib.sha256(json_line(sorted(ids))).hexdigest()

def key(a, b):
    return (a,b) if a < b else (b,a)

def simulate(tabs, groups, distractors, contextual, state, rng):
    owner = {d: label for label, ds in groups.items() for d in ds}
    group_keys = list(groups)
    memory = {d: rng.choice([25, 50, 180, 720, 3000, 7000]) + rng.randint(0,15) for d in tabs}
    if state == "freshly-opened":
        memory = {d: rng.randint(0, 12) for d in tabs}
    waves = {"freshly-opened":(0, 1), "focused-session":(3, 6), "switching-tasks":(5, 10),
             "returning-after-a-break":(3,6)}[state]
    sequence = []
    for wave in range(rng.randint(*waves)):
        if state == "focused-session" and rng.random() < .75:
            group = group_keys[0]
        else:
            group = rng.choice(group_keys)
        if wave and distractors and rng.random() < .33:
            sequence.append(rng.choice(distractors))
        for _ in range(rng.randint(2, 8)):
            c = rng.choice(groups[group])
            if not sequence or c != sequence[-1]:
                sequence.append(c)
    if contextual:
        shared = contextual[0]
        candidates = [d for d in groups[owner[shared]] if d != shared]
        anchor = rng.choice(candidates)
        for _ in range(rng.randint(3, 6)):
            sequence.extend([anchor, shared])
    visits = Counter(sequence)
    switches = Counter(key(a,b) for a,b in zip(sequence,sequence[1:]) if a != b)
    ago = rng.randint(120,1200) if state == "returning-after-a-break" else 0
    for d in reversed(sequence):
        memory[d] = min(memory[d], ago)
        ago += rng.randint(1,6)
    openers = {}
    order = rng.sample(tabs, len(tabs))
    for i, child in enumerate(order[1:], 1):
        options = [d for d in order[:i] if owner.get(d) and owner.get(d) == owner.get(child)]
        if options and rng.random() < .27:
            parent = rng.choice(options)
        elif rng.random() < .07:
            parent = rng.choice(order[:i])
        else:
            continue
        openers[key(parent,child)] = (parent,child)
    edges = []
    lookup = {}
    for pair in sorted(set(openers).union(switches)):
        a,b = openers.get(pair,pair)
        info = {"switches":switches[pair], "opener":pair in openers}
        lookup[pair] = info
        edges.append(dict(a=a,b=b,**info))
    return {"visits":dict(sorted(visits.items())), "lastAccessMinutes":memory, "edges":edges}, lookup

def generate(source):
    docs = {d["id"]:d for d in read(source/"documents.jsonl.gz") if d["split"] in SIZES}
    # Require actual topical detail in any document used as text supervision.
    vocabulary = {}
    for line in SCENARIOS.splitlines():
        name, _, _, *inventories = line.split("|")
        for split, phrases in zip(SIZES, inventories):
            vocabulary[split, name] = phrases.lower().split(";")
    seen_pairs = {key(p["a"],p["b"]) for p in read(source/"pairs.jsonl.gz")}
    semantic_mixes = set()
    signatures = set()
    versions = []
    output_pairs = []
    purpose_keys = sorted(DISPLAY)
    neighbors = {p: sorted({q for group in CONFUSERS if p in group for q in group if q != p}) for p in purpose_keys}
    assert all(neighbors.values())
    for si, (split, size) in enumerate(SIZES.items()):
        rng = random.Random(SEED + si)
        pools = defaultdict(list)
        by_host = defaultdict(lambda:defaultdict(list))
        ambiguous = {}
        allowed = {s.split("|")[0].lower():[purpose(p) for p in s.split("|")[1].split(",")] for s in AMBIGUOUS[split]}
        for d in docs.values():
            if d["split"] != split: continue
            if d["projectId"] is None:
                ambiguous[d["id"]] = allowed[d["title"].lower()]
                continue
            if not any(term in d["text"].lower() for term in vocabulary[split,d["projectId"]]):
                continue
            p = purpose(d["projectId"])
            pools[p].append(d["id"])
            by_host[p][d["host"]].append(d["id"])
        assert set(pools) == set(purpose_keys)
        n = 0
        focus_rotation = []
        while n < size:
            if not focus_rotation:
                focus_rotation = rng.sample(purpose_keys,len(purpose_keys))
            lead = focus_rotation[-1]
            confuser = rng.choice(neighbors[lead])
            num_groups = rng.choice([3,4,4,5,5,6])
            choices = [lead,confuser] + rng.sample([p for p in purpose_keys if p not in {lead,confuser}], num_groups-2)
            mix = tuple(sorted(choices))
            if mix in semantic_mixes: continue
            common_hosts = sorted(set(by_host[lead]).intersection(by_host[confuser]))
            host = rng.choice(common_hosts)
            anchor = rng.choice(by_host[lead][host])
            lookalike = rng.choice(by_host[confuser][host])
            groups = {}
            for p in choices:
                start = anchor if p==lead else lookalike if p==confuser else rng.choice(pools[p])
                # Include two sites in each group. Across groups, the lead and
                # its confuser deliberately have a tab from the same site.
                other = rng.choice(pools[p])
                while docs[other]["host"] == docs[start]["host"]:
                    other = rng.choice(pools[p])
                ds = [start, other]
                count = rng.choice([2,3,3,4,4,5])
                while len(ds) < count:
                    item = rng.choice(pools[p])
                    if item not in ds:
                        ds.append(item)
                groups[p] = ds
            distractor_purposes = rng.sample([p for p in purpose_keys if p not in choices], rng.randint(1,3))
            distractors = [rng.choice(pools[p]) for p in distractor_purposes]
            tabs = [d for ds in groups.values() for d in ds] + distractors
            scorable = list(tabs)
            state = rng.choice(STATES)
            contextual = []
            eligible = [(d,p) for d,ps in ambiguous.items() for p in ps if p in groups]
            if eligible and rng.random()<.48:
                d,p = rng.choice(eligible)
                tabs.append(d)
                if state != "freshly-opened":
                    contextual.append(d)
                    groups[p].append(d)
                else:
                    distractors.append(d)
            signature = digest_ids(tabs)
            if signature in signatures: continue
            owner = {d:p for p,ds in groups.items() for d in ds}
            positive = defaultdict(list)
            negative = []
            for a,b in combinations(scorable,2):
                if key(a,b) in seen_pairs: continue
                if owner.get(a) and owner.get(a)==owner.get(b):
                    positive[owner[a]].append(key(a,b))
                else:
                    negative.append(key(a,b))
            if any(not positive[p] for p in choices) or sum(map(len,positive.values()))<6: continue
            chosen = []
            for p in choices:
                options = positive[p]
                cross = [pair for pair in options if docs[pair[0]]["host"] != docs[pair[1]]["host"]]
                pair = rng.choice(cross or options)
                options.remove(pair)
                chosen.append((pair,1,"version_shared_purpose"))
            options = [pair for pool in positive.values() for pair in pool]
            for pair in rng.sample(options,6-len(chosen)):
                chosen.append((pair,1,"version_shared_purpose"))
            if key(anchor,lookalike) not in negative: continue
            forced = key(anchor,lookalike)
            negative.remove(forced)
            chosen.append((forced,0,"version_same_host_confuser"))
            for kind,test in [
                ("version_distractor",lambda a,b:a in distractors or b in distractors),
                ("version_neighboring_tasks",lambda a,b:owner.get(b) in neighbors.get(owner.get(a),[])),
                ("version_same_host",lambda a,b:docs[a]["host"]==docs[b]["host"]),
                ("version_same_format",lambda a,b:docs[a]["pageType"]==docs[b]["pageType"]),
                ("version_different_purpose",lambda a,b:True),
            ]:
                preferred = [pair for pair in negative if test(*pair)]
                pair = rng.choice(preferred or negative)
                negative.remove(pair)
                chosen.append((pair,0,kind if preferred else "version_different_purpose"))
            rng.shuffle(tabs)
            activity, plot = simulate(tabs,groups,distractors,contextual,state,rng)
            vid = f"{split}-{n+1:05d}"
            versions.append(dict(versionId=vid,split=split,signature=signature,state=state,tabs=tabs,
                                 groups=[{"purpose":p,"label":DISPLAY[p],"tabs":ds} for p,ds in groups.items()],
                                 distractors=distractors,contextual=contextual,activity=activity))
            rng.shuffle(chosen)
            for pair,label,kind in chosen:
                seen_pairs.add(pair)
                output_pairs.append(dict(versionId=vid,split=split,a=pair[0],b=pair[1],label=label,kind=kind,
                                         usage=plot.get(pair,{"switches":0,"opener":False})))
            semantic_mixes.add(mix)
            signatures.add(signature)
            focus_rotation.pop()
            n += 1
    return docs,versions,output_pairs

def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--output", type=Path, default=ROOT)
    args=ap.parse_args()
    args.output.mkdir(exist_ok=True,parents=True)
    docs,versions,pairs = generate(ROOT)
    files = {f:write(args.output/f,rows) for f,rows in (("versions.jsonl.gz",versions),("versions-pairs.jsonl.gz",pairs))}
    counts = {}
    for name in SIZES:
        windows=[v for v in versions if v["split"]==name]
        labels=[r for r in pairs if r["split"]==name]
        counts[name] = dict(versions=len(windows),distinctTabSets=len({v["signature"] for v in windows}),
                            distinctTaskCombinations=len({tuple(sorted(g["purpose"] for g in v["groups"])) for v in windows}),
                            distinctDocuments=len({d for v in windows for d in v["tabs"]}),
                            groups=dict(sorted(Counter(len(v["groups"]) for v in windows).items())),
                            tabCountRange=[min(len(v["tabs"]) for v in windows),max(len(v["tabs"]) for v in windows)],
                            states=dict(sorted(Counter(v["state"] for v in windows).items())),
                            pairs=len(labels),positive=sum(r["label"] for r in labels),
                            usageOnlyTabs=sum(len(v["contextual"]) for v in windows),
                            sameHostNegative=sum(not r["label"] and docs[r["a"]]["host"]==docs[r["b"]]["host"] for r in labels),
                            crossHostPositive=sum(r["label"] and docs[r["a"]]["host"]!=docs[r["b"]]["host"] for r in labels))
    summary={"schemaVersion":1,"seed":SEED,"counts":counts,"uncompressedSha256":files,
             "sourceDocumentsGzipSha256":hashlib.sha256((ROOT/"documents.jsonl.gz").read_bytes()).hexdigest()}
    (args.output/"versions-counts.json").write_text(json.dumps(summary,indent=2)+"\n")
    print(json.dumps(counts))

if __name__=="__main__":
    main()
