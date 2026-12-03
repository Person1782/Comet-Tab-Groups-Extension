# How well one click groups tabs

Version 3.4.4 met the 90% targets on the original benchmark, the 1,000 general windows and the 200 Gmail-rich windows. A separately reserved collection of 108 windows exposed frequent wrong links on unfamiliar projects, particularly when the reference for an email was absent.

**Related pairs found** is recall. **Proposed pairs correct** is precision. A fifth page wrongly added to a group of four counts as four wrong links. Finding any correct companion is a separate, easier measure. All benchmark sessions and email messages are fictional.

## Main first-click benchmark

| Window set | Related pairs found | Proposed pairs correct |
| --- | ---: | ---: |
| Previous release on the original 96 windows, as originally published | 37.79% | 71.45% |
| Current release on the same 96 windows | 90.08% | 96.68% |
| 1,000 general windows | 95.21% | 96.95% |
| 200 Gmail-rich windows, all pairs | 93.09% | 94.88% |
| The same 200 windows, Gmail thread to outside reference only | 92.98% | 96.51% |
| Six illustrated examples | 100.00% | 100.00% |

Across the 1,200 general and Gmail-rich windows, 17,684 of 18,138 matchable tabs found a correct companion (97.50%). Among grouped tabs, 17,120 of 18,017 had only correct companions (95.02%). Of 1,334 open threads with an intended outside reference, 1,257 found one. Among the 1,267 threads placed with a reference, 61 also picked up a wrong reference. The sorter grouped 0 of 200 mailbox lists. [Native placements, counts and method](release-344-canonical/method.md)

The originally reported baseline was 37.79% recall. Replaying the previous sorter with the corrected UTF-8 inputs gave 38.55%. The current comparisons use the corrected text. [Original results](versions-planner-benchmark.json) · [Corrected baseline](original-first-click-utf8.json)

## Previously unseen projects

The final scorer and four release-file hashes were fixed before scoring these 108 scenarios for the first time. A separate author wrote 32 new activities with English, Spanish, French and Portuguese passages. Some windows had distracting tab switches. Other windows contained a thread whose reference was closed or a message with no usable project clues.

| Window set | Related pairs found | Proposed pairs correct |
| --- | ---: | ---: |
| All 108 windows | 89.57% | 70.85% |
| 27 ordinary browsing windows | 90.35% | 73.05% |
| Gmail to an outside page across all 108 | 93.45% | 67.30% |
| Gmail to an outside page in the 27 matched-email windows | 92.92% | 88.98% |

Of 874 tabs with an intended companion, 821 found one. Of 974 grouped tabs, 330 also acquired an unrelated companion. The sorter found a relevant outside page for 107 of 108 matchable emails and grouped 54 of 108 emails intended to stay alone. Thirty of the 108 complete window layouts matched exactly. [First-score data and methodology](fourth-confirmation.md)

## Earlier independently written regression windows

These windows used different source passages from the main benchmark. They had been scored during development before the final build. The numbers below use fresh offline profiles running the released model, language detection and translation in the original window order.

| Window set | Related pairs found | Proposed pairs correct |
| --- | ---: | ---: |
| 200 ordinary windows, first independent collection | 94.16% | 90.57% |
| 200 Gmail-rich windows, first collection, all pairs | 91.56% | 87.58% |
| Same 200, Gmail to outside reference | 90.87% | 89.41% |
| Ten handwritten challenge windows, Gmail to outside reference | 97.50% | 100.00% |
| 120 ordinary windows, multilingual collection | 98.99% | 71.88% |
| 240 Gmail-rich windows, multilingual collection, all pairs | 95.06% | 86.24% |
| Same 240, Gmail to outside reference | 94.67% | 90.56% |

The datasets reuse authored passages in distinct arrangements. Results describe these simulated sessions. The 108-window test shows how performance changes when the purposes, writing and available references all change together. [Independent results, placements and method](release-344-independent/method.md)

## What ran locally

MiniLM processes tab text and the trained grouping layers compare pages, open Gmail threads, recent activity and which tabs were used together. The transfer training added 10,000 distinct general browsing windows and 2,000 distinct Gmail windows. Additional training covered unfamiliar projects, missing references and cases where similar webpages serve different purposes. The frozen release also bundles multilingual E5 and local English translation for French and Spanish. [Training and data counts](transfer-training.md) · [E5 training and export](e5/model-and-evaluation.md) · [Webpage project boundaries](web-boundaries/method.md)

In a 103-tab window and a 227-tab window, the medical research conversation grouped with exactly its three intended references in both tab orders. Across both complete layouts and their reversals, precision was 96.23% and recall was 92.11%. [Large-window measurements](release-344-independent/large.json)

The benchmark exercises the production translation, embeddings and grouping planner from supplied excerpts. Separate offline Comet tests use the actual sidebar, rendered page text, native tab groups and their visible memberships. They cover a medical physics email, a Spanish email and English reference, hackathons, History and project purchases. Earlier results for larger windows and prior versions remain available. [Earlier benchmarks and large-window tests](first-click-342.md) · [Previous release with translation](release-343-canonical/method.md)
