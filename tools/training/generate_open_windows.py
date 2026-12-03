"""Build the local open-purpose training and development windows from fictional source descriptions."""
import argparse
from collections import defaultdict
import gzip
import json
from pathlib import Path
import random

HERE = Path(__file__).resolve().parent
DEFAULT = HERE / "data/open"
MAIL_TITLES = ["Re: quick question","Following up","The thing we discussed","Fwd: Monday","One more thing",
    "Before next week","Confirming","Re: update on this","Re: next steps","A note from today","Conversation","For our records"]
WEB_TITLES = ["Field report","Documentation","Project notes","Reference guide","From the archive",
    "A closer look","Background reading","Materials and methods"]
SIZES = {"train-authors":2800, "train-tasks":1800, "dev-authors":320, "dev-tasks":420}


def write_rows(file, rows):
    lines = "".join(json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n" for row in rows)
    file.write_bytes(gzip.compress(lines.encode(), compresslevel=9, mtime=0))


def generate(out):
    rng = random.Random(981277)
    docs = []
    tasks = defaultdict(lambda: defaultdict(list))
    domains = {}

    def add(split, topic, domain, title, body, mail):
        i = len(docs)
        domains[topic] = domain
        if mail:
            url = f"https://mail.google.com/mail/u/0/#inbox/A{681335+i}"
            title += " – group@example.invalid – Gmail"
        else:
            host = rng.choice(["fieldnotes","handbook","guide","library","docs","research","catalog"])
            url = f"https://{host}.example/documents/{6734112+i}"
        docs.append(dict(docId=i,topic=topic,split=split,family=domain,mail=mail,title=title,body=body,url=url))
        tasks[split][topic].append(i)

    for line in (DEFAULT / "independent-projects.txt").read_text().splitlines():
        if not line or line.startswith("#"):
            continue
        split, family, topic, *descriptions = line.split("|")
        assert len(descriptions) == 5
        for i, body in enumerate(descriptions):
            mail = i >= 3
            title = rng.choice(MAIL_TITLES if mail else WEB_TITLES) if mail or rng.random()<.55 else body.rstrip(".").split(".")[0][:70]
            add(split+"-tasks", topic, family, title, body, mail)

    catalog = [json.loads(line) for line in (HERE / "purpose_examples.jsonl").read_text().splitlines()]
    purposes = sorted(row["purpose"] for row in catalog)
    rng.shuffle(purposes)
    held = set(purposes[:15])
    for row in catalog:
        topic = row["purpose"]
        split = "dev-authors" if topic in held else "train-authors"
        for field in ("description","examples","definitions","activities","correspondence"):
            content = row[field] if isinstance(row[field], list) else [row[field]]
            for i, body in enumerate(content):
                mail = field=="correspondence" or (field=="activities" and i%4 in [0,2])
                title = rng.choice(MAIL_TITLES if mail else WEB_TITLES) if mail or rng.random()<.6 else body.rstrip(".")[:72]
                add(split,topic,row["name"],title,body,mail)

    def windows(split, count):
        candidates = tasks[split]
        keys = list(candidates)
        seen, result = set(), []
        while len(result) < count:
            wanted = rng.randint(3,6)
            first = rng.choice(keys)
            siblings = [k for k in keys if k!=first and domains[k]==domains[first]]
            selection = [first]
            if siblings and rng.random()<.85:
                selection.append(rng.choice(siblings))
            selection += rng.sample([k for k in keys if k not in selection], wanted-len(selection))
            ids, links = [], []
            usage = 0 if rng.random()<.65 else rng.choice([1,2])
            absent = rng.choice([0,0,1,1,2])
            web_only = rng.randrange(wanted) if rng.random()<.48 else -1
            for z, topic in enumerate(selection):
                mail = [i for i in candidates[topic] if docs[i]["mail"]]
                refs = [i for i in candidates[topic] if not docs[i]["mail"]]
                members = rng.sample(mail,min(len(mail), rng.choice([1,1,2]))) if z!=web_only else []
                if z>=absent or z==web_only:
                    members += rng.sample(refs,min(len(refs),rng.choice([1,2,2,3])))
                ids.extend(members)
                for i in range(1,len(members)):
                    if usage and rng.random() < (.3 if usage==1 else .8):
                        links.append([members[i],rng.choice(members[:i]),rng.choice([1,2,4,6]),rng.random()<.3])
            if len(ids)<4:
                continue
            if usage and rng.random()<.3:
                links.append([*rng.sample(ids,2),1,False])
            signature = tuple(sorted(ids))
            if signature in seen:
                continue
            seen.add(signature)
            rng.shuffle(ids)
            result.append(dict(name=split,docs=ids,edges=links,usage=usage))
        return result

    out.mkdir(parents=True, exist_ok=True)
    write_rows(out / "documents.jsonl.gz", docs)
    for split, count in SIZES.items():
        write_rows(out / (split+".jsonl.gz"), windows(split,count))


if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=DEFAULT)
    generate(parser.parse_args().output)
