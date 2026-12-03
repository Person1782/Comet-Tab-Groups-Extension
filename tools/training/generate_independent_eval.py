"""Reconstruct the manually authored independent release bank with the original fixed sampling order."""
from collections import defaultdict
import gzip
import hashlib
import json
from pathlib import Path
import random
import re
import unicodedata

DATA = Path(__file__).resolve().parent / "data"
BANK = DATA / "independent"


def digest(*parts):
    return hashlib.sha256("|".join(map(str, parts)).encode()).hexdigest()


def packed(records):
    return json.dumps(records, ensure_ascii=False, separators=(",", ":")).encode()


def read_concepts():
    concepts = {}
    for line in (BANK / "concepts.txt").read_text().splitlines():
        if line.startswith("# "):
            key, _, _ = line[2:].split("|")
            assert key not in concepts
            concepts[key] = []
        elif line:
            card = line.split("|")
            assert len(card) == 4 and all(len(value) >= 6 for value in card)
            concepts[key].append(card)
    assert len(concepts) == 40 and all(len(cards) == 4 for cards in concepts.values())
    return concepts


def render_page(layout, card, topic, leaf, mail, index, shared_host, seed, rng):
    subject, message, heading, body = card
    if mail:
        generic = rng.random() < .21
        title = rng.choice(layout["mail_neutral"]) if generic else subject
        if not generic and not title.lower().startswith(("re:", "fwd:")) and rng.random() < .15:
            title = "Re: " + title
        url = "https://mail.google.com/mail/u/0/#inbox/" + digest("thread", seed, leaf, topic)[:16]
        excerpt = title + " " + message
        title += " - Gmail"
    else:
        generic = rng.random() < .24
        title = rng.choice(layout["general_neutral"]) if generic else heading
        host = shared_host if index % 4 == 2 else rng.choice(layout["hosts"])
        token = digest("page", seed, topic, leaf)[:16]
        path = "/document/d/" + token + "/edit" if host == "docs.google.com" else "/view/" + token
        url = "https://" + host + path
        excerpt = body
    source = f"{topic}.{leaf}." + ("m" if mail else "p")
    return dict(src=source, title=title, pageContent=excerpt, url=url, tag=topic, mail=mail)


def add_controls(records, layout, family, index, seed, rng):
    used = {row["src"] for row in records}
    for offset in range(1 + int(index % 3 == 0)):
        mail = family == "gmail" and offset == 0
        options = layout["negative" if mail else "negative_sites"]
        choice = rng.randrange(len(options))
        title, excerpt = options[choice]
        key = ("s.m" if mail else "s.p") + str(choice)
        if key in used:
            continue
        if mail:
            url = "https://mail.google.com/mail/u/0/#inbox/" + digest(seed, key)[:16]
            excerpt = title + " " + excerpt
            title += " - Gmail"
        elif title in ("Inbox", "Starred"):
            url = "https://mail.google.com/mail/u/0/#" + title.lower()
            title += " - Gmail"
        else:
            url = "https://" + rng.choice(layout["hosts"]) + "/view/" + digest(seed, key)[:16]
        records.append(dict(src=key, title=title, pageContent=excerpt, url=url, tag=None, mail=mail))
        used.add(key)


