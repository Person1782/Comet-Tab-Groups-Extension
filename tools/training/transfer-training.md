# Training on general windows and email threads

The release benchmark runs the shipped planner, tokenizer and local WASM encoder inside an offline browser. It starts each simulated window with zero native groups and makes one sorting pass. Run `node tools/training/evaluate_first_click.cjs test /tmp/comet-first-click.json` from the repository root. The report counts every tab pair, gives Gmail-to-reference matches their own score, and checks the original 96 windows against their recorded input hash. It also counts individual tabs that found a correct companion and tabs that picked up an unrelated companion. Its UTF-8 scripts use the same punctuation and international text as the extension worker.

This run adds 10,000 general training windows and 2,000 email training windows to the two earlier synthetic tab datasets. A general window contains four to six simultaneous purposes and unrelated tabs. An email window contains open threads for several different purposes, related tabs outside the mailbox and an ungrouped folder or search view. Each window contributes six positive and six negative pair labels. The source vocabulary covers school subjects, projects, purchases, events, personal administration and medical research.

All correspondence, document excerpts, thread identifiers and account names were invented. Account names use example.invalid. The corpus includes generic subject lines, identical Gmail account suffixes, forwarded mail, same-site negative pairs and non-English wording. A medical physics thread can belong with a simulation manual. Appointment reminders, personal correspondence with a clinician, billing and staff administration have separate targets.

| Partition | General windows | Email windows | Distinct labeled pairs |
| --- | ---: | ---: | ---: |
| Training | 10,000 | 2,000 | 144,000 |
| Validation | 1,000 | 200 | 14,400 |
| Test | 1,000 | 200 | 14,400 |

The 14,400 new windows have unique tab sets and unique combinations of purposes. None repeats a window, purpose combination or unordered training pair from the earlier version corpus. Some non-email pages come from the earlier corpus, in the original partition. Each split has separate Gmail subjects, message bodies and full titles. There are 3,712 distinct training thread documents, of which 996 include non-English sentences. The four [handwritten windows](data/transfer/handwritten.json) contain entirely separate sentences and cover medical research, appointment changes, billing, robotics purchases and event planning. The [audit](data/transfer/audit.json) includes split-specific counts and overlap checks.

## What is learned

The bundled MiniLM supplies 384-dimensional embeddings of the visible title and page excerpt. For Gmail the title is the open thread’s clean subject. The model also encodes a shorter view of each page that removes common navigation, store and email wording. A supervised classifier combines both views. It learned 61 components for 58 displayed purposes from 19,104 training pages. Several math specializations share one label. The pair metric operates on the full title and excerpt. The metric trainer learns which directions separate related tab pairs from lookalikes. Its gradient fit uses pair labels, with an auxiliary training-purpose objective to connect expressions that share little vocabulary. A second fit estimates within-purpose and between-purpose variation directly from all 144,000 supervised pairs. Validation selects between the two fits and their combinations, using one common pair cutoff. It maximizes the lowest of general precision, general recall, email precision and email recall. The previous MiniLM contributes 9% of each final similarity so new or unseen purposes retain part of its original geometry.

The exported metric includes its learned weights, projection function and validation cutoff. The browser caches each projected vector in memory and scores two tabs with a dot product. None of the training documents or caches are needed during browsing.

## Standalone metric results

Validation selected 48 directions from the regularized pair-discrimination fit, using all 144,000 positive and negative training observations. The resulting 18,432 weights occupy about 99 KB with their JavaScript loader. The common validation threshold was 0.425. The runtime export matched Python’s reference scores to within 0.00000011 on 50 sampled pairs.

| Pairs | Frozen MiniLM precision / recall | Trained metric precision / recall |
| --- | ---: | ---: |
| General validation | 88.81% / 95.80% | 91.01% / 96.53% |
| Email validation | 87.54% / 87.83% | 91.05% / 90.67% |
| General test | 87.96% / 88.00% | 89.59% / 89.67% |
| Email test | 87.26% / 79.33% | 90.10% / 82.67% |

On the four reserved handwritten windows, the bare metric recovered 13 of 14 intended pairings and made ten incorrect links. Its predecessor recovered 12 and made eight incorrect links. The [handwritten results](transfer-handwritten-results.json) include each window’s counts. These difficult same-domain examples expose the precision cost of relying on text similarity alone.

## Learning which tabs to group

The group decoder trains on all 1,580,283 pairs among the eligible tabs in the 12,000 training windows. It learns from the browser model’s purpose scores, the pair’s text and learned semantic similarities, the rank of each tab among the other’s neighbors, shared words, tab switches and opener links. A regularized logistic fit combines these features. In a window of up to 72 tabs the highest average pair score determines which two groups merge next. Larger windows use the browser’s candidate shortlist and merge across supported links while accounting for unobserved pairs.

The exported JavaScript and Python reference produced identical true-positive, false-positive and false-negative counts on every validation partition. Independent held-out application measurements are recorded separately.

| Decoder validation windows | Precision | Recall |
| --- | ---: | ---: |
| Earlier general collection, 1,000 | 94.69% | 92.69% |
| New general collection, 1,000 | 95.51% | 97.77% |
| Email collection, 200 | 92.79% | 92.57% |

