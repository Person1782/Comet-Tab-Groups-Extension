"""Build the deterministic blind bank. The same layout accepts other five-passage sibling projects."""
import argparse
from collections import Counter
from dataclasses import dataclass
import gzip
import hashlib
import json
from pathlib import Path
import random
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1]))
from generate_independent_eval import digest, packed

SEED = 347812051
KINDS = ("web", "matched", "unmatched", "mixed")
HOSTS = ("desk", "files", "pages", "shelf", "notebook", "archive")
SUBJECTS = ("Re: one more thing", "Checking before Friday", "Following up", "For our next meeting",
            "Can you check?", "Quick question", "This week's notes", "Re: the sample")


@dataclass(frozen=True)
class Card:
    title: str
    body: str
    topic: int | None
    mail: bool
    language: str
    role: str


def read_projects(directory):
    projects = []
    for section in (directory / "passages.txt").read_text().strip().split("\n\n"):
        name, page1, page2, other_page, mail, other_mail = section.splitlines()
        pages = [Card(*line.split("|"), len(projects), False, "en", "reference") for line in (page1, page2)]
        language, title, body = other_page.split("|")
        pages.append(Card(title, body, len(projects), False, language.lower(), "reference"))
        lang, translation = other_mail.split("|")
        mail_cards = [Card("", mail, len(projects), True, "en", "matched"),
                      Card("", translation, len(projects), True, lang.lower(), "matched")]
        projects.append((name, pages, mail_cards))
    assert len(projects) % 2 == 0
    assert len({name for name, _, _ in projects}) == len(projects)
    return projects


