# Learning which tabs belong together

The extension combines a pretrained MiniLM sentence embedding with associations learned from words that occur across the pages of the same labeled task. This lets a pair of pages support one project even when their titles use different words. Inference runs locally. Training uses public synthetic browsing sessions, intent-labeled utterances and separately authored examples.

## Sources

- Mozilla’s Smart Tab Grouping project provides tab titles, URLs, session IDs and task IDs. Training uses the task ID as the grouping label. The project carries the MPL-2.0 license. [Source CSV at the training revision](https://github.com/mozilla/smart-tab-grouping/blob/900df1a0c131ef612d3cb9cbe174ec9ddc5c4082/data/suggest_datasets/synthetic_processed.csv) · [License](https://github.com/mozilla/smart-tab-grouping/blob/main/LICENSE)
- **TabCrew synthetic tab sessions**, published by **th3nolo**, provides AI-generated English, Spanish and mixed-language sessions and group assignments. Training uses its mixed configuration and preserves its published train, validation and final test splits. The trained weights derive in part from this data. The dataset card credits its teachers and lists their terms. [Dataset and attribution](https://huggingface.co/datasets/th3nolo/tabcrew-synthetic-tab-sessions/tree/5bd28942099b147a040498b815c4e0ed4585441c) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
- Fifteen assistant-authored training windows include robotics, bike maintenance, music production and other tasks beside related-looking distractors. The labels reflect the intended task in each invented scenario. [Read the examples](reviewed.json)

- **CLINC150** by Stefan Larson and colleagues supplies 15,000 in-scope training utterances grouped by 150 everyday intents. **Banking77** from PolyAI supplies 10,003 banking questions grouped by 77 intents. The fitter retained 15,000 and 9,983 utterances respectively after splitting each intent into small disjoint groups, removing cross-partition overlaps and dropping singleton groups. These examples train word associations and the MiniLM projection. The browser benchmarks use actual labeled tab sessions. [CLINC150 source and CC BY 3.0 license](https://github.com/clinc/oos-eval) · [Banking77 source and CC BY 4.0 license](https://github.com/PolyAI-LDN/task-specific-datasets)

- **Stack Exchange duplicate questions** provide two page titles that community members identified as asking the same question. The fitter samples 18,000 distinct pairs from the pinned 304,525-row title-to-title file. Each pair counts as one new record. [Dataset and authorship](https://huggingface.co/datasets/sentence-transformers/stackexchange-duplicates/tree/1c9657aec12d9e101667bb9593efcc623c4a68ff) · [Stack Exchange content licensing](https://stackoverflow.com/help/licensing)
- **Mozilla’s Common Crawl topic-label corpus** provides 1,749 additional page titles with a recurring topic label after filtering. Exact label matches give the fitter examples of different pages about the same topic. These pages and the Stack Exchange pairs train the word vectors and the supervised MiniLM projection. The real-window evaluation continues to use the published tab datasets. [Pinned topic-label CSV](https://github.com/mozilla/smart-tab-grouping/blob/900df1a0c131ef612d3cb9cbe174ec9ddc5c4082/data/extract/topic_topic_fine_tuning_data__common_crawl_2025-02-23_08-18__filtered.csv)

This expansion adds 19,749 source records and 37,749 unique titles. Before sampling, the fitter reserves all normalized titles from every split of all previous sources, including titles dropped from small groups. It also rejects duplicate normalized titles across the new records. The topic labels and links between duplicate titles serve as auxiliary supervision. Each browser window is still scored against the grouping reference published with that session.

The 3.9.0 update fits topic and intent classifiers on 37,871 additional normalized records. MTOP supplies 9,299 English and 7,572 Spanish utterances with shared intent labels. The News Category Dataset supplies 21,000 HuffPost headlines with section labels, capped at 500 per section. Neither source supplies tab windows. The fitter uses these labels to learn which pages could relate, then learns how strongly to trust that signal from labeled Mozilla and TabCrew windows. The new records exclude duplicate titles and titles reserved by the earlier training, validation and test windows. [MTOP](https://huggingface.co/datasets/mteb/mtop_intent) · [News Category Dataset](https://huggingface.co/datasets/heegyu/news-category-dataset) · [Pinned inputs and checksums](train-topics.py)

The next training run adds 2,335 unique labeled tabs in 112 more Mozilla windows. It uses 903 pages from the first synthetic set, 1,169 from the location-aware set and 263 from the augmented set. The fitter removes repeated normalized titles across the old splits and new sources, and only trains on windows with at least two remaining pages. These groups supply positive and negative pairs for the classifier. [First synthetic set](https://github.com/mozilla/smart-tab-grouping/blob/900df1a0c131ef612d3cb9cbe174ec9ddc5c4082/data/synthetic_datasets/gen_test_set_1__10_4.csv) · [Location-aware set](https://github.com/mozilla/smart-tab-grouping/blob/900df1a0c131ef612d3cb9cbe174ec9ddc5c4082/data/synthetic_datasets/gen_test_set_3_12_9_user_locs.csv) · [Augmented sessions](https://github.com/mozilla/smart-tab-grouping/blob/de912a2f6ff267024133787716fb7fded82e3ec6/data/augmented_processed.csv)

## Fit and evaluation

Training keeps TabCrew’s published splits, hash-splits Mozilla by session and removes normalized title overlaps between partitions. The compact model learns 128-dimensional word vectors from terms in each labeled task. A second, 96-dimensional projection of MiniLM learns which differences separate tasks in the same window. A gradient-boosted classifier combines both with E5, word overlap and support from neighboring tabs. It also learns from domain matches, similarities between words in page paths and titles, and the distribution of title similarities in the current window. URL queries and fragments are excluded from these features. The trained weights also cover the case where E5 is unavailable. Prototype matching handles explicitly anchored projects such as VEX. The foundation encoders remain frozen. [Training script and exact dataset revisions](train.py)

The merge policy uses offline reinforcement learning on 128 training windows. Each action sets a stopping threshold for average-link clustering. Its reward is the F1 of the resulting partition against the reference. The pilot pair classifier excludes the policy windows when generating rewards. The final pair classifier fits on all 491 calibration windows. All evaluation windows remain separate. [Weights and metrics](results.json)

The optional whole-window reviewer uses th3nolo’s published supervised TabCrew adapter. This release trained the compact model and merge policy. It converted the upstream generative weights for local inference. The extension sends eligible titles, URLs stripped of credentials, query strings and fragments, optional readable excerpts and the user's grouping instructions to the helper over local stdio. Invalid or unavailable predictions fall back to the compact sorter. An exact saved page, a live user group or strong evidence of shared usage takes priority. [Model provenance](../../../vendor/tabcrew/NOTICE.md) · [Local helper](native/host.py)

The whole-window reviewer calibrates the generative assignments against compact pair scores. It measures candidate vote strengths and merge thresholds on 48 Mozilla and 48 TabCrew training windows. Validation compares the eight strongest training candidates and the original generative partition on 18 Mozilla and 20 TabCrew windows. A candidate must preserve both precision and recall relative to the generative partition on each source. The final choice maximizes mean source F1 among those candidates. The calibration includes windows with two to thirty titles. On the Mozilla validation windows, pair F1 rose from 88.3% to 91.1%. TabCrew validation precision was 99.1% and recall was 97.4% for both methods. These measurements cover the model comparison before archive and browser eligibility checks. [Validation results](review-results.json) · [Training observations](review-observations.json.gz) · [Rebuild observations](prepare-review.py)

The pair metrics count two pages together when their label agrees. Precision measures how many proposed joins were correct. Recall measures how many expected joins were recovered. The whole-window benchmark clicks **Sort all tabs** in offline, disposable Comet profiles and reads the resulting native group IDs. The evaluator gives the sorter page titles and URLs. References, synthetic intent text and teacher assignments remain in the evaluator. Closing each session also exercises reuse of archived groups in subsequent sessions. [Browser evaluator](evaluate-browser.cjs)

The second review runs when the compact classifier and the TabCrew assignment disagree on at least 5% of eligible pairs. It sends the same tabs and user instructions in reverse order and aligns the output by tab before combining the votes. Training tested disagreement thresholds and vote strengths on 96 windows. Final selection used another 38 windows and required each source to preserve both precision and recall. On those validation windows, Mozilla reached 89.9% precision and 96.4% recall. TabCrew reached 100% precision and 97.8% recall. The browser falls back to the first pass if the second one fails. [Calibration](fit-order.py) · [Validation metrics](review-results.json)

## Version 3.9.0 browser results

An offline Comet instance opened the published titles and URLs in disposable profiles and ran **Sort all tabs**. Pair accuracy counts correct joins and correct separations. Precision measures the share of predicted joins that were correct. Recall measures the share of expected joins the sorter found. A large window with many unrelated pages can have high pair accuracy even when a substantial share of its groups are wrong. [Per-window counts and model evaluations](topic-results.json)

| Sample | Windows | Tabs | Pair accuracy | Precision | Recall | Exact windows |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Multilingual regression | 12 | 210 | 95.8% | 95.6% | 93.9% | 9 |
| Fresh Mozilla sample | 10 | 345 | 93.9% | 79.9% | 75.1% | 0 |
| English regression | 10 | 106 | 99.4% | 100.0% | 98.5% | 9 |
| Fresh mixed-language sample | 12 | 202 | 99.4% | 99.2% | 99.1% | 11 |
| Additional multilingual windows | 6 | 106 | 100.0% | 100.0% | 100.0% | 6 |
| Additional Mozilla windows | 6 | 123 | 82.5% | 67.4% | 62.4% | 0 |
| **All samples** | 56 | 1092 | 94.4% | 89.9% | 87.1% | 35 |

The four previously measured samples repeat the 3.8.0 benchmarks. The additional windows use multilingual offset 140 and Mozilla offset 16. The evaluator supplies titles and URLs to the extension and keeps reference group IDs for scoring. All samples use synthetic browsing sessions. Personal browsing accuracy is unmeasured. [Browser evaluator](evaluate-browser.cjs)

Across all 26 held-out Mozilla windows, the compact model improved from 74.4% to 80.8% pair F1. Across 369 TabCrew windows it rose from 81.9% to 83.5%. The input encoders and generative reviewer keep their published weights. This update trains compact topic and activity classifiers, a domain prior and the pair classifier, then recalibrates the whole-window reviewer on 96 training and 38 validation windows. Native validation covers windows with up to 30 eligible tabs. Larger windows in the browser tests rely on compact scoring.

The English–Spanish E5 alternative improved TabCrew validation F1 but lost Mozilla validation F1 against the MiniLM topic classifier. Additional trials varied the stopping threshold in large windows and added a third ordering to the generative reviewer. Neither improved both validation metrics across sources. The published model uses the MiniLM topic classifier trained with the additional labeled windows. [Training and alternative results](topic-results.json)

## Version 3.8.0 browser results

The two releases sorted the same four disjoint public samples using the Comet side panel. The fresh TabCrew sample uses 12 sessions starting at mixed offset 80. The fresh Mozilla sample covers offsets 6 through 15. Nine Mozilla sessions ran consecutively. The last 56-tab window exceeded the original benchmark timeout on the previous release, so both versions ran that same window in a separate fresh profile with a longer timeout. The measurements include every selected session. [Per-session counts and pooled results](browser-expanded.json)

| Comet sample | Windows | Tabs | Correct joins, 3.7.1 → 3.8.0 | Expected joins found, 3.7.1 → 3.8.0 | Exact windows, 3.8.0 |
| --- | ---: | ---: | ---: | ---: | ---: |
| English regression | 10 | 106 | 100.0% → 100.0% | 98.5% → 98.5% | 9/10 |
| Multilingual regression | 12 | 210 | 95.6% → 95.6% | 93.9% → 93.9% | 9/12 |
| Fresh mixed-language sample | 12 | 202 | 99.2% → 99.2% | 99.1% → 99.1% | 11/12 |
| Fresh Mozilla sample | 10 | 345 | 66.8% → 66.6% | 69.2% → 72.5% | 0/10 |
| All four samples | 44 | 863 | 85.4% → 84.9% | 86.0% → 87.2% | 29/44 |

The independent compact model also improved on the full published TabCrew test split after overlap removal, from 80.8% to 81.9% pair F1 on 369 windows. On 26 held-out Mozilla windows it rose from 73.7% to 74.4%. The 98% target requires both precision and recall to reach 98% on the same benchmark. [Compact results](results.json)

The installed sorter uses compact evidence above 30 eligible tabs. Both a single extended model pass and overlapping short model passes lost precision on the large-window validation set. The release keeps the second pass for eligible shorter windows when its disagreement threshold is met.

## Version 3.7.1 browser results

The fixed 10-session English TabCrew benchmark is also a regression benchmark. Its results helped diagnose an archived group absorbing a second task. A separate 12-session English, Spanish and mixed-language sample excludes the ten regression sessions and the earlier multilingual checks. The final model was selected before running that sample. The Mozilla sample uses the same hashed session split as the training script and includes windows outside the generative model's size range. All browser metrics use pairs pooled across the indicated sessions. An exact session requires every membership relationship to match.

| Offline Comet sample | Windows | Tabs | Precision | Recall | Exact windows |
| --- | ---: | ---: | ---: | ---: | ---: |
| [TabCrew English regression sample](browser-tabcrew.json) | 10 | 106 | 100.0% | 98.5% | 9 |
| [Separate TabCrew multilingual sample](browser-multilingual.json) | 12 | 210 | 95.6% | 93.9% | 9 |
| [Mozilla synthetic browsing tasks](browser-mozilla.json) | 6 | 107 | 87.5% | 76.7% | 0 |

In the English regression sample, version 3.6.0 recovered 172 of 202 expected joins and made 24 incorrect joins. Version 3.7.1 recovered 199 and made 0 incorrect joins. In the same six Mozilla windows, version 3.6.0 recovered 228 of 300 and made 21 incorrect joins. Version 3.7.1 recovered 230 and made 33 incorrect joins. The original English sample clears both 95% targets. The separate multilingual sample clears the precision target and has 93.9% recall. Both Mozilla metrics remain below 95%. These are synthetic sessions. The robotics browser fixtures cover course work, competition work and correction of a previous placement. [Browser checks](../../../tests/project-browser.cjs)

## Reproduce

Use a virtual environment with NumPy, SciPy, scikit-learn, ONNX Runtime and tokenizers 0.22.2 and PyArrow 26.0.1. The fitted environment used NumPy 2.5.5, SciPy 1.18.1, scikit-learn 1.10.0 and ONNX Runtime 1.32.0. Run from the repository root. The script checks the input hashes, caches the public datasets and title vectors in the directory you specify, and writes the fitted runtime weights and measurements into the project.

```sh
python tools/training/public-tabs/train.py /tmp/public-tab-data
python tools/training/public-tabs/fit-examples.py /tmp/public-tab-data
python tools/training/public-tabs/train-topics.py /tmp/public-tab-data /tmp/public-tab-topics --encoder minilm --extra-sessions
cp /tmp/public-tab-topics/topic-affinity.js vendor/minilm/
python tools/training/public-tabs/prepare-review.py /tmp/public-tab-data --reuse-proposals tools/training/public-tabs/review-observations.json.gz
python tools/training/public-tabs/fit-review.py
python tools/training/public-tabs/fit-order.py
python3 tools/training/public-tabs/native/install.py
export TAB_ARCHIVE_BROWSER_EXECUTABLE='/Applications/Comet.app/Contents/MacOS/Comet'
node tools/training/public-tabs/evaluate-browser.cjs /tmp/public-tab-data/final_test.jsonl . 10
TAB_ARCHIVE_MIXED=1 node tools/training/public-tabs/evaluate-browser.cjs /tmp/public-tab-data/final_test.jsonl . 12 30
python tools/training/public-tabs/mozilla-eval.py /tmp/public-tab-data/mozilla.csv /tmp/public-tab-data/mozilla_test.jsonl
export TAB_ARCHIVE_MIXED=1 TAB_ARCHIVE_SORT_TIMEOUT_MS=300000
node tools/training/public-tabs/evaluate-browser.cjs /tmp/public-tab-data/mozilla_test.jsonl . 9 6
node tools/training/public-tabs/evaluate-browser.cjs /tmp/public-tab-data/mozilla_test.jsonl . 1 15
node tools/training/public-tabs/evaluate-browser.cjs /tmp/public-tab-data/mozilla_test.jsonl . 6 16
node tools/training/public-tabs/evaluate-browser.cjs /tmp/public-tab-data/final_test.jsonl . 12 80
node tools/training/public-tabs/evaluate-browser.cjs /tmp/public-tab-data/final_test.jsonl . 6 140
```
