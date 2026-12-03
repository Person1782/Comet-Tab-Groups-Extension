# Independent first-click evaluation

The release bank contains 200 Gmail-rich windows, 200 general browsing windows and a separate 10-window handwritten challenge. Its authors froze the text and expected memberships before scoring the release. No private browsing data was used. The broader fitting team did not use these windows, their document text or their labels for training or parameter selection.

## Version 3.4.1 results

Version 3.4.1 was evaluated with its bundled quantized ONNX model and the scripts imported by its extension worker, in an isolated offline Chromium browser. Each window started with no native groups. The runner passed only tab metadata, visible page excerpts and the supplied activity to the planner. It assessed the first proposed membership of each tab. Typical-page reading and Gmail extraction are tested separately in the native extension suite. The evaluation supplies the visible excerpt directly.

| First-click sample | Windows | Pair precision | Pair recall | Emails with a correct nonmail reference |
| --- | ---: | ---: | ---: | ---: |
| Gmail-rich | 200 | 88.84% | 74.23% | 521 / 744 |
| General browsing | 200 | 87.54% | 89.90% | 11 / 50 |
| Separately handwritten | 10 | 100.00% | 68.33% | 11 / 20 |

Across the 200 Gmail-rich windows, 55 of 536 threads placed with a nonmail reference had at least one unrelated reference. Across the general windows, 257 of 1,734 tabs grouped with a companion had at least one unrelated companion. The handwritten challenge produced zero false pairings and missed 19 of its 60 expected pairs. These samples missed the requested 90% precision and recall target. Results for every window, the exact asset hashes and tab-level counts are in [the independent release report](independent-release-results.json).

The separate large-window stress test uses 103 and 227 tabs in both forward and reversed order. The reversal also changes recency order. The 103-tab case measured 91.72% pair precision and 96.00% recall in both orders. The 227-tab case measured 97.44% precision and 93.72% recall forward and 98.59% precision and 94.17% recall reversed. The expected four-page Medical physics group was exact in all four runs. These cases were used for earlier development diagnostics. [Large-window results](independent-large-results.json)

## Corpus and scoring

The 400 sampled windows resample 320 newly authored page and message passages drawn from 160 concept cards across 40 purposes. There are 4,161 tab appearances and 400 distinct document combinations. Most windows have no activity hints. Some include synthetic openers and switches. Same-account distractor threads, mailbox views, ambiguous headings and shared web hosts are intentional. The 10 separately handwritten windows contain 71 tabs and 29 open threads. An exact normalized-text check compares the concept card passages with the original and transfer document corpora and with the handwritten challenge. Source passages recur across windows, so the reported percentages describe these synthetic scenarios.

Each same-purpose pair contributes to recall. Each predicted pair contributes to precision. Two unassigned tabs stay separate. A predicted group may have both a correct and an unrelated companion. The JSON tab metrics distinguish those outcomes. The denominator for finding a correct companion is the number of tabs with an intended peer. The denominator for unrelated-companion exposure is the number grouped with another tab. The email-to-reference measure considers an open Gmail thread and a nonmail webpage. Mailbox views count in all-tab precision but are excluded from that link-specific measure.

## Reproduce

From the extension repository root, install its Node dependencies and the Playwright Chromium browser. The corpus generator requires Python 3.9 or later. The browser replay uses the locally bundled assets. The optional final argument selects a separate unpacked extension checkout.

```sh
python3 tools/training/generate_independent_eval.py
node tools/training/evaluate_independent.cjs release /tmp/independent-release-results.json
node tools/training/evaluate_independent.cjs large /tmp/independent-large-results.json
```

The generator verifies the SHA-256 of each decompressed release bank against its pre-scoring manifest. It reconstructs all 400 scenarios and the 10 handwritten cases from the source text in [the independent data directory](data/independent). The four larger fixtures are materialized there as a separate compressed JSON. The replay records the corpus, input, model and runtime identities. Set `TAB_ARCHIVE_BROWSER_EXECUTABLE` to use an installed Comet executable for the isolated replay.