The [decoder fit report](transfer-decoder-results.json) includes its training coverage, evidence hashes, optimizer steps, validation gate and exported coefficients. A second export reproduced all 1,580,283 labeled pair records exactly. The training command accepts the browser model’s train-only evidence files (`decoder-train.bin` and `decoder-windows.jsonl`) and the separately extracted validation evidence.

```sh
python tools/training/train_purpose_head.py --cache "$work/head" --transfer-data tools/training/data/transfer \
  --transfer-bank "$work/clean-bank.npy" --focus --output vendor/minilm/purpose-head.js
features_dir="$work/decoder"
node tools/training/export_decoder_inputs.cjs "$work" "$work/head" "$features_dir"
node tools/training/export_decoder_validation.cjs "$work/decoder-validation" "$(command -v python)"
validation_evidence_json="$work/decoder-validation/validation.json"
OPENBLAS_NUM_THREADS=1 python tools/training/train_sparse_attachment.py
OPENBLAS_NUM_THREADS=1 python tools/training/train_group_decoder.py \
  --features "$features_dir" --validation "$validation_evidence_json" --work "$work"
```

## Large-window attachments

For windows with more than 72 tabs, an additional fit can attach an isolated tab to an existing group using evidence from at least two members. It scores the existing memberships once. Another isolated tab cannot treat that new assignment as independent evidence. Its 23 coefficients were trained on 33,731 possible attachments in 192 synthetic windows containing 89–228 tabs.

On four independent stress windows with 760 tabs, this addition lifted precision from 94.56% to 94.71% and recall from 83.81% to 86.41%. On two new confirmation windows containing 398 tabs, precision went from 94.04% to 94.07% and recall from 79.55% to 80.04%. Both were measured in two tab orders. The existing native groups remained intact. The [large-window report](sparse-attachment-results.json) includes the counts and the 18-window confirmation results. The shipped asset matched the accepted prototype on 240 large cases and the earlier decoder on 2,200 smaller cases.

The [training windows](data/large/windows.jsonl.gz) reference only training document IDs from the transfer corpus. The [training observations](data/large/attachment-observations.jsonl.gz) archive each window’s intended groups, the original sparse decoder groups, and the feature vectors for its possible attachments. Features cover the strongest pair scores, raw and learned similarity, class agreement, group coverage, shared words, tab switches and opener links. The training commands above reproduce the [attachment checkpoint](checkpoints/sparse-attachment.json) from these inputs.

## Reproduce

Run from the repository root in the environment from [the original MiniLM run](train-notes.md). Extract the adapted MiniLM view for the earlier training steps. The commands write local training intermediates to the directory in `work`. Embedding 27,978 documents is the longest step.

```sh
work=/tmp/comet-transfer-fit
mkdir -p "$work"
python tools/training/dual_encoder.py extract vendor/minilm/model_quantized.onnx adapted "$work/adapted.onnx"
export COMET_TRAINING_ENCODER="$work/adapted.onnx"
python tools/training/generate_transfer.py
python tools/training/transfer_challenge.py
python tools/training/audit_transfer.py
python tools/training/transfer_embeddings.py --work "$work"
python tools/training/clean_transfer_embeddings.py --work "$work"
VECLIB_MAXIMUM_THREADS=2 python tools/training/train_transfer_metric.py --work "$work"
python tools/training/evaluate_transfer_challenge.py --work "$work"
```

The [model results](transfer-metric-results.json) contain hashes of the backing MiniLM, corpus, projected model and training sources. The report records each optimizer epoch’s actual window count, the sorted-ID digest, class-specific precision and recall, and the validation decision made before final test scoring.

These tests use synthetic browsing behavior. Pair precision is the share of the model’s proposed tab pairs that belong together. Pair recall is the share of all intended pairs it recovered. A group with one unrelated tab incurs a false match with every other member. The Gmail-to-reference measure counts relationships between an open thread and a page outside Gmail.

## Rebuilding the two encoder views

The extension includes a single ONNX file. Its two outputs share the tokenizer and the first five transformer layers. The adapted output supplies project similarity and the earlier purpose head. The foundation output supplies a second opinion on the purpose of a tab. The additional branch is 596,455 bytes. Both original single-output files can be recovered byte for byte from the packaged file.

From the repository root, use a Python environment with the training dependencies and choose a temporary working directory.

```sh
work=$(mktemp -d)
python tools/training/dual_encoder.py extract vendor/minilm/model_quantized.onnx adapted "$work/adapted.onnx"
python tools/training/dual_encoder.py extract vendor/minilm/model_quantized.onnx foundation "$work/foundation.onnx"
python tools/training/dual_encoder.py build "$work/adapted.onnx" "$work/foundation.onnx" "$work/rebuilt.onnx"
cmp "$work/rebuilt.onnx" vendor/minilm/model_quantized.onnx
```

For earlier metric, embedding-bank and original purpose-head runs, set `COMET_TRAINING_ENCODER="$work/adapted.onnx"` in their environment. This supplies the historical checkpoint that their hashes record. To regenerate the supplementary purpose model, use the foundation checkpoint.

