# The 1,302 first-click cases

Each fictional window began without any groups. The sorter saw the original tab order, page and thread excerpts and recorded usage signals. The intended assignments were used only after the sorter returned its first proposed groups.

| Cases | Windows | Pair precision | Pair recall |
| --- | ---: | ---: | ---: |
| General | 1,000 | 97.00% | 95.03% |
| Gmail-rich, all pairs | 200 | 95.23% | 90.47% |
| Gmail thread to external page | 200 | 96.71% | 90.01% |
| Original 96 | 96 | 96.68% | 90.08% |
| Illustrated cases | 6 | 100.00% | 100.00% |

Precision counts correct pairs among tabs placed together. Recall counts recovered pairs among tabs the case author put together. The Gmail-to-page row counts only pairs containing an open conversation and an external page. The 200 email windows appear in two rows. The sorter grouped 0 of the 200 mailbox-folder tabs.

## How the results were measured

The original 1,302 inputs ran through local translation, MiniLM and the optional E5 encoder in three fixed sequences of 434 windows. Each sequence started in a fresh, offline Playwright Chromium profile. The capture retained the translated tab text and each native 384-value vector in its original 32-bit representation. The packaged grouping code then consumed those same values in a JavaScript replay. Ordered input and model fingerprints are in the [report](canonical.json).

The local Qwen verifier reviewed 302 windows and returned 6,258 scores for 6,243 distinct ordered text pairs. The release planner ran in JavaScript using the original native encoder values and packaged WebGPU scores. A score from the previous native run was reused only when the full ordered query and reference list, requested pairs and earlier cached inputs matched. The packaged verifier ran 231 changed calls in headless Chromium with their original peer batches. The [native score archive](canonical.native-scores.json.gz) includes each reviewed window’s ordered pair keys, original scores and the model file fingerprints.

A second counter recomputed all four pair counts for every window by counting intersections between the proposed and intended groups. A separate check counted only Gmail-to-page intersections. Both checks and the artifact hashes are available alongside the raw assignments. [Audit](canonical.audit.json) · [Raw assignments](canonical.placements.json.gz)

A separate browser test reproduces a previously generated Shopping group containing a Gmail thread, then supplies the thread’s dosimetry message. On the next click, the released model moved the email to Medical Physics and left the shopping tab in place. [Browser interaction test](../../../tests/project-browser.cjs)

## Reproduce the checks

Run this from the repository root to recount the archived assignments without starting a browser.

```sh
node tools/training/e5/audit_native.cjs tools/training/release-345/canonical.json tools/training/release-345/canonical.placements.json.gz
```

A fresh end-to-end run of the packaged worker in headless Playwright Chromium scores each window’s original batches directly. [Evaluation command](method.md) · [Case generators and splits](../data/transfer) · [Illustrated cases](../first-click-examples.json) · [Original 96 cases](../evaluate_windows.cjs)
