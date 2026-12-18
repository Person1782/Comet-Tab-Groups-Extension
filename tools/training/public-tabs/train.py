"""Fit a compact term embedding from labeled tab groups and a pair classifier from separate windows."""

import argparse
import base64
import csv
import hashlib
import itertools
import json
import random
import re
import subprocess
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path
from urllib.parse import urlsplit

import numpy as np
from scipy.sparse import csr_matrix
from sklearn.decomposition import TruncatedSVD
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.metrics import precision_recall_fscore_support
from sklearn.preprocessing import normalize

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
HF = "https://huggingface.co/datasets/th3nolo/tabcrew-synthetic-tab-sessions/resolve/5bd28942099b147a040498b815c4e0ed4585441c/data/mixed/"
MOZ = "https://raw.githubusercontent.com/mozilla/smart-tab-grouping/900df1a0c131ef612d3cb9cbe174ec9ddc5c4082/data/suggest_datasets/synthetic_processed.csv"
FILES = {
    "stackexchange.parquet": (
        (
            "https://huggingface.co/datasets/sentence-transformers/stackexchange-duplicates/resolve/"
            "1c9657aec12d9e101667bb9593efcc623c4a68ff/title-title-pair/train-00000-of-00001.parquet"
        ),
        "3f712c7636d78b998ff4c29a9f7d8bccaef27bf6318d060891a155d87783c2fe",
    ),
    "firefox-crawl.csv": (
        (
            "https://raw.githubusercontent.com/mozilla/smart-tab-grouping/900df1a0c131ef612d3cb9cbe174ec9ddc5c4082/"
            "data/extract/topic_topic_fine_tuning_data__common_crawl_2025-02-23_08-18__filtered.csv"
        ),
        "a9c0dffa49aaa11d77a239952c832fc6b889b5d3d649ee14a5880eb5f5b5d083",
    ),
    "clinc150.json": (
        "https://raw.githubusercontent.com/clinc/oos-eval/48a0e1cff8f43dd4d0836ecb4ed5df08733e3d2e/data/data_full.json",
        "36923c3705a59e08fe9c3883d8bc2dd966ef93e22cb78ac41171782a698d56e0",
    ),
    "banking77.csv": (
        "https://raw.githubusercontent.com/PolyAI-LDN/task-specific-datasets/9d081458ff52e53cf7e848f414e6e9344e4e6696/banking_data/train.csv",
        "b06e26ac675513959a63135f11b94ea7786ed02da65db93a5650d8838cbc664b",
    ),
    "mozilla.csv": (
        MOZ,
        "4170449686207449d4203a3e0ce9132275c47cf1c12b31bf4996f084816ad31c",
    ),
    "train.jsonl": (
        HF + "train.jsonl",
        "0c689a8053a3507461486c2b002dcff09189f432597c9425ddace5377aa31d2a",
    ),
    "validation.jsonl": (
        HF + "validation.jsonl",
        "0e00af46b7c803a975a0da836521aa98ad3da69b66483091c9b6c2b8f49d7f05",
    ),
    "final_test.jsonl": (
        HF + "final_test.jsonl",
        "80a5431a3e3001ec095127b9f025aee79794bf87f23568e2022e0a01ad684c52",
    ),
}
STOP = {
    "a",
    "an",
    "and",
    "the",
    "to",
    "of",
    "in",
    "at",
    "by",
    "as",
    "on",
    "or",
    "is",
    "are",
    "it",
    "has",
    "for",
    "from",
    "with",
    "how",
    "my",
    "your",
    "you",
    "we",
    "our",
    "this",
    "these",
    "that",
    "its",
    "their",
    "have",
    "be",
    "can",
    "i",
    "de",
    "el",
    "la",
    "los",
    "las",
    "del",
    "para",
    "por",
    "en",
    "con",
    "y",
    "un",
    "una",
    "que",
    "como",
    "al",
    "es",
    "lo",
    "se",
    "su",
    "sus",
}


def tokens(title):
    title = unicodedata.normalize("NFKC", title).lower()
    return sorted(set(re.findall(r"[^\W_]+", title)) - STOP)


