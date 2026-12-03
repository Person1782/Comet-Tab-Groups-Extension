# Independent first-sort regressions for 3.4.4

Two fresh offline Comet profiles ran the packaged extension on macOS. Comet identified its browser build as `157.0.8103.51`. The first profile processed 360 synthetic windows. It closed before the second profile started its 410 windows. Each worker translated eligible excerpts locally, embedded each window in order, and produced one named assignment per selected tab. The browser received only visible tab inputs and synthetic usage. The scoring process separately compared those assignments to the authors’ intended groups.

The benchmark invokes the same local planner used by the Sort all tabs button. It records the planner’s first choices. The separate browser integration suite exercises page extraction, the button, and native tab-strip changes. These banks previously informed release evaluation and are regression measurements.

| Bank size | Family | Windows | Correct links | Wrong links | Missed links | All precision | All recall | Email–reference precision | Email–reference recall |
|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 360 | Email | 240 | 1617 | 258 | 84 | 86.24% | 95.06% | 90.56% | 94.67% |
| 360 | General | 120 | 391 | 153 | 4 | 71.88% | 98.99% | 86.79% | 100.00% |
| 410 | Email | 200 | 1876 | 266 | 173 | 87.58% | 91.56% | 89.41% | 90.87% |
| 410 | General | 200 | 1920 | 200 | 119 | 90.57% | 94.16% | 100.00% | 81.19% |
| 410 | Handwritten examples | 10 | 58 | 0 | 2 | 100.00% | 96.67% | 100.00% | 97.50% |

Each link is an unordered pair of tabs in the same group. Email–reference counts cover a thread paired with an ordinary web page. A separate recount reconstructed every window’s pair counts from the archived concrete assignments and verified the family totals, including email–reference links.

## Reproduce

From this checkout, point the command at the unpacked release. Each invocation launches Comet in a temporary profile with networking disabled and removes that profile afterward.

```sh
export TAB_ARCHIVE_BROWSER_EXECUTABLE=/Applications/Comet.app/Contents/MacOS/Comet
export COMET_BENCHMARK_WORKERS=1
node tools/training/evaluate_release_regressions.cjs multilingual /tmp/multilingual.json /path/to/unpacked-3.4.4
node tools/training/evaluate_release_regressions.cjs release /tmp/release.json /path/to/unpacked-3.4.4
```

Each JSON report records the browser version, model and runtime hashes, ordered input hash, and per-window counts. Its adjacent compressed placements file contains each window ID and its selected tab IDs and group names. Both runs used runtime signature `41bea2f93e8ba2583b7f0954a5dc8c073bd50fc750ed60507de8881223e8d7f3`.

## Large windows

A 103-tab window and a 227-tab window each contained one fictional medical-physics research thread and three intended references. The sorter placed exactly those four together on the first click in both tab orders. Across the four replays, the complete partitions recovered 1,098 intended links, missed 94 and formed 43 unrelated links, for 92.11% recall and 96.23% precision. Run `node tools/training/evaluate_independent.cjs large /tmp/large-344.json /path/to/frozen-extension` with the same Comet setting to reproduce the check. [Full large-window results](large.json).
