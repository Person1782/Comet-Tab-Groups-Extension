# How well one click groups tabs

Each browsing window starts without any named groups. The extension receives the open pages and any simulated usage history. One click produces the groups. The expected memberships are available only to the scorer. All emails and browsing sessions are fictional.

**Precision** is the share of predicted tab pairs that belong together. **Recall** is the share of intended pairs the sorter found. A wrong addition to a group of five counts as five wrong links.

## Original and general browsing benchmarks

| Benchmark | Precision | Recall |
| --- | ---: | ---: |
| Previous sorter on the original 96 windows | 71.5% | 37.8% |
| Current sorter on the same 96 windows | 95.7% | 92.7% |
| 1,000 general windows | 96.3% | 94.5% |
| 200 Gmail-rich windows, all pairs | 94.8% | 89.7% |
| The same 200 windows, email to outside reference | 96.4% | 89.2% |

Across the 1,200 general and Gmail windows, 96.5% of tabs with an intended companion found at least one, and 94.5% of grouped tabs had only correct companions. Among emails with a relevant outside page, 90.5% found a correct reference. Among emails placed with an outside page, 95.3% had only relevant references. All 200 open Gmail folder or search views stayed separate.

The originally published baseline was 37.8% recall. A replay using the corrected UTF-8 benchmark page measured 38.5% on those same 96 windows. The current scores use the corrected harness. [Results and asset hashes](first-click-results.json) · [Original benchmark](versions-planner-benchmark.json) · [Corrected UTF-8 replay](original-first-click-utf8.json).

## Independently written projects

Another writer created 400 scenarios and ten handwritten challenge windows from different source passages. The 3.4.1 result on this collection exposed missed email links and prompted more development. The later fits used separately written examples. The following scores are regression results for those 410 cases.

| Benchmark | Precision | Recall |
| --- | ---: | ---: |
| 200 ordinary browsing windows | 87.4% | 93.1% |
| 200 Gmail-rich windows, all pairs | 86.0% | 88.7% |
| The same 200 windows, email to outside reference | 88.8% | 87.5% |
| Ten handwritten windows, email to outside reference | 100.0% | 97.5% |

[Earlier independent release and methods](independent-evaluation.md) · [Current independent regression measurements](independent-342-results.json).

## Previously unseen projects across languages

An independent author reserved another 360 synthetic windows, mixing English, Spanish, French and cross-language cases. The guarded 3.4.2 model made 1,702 correct pairings, formed 864 unrelated ones and missed 394. Overall precision was 66.3% and recall was 81.2%. Among 887 matchable Gmail threads, 672 found a relevant outside page. Among 795 threads grouped with an outside page, 228 picked up at least one unrelated reference. These results fall short of 90% on unfamiliar projects. [Confirmation data, results and method](confirmation-342.md).

## Large windows

In 103- and 227-tab examples, the medical research conversation and its three intended references formed an exact group in both tab orders. Broader stress tests of four mixed windows containing up to 312 tabs reached 97.2% precision and 86.9% recall. Two additional large windows reached 92.8% precision and 80.8% recall. These figures use the original order. [Medical research examples](independent-large-results.json) · [Mixed large-window measurements](large-window-results.json).