def bucket(text):
    return int(hashlib.sha256(text.encode()).hexdigest()[:8], 16) % 100


def load(cache):
    cache.mkdir(parents=True, exist_ok=True)
    for name, (url, expected) in FILES.items():
        path = cache / name
        if not path.exists():
            subprocess.run(
                ["curl", "-fLsS", "--retry", "3", url, "-o", str(path)], check=True
            )
        if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
            raise ValueError(f"Unexpected checksum: {name}")
    windows = []
    for source, split in [
        ("train", "train"),
        ("validation", "val"),
        ("final_test", "test"),
    ]:
        for line in (cache / (source + ".jsonl")).read_text().splitlines():
            row = json.loads(line)
            tabs = [
                (t["title"], str(row["reference"]["assignments"][str(t["ref"])]))
                for t in row["tabs"]
            ]
            windows.append(("TabCrew", split, row["id"], tabs))
    moz = defaultdict(list)
    with (cache / "mozilla.csv").open() as data:
        for row in csv.DictReader(data):
            moz[row["test_set_id"]].append((row["title"], row["task_id"]))
    for key, tabs in sorted(moz.items()):
        n = bucket(key)
        windows.append(
            ("Mozilla", "train" if n < 80 else "val" if n < 90 else "test", key, tabs)
        )
    for num, window in enumerate(json.loads((HERE / "reviewed.json").read_text())):
        windows.append(
            ("Authored", "train", str(num), [(r["title"], r["task"]) for r in window])
        )
    auxiliary = {"CLINC150": json.loads((cache / "clinc150.json").read_text())["train"]}
    with (cache / "banking77.csv").open() as data:
        auxiliary["Banking77"] = [
            (r["text"], r["category"]) for r in csv.DictReader(data)
        ]
    for source, utterances in auxiliary.items():
        by_task = defaultdict(list)
        for utterance, task in utterances:
            by_task[task].append((utterance, task))
        # Small disjoint samples of each intent supply local synonym contexts.
        rng = random.Random(42)
        for task, records in sorted(by_task.items()):
            rng.shuffle(records)
            for pos in range(0, len(records), 6):
                windows.append(
                    (source, "train", f"{source}-{task}-{pos}", records[pos : pos + 6])
                )
    return windows + related_pages(cache, windows)


def related_pages(cache, existing):
    from pyarrow import parquet

    # Reserve every title from the old corpora, including discarded singletons.
    def key(title):
        return " ".join(tokens(title))

    used = {key(title) for w in existing for title, _ in w[3]}
    used.add("")
    groups = []
    by_topic = defaultdict(list)
    with (cache / "firefox-crawl.csv").open() as data:
        for row in csv.DictReader(data):
            title, topic = row["input_titles"].strip(), row["output"].strip().casefold()
            if topic not in {"", "none", "unknown", "n/a"} and key(title) not in used:
                by_topic[topic].append(title)
                used.add(key(title))
    for topic, titles in sorted(by_topic.items()):
        for pos in range(0, len(titles), 6):
            pages = [(t, topic) for t in titles[pos : pos + 6]]
            if len(pages) >= 2:
                groups.append(pages)

    def pack(source, groups):
        # Multiple disjoint labels per window supply the between-task covariance.
        random.Random(702).shuffle(groups)
        return [
            (
                source,
                "train",
                f"{source}-{pos}",
                [page for group in groups[pos : pos + 4] for page in group],
            )
            for pos in range(0, len(groups), 4)
        ]

    windows = pack("Mozilla Crawl", groups)
    pairs = parquet.read_table(cache / "stackexchange.parquet").to_pydict()
    order = list(range(len(pairs["title1"])))
    random.Random(701).shuffle(order)
    groups = []
    for index in order:
        titles = [pairs[col][index] for col in ("title1", "title2")]
        if not all(isinstance(t, str) and 4 <= len(t) <= 360 for t in titles):
            continue
        keys = {key(t) for t in titles}
        if len(keys) != 2 or not keys.isdisjoint(used):
            continue
        used.update(keys)
        groups.append([(t, str(index)) for t in titles])
        if len(groups) == 18_000:
            break
    if len(groups) != 18_000:
        raise ValueError("Insufficient distinct Stack Exchange pairs")
    return windows + pack("Stack Exchange", groups)