def make_window(layout, concepts, family, index):
    seed = int(digest("sealed-first-click-v1", family, index)[:16], 16)
    rng = random.Random(seed)
    pair = layout["twins"][index % len(layout["twins"])].split()
    extras = rng.sample(sorted(set(concepts) - set(pair)), 2)
    topics = pair + extras[:rng.choices([0, 1, 2], weights=[.25, .58, .17])[0]]
    shared_host = rng.choice(layout["hosts"])
    records = []
    for position, topic in enumerate(topics):
        count = rng.choices([2, 3, 4], weights=[.19, .52, .29])[0]
        leaves = rng.sample(range(4), count)
        if family == "gmail":
            mail_count = rng.choice([1, 1, 2]) if count >= 3 else 1
        else:
            mail_count = int(index % 4 == 0 and position == 1)
        mails = set(rng.sample(range(count), mail_count))
        for i, leaf in enumerate(leaves):
            records.append(render_page(layout, concepts[topic][leaf], topic, leaf, i in mails,
                                       index, shared_host, seed, rng))
    add_controls(records, layout, family, index, seed, rng)
    rng.shuffle(records)
    by_topic = defaultdict(list)
    usage = {"edges": {}, "visits": {}, "recent": {}}
    tabs = []
    for tab_id, row in enumerate(records, 1):
        by_topic[row["tag"]].append(tab_id)
        tabs.append(dict(title=row["title"], pageContent=row["pageContent"], url=row["url"],
                         id=tab_id, windowId=1, groupId=-1))
    if index % 5 == 4:
        for topic, members in by_topic.items():
            if topic is None or rng.random() > .55:
                continue
            a, b = rng.sample(members, 2)
            usage["edges"]["%d:%d" % tuple(sorted([a, b]))] = rng.choice([1.35, 2.8, 4.0])
            tabs[b - 1]["openerTabId"] = a
        if index % 10 == 4:
            a = rng.choice(by_topic[topics[0]])
            b = rng.choice(by_topic[topics[1]])
            usage["edges"]["%d:%d" % tuple(sorted([a, b]))] = .65
    assert len(set(tab["url"] for tab in tabs)) == len(tabs)
    return dict(id=f"{family}-{index+1:03d}", family=family,
                input=dict(tabs=tabs, groups=[], usage=usage), truth=[r["tag"] for r in records],
                mail=[r["mail"] for r in records], evidence=[r["src"] for r in records])


def handwritten_windows():
    windows = []
    mail_count = 0
    for line in (BANK / "handwritten.txt").read_text().splitlines():
        if line.startswith("# "):
            windows.append({"name": line[2:], "tabs": []})
            continue
        label, host, title, body = line.split("|", 3)
        tabs = windows[-1]["tabs"]
        mail = host == "mail"
        if mail or host == "inbox":
            mail_count += 1
            route = "#inbox/" + digest("sealed" + str(mail_count))[:16] if mail else "#inbox"
            url = "https://mail.google.com/mail/u/0/" + route
            excerpt = title + " " + body if mail else ""
            title += " - Gmail"
        else:
            url = "https://" + host + "/view/" + str(len(tabs) + 1)
            excerpt = body
        tabs.append(dict(truth=label if label != "X" else None, email=mail, url=url,
                         title=title, pageContent=excerpt))
    for i, window in enumerate(windows):
        random.Random(202701+i).shuffle(window["tabs"])
    return windows


def verify_distinct_sources(concepts, challenge):
    def normalized(value):
        return " ".join(re.findall(r"\w+", unicodedata.normalize("NFKC", value).casefold()))
    source = set()
    for cards in concepts.values():
        for subject, mail, heading, body in cards:
            source.update(map(normalized, [subject + " " + mail, heading + " " + body, mail, body]))
    other = {normalized(tab["pageContent"]) for w in challenge for tab in w["tabs"]}
    for name in ["documents.jsonl.gz", "transfer/documents.jsonl.gz"]:
        with gzip.open(DATA / name, "rt") as stream:
            for row in map(json.loads, stream):
                other.update(map(normalized, [row.get("text", ""), row.get("body", "")]))
    assert source.isdisjoint(other), "Independent material exactly duplicates another bank"


def main():
    manifest = json.loads((BANK / "manifest.json").read_text())
    layout = json.loads((BANK / "layouts.json").read_text())
    concepts = read_concepts()
    challenge = handwritten_windows()
    verify_distinct_sources(concepts, challenge)
    cases = [make_window(layout, concepts, fam, i) for fam in ("gmail", "general") for i in range(200)]
    assert len({tuple(sorted(w["evidence"])) for w in cases}) == len(cases)
    for name, data, checksum in [("cases", cases, manifest["benchmark_sha256"]),
                                 ("handwritten", challenge, manifest["separate_handwritten_sha256"])]:
        payload = packed(data)
        assert hashlib.sha256(payload).hexdigest() == checksum, f"Changed frozen {name} bank"
        with (BANK / (name + ".json.gz")).open("wb") as target:
            with gzip.GzipFile(filename="", fileobj=target, mode="wb", mtime=0) as encoded:
                encoded.write(payload)
        print(f"{len(data)} {name} windows verified ({checksum})")


if __name__ == "__main__":
    main()
