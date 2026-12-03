# Fresh 108-window first-click check

The frozen 3.4.4 extension recovered 610 of 681 intended tab pairs and grouped 251 unrelated pairs. Precision was **70.85%**, recall **89.57%**, and F1 **79.12%**. Thirty of the 108 windows had exactly the intended groups. This check missed the 90% target for both precision and recall. The model and grouping rule were selected before this check was scored.

| Window subset | Windows | Pair precision | Pair recall |
| --- | ---: | ---: | ---: |
| All | 108 | 70.85% | 89.57% |
| Web pages only | 27 | 73.05% | 90.35% |
| Email with open references | 27 | 78.54% | 90.23% |
| Email with no matching references | 27 | 55.43% | 85.09% |
| Both matched and unmatched email | 27 | 72.48% | 90.76% |
| English only | 56 | 70.41% | 98.33% |
| Mixed languages | 52 | 71.27% | 82.68% |

Restricting the calculation to pairs consisting of an open Gmail thread and an ordinary web page gave **67.30% precision** and **93.45% recall**. The extension grouped 214 of the 229 intended email-to-web pairs and 104 unrelated ones. Of 108 unmatched emails, 54 joined a group. That included 30 of 54 emails whose own project had no open references, 18 of 36 ambiguous notes and 6 of 18 messages about unrelated errands.

Of the 874 tab appearances with a genuine companion, 821 found at least one. Of the 974 grouped tab appearances, 330 had at least one unrelated companion (28.40% of all 1,162 tab appearances). Both outcomes can occur for the same tab. Of 108 matched Gmail appearances, 107 found at least one intended web reference.

## How the check was made

One author wrote 32 new fictional activities, 96 topical web pages, 64 topical email threads, and 22 additional messages or web distractions. A fixed generator recombined these 182 authored inputs into 108 distinct small windows. Activities and texts recur across windows, so the 108 combinations share source documents. Each activity represents a concrete task. Some windows deliberately put activities with overlapping words or a similar subject side by side. The reference groups distinguish these tasks.

The bank includes English, French, Portuguese and Spanish. In 148 of the 216 email appearances, the generator supplied a short, generic subject while preserving the authored message body. Thirty-six windows have no observed switches, 36 have useful switching activity, and 36 include unrelated switches. The unmatched-email windows still contain related ordinary pages, which contribute to their pair recall.

The original release was selected without examining these cases or any predictions from them. A new, offline Comet 157.0.8103.51 profile loaded the packaged extension. Each window began without named groups. The service worker received the tab inputs and usage information, prepared the readable excerpts locally, checked all requested vectors, then called the planner once. It translated 157 tab appearances. Group labels were used only after predictions were saved. Pair metrics pool all tab pairs across the selected windows. An ungrouped tab is an independent singleton.

## Reproduction

The authored source, generator, original freeze manifest, compressed windows and first-click placements are under [data/confirmation-344](data/confirmation-344). The original uncompressed bank has SHA-256 `cb1ecfaabf0a9e70fc65da285ca04e84ece81d4e08ed91598538fb2d3832bc43`. The complete results include per-window scores, per-tab companion counts, the browser version, all runtime file fingerprints and the number of local translations. [First-click results](fourth-first-click-results.json)

With the frozen 3.4.4 extension directory on disk and the repository's browser dependencies installed, run the following command from the workspace root. Supply the installed Comet executable in `TAB_ARCHIVE_BROWSER_EXECUTABLE` to reproduce the Comet run.

```sh
COMET_BENCHMARK_WORKERS=1 node tools/training/evaluate_fourth.cjs /path/to/frozen-extension /tmp/fourth-results.json
```

To reproduce the data independently, copy `make.py`, `passages.txt` and `distractions.txt` into an empty temporary directory and run `python3 make.py` there. The original generator records the case and source digests in `freeze.json`. The published evaluator verifies those digests and the frozen model files.