def build(windows):
    groups = []
    df = Counter()
    for source, _, _, tabs in windows:
        tasks = defaultdict(Counter)
        for title, task in tabs:
            words = tokens(title)
            df.update(words)
            tasks[task].update(words)
        groups.extend(list(tasks.values()) * (8 if source == "Authored" else 1))
    vocabulary = sorted(
        w for w in df if df[w] >= 2 or any(char.isdigit() for char in w) and df[w] >= 1
    )
    ids = {w: i for i, w in enumerate(vocabulary)}
    n = sum(len(w[3]) for w in windows)
    idf = np.array([min(7, np.log1p(n / df[w])) for w in vocabulary], dtype="f")
    rows, cols, values = [], [], []
    for row, group in enumerate(groups):
        for word, count in group.items():
            if word in ids:
                rows.append(row)
                cols.append(ids[word])
                values.append(np.log1p(count) * idf[ids[word]])
    matrix = normalize(
        csr_matrix((values, (rows, cols)), shape=(len(groups), len(ids)), dtype="f")
    )
    svd = TruncatedSVD(128, n_iter=6, random_state=42).fit(matrix)
    term = normalize(svd.components_.T * np.sqrt(svd.singular_values_))
    quant = np.rint(term * 127).astype(np.int8)
    return ids, idf.round(3), quant


def encode_titles(titles, cache):
    import onnxruntime as ort
    from tokenizers import BertWordPieceTokenizer

    path = ROOT / "vendor/minilm/model_quantized.onnx"
    texts = sorted(set(titles), key=lambda t: (len(t), t))
    stamp = hashlib.sha256(path.read_bytes() + json.dumps(texts).encode()).hexdigest()
    bank = cache / ("encodings-" + stamp + ".npy")
    if bank.exists():
        return dict(zip(texts, np.load(bank)))
    tokenizer = BertWordPieceTokenizer(
        str(ROOT / "vendor/minilm/vocab.txt"), lowercase=True
    )
    tokenizer.enable_truncation(max_length=80)
    tokenizer.enable_padding()
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 4
    sess = ort.InferenceSession(str(path), opts, providers=["CPUExecutionProvider"])
    vectors = []
    for index in range(0, len(texts), 32):
        batch = tokenizer.encode_batch(texts[index : index + 32])
        ids = np.asarray([b.ids for b in batch], dtype=np.int64)
        mask = np.asarray([b.attention_mask for b in batch], dtype=np.int64)
        (hidden,) = sess.run(
            ["foundation/last_hidden_state"],
            {
                "input_ids": ids,
                "attention_mask": mask,
                "token_type_ids": np.zeros_like(ids),
            },
        )
        vectors.extend(normalize((hidden * mask[:, :, None]).sum(axis=1)).astype("f"))
        if index % 2048 == 0:
            print("Encoded", index, "of", len(texts), flush=True)
    np.save(bank, vectors)
    return dict(zip(texts, vectors))


def encode_e5(titles, cache):
    import onnxruntime as ort
    from tokenizers import Tokenizer

    folder = ROOT / "vendor/e5"
    model = b"".join((folder / f"model-part{i}.bin").read_bytes() for i in (1, 2))
    tokenizer = Tokenizer.from_file(str(folder / "tokenizer.json"))
    tokenizer.enable_truncation(max_length=96)
    tokenizer.enable_padding(pad_id=1, pad_token="<pad>")
    texts = sorted(set(titles), key=lambda t: (len(t), t))
    stamp = hashlib.sha256(model + json.dumps(texts).encode()).hexdigest()
    bank = cache / ("e5-" + stamp + ".npy")
    if bank.exists():
        return dict(zip(texts, np.load(bank)))
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 4
    sess = ort.InferenceSession(model, opts, providers=["CPUExecutionProvider"])
    vectors = []
    for index in range(0, len(texts), 24):
        batch = tokenizer.encode_batch(
            ["query: " + t for t in texts[index : index + 24]]
        )
        ids = np.array([b.ids for b in batch], dtype=np.int64)
        mask = np.array([b.attention_mask for b in batch], dtype=np.int64)
        (hidden,) = sess.run(
            ["last_hidden_state"],
            {
                "input_ids": ids,
                "attention_mask": mask,
                "token_type_ids": np.zeros_like(ids),
            },
        )
        vectors.extend(normalize((hidden * mask[:, :, None]).sum(axis=1)).astype("f"))
        if index % 2400 == 0:
            print("Encoded E5", index, "of", len(texts), flush=True)
    np.save(bank, vectors)
    return dict(zip(texts, vectors))


