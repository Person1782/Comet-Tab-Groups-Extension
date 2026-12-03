# Independent multilingual confirmation for version 3.4.2

This bank was reserved with its intended memberships before the guarded 3.4.2 build was scored. The 360 windows contain 3,190 tab appearances. They use synthetic starting states with no existing groups or prior organizer decisions. No private tabs, mail or browsing history were collected.

## First-click results

| Sample | Windows | Correct pairs | Unrelated pairs formed | Related pairs missed | Strict precision | Strict recall |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Gmail-rich | 240 | 1,372 | 619 | 329 | 68.91% | 80.66% |
| General | 120 | 330 | 245 | 65 | 57.39% | 83.54% |
| All | 360 | 1,702 | 864 | 394 | **66.33%** | **81.20%** |

Across Gmail-rich windows, 672 of 887 threads with a related nonmail page found at least one correct page. Of the 795 threads placed with a nonmail page, 228 also picked up an unrelated nonmail page. Among 320 threads with no intended companion, 76 were grouped. In the general windows, 618 of 742 tabs with an intended companion found one. Of the 727 general tabs grouped with another tab, 305 picked up an unrelated companion. Exactly 124 of 360 windows matched the complete intended partition. The [full result](confirmation-342-results.json) includes counts for web pages, open mail and each individual window.

| Language layout | Gmail-rich precision | Gmail-rich recall | General precision | General recall |
| --- | ---: | ---: | ---: | ---: |
| English | 85.62% | 94.29% | 65.36% | 98.73% |
| Spanish | 24.36% | 55.13% | 34.83% | 50.00% |
| French | 44.13% | 46.75% | 52.00% | 65.00% |
| Mixed | 47.27% | 34.44% | 49.06% | 72.22% |

Gmail-rich windows with no prior activity reached 69.39% precision and 78.86% recall. Those with activity reached 67.60% and 86.16%. General windows reached 54.46% and 85.61% without prior activity, and 65.77% and 79.03% with activity. These are different windows with different compositions, so this split does not isolate the effect of activity. The strict 90% precision and recall target was missed on both families.

## Corpus

An independent author wrote four cards for each of 32 new purposes, with a Gmail subject and message plus a webpage title and passage on each card. Two cards per purpose are in English, one in French and one in Spanish. The 256 authored task messages and pages recur in distinct window combinations. Additional standalone mail supplies ordinary messages that should remain ungrouped. The sampler mixes nearby but distinct tasks, may replace a title with a generic heading, and shuffles tab order. Different purposes share reference hosts and open threads share a Gmail account. The pre-scoring audit found zero exact normalized passage matches against the earlier independent cases, separate handwritten challenge, and original and transfer training documents.

| Family | Windows | Tab appearances | Open threads | Threads without a related tab |
| --- | ---: | ---: | ---: | ---: |
| Gmail-rich | 240 | 2,308 | 1,207 | 320 |
| General | 120 | 882 | 30 | 0 |

Of the 360 windows, 216 use the English scenario layout, 54 the Spanish layout, 54 the French layout and 36 the mixed-language layout. Spanish and French layouts may include English reference material. The mixed-language layout deliberately changes languages across email and reference pages. The bank contains 270 windows without activity evidence and 90 with a synthetic opener and switch evidence. Some activity windows add a weak unrelated switch. These windows are resampled from shared authored material, so their scores measure this bank rather than a population of real browser users.

The complete [materialized corpus](data/confirmation-342/cases.json.gz), [authored passages](data/confirmation-342/concepts.txt) and [freeze manifest](data/confirmation-342/manifest.json) are included. The uncompressed corpus SHA-256 is `f51a7e83520aee0af776176bceb66ccfc7ee8735c2906a375e2dbde127860033`. It was recorded before any predictions for this bank. The manifest also records the original generator, reservation manifest, original scoring script, compressed corpus and guarded inference asset hashes.

## Offline replay

From the extension checkout with its Node dependencies and Playwright Chromium installed, run:

```sh
node tools/training/evaluate_confirmation.cjs /tmp/confirmation-342-results.json
```

The runner reconstructs the historical 3.4.2 worker and planner in a temporary directory, checks the hashes of its shared local models and removes the temporary files afterward. The command still works from a newer release checkout. An optional second argument selects an existing unpacked copy of the exact release. Each scenario supplies its visible titles, excerpts, URLs and optional synthetic activity. The benchmark reads the supplied excerpts directly. DOM extraction, applying native tab groups and sidebar operation have separate integration tests.

To use this historical build with other measurement scripts, choose a new or empty directory and run:

```sh
node tools/training/frozen-runtime.cjs 3.4.2 /tmp/tab-sorter-342
node tools/training/evaluate_first_click.cjs test /tmp/342-first-click.json /tmp/tab-sorter-342
```

The [historical source snapshot](data/confirmation-342/runtime.json.gz) contains the exact release-specific JavaScript and hashes for shared assets. Reconstruction requires the checked-in files and performs no network requests. The separately measured [multilingual E5 candidate](e5/model-and-evaluation.md) has its own frozen worker.

Strict pair precision is the fraction of proposed same-group pairs that share an intended purpose. Strict pair recall is the fraction of expected pairs placed together. Each tab's first proposed group is its assignment. Unassigned tabs remain separate. Group names do not affect these scores.

Tab coverage counts each tab once if it received at least one intended companion. Unrelated attachment counts each grouped tab once if any companion has a different intended purpose. Both can occur for the same tab. Email-to-reference coverage counts only open threads and ordinary nonmail pages, excluding mailbox folders. The results also expose exact membership per tab, first-click errors by window, and strict precision and recall by language layout and activity availability. The separate [103- and 227-tab stress report](independent-large-results.json) includes the expected and observed Medical physics membership in each order.
