"""Select the verifier's grouping threshold on authored calibration scenarios."""
import itertools
import json
import math
from pathlib import Path
import random
import sys

HERE = Path(__file__).resolve().parent


def corpus():
    docs, topics = [], []
    for part in (HERE / "calibration.txt").read_text().strip().split("\n\n"):
        name, *lines = part.splitlines()
        topic = []
        for line in lines:
            kind, title, body = line.split("|")
            topic.append(len(docs))
            docs.append(dict(mail=kind == "M", title=title, body=body))
        topics.append(topic)
    return docs, topics


def windows():
    docs, tasks = corpus()
    bank = []
    for k in range(240):
        rand = random.Random(672930 + 317 * k)
        a = k % len(tasks)
        others = rand.sample([t for t in range(len(tasks)) if t != a and t != a ^ 1], 4)
        present = [a, a ^ 1, others[0]]
        rows = []
        for t in present:
            web = [i for i in tasks[t] if not docs[i]["mail"]]
            rows.extend((i, t) for i in rand.sample(web, rand.choice([2, 2, 3])))
            if k % 3 and rand.random() < .67:
                rows.append((next(i for i in tasks[t] if docs[i]["mail"]), t))
        for t in others[1:]:
            singleton = rand.choice(tasks[t])
            rows.append((singleton, None))
        rand.shuffle(rows)
        bank.append(rows)
    return bank


def measure(scores, threshold, bank=None, size_penalty=0):
    totals = [0, 0, 0]
    for win in windows() if bank is None else bank:
        groups = [[i] for i in range(len(win))]
        while len(groups) > 1:
            best = threshold
            chosen = None
            for a, b in itertools.combinations(range(len(groups)), 2):
                cross = [scores[tuple(sorted((win[i][0], win[j][0])))] for i in groups[a] for j in groups[b]]
                # Joining two groups with established members creates more
                # links than attaching one page. Calibrate their evidence separately.
                value = sum(cross) / len(cross) - size_penalty * math.log2(min(len(groups[a]), len(groups[b])))
                if value > best:
                    best, chosen = value, (a, b)
            if chosen is None:
                break
            a, b = chosen
            groups[a].extend(groups.pop(b))
        label = {i: n for n, g in enumerate(groups) for i in g}
        for i, j in itertools.combinations(range(len(win)), 2):
            same = win[i][1] is not None and win[i][1] == win[j][1]
            together = label[i] == label[j]
            if together and same: totals[0] += 1
            elif together: totals[1] += 1
            elif same: totals[2] += 1
    tp, fp, fn = totals
    return dict(correct=tp, wrong=fp, missed=fn, precision=tp / (tp + fp), recall=tp / (tp + fn))


if __name__ == "__main__":
    import gzip
    scores = {tuple(row[:2]): row[2] for row in json.load(gzip.open(HERE / "calibration-logits.json.gz", "rt"))}
    docs, _ = corpus()
    if sys.argv[1:] == ["--size-aware"]:
        bank = windows()
        grid = []
        for size_penalty in (0, .5, 1, 1.5, 2, 2.5, 3, 4):
            for step in range(-20, 1):
                cutoff = step / 4
                grid.append(dict(size_penalty=size_penalty, cutoff=cutoff,
                                 **measure(scores, cutoff, bank, size_penalty)))
        selected = max(grid, key=lambda row: min(row["precision"], row["recall"]))
        print(json.dumps(dict(windows=len(bank), selected=selected, grid=grid), indent=2))
        sys.exit(0)
    banks = {"all":windows()}
    for name, contains_mail in [("web",False),("with_mail",True)]:
        banks[name] = [win for win in banks["all"] if any(docs[i]["mail"] for i,_ in win)==contains_mail]
    report = {}
    for name, bank in banks.items():
        grid = [(n/4, measure(scores,n/4,bank)) for n in range(-24,-1)]
        selected = max(grid,key=lambda row:min(row[1]["precision"],row[1]["recall"]))
        report[name] = dict(windows=len(bank), selected=selected, grid=grid)
    print(json.dumps(report, indent=2))