def fit_projection(windows, bank):
    """Learn directions that distinguish tasks within the same browsing session."""
    from scipy.linalg import eigh

    within, between = [], []
    for source, _, _, tabs in windows:
        groups = defaultdict(list)
        for title, label in tabs:
            if label != "-1":
                groups[label].append(bank[title])
        centers = []
        for records in groups.values():
            if len(records) < 2:
                continue
            matrix = np.stack(records)
            center = matrix.mean(axis=0)
            within.append((matrix - center) / np.sqrt(len(matrix)))
            centers.append(center)
        if len(centers) > 1:
            between.append(centers - np.mean(centers, axis=0))
    residuals = np.concatenate(within)
    signal = np.concatenate(between)
    cov = residuals.T @ residuals / len(within)
    cov += np.eye(len(cov)) * np.trace(cov) / len(cov) * 0.45
    eigenvalues, axes = eigh(signal.T @ signal / len(signal), cov)
    projection = (axes[:, -96:] * np.sqrt(np.maximum(0, eigenvalues[-96:]))).astype("f")
    # Scale each output direction separately before quantizing.
    scales = np.max(np.abs(projection), axis=0) / 127
    quantized = np.rint(projection / scales).astype("i1")
    return quantized, scales


def similarity_context(vectors):
    sim = vectors @ vectors.T
    n = len(sim)
    means = (sim.sum(axis=1) - sim.diagonal()) / (n - 1)
    masked = sim.copy()
    np.fill_diagonal(masked, -2)
    best = masked.max(axis=1)
    centered = sim - (means[:, None] + means[None, :]) / 2
    centered_best = np.maximum(centered - np.eye(n) * 3, -2)
    return sim, means, best, centered_best


def relation(context, i, j, others):
    sim, mean, best, centered = context
    score = sim[i, j]
    support = max(np.minimum(centered[i, others], centered[j, others]), default=-2)
    return [
        score,
        score - (mean[i] + mean[j]) / 2,
        score - (best[i] + best[j]) / 2,
        support,
    ]


def page_urls(cache):
    pages = {}
    for filename in ("train", "validation", "final_test"):
        for line in (cache / (filename + ".jsonl")).read_text().splitlines():
            row = json.loads(line)
            pages[row["id"]] = {t["title"]: t["url"] for t in row["tabs"]}
    with (cache / "mozilla.csv").open() as file:
        for row in csv.DictReader(file):
            pages.setdefault(row["test_set_id"], {})[row["title"]] = row["url"]
    return pages


def url_evidence(tabs, urls, ids, idf, term, word, mini):
    hosts, slugs = [], []
    for title, _ in tabs:
        page = urlsplit(urls.get(title, ""))
        hosts.append((page.hostname or "").removeprefix("www."))
        words = {
            ids[w]
            for w in tokens(page.path)
            if w in ids and len(w) >= 3 and w.isalpha()
        }
        indices = list(words)
        slugs.append(np.sum(term[indices] * idf[indices, None], axis=0))
    slugs = normalize(np.asarray(slugs))
    cross = slugs @ word.T
    pairs = mini[0][np.triu_indices(len(tabs), 1)]
    return hosts, slugs @ slugs.T, cross, float(pairs.mean()), float(pairs.std())


