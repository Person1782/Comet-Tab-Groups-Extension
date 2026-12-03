# First-click evaluation for 3.4.5

The cases use fictional webpages, emails, openers, switch histories and visit times. Each window starts with its original tab order and memberships. The planner receives the information available to the extension. The scoring program keeps the intended groups separate until it has the planner’s first assignments.

**Pair precision** counts correct same-group pairs among the pairs formed. **Pair recall** counts recovered same-group pairs among those intended. **Gmail-to-page** uses only pairs containing one open thread and one external page. **Exact windows** counts complete partitions, including tabs that should stay alone. A long group contributes more pairs than a short group. The saved assignments contain the planner's project labels. The tab strip shortens generated names when it applies the assignments.

## Case banks

| Bank | What it tests |
| --- | --- |
| Main general and Gmail | 1,000 general and 200 email-rich windows from the original held-out split. The corpus also has 10,000 general and 2,000 Gmail training windows. [Generator and splits](../data/transfer) |
| Historical and illustrated | The same 96 scenarios used for the original low-recall comparison, plus six small named examples. [Original baseline](../versions-planner-benchmark.json) · [Examples](../first-click-examples.json) |
| Previously unseen projects | The 108 windows where version 3.4.4 recorded 70.85% precision. This is a development regression set for 3.4.5. [Case design](../fourth-confirmation.md) |
| Neighboring-project regression | 48 windows with 16 new activities, multilingual pages, interrupted activity and email with missing references. This began as an independent check. Two intermediate versions recorded 88.84% and 82.69% pair precision on it, so its failures informed further work on overly broad groups. [Cases](../data/confirmation-345/README.md) · [Earlier results](development-history.json) |
| Final independent confirmation | 48 windows with 12 new pairs of neighboring activities, written separately from the model and frozen before the next scoring run. [Authored cases and freeze record](../data/confirmation-blind-345) |
| Earlier development sets | 360 multilingual windows and 410 general, email and handwritten windows. [Prior results and case sources](../release-344-independent/method.md) |

## Project and email results

In the main benchmark, general browsing reached **97.00% precision and 95.03% recall**, and Gmail-rich windows reached **95.23% precision and 90.47% recall**. Counting only Gmail-to-external-page pairs yielded 1,821 correct links, 62 incorrect links and 202 missed links (96.71% precision and 90.0148% recall). The original 96-window regression reached 96.68% precision and 90.0763% recall. All 6,258 requested verifier scores were returned. [Main benchmark and audit](canonical.md) · [Results](canonical.json) · [Every predicted group](canonical.placements.json.gz)

| Evaluation | Windows | Pair precision | Pair recall | Gmail-to-page precision | Gmail-to-page recall | Exact windows |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Previously unseen project regression | 108 | 96.72% | 95.30% | 93.19% | 95.63% | 78 |
| Neighboring-project regression | 48 | 91.10% | 99.54% | 92.31% | 100.00% | 41 |
| Final independent confirmation | 48 | 91.81% | 97.73% | 91.46% | 98.68% | 40 |

The final independent run scored 447 tab appearances and carried out all 1,933 requested local comparisons. The sorter formed 258 correct pairs and 23 incorrect pairs, and missed six intended pairs. For email paired with an external page, it formed 75 correct links and seven incorrect links, and missed one. Four of 24 emails whose own references were absent acquired a companion. In the 12 absent-reference windows, overall pair precision was 80.00%. The 12 ordinary web-only windows reached 84.31% precision, the 12 windows with matching email references reached 100.00%, and the 12 mixed windows reached 95.29%. [Independent scores](blind48.json) · [Independent placements](blind48.json.placements.json.gz) · [Direct GPU score receipt](blind48.native-scores.json.gz)

In the 108-window set that scored 70.85% pair precision on version 3.4.4, 15 of 108 threads whose references were absent still joined a group. In the neighboring-project regression this happened to four of 46 threads. [108-window results](previous108.json) · [108-window placements](previous108.json.placements.json.gz) · [Neighboring-project results](new48.json) · [Neighboring-project placements](new48.json.placements.json.gz)

## Earlier regression sets

These 770 windows ran through the release’s local translation and embedding code in a disposable offline Chromium profile. The development replay used the local MLX implementation of the same 4-bit verifier on all 23,730 requested pairs, covering 19,193 distinct text pairs. A 24-pair cross-check against packaged WebGPU inference found a maximum absolute score difference of 0.022. The table reports the replay’s first assignments. [360-window results](older-360.json) · [410-window results](older-410.json) · [Inputs, score hashes and audit](older-audit.json) · [WebGPU comparison](older-qwen-parity.json)