def assemble(directory):
    projects = read_projects(directory)
    controls = [line.split("|") for line in (directory / "controls.txt").read_text().splitlines() if line]
    windows = []
    for duo in range(len(projects) // 2):
        for kind_index, kind in enumerate(KINDS):
            i = len(windows)
            rng = random.Random(SEED + 7253 * i)
            sibling = [2 * duo, 2 * duo + 1]
            extras = [t for t in range(len(projects)) if t not in sibling]
            # Each window has the close pair. Additional purposes, where present,
            # come from different pairs, allowing a missing message to have a plausible neighbor.
            more = rng.choice((0, 1, 1, 2))
            if kind in ("unmatched", "mixed") and duo % 2 == 0:
                more = max(1, more)
            rng.shuffle(extras)
            other = []
            for t in extras:
                if len(other) == more:
                    break
                if (t ^ 1) not in other:
                    other.append(t)
            topics = sibling + other
            mixed_language = (duo + kind_index) % 2 == 1
            selected = []
            first_foreign = rng.choice(topics) if mixed_language else None
            for t in topics:
                pages = projects[t][1]
                selected_pages = pages[:2]
                if mixed_language and (t == first_foreign or rng.random() < .43):
                    selected_pages = [rng.choice(pages[:2]), pages[2]]
                    if rng.random() < .38:
                        selected_pages = pages[:]
                selected.extend(selected_pages)
            if kind in ("matched", "mixed"):
                for t in rng.sample(topics, rng.randint(1, min(2, len(topics)))):
                    selected.append(projects[t][2][int(mixed_language and rng.random() < .65)])
            if kind in ("unmatched", "mixed"):
                absent_siblings = [t ^ 1 for t in other]
                absent = rng.choice(absent_siblings if absent_siblings and duo % 2 == 0
                                    else [t for t in range(len(projects)) if t not in topics])
                msg = projects[absent][2][int(mixed_language and rng.random() < .55)]
                selected.append(Card("", msg.body, None, True, msg.language, "unmatched"))
            for title, body in rng.sample(controls, rng.randint(1, 2)):
                selected.append(Card(title, body, None, False, "en", "singleton"))
            rng.shuffle(selected)
            tabs, truth, mail, roles = [], [], [], []
            host_pool = rng.sample(HOSTS, rng.randint(1, 3))
            labels = topics.copy()
            rng.shuffle(labels)
            for j, card in enumerate(selected, 1):
                opaque = digest("blind-345", SEED, i, j)[:18]
                host = rng.choice(host_pool)
                url = ("https://mail.google.com/mail/u/0/#inbox/" + opaque if card.mail else
                       "https://" + host + ".example/view/" + opaque)
                title = rng.choice(SUBJECTS) + " - workspace@example.invalid - Gmail" if card.mail else card.title
                tabs.append(dict(id=j, windowId=1, groupId=-1, url=url, title=title, pageContent=card.body))
                mail.append(card.mail)
                roles.append(card.role)
                truth.append(None if card.topic is None else labels.index(card.topic))
            style = ("none", "observed", "interrupted")[(duo + kind_index) % 3]
            usage = dict(edges={}, visits={}, recent={})
            if style != "none":
                for tab in tabs:
                    usage["visits"][str(tab["id"])] = rng.randint(1, 8)
                    usage["recent"][str(tab["id"])] = round(rng.uniform(.07, 1), 2)
                def edge(left, right, value):
                    a, b = sorted((left, right))
                    usage["edges"][f"{a}:{b}"] = value
                for label in range(len(topics)):
                    ids = [j for j, assigned in enumerate(truth, 1) if assigned == label]
                    if rng.random() < .77:
                        edge(*rng.sample(ids, 2), rng.randint(1, 5))
                if style == "interrupted":
                    # Switching noise can cross the difficult sibling boundary or land on an interruption.
                    left = rng.choice([j for j, card in enumerate(selected, 1) if card.topic == sibling[0]])
                    right = rng.choice([j for j, card in enumerate(selected, 1) if card.topic == sibling[1]])
                    noise = rng.choice([j for j, card in enumerate(selected, 1) if card.topic is None])
                    edge(left, right, rng.randint(2, 5))
                    edge(left, noise, rng.randint(1, 4))
            windows.append(dict(id=f"blind-{i+1:02}", family=kind, language="mixed" if mixed_language else "en",
                                usageStyle=style, input=dict(tabs=tabs, groups=[], usage=usage), truth=truth,
                                mail=mail, roles=roles))
    return windows


def build(directory):
    cases = assemble(directory)
    assert len(cases) == 48
    assert Counter(w["family"] for w in cases) == {k:12 for k in KINDS}
    assert all("singleton" in w["roles"] and max(Counter(w["truth"]).values()) >= 2 for w in cases)
    signatures = {tuple(sorted(t["pageContent"] for t in w["input"]["tabs"])) for w in cases}
    assert len(signatures) == len(cases)
    sizes = [len(w["truth"]) for w in cases]
    raw = packed(cases)
    sha = lambda x: hashlib.sha256(x).hexdigest()
    freeze = dict(cases_sha256=sha(raw), windows=len(cases), sibling_pairs=len(read_projects(directory)) // 2,
                  tab_appearances=sum(sizes), size_range=[min(sizes), max(sizes)],
                  family_counts=dict(Counter(w["family"] for w in cases)),
                  usage_counts=dict(Counter(w["usageStyle"] for w in cases)),
                  language_counts=dict(Counter(w["language"] for w in cases)),
                  role_counts=dict(Counter(r for w in cases for r in w["roles"])),
                  sources={f:sha((directory/f).read_bytes()) for f in ("passages.txt","controls.txt","generate.py")})
    return raw, freeze


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--write", action="store_true", help="create the initial archive before freezing")
    opts = parser.parse_args()
    raw, freeze = build(HERE)
    archive, manifest = HERE / "cases.json.gz", HERE / "freeze.json"
    if opts.write:
        if archive.exists() or manifest.exists():
            raise SystemExit("The frozen archive already exists. Run without --write to verify it.")
        with archive.open("xb") as out:
            with gzip.GzipFile(filename="", mode="wb", fileobj=out, mtime=0) as stream:
                stream.write(raw)
        manifest.write_text(json.dumps(freeze, indent=2) + "\n")
    else:
        assert gzip.decompress(archive.read_bytes()) == raw
        assert json.loads(manifest.read_text()) == freeze
    print(json.dumps(freeze))