def features(windows, ids, idf, quant, foundation, multilingual, projection, urls=None):
    values, labels = [], []
    term = quant.astype("f") / 127
    for _, _, key, tabs in windows:
        vecs, terms = [], []
        for title, _ in tabs:
            indices = [ids[w] for w in tokens(title) if w in ids]
            terms.append(set(indices))
            vecs.append(np.sum(term[indices] * idf[indices, None], axis=0))
        word = normalize(np.array(vecs))
        lexical = word @ word.T
        dense = np.array([foundation[t] for t, g in tabs])
        mini = similarity_context(dense)
        adapted = similarity_context(normalize(dense @ projection))
        e5 = similarity_context(np.array([multilingual[t] for t, g in tabs]))
        hosts, slug, cross, average, spread = url_evidence(
            tabs, (urls or {}).get(key, {}), ids, idf, term, word, mini
        )
        for i, j in itertools.combinations(range(len(tabs)), 2):
            shared = terms[i] & terms[j]
            union = terms[i] | terms[j]
            jaccard = sum(float(idf[k]) for k in shared) / max(
                1, sum(float(idf[k]) for k in union)
            )
            others = np.ones(len(tabs), dtype=bool)
            others[[i, j]] = False
            foundation_features = relation(mini, i, j, others)
            values.append(
                [
                    lexical[i, j],
                    jaccard,
                    *foundation_features[:3],
                    np.log2(len(tabs)),
                    foundation_features[3],
                    *relation(adapted, i, j, others),
                    *relation(e5, i, j, others),
                    bool(hosts[i]) and hosts[i] == hosts[j],
                    slug[i, j],
                    min(cross[i, j], cross[j, i]),
                    max(cross[i, j], cross[j, i]),
                    average,
                    spread,
                ]
            )
            labels.append(tabs[i][1] == tabs[j][1] and tabs[i][1] != "-1")
    return np.array(values, dtype="f"), np.array(labels)


def measures(y, prediction):
    p, r, f, _ = precision_recall_fscore_support(
        y, prediction, average="binary", zero_division=0
    )
    return {
        "precision": round(p, 4),
        "recall": round(r, 4),
        "f1": round(f, 4),
        "pairs": len(y),
    }


def clean_windows(windows):
    seen = set()
    clean = []
    # Preserve upstream test sets first. Remove exact normalized-title crossover.
    for split in ("test", "val", "train"):
        added = set()
        for source, part, key, tabs in windows:
            if part != split:
                continue
            pages = [(t, g) for t, g in tabs if " ".join(tokens(t)) not in seen]
            if len(pages) > 1:
                clean.append((source, part, key, pages))
                added.update(" ".join(tokens(t)) for t, g in pages)
        seen.update(added)
    return clean


def score_partitions(windows, x, y, model, policy):
    """Measure the trained compact merge policy before browser history or saved groups."""
    from scipy.cluster.hierarchy import fcluster, linkage

    logits = model.decision_function(x)
    offset = exact = 0
    predicted = []
    for _, _, _, tabs in windows:
        n = len(tabs)
        length = n * (n - 1) // 2
        scores = logits[offset : offset + length]
        context = [np.log2(n), scores.mean(), scores.std(), (scores > 0).mean()]
        z = np.r_[1, (np.asarray(context) - policy["mean"]) / policy["scale"]]
        action = np.argmax(z @ np.asarray(policy["weights"]))
        peak = scores.max()
        tree = linkage(np.maximum(0, peak - scores), method="average")
        groups = fcluster(tree, peak - policy["cutoffs"][action], criterion="distance")
        a, b = np.triu_indices(n, 1)
        pairs = groups[a] == groups[b]
        predicted.append(pairs)
        exact += np.array_equal(y[offset : offset + length], pairs)
        offset += length
    return {
        **measures(y, np.concatenate(predicted)),
        "pairAccuracy": round(float(np.mean(y == np.concatenate(predicted))), 6),
        "windows": len(windows),
        "exact": int(exact),
    }


