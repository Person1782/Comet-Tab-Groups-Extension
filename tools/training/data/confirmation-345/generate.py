"""Generate the fixed first-click evaluation windows from independently authored passages."""
from collections import Counter
from pathlib import Path
import gzip
import hashlib
import json
import random

HERE = Path(__file__).parent
HOSTS = ["reference", "docs", "reading", "lab", "files", "notes"]
EXTRAS = [
    ("Ledger", "The credit union statement lists the service fee for last month."),
    ("Pickup slip", "Use the reference on this ticket to collect a repaired coat at the tailor."),
    ("Recipe note", "Fold the egg whites into the chocolate mixture just before baking."),
    ("Bringing a guest", "Add an extra dinner guest to the restaurant reservation for Friday."),
    ("It arrived", "The replacement key for the mailbox came in a padded envelope today."),
    ("Updates", "Saturday afternoon works. Let me know what time you want to meet."),
]


def data_bytes(value):
    return (json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True) + "\n").encode()


def generate():
    paragraphs = (HERE / "passages.txt").read_text().strip().split("\n\n")[1:]
    tasks = []
    for p in paragraphs:
        label, *lines = p.splitlines()
        assert len(lines) == 4
        tasks.append([line.split("|", 1) for line in lines])
    assert len(tasks) == 16
    result = []
    for i in range(48):
        r = random.Random(513709 + 7 * i)
        left = 2 * (i % 8)
        candidates = [t for t in range(16) if t not in [left, left + 1]]
        third, absent = r.sample(candidates, 2)
        topics = [left, left + 1, third]
        fuzzy = i % 4 >= 2
        cards = []

        def card(topic, index, role, positive=True):
            heading, body = tasks[topic][index]
            if index == 3 and i % 3:
                heading = ["Checking in", "For tomorrow", "Re: Follow-up"][r.randrange(3)]
            cards.append((heading, body, index == 3, topic if positive else None, role))

        for t in topics:
            for index in ([r.randrange(2), 2] if fuzzy and r.random() < 0.8 else [0, 1]):
                card(t, index, "page")
        kind = (i // 8 + i) % 4
        if kind in (1, 3):
            for t in r.sample(topics, 1 + i % 2):
                card(t, 3, "matched")
        if kind in (2, 3):
            card(absent, 3, "absent", positive=False)
        for j in r.sample(range(len(EXTRAS)), 2):
            title, body = EXTRAS[j]
            cards.append((title, body, j >= 4 and kind != 0, None, "unrelated"))
        r.shuffle(cards)
        tabs, truth, mail, roles = [], [], [], []
        groups = {}
        for j, (title, body, email, purpose, role) in enumerate(cards, 1):
            opaque = hashlib.sha256(f"{i}:{j}".encode()).hexdigest()[:16]
            url = (f"https://mail.google.com/mail/u/0/#inbox/{opaque}" if email
                   else f"https://{r.choice(HOSTS)}.example/p/{opaque}")
            tabs.append({"id": j, "windowId": 1, "groupId": -1, "url": url,
                         "title": title + (" - team@example.invalid - Gmail" if email else ""), "pageContent": body})
            if purpose is not None:
                groups.setdefault(purpose, []).append(j)
            truth.append(purpose)
            mail.append(email)
            roles.append(role)
        usage = {"visits": {}, "recent": {}, "edges": {}}
        style = ["none", "observed", "interrupted"][i % 3]
        if style != "none":
            for tab in tabs:
                usage["visits"][tab["id"]] = r.randint(1, 7)
                usage["recent"][tab["id"]] = round(r.uniform(0.25, 0.98), 2)
            for ids in groups.values():
                a, b = sorted(r.sample(ids, 2))
                usage["edges"][f"{a}:{b}"] = r.randint(1, 4)
            if style == "interrupted":
                a, b = sorted([r.choice(next(iter(groups.values()))), truth.index(None) + 1])
                usage["edges"][f"{a}:{b}"] = 3
        result.append({"id": f"fifth-{i + 1:02}", "family": ["web","matched","unmatched","mixed"][kind],
                       "language": "mixed" if fuzzy else "en", "usageStyle": style, "mail": mail, "truth": truth,
                       "roles": roles, "input": {"tabs": tabs, "groups": [], "usage": usage}})
    return result


if __name__ == "__main__":
    windows = generate()
    raw = data_bytes(windows)
    assert Counter(w["family"] for w in windows) == dict.fromkeys(["web","matched","unmatched","mixed"], 12)
    with (HERE / "cases.json.gz").open("wb") as out:
        with gzip.GzipFile(filename="", mode="wb", fileobj=out, mtime=0) as stream:
            stream.write(raw)
    print(hashlib.sha256(raw).hexdigest())
