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

Version 3.9.0 also adds 2,335 unique labeled tabs in 112 more Mozilla windows. It uses 903 pages from the first synthetic set, 1,169 from the location-aware set and 263 from the augmented set. The fitter removes repeated normalized titles across the old splits and new sources, and only trains on windows with at least two remaining pages. These groups supply positive and negative pairs for the classifier. [First synthetic set](https://github.com/mozilla/smart-tab-grouping/blob/900df1a0c131ef612d3cb9cbe174ec9ddc5c4082/data/synthetic_datasets/gen_test_set_1__10_4.csv) · [Location-aware set](https://github.com/mozilla/smart-tab-grouping/blob/900df1a0c131ef612d3cb9cbe174ec9ddc5c4082/data/synthetic_datasets/gen_test_set_3_12_9_user_locs.csv) · [Augmented sessions](https://github.com/mozilla/smart-tab-grouping/blob/de912a2f6ff267024133787716fb7fded82e3ec6/data/augmented_processed.csv)

Version 3.10.0 adds **114,087 distinct topic and intent examples** from 12 public sources, including two subsets of TWEAC. The fitter reserves normalized titles across the existing sources and all tab splits before sampling, caps each label, and excludes repeated token sets. It uses the first subject category for arXiv, short text excerpts for news and newsgroups, and strips template fields from support requests. The examples teach subject and activity similarities. The tab grouping labels come from browsing windows. [Input revisions and SHA-256 checksums](subject-inputs.json) · [Filtering and sampling](subjects.py)

| Source | Examples | Label |
| --- | ---: | --- |
| [AG News](https://huggingface.co/datasets/fancyzhx/ag_news) | 10,000 | News topic |
| [DBpedia 14](https://huggingface.co/datasets/fancyzhx/dbpedia_14) | 8,400 | Entity type |
| [SNIPS](https://huggingface.co/datasets/benayas/snips) | 4,900 | Request intent |
| [20 Newsgroups](https://huggingface.co/datasets/SetFit/20_newsgroups) | 6,000 | Discussion group |
| [Bitext](https://huggingface.co/datasets/bitext/Bitext-customer-support-llm-chatbot-training-dataset) | 8,100 | Support intent |
| [arXiv](https://huggingface.co/datasets/mteb/raw_arxiv) | 10,445 | Research area |
| [bioRxiv](https://huggingface.co/datasets/mteb/raw_biorxiv) | 3,692 | Research area |
| [medRxiv](https://huggingface.co/datasets/mteb/raw_medrxiv) | 5,539 | Research area |
| [Amazon MASSIVE](https://huggingface.co/datasets/mteb/amazon_massive_intent) | 20,193 | Request intent in English, Spanish, French and German |
| [Mozilla grouped titles](https://github.com/mozilla/smart-tab-grouping/blob/de912a2f6ff267024133787716fb7fded82e3ec6/data/topic_model_fine_tune/topic_fine_tuning_data__01_05__grouped_with_hints.csv) | 818 | Assigned topic |
| [TWEAC Stack Exchange](https://github.com/UKPLab/TWEAC-qa-agent-selection) | 16,200 | Site community |
| [TWEAC Reddit](https://github.com/UKPLab/TWEAC-qa-agent-selection) | 19,800 | Subreddit |

## Fit and evaluation

Training keeps TabCrew’s published splits, hash-splits Mozilla by session and removes normalized title overlaps between partitions. The compact model learns 128-dimensional word vectors from terms in each labeled task. A second, 96-dimensional projection of MiniLM learns which differences separate tasks in the same window. A gradient-boosted classifier combines both with E5, word overlap and support from neighboring tabs. It also learns from domain matches, similarities between words in page paths and titles, and the distribution of title similarities in the current window. URL queries and fragments are excluded from these features. The trained weights also cover the case where E5 is unavailable. Prototype matching handles explicitly anchored projects such as VEX. The foundation encoders remain frozen. [Training script and exact dataset revisions](train.py)

The merge policy uses offline reinforcement learning on 128 training windows. Each action sets a stopping threshold for average-link clustering. Its reward is the F1 of the resulting partition against the reference. The pilot pair classifier excludes the policy windows when generating rewards. The original pair classifier fits on all 491 calibration windows. All evaluation windows remain separate. [Weights and metrics](results.json)

The 3.10.0 compact classifier learns from 785 training windows. Fourteen quantized topic classifiers use MiniLM representations from the 12 new sources, MTOP and HuffPost. A separate classifier learns nine browsing activities from Mozilla training titles, host names and URL paths. A 145-tree model scores each pair, then a 190-tree model checks which other pages support or contradict the match. The training process uses four folds by window for activity and pair predictions. For example, each training window receives scores from a pair classifier fitted on the other folds. [Training](train-context.py) · [Activity model](activity.py) · [Pair comparisons](neighborhood.py)

The second model compares up to three titles on each side of a possible change of topic. Mozilla groups often appear consecutively and TabCrew often interleaves tasks. Training adds shuffled Mozilla windows and contiguous copies of TabCrew tasks to teach both layouts. The browser computes changes from predicted similarities in tab order. The evaluator also shuffles the published order deterministically, preserving the same reference pairs. The compact and browser evaluators use independent permutations.

The optional whole-window reviewer uses th3nolo’s published supervised TabCrew adapter, converted for local inference. The extension sends eligible titles, URLs stripped of credentials, query strings and fragments, optional readable excerpts and the user's grouping instructions to the helper over local stdio. Invalid or unavailable predictions fall back to the compact sorter. An exact saved page, a live user group or strong evidence of shared usage takes priority. [Model provenance](../../../vendor/tabcrew/NOTICE.md) · [Local helper](native/host.py)

The fitter compares vote strengths and merge thresholds on 48 Mozilla and 48 TabCrew training windows, keeping the two highest-scoring thresholds per vote strength. It selects a setting on 18 Mozilla and 20 TabCrew validation windows with two to thirty titles. Each step seeks higher mean F1 while preserving precision and recall for each source. [Fitter](fit-review.py) · [Calibration data](review-observations.json.gz) · [Rebuild observations](prepare-review.py)

For eligible title-only windows without instructions, the sorter uses the compact model directly if the average probability of a match between adjacent tabs exceeds the average over all pairs by more than 0.35. This applied to 16 of 38 validation windows. Otherwise, when the two models disagree on at least 5% of pairs, the reviewer also checks reversed tab order. It aligns the results by tab and gives the second vote 25% of the combined vote weight. If this pass fails, the first pass still counts. After calibration, join F1 on the validation sample reached 97.11% on Mozilla and 99.69% on TabCrew. [Calibration](fit-order.py) · [Validation results](review-results.json)

## Version 3.10.0 browser results

The evaluator clicks **Sort tabs** in offline, disposable Comet profiles and reads native tab group IDs. The optional local TabCrew reviewer is installed. The synthetic fixtures supply titles and URLs. Only the evaluator sees the reference assignments. Closing each window's test pages also exercises reuse of archived groups within each run. The original 56 windows served as a regression benchmark and helped diagnose grouping rules. The additional sample uses 14 other test windows first evaluated in Comet after the changes. [Browser evaluator](evaluate-browser.cjs) · [Counts and model evaluations](context-results.json)

Pair accuracy counts correct joins and correct separations over all pairs within windows. Large windows contribute more pairs. Precision measures how often a proposed join is correct, recall measures how many expected joins the sorter recovered, and F1 is their harmonic mean. A window is exact when every pair agrees with the reference, regardless of group names.

Across the 70 distinct windows in their published order, the sorter made 17,323 correct pair decisions out of 17,792. The fresh 14-window sample had 190 errors, including 122 in two Mozilla windows with 24 and 44 tabs. Shuffling tests sensitivity to tab order and repeats the original 56 windows.

| Test | Windows | Pairs | Pair accuracy | Precision | Recall | Join F1 | Exact windows |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 3.9.0 regression | 56 | 14,466 | 94.42% | 89.88% | 87.12% | 88.48% | 35 |
| 3.10.0 original and additional | 70 | 17,792 | 97.36% | 95.10% | 94.71% | 94.91% | 50 |
| Original combined | 56 | 14,466 | 98.07% | 96.83% | 95.28% | 96.05% | 40 |
| Original Mozilla | 16 | 8,934 | 97.99% | 95.23% | 91.87% | 93.52% | 5 |
| Original TabCrew | 40 | 5,532 | 98.21% | 97.85% | 97.53% | 97.69% | 35 |
| Shuffled combined | 56 | 14,466 | 96.65% | 95.10% | 91.06% | 93.03% | 39 |
| Shuffled Mozilla | 16 | 8,934 | 95.53% | 89.62% | 81.19% | 85.19% | 2 |
| Shuffled TabCrew | 40 | 5,532 | 98.45% | 98.40% | 97.57% | 97.98% | 37 |
| Additional combined | 14 | 3,326 | 94.29% | 89.59% | 92.81% | 91.17% | 10 |
| Additional Mozilla | 4 | 1,253 | 90.26% | 65.99% | 81.09% | 72.77% | 2 |
| Additional TabCrew | 10 | 2,073 | 96.72% | 96.46% | 95.56% | 96.01% | 8 |
| Compact only, Mozilla original | 26 | 11,635 | 97.30% | 89.97% | 94.10% | 91.99% | 13 |
| Compact only, Mozilla shuffled | 26 | 11,635 | 95.49% | 90.93% | 80.63% | 85.47% | 8 |
| Compact only, TabCrew original | 369 | 66,630 | 88.54% | 84.09% | 87.86% | 85.93% | 192 |
| Compact only, TabCrew shuffled | 369 | 66,630 | 88.52% | 84.24% | 87.58% | 85.88% | 190 |

On the original 1,092 tabs, false joins fell from 349 to 111 and missed joins from 458 to 168. The 12-window multilingual regression subset went from 89 errors and 9 exact windows to 99 errors and 7 exact windows. Across all 40 TabCrew windows the error count fell from 103 to 99. The compact-only scores cover the complete test splits before the optional reviewer, archives and browser grouping rules. [Per-window measurements](context-results.json) · [Previous results](topic-results.json) · [Aggregation](browser-results.py)

The original and shuffled runs preceded the window-only control and a final change to reject weak matches to project examples. Repeating the two Mozilla runs with potential project-name matches in both orders reproduced their counts. The 14 additional windows used the updated sorter.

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
python tools/training/public-tabs/train-context.py /tmp/public-tab-data /tmp/public-tab-topics
cp /tmp/public-tab-topics/topic-affinity.js vendor/minilm/
python tools/training/public-tabs/prepare-review.py /tmp/public-tab-data --reuse-proposals tools/training/public-tabs/review-observations.json.gz
python tools/training/public-tabs/fit-review.py
python tools/training/public-tabs/fit-order.py
python3 tools/training/public-tabs/native/install.py
export TAB_ARCHIVE_BROWSER_EXECUTABLE='/Applications/Comet.app/Contents/MacOS/Comet'
python tools/training/public-tabs/mozilla-eval.py /tmp/public-tab-data/mozilla.csv /tmp/public-tab-data/mozilla_test.jsonl
export TAB_ARCHIVE_SORT_TIMEOUT_MS=300000
run_sample() {
  TAB_ARCHIVE_REPORT="/tmp/public-tab-topics/$1.json" TAB_ARCHIVE_MIXED="$2" \
    node tools/training/public-tabs/evaluate-browser.cjs "/tmp/public-tab-data/$3.jsonl" . "$4" "$5"
}
for prefix in '' 'shuffled-'
do
  export TAB_ARCHIVE_SHUFFLE=0
  if [ -n "$prefix" ]; then export TAB_ARCHIVE_SHUFFLE=1; fi
  run_sample "${prefix}english" 0 final_test 10 0
  run_sample "${prefix}multi" 1 final_test 12 30
  run_sample "${prefix}moz9" 1 mozilla_test 9 6
  run_sample "${prefix}moz1" 1 mozilla_test 1 15
  run_sample "${prefix}moz6" 1 mozilla_test 6 16
  run_sample "${prefix}multi80" 1 final_test 12 80
  run_sample "${prefix}multi140" 1 final_test 6 140
done
export TAB_ARCHIVE_SHUFFLE=0
run_sample moz22 1 mozilla_test 4 22
run_sample multi200 1 final_test 10 200
python tools/training/public-tabs/browser-results.py /tmp/public-tab-topics
```