| Bank | Family | Windows | Pair precision | Pair recall | Gmail-to-page precision | Gmail-to-page recall |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 360 | Gmail | 240 | 94.17% | 93.94% | 98.23% | 92.84% |
| 360 | General | 120 | 95.79% | 97.97% | 97.78% | 95.65% |
| 410 | Gmail | 200 | 91.45% | 90.29% | 92.45% | 90.09% |
| 410 | General | 200 | 92.79% | 90.24% | 95.96% | 94.06% |
| 410 | Handwritten | 10 | 100.00% | 100.00% | 100.00% | 100.00% |

The saved assignments can be checked independently of model inference. [360-window assignments](older-360.json.placements.json.gz) · [410-window assignments](older-410.json.placements.json.gz)

```sh
node tools/training/evaluate_release_regressions.cjs multilingual tools/training/release-345/older-360.json --audit
node tools/training/evaluate_release_regressions.cjs release tools/training/release-345/older-410.json --audit
```

## Reproduction

The release evidence combines the packaged browser's actual text preparation, embeddings and verifier scores. The main corpus uses the original three cold profiles in their original window order. Each input's MiniLM and E5 values were copied losslessly as 32-bit floats. The final planner was then run on those values. A browser score was reused only when the exact text inputs, query direction, ordered peer batch and prior cache context matched. Changed calls were executed again with the final extension in an isolated, offline Chromium profile. The original 108-window and neighboring-project checks use the same comparison procedure, and their earlier direct worker runs reproduced all 156 original assignment lists. The final independent set runs directly through the packaged worker. WebGPU availability and elapsed-time fallbacks are recorded for the evaluated windows.

The following commands run the three project banks through the complete packaged worker using the separate headless Playwright Chromium installation. Run them at the root of the extension repository. The evaluation saves each window’s assignments beside the report. The audit reads the saved assignments and recounts correct, wrong and missing pairs, including unmatched threads, without opening a browser.

```sh
env -u TAB_ARCHIVE_BROWSER_EXECUTABLE node tools/training/evaluate_project_cases.cjs previous108 . /tmp/tab-projects-108.json
env -u TAB_ARCHIVE_BROWSER_EXECUTABLE node tools/training/evaluate_project_cases.cjs new48 . /tmp/tab-projects-48.json
env -u TAB_ARCHIVE_BROWSER_EXECUTABLE node tools/training/evaluate_project_cases.cjs blind48 . /tmp/tab-confirmation.json
node tools/training/evaluate_project_cases.cjs previous108 --audit /tmp/tab-projects-108.json
node tools/training/evaluate_project_cases.cjs new48 --audit /tmp/tab-projects-48.json
node tools/training/evaluate_project_cases.cjs blind48 --audit /tmp/tab-confirmation.json
```

For the main 1,302 windows, use the packaged worker with three fresh 434-window shards. Setting one concurrent worker preserves the three cold starts while limiting how many local models run together.

```sh
env -u TAB_ARCHIVE_BROWSER_EXECUTABLE COMET_BENCHMARK_WORKERS=1 node tools/training/evaluate_first_click.cjs test /tmp/tab-main.json .
node tools/training/archive_native.cjs /tmp/tab-main.json /tmp/tab-main-audit
```

The browser interaction suite separately clicks **Sort all tabs** and checks the resulting native groups. Its sleeping-tab case serves a fictional, delayed Gmail conversation and a medical-physics reference. It discards both pages before sorting and checks the selected tab afterward. The same case freezes a previously viewed thread and verifies that its retained excerpt can place it with the references. [Browser tests](../../../tests/project-browser.cjs)

Two additional fixtures contain 103 and 227 tabs. Both were replayed in each of two input orders through the packaged browser worker. In all four cases the research thread and its three references formed exactly one **Medical physics** group, with all unrelated controls outside it. Across all the groups in those windows, pair precision was 96.23% and recall was 92.11%. [Per-window assignments for the research group](large.json)

For development replays, the local numerical implementation of the 4-bit verifier was compared with the packaged WebGPU runtime on 100 pairs. Twenty comparisons were sampled from each of five score bands. The median absolute score difference was 0.0068, the maximum was 0.0759 and all 100 agreed on which side of the original −2 calibration threshold the pair fell. The recorded values allow comparison at other thresholds. [Paired scores and sample selection](qwen-parity.json)