def fit_policy(windows, model, args):
    """Offline contextual bandit. Each action stops average-link merges at a different score."""
    from scipy.cluster.hierarchy import fcluster, linkage
    from scipy.special import softmax

    cutoffs = np.array([-1.8, -1.25, -0.8, -0.4, 0, 0.4, 0.85, 1.35])
    contexts, rewards, sources = [], [], []
    for source, _, key, tabs in windows:
        x, y = features([(source, "train", key, tabs)], *args)
        scores = model.decision_function(x)
        n = len(tabs)
        peak = scores.max()
        tree = linkage(np.maximum(0, peak - scores), method="average")
        actions = []
        for cutoff in cutoffs:
            groups = fcluster(tree, peak - cutoff, criterion="distance")
            actual = (
                groups[np.triu_indices(n, 1)[0]] == groups[np.triu_indices(n, 1)[1]]
            )
            correct = np.count_nonzero(actual & y)
            total = int(actual.sum()) + int(y.sum())
            actions.append(2 * correct / total if total else 1.0)
        contexts.append([np.log2(n), scores.mean(), scores.std(), (scores > 0).mean()])
        rewards.append(actions)
        sources.append(source)
    contexts, rewards = np.asarray(contexts), np.asarray(rewards)
    mean, scale = contexts.mean(axis=0), contexts.std(axis=0).clip(0.001)
    z = np.column_stack((np.ones(len(contexts)), (contexts - mean) / scale))
    # Optimize expected partition F1 using the exact discrete policy gradient.
    # All actions have logged counterfactual rewards because reference memberships are known.
    weights = np.zeros((z.shape[1], len(cutoffs)))
    source_weight = np.array([1 / sources.count(s) for s in sources])
    source_weight /= source_weight.sum()
    for epoch in range(1200):
        policy = softmax(z @ weights, axis=1)
        advantage = rewards - (rewards * policy).sum(axis=1, keepdims=True)
        gradient = z.T @ (source_weight[:, None] * policy * advantage)
        weights += 1.5 * (gradient - 0.0007 * weights)
    return {
        "cutoffs": cutoffs.tolist(),
        "mean": mean.tolist(),
        "scale": scale.tolist(),
        "weights": weights.round(6).tolist(),
        "trainWindows": len(windows),
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("cache", type=Path)
    args = parser.parse_args()
    windows = load(args.cache)
    clean = clean_windows(windows)
    train = [w for w in clean if w[1] == "train"]
    fit = [
        w
        for w in train
        if w[0] not in ("Mozilla", "TabCrew") or bucket("fit-" + w[2]) < 85
    ]
    calibration = [
        w
        for w in train
        if w[0] in ("Mozilla", "TabCrew") and bucket("fit-" + w[2]) >= 85
    ]
    ids, idf, weights = build(fit)
    compare = calibration + [w for w in clean if w[1] != "train"]
    foundation = encode_titles(
        (title for w in compare for title, g in w[3]), args.cache
    )
    training_vectors = encode_titles(
        (title for w in fit for title, _ in w[3]), args.cache
    )
    packed, scales = fit_projection(fit, training_vectors)
    projection = packed.astype("f") * scales
    del training_vectors
    multilingual = encode_e5((title for w in compare for title, _ in w[3]), args.cache)
    arguments = (
        ids,
        idf,
        weights,
        foundation,
        multilingual,
        projection,
        page_urls(args.cache),
    )
    policy_windows = [w for w in calibration if bucket("policy-" + w[2]) < 30]
    calibration = [w for w in calibration if bucket("policy-" + w[2]) >= 30]
    sources = ("Mozilla", "TabCrew")

    def fit_pairs(calibration):
        fit_parts = [
            features([w for w in calibration if w[0] == src], *arguments)
            for src in sources
        ]
        x, y = (np.concatenate(arrays) for arrays in zip(*fit_parts))
        # Give both sources comparable influence even though their window counts differ.
        sample_weights = np.concatenate(
            [
                np.full(len(labels), len(y) / (2 * len(labels)))
                for _, labels in fit_parts
            ]
        )
        # The secondary encoder is optional in the browser. Learn its absence from training pairs.
        missing = np.arange(0, len(x), 6)
        fallback = x[missing].copy()
        fallback[:, 11:15] = -2
        x = np.vstack([x, fallback])
        y = np.concatenate([y, y[missing]])
        sample_weights = np.concatenate([sample_weights, sample_weights[missing]])
        clf = HistGradientBoostingClassifier(
            max_iter=125, max_leaf_nodes=18, l2_regularization=3, random_state=42
        )
        clf.fit(x, y, sample_weight=sample_weights)
        return clf

    pilot = fit_pairs(calibration)
    policy = fit_policy(policy_windows, pilot, arguments)
    # Cross-fit the policy rewards before reusing these labeled windows in the final pair estimator.
    calibration = calibration + policy_windows
    clf = fit_pairs(calibration)
    validations = [
        features([w for w in clean if w[:2] == (src, "val")], *arguments)
        for src in sources
    ]

    def select(column, thresholds):
        predictions = [(column(x), y) for x, y in validations]
        return max(
            thresholds,
            key=lambda t: np.mean(
                [measures(y, scores >= t)["f1"] for scores, y in predictions]
            ),
        )

    threshold = select(
        lambda x: clf.predict_proba(x)[:, 1], np.arange(0.15, 0.81, 0.025)
    )
    lexical = select(lambda x: x[:, 1], np.arange(0.025, 0.51, 0.025))
    dense_cutoff = select(lambda x: x[:, 2], np.arange(0.1, 0.9, 0.025))
    results = {}
    for source in ("Mozilla", "TabCrew"):
        held_out = [w for w in clean if w[:2] == (source, "test")]
        x, y = features(held_out, *arguments)
        results[source] = {
            "foundation": measures(y, x[:, 2] >= dense_cutoff),
            "lexical": measures(y, x[:, 1] >= lexical),
            "learned": measures(y, clf.predict_proba(x)[:, 1] >= threshold),
            "compactPartition": score_partitions(held_out, x, y, clf, policy),
        }
    model = {
        "pageEvidence": True,
        "partitionPolicy": policy,
        "projection": base64.b64encode(packed.tobytes()).decode(),
        "axisScales": scales.tolist(),
        "terms": list(ids),
        "idf": idf.tolist(),
        "dim": weights.shape[1],
        "data": base64.b64encode(weights.tobytes()).decode(),
        "intercept": float(clf._baseline_prediction[0, 0]),
        "threshold": round(float(threshold), 3),
    }
    # [feature, threshold, left child, right child] or [leaf contribution].
    model["trees"] = []
    for (predictor,) in clf._predictors:
        model["trees"].append(
            [
                [float(n["value"])]
                if n["is_leaf"]
                else [
                    int(n["feature_idx"]),
                    float(n["num_threshold"]),
                    int(n["left"]),
                    int(n["right"]),
                ]
                for n in predictor.nodes
            ]
        )
    model["idf"] = [round(x, 3) for x in model["idf"]]
    path = ROOT / "vendor/minilm/public-tab-affinity.js"
    path.write_text(
        "// Generated by tools/training/public-tabs/train.py. See its README for attribution.\n"
        + "globalThis.PublicTabWeights = "
        + json.dumps(model, ensure_ascii=True, separators=(",", ":"))
        + ";\n"
    )
    summary = {
        "windows": dict(Counter(w[0] for w in train)),
        "auxiliaryExamples": {
            src: sum(len(w[3]) for w in fit if w[0] == src)
            for src in ("CLINC150", "Banking77", "Mozilla Crawl", "Stack Exchange")
        },
        "newTrainingRecords": {
            "Stack Exchange title pairs": sum(
                len(w[3]) // 2 for w in fit if w[0] == "Stack Exchange"
            ),
            "Mozilla Crawl labeled pages": sum(
                len(w[3]) for w in fit if w[0] == "Mozilla Crawl"
            ),
        },
        "termFitWindows": len(fit),
        "classifierFitWindows": len(calibration),
        "policyFitWindows": len(policy_windows),
        "terms": len(ids),
        "threshold": model["threshold"],
        "validation": {
            src: score_partitions(
                [w for w in clean if w[:2] == (src, "val")], x, y, clf, policy
            )
            for src, (x, y) in zip(sources, validations)
        },
        "test": results,
    }
    (HERE / "results.json").write_text(json.dumps(summary, indent=2) + "\n")
    print(summary)


if __name__ == "__main__":
    main()
