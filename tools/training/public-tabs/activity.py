"""Learn browsing activities from titles, hosts and URL paths in training windows."""

import base64
import csv
import re
from collections import Counter
from urllib.parse import urlsplit

import numpy as np
from scipy.sparse import csr_matrix, hstack
from scipy.special import softmax
from sklearn.linear_model import LogisticRegression
from sklearn.preprocessing import normalize


def labels(cache, windows):
    allowed = {
        (w[2], title)
        for w in windows
        if w[:2] == ("Mozilla", "train")
        for title, _ in w[3]
    }
    with (cache / "mozilla.csv").open() as stream:
        return [
            (r["test_set_id"], r["title"], r["url"], r["task"])
            for r in csv.DictReader(stream)
            if (r["test_set_id"], r["title"]) in allowed
        ]


def family(task):
    return re.split(r"\b(?:about|for|related to)\b", task, flags=re.IGNORECASE)[
        0
    ].strip()


def terms(title, url):
    parsed = urlsplit(url if "://" in url else "https://" + url)
    host = (parsed.hostname or "").removeprefix("www.")
    path = parsed.path.lower().strip("/")
    values = {"host:" + host: 1.5, "section:" + path.split("/")[0]: 1.5}
    for prefix, text in [("title:", title.lower()), ("path:", path)]:
        for word in re.findall("[a-z]{2,}", text):
            values[prefix + word] = 0.6
    for part in host.split(".")[:-1]:
        for size in (3, 4, 5):
            for i in range(len(part) - size + 1):
                values["gram:" + part[i : i + size]] = 0.35
    return values


def inputs(pages, bank, vocabulary):
    rows, columns, weights = [], [], []
    for i, (title, url) in enumerate(pages):
        for k, value in terms(title, url).items():
            if k in vocabulary:
                rows.append(i)
                columns.append(vocabulary[k])
                weights.append(value)
    sparse = csr_matrix((weights, (rows, columns)), shape=(len(pages), len(vocabulary)))
    vectors = np.array([bank[title] for title, _ in pages])
    return hstack([sparse, 3 * vectors], format="csr")


def fit(records, bank):
    pages = [(t, url) for _, t, url, _ in records]
    counts = Counter(k for t, url in pages for k in terms(t, url))
    vocabulary = {
        k: i for i, k in enumerate(sorted(k for k, n in counts.items() if n >= 3))
    }
    model = LogisticRegression(alpha=0.25, max_iter=250).fit(
        inputs(pages, bank, vocabulary), [family(r[3]) for r in records]
    )
    scale = float(np.abs(model.coef_).max() / 127)
    data = np.rint(model.coef_.T / scale).astype("i1")
    return {
        "terms": list(vocabulary),
        "data": base64.b64encode(data.tobytes()).decode(),
        "scale": scale,
        "bias": model.intercept_.tolist(),
    }


def predictor(model):
    vocabulary = {k: i for i, k in enumerate(model["terms"])}
    matrix = (
        np.frombuffer(base64.b64decode(model["data"]), dtype="i1").reshape(
            -1, len(model["bias"])
        )
        * model["scale"]
    )

    def predict(window, bank, urls):
        pages = [(t, urls.get(t, "")) for t, _ in window[3]]
        return softmax(inputs(pages, bank, vocabulary) @ matrix + model["bias"], axis=1)

    return predict


def features(probs):
    left, right = np.triu_indices(len(probs), 1)
    best = probs.argmax(1)
    confidence = probs.max(1)
    unit = normalize(probs)
    products = probs[left] * probs[right]
    return np.column_stack(
        [
            products.sum(1),
            (unit @ unit.T)[left, right],
            best[left] == best[right],
            np.minimum(probs[left, best[right]], probs[right, best[left]]),
            np.minimum(confidence[left], confidence[right]),
            np.maximum(confidence[left], confidence[right]),
            products @ probs.sum(0),
            products,
        ]
    )