```sh
python tools/training/train_broad_purposes.py --checkpoint "$work/foundation.onnx" --cache "$work/broad-cache" --output "$work/purpose-broad.js"
cmp "$work/purpose-broad.js" vendor/minilm/purpose-broad.js
```

The supplementary head uses 19,104 training documents and 1,480 independently authored examples across 58 purposes. Each record in `purpose_examples.jsonl` retains its broad description, eight topic phrases, three translated definitions, concrete web activities and short email examples in Portuguese, French and Spanish. Training-document embeddings and authored-example embeddings use separate inference batches. Both exclude validation and test text. The packaged head stores a regularized linear classifier and quantized exemplar vectors. Its score also considers the three most similar examples per purpose. The extension evaluates these weights against the text of open tabs locally.

| Model or catalog | SHA-256 |
| --- | --- |
| Packaged two-view ONNX | `bf9687832c468b8ee7ec83f7290d5e5ac2d534d2f8008cd988c662afb4f2b0e3` |
| Reconstructed adapted view | `ef8919c21a9c8aced28e60ba912168b8f5b591f2131e772ea0adfb1116aad845` |
| Reconstructed foundation view | `afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1` |
| Authored examples | `ee28e192c2ade8fbabbef27e131d8f8fe48e363fd3f4da53cd6ae9b8cd226413` |
| Supplementary purpose head | `65083b36303d7cd94e925f9320d0ac9f7794bdeedd9b30daeba80f072150fff9` |

## Dense grouping and missing references in 3.4.1

Windows with 2–72 eligible tabs receive a second look after the initial grouping pass. The general model considers all pairs of proposed groups, including groups with just one tab. In mixed windows the email model ranks candidate reference groups for each thread. A separate model decides whether any candidate has enough evidence. Email-only windows retain the first pass. A native group's membership in the first pass is preserved throughout this review. Windows above 72 continue to use the bounded sparse algorithm.

The three models use group-wide text and usage statistics, rival matches, and evidence from other open messages. The availability model also considers whether the initial graph assigned the email to the same proposed group. Unlike a simple ranking, this model can learn from windows in which the matching project is absent. Its training set includes three alterations to each of 1,798 synthetic email windows. One removes the references for a single project. The second retains mail and references from disjoint projects. The third offers only one unrelated project as a potential destination. Tab opener and switch records were restricted to the remaining tabs before recomputing predictions. The availability features came from the provisional dual-head classifier. The final evaluation uses the train-only supplementary head shipped in 3.4.1. The two source-head hashes are in the results file.

| Training stage | Source observations | Rows fitted | Features |
| --- | ---: | ---: | ---: |
| Merge proposed groups | 424,733 | 136,471 | 45 |
| Rank a thread's reference groups | 97,043 | 97,043 | 60 |
| Accept or decline a candidate | 23,940 | 23,940 | 80 |

The general stage retained all positives and randomly sampled 28% of negative alternatives. Its loss uses inverse-probability weights for sampled negatives. A second training view deliberately splits some initial groups, with 17% of the usual weight. The email ranker sees both isolated reference groups and the reference portions of a mixed partition. The target is the fraction of cross-group pairs that share a synthetic purpose. The availability model takes the highest-ranked reference candidate, using its fraction of matching members as the target. Deficient-reference training windows carry 70% of the normal weight. This stage saw 5,394 such windows.

The dense fit reserved 1,193 complete train windows by hashing each window ID. It excluded example endpoints from 12 named purposes in the remaining 10,807 source windows. An additional check used 835 of the reserved windows which contained those purposes, masking those category names in the earlier classifier. This checks transfer by the newly fitted grouping stage. Earlier encoder and purpose-classifier training included examples of those topics.

The preserved training observations are the actual quantile bins, target fractions, weights, cuts, and random sampler state consumed by the three tree ensembles. The browser loads only the trained model parameters. Each ensemble fits 65 depth-four Newton-boosted trees. To refit the three ensembles and reproduce the packaged decoder, run the following from the repository root using the pinned NumPy version in the training requirements.

```sh
python tools/training/train_dense_review.py --output "$work/rebuilt-decoder.js"
cmp "$work/rebuilt-decoder.js" vendor/minilm/purpose-decoder.js
```

The model was selected on validation data. With the final dual encoder and planner, direct Gmail-to-reference grouping on 200 validation windows reached 96.41% precision and 94.27% recall. On 610 threads offered wholly unrelated references, incorrect links fell from 57 threads in 3.4.0 to 12. When references for just one project were removed, that count fell from 31 of 280 threads to 28. The supplementary semantic head with the older graph reported 24 on the latter control. The new graph improved total links in that condition from 1,535 correct and 85 incorrect to 1,544 and 84. These measurements use synthetic validation windows. [Training split, matrix hashes, validation measurements and controls](dense-review-results.json).

## Recognizing unfamiliar projects in 3.4.2

The next local grouping model adds training on unfamiliar work, near-neighbor tasks and missing references. [Dataset, fitting procedure, checksums and validation](open-purpose-training.md).
