# Verifying unfamiliar projects on device

The sorter starts with the existing MiniLM partition. In a small window with uncertain project labels, the bundled Qwen3 reranker reads pairs of tab excerpts and estimates whether the pages serve the same concrete activity. It also examines email against the open references in native groups. The browser makes these comparisons locally, using the graphics processor when available. [Pair selection and grouping](../../../concrete-projects.js) · [Model, tokenizer and runtime notices](../../../vendor/qwen/NOTICE.md)

A thread is compared using its visible message content, with its subject as a fallback. A reference uses its title and excerpt. Within the same format, content determines which text comes first. This keeps the comparison direction stable across tab-strip reordering. Existing named groups provide anchors. The sorter checks competing projects before accepting an email and can decline its initial suggestion. If the local verifier returns an incomplete score set, the window keeps the initial planner’s decisions.

For up to 14 eligible tabs, a window that needs review can compare every pair. From 15 to 72, it considers nearby pages and proposed companions. In larger windows it limits verification to emails against native references. It gives each selected email a first reference before spending the remaining comparison budget on further pages. Strong evidence for an existing school subject or project protects the group's core pages.

## Training the compact pair scorer

The compact scorer estimates how plausible a pair is relative to its neighbors. Its features include similarities from the adapted and foundation MiniLM representations, the multilingual E5 representation, overlap between title and body words, and observed switching. It also checks whether either tab has a stronger alternative and whether a third tab supports a link. This scorer adjusts the reranker’s decision alongside support from the original partition. A pair with several strong competing matches receives less weight in the final average-link clustering.

The training inputs come from the existing synthetic **training** partitions. They comprise 1,800 specific-project windows, 2,800 broader activity windows and 400 generated neighboring-webpage windows. The latter draw on the training portion of the previously authored sibling-project passages. Validation, benchmark and fresh confirmation pages are excluded from this fit. Seven deterministic optimizer epochs fit a 32-unit hidden layer. The script calculates training-only vector centers and writes the learned parameters for the browser. [Training windows](../data/open) · [Webpage passages](../web-boundaries/sibling-projects.txt) · [Parameter fitting](train_context.py)

From the repository root, use the pinned environment and run the following commands to rebuild the fitted parameters. Floating-point library and CPU differences can affect the last digits.

```sh
python -m pip install -r tools/training/train-requirements.txt
python tools/training/concrete-projects/train_context.py /tmp/purpose-concrete.js
cmp /tmp/purpose-concrete.js vendor/minilm/purpose-concrete.js
```

## Calibrating the raw pair threshold

A separate calibration bank uses 80 newly authored webpages and fictional messages across 20 tasks. A seeded generator assembles 240 distinct scenarios. Each contains nearby activities, multiple relevant pages and singleton distractions. For example, a request about a library van’s schedule can appear beside an email about moisture damage to archived books. The intended groups distinguish those activities even though both take place at a library. [Authored passages](calibration.txt) · [Window generator and scoring](calibrate.py)

Each archived row contains two passage indices and the model’s raw yes-minus-no logit. These 3,039 distinct pair comparisons used the local Mac numerical implementation of the packaged 4-bit checkpoint. The instruction asks whether the texts describe the same work. The calibration script reuses each score whenever the same passages recur and rebuilds every window’s partition. It selects the operating point maximizing the lower of pooled precision and recall over the calibration windows. At a cutoff of **−2.0**, the raw verifier recovered 1,808 intended pairs, missed 169 and formed 153 incorrect pairs (92.20% precision and 91.45% recall). These are calibration results. Release performance is measured separately using the actual packaged browser models, page preparation and final partition logic. [Raw pair scores](calibration-logits.json.gz) · [Calibration results](calibration-results.json)

```sh
python3 tools/training/concrete-projects/calibrate.py > /tmp/tab-calibration.json
cmp /tmp/tab-calibration.json tools/training/concrete-projects/calibration-results.json
```

Joining two established groups can create several wrong links at once. A second calibration varies how much additional evidence to require for this merge. It subtracts a fitted penalty times the base-two logarithm of the smaller group's size from the mean cross-group score. Attaching a single tab has zero size penalty. Across 168 combinations on the same 240 calibration windows, the strongest balance used a penalty of 2 and a base threshold of −3. The raw verifier formed 1,882 intended links and 99 incorrect links, missing 95 (95.00% precision, 95.19% recall). These measurements describe the calibration set. [Complete grid and counts](calibration-size.json)

```sh
python3 tools/training/concrete-projects/calibrate.py --size-aware > /tmp/tab-size-calibration.json
cmp /tmp/tab-size-calibration.json tools/training/concrete-projects/calibration-size.json
```

The verifier also checks whether four pages placed under one inferred label describe two different activities. One such check requires both within-pair scores to exceed −3, all four cross-pair scores to fall below −3, and the weakest within-pair score to exceed the strongest cross-pair score by more than two points. This gives two coherent projects a way to separate even when both match the same broad category. The numerical test counts every eligible arrangement of four pages. Counts refer to arrangements and can include the same page more than once across windows.

Across the 120 broad-activity training windows, this check detected 911 distinct-activity arrangements and incorrectly split one of 903 same-activity arrangements. The earlier check detected 275 and also incorrectly split one. In the 320 specific-project training windows, detections rose from 3,587 to 6,934 and incorrect splits fell from 27 to 10. The calibration figures on 240 separately authored windows were 4,239 correct detections and zero incorrect splits. These are component checks. The released planner also checks existing native groups, explicit course evidence and the competing links in the window. [Numeric comparisons and labels](quartet-comparisons.json.gz) · [Recount script](check_quartets.cjs)

```sh
node tools/training/concrete-projects/check_quartets.cjs
```

## Matching an unplaced thread to a reference group

After the first partition, an open email can remain alone even when several pages together identify its project. A second compact head reads the thread’s MiniLM and E5 representations and compares them with the actual pages grouped for each candidate project. It measures the strongest and average agreement, whether different encoders assign the same topic, and the lead over competing groups. It can leave the thread unplaced. The head can check both native groups and groups proposed during this click in windows with up to 72 eligible tabs. [Inference](../../../concrete-projects.js) · [Browser parameters](../../../vendor/minilm/purpose-mail-groups.js)

Training uses 1,800 specific-project and 2,800 broad-activity windows. For each email, the generator first includes the available reference groups and then removes its own group. A seeded pass also reduces some groups to one reference or adds a stray page. The resulting 181,123 email-to-group candidates train a 32-unit model for ten epochs. The cached representations cover 1,670 fictional source documents across training and development. The encoder inputs join the title and page excerpt. The cache preserves the original Float32 outputs of the shipped adapted MiniLM, foundation MiniLM and multilingual E5 in the extraction batch order, alongside the two purpose classifiers’ labels and confidence measures. The trainer verifies the source corpus digest and checks every document’s split before fitting. The training process uses only the two training partitions. [Source documents and split definitions](../data/open) · [Cached features](mail-group-vectors.npz) · [Fitting and validation](train_mail_groups.py)

The development sweep measures a separate decision to place each pending thread or leave it alone. At a logit cutoff of 2, the head reached 92.82% placement precision on unfamiliar projects and 99.28% on familiar activities. The production cutoff ranges from 2 on unfamiliar work to 0 on familiar activities, where the development set measured 96.82% precision at 0. A placement also requires a lead of more than 0.8 over any rival group. A logistic model estimates familiarity from five window-level means across the adapted and foundation purpose models. Its training input uses 4,800 seeded examples sampled from the broad-activity, specific-project and neighboring-webpage training partitions. [Development sweep](mail-group-validation.json) · [Window features](granularity-training.npz) · [Familiarity fit](train_granularity.py)

```sh
python tools/training/concrete-projects/train_mail_groups.py /tmp/purpose-mail-groups.js --validation /tmp/mail-validation.json
cmp /tmp/purpose-mail-groups.js vendor/minilm/purpose-mail-groups.js
cmp /tmp/mail-validation.json tools/training/concrete-projects/mail-group-validation.json
python tools/training/concrete-projects/train_granularity.py
```

## Checking inferred group boundaries

The first planner can assign a broad label to several smaller projects. Small fitted models combine the direct text comparisons with the window's category predictions. One estimates whether the window is better explained by concrete tasks. The other compares a candidate pair against both pages' alternative matches. Native memberships and explicit project evidence retain their priority.

The fitting archive contains **640 synthetic training windows**. Two hundred came from the neighboring-webpage training generator, 120 from the broader-activity training bank and 320 from the specific-project training bank. Each numeric row records the local pair score, the best alternative for each page, their strongest common neighbor, window statistics, the original contextual score, category agreement, document types and embedding similarity. The membership fit takes 8,000 candidate pairs from the first four fifths of each source. The scope fit samples 400 windows with replacement from each complete training source. None of the release panels or subsequent 48-window confirmation cases contribute fitted features. A third head assesses difficult email–web pairs with both labels equally represented. Each of the two mail-containing training sources supplies 6,000 positive and 6,000 negative draws from its first four fifths. The eight inputs are the raw direct and contextual scores, three category agreement measures and three embedding similarities. The Python fit reproduces all three sets of shipped parameters from the archived numeric values. [Training features](contrast-fitting.npz) · [Parameter fitting](train_contrast.py)

```sh
python tools/training/concrete-projects/train_contrast.py --out /tmp/purpose-contrast.js
cmp /tmp/purpose-contrast.js vendor/minilm/purpose-contrast.js
```

An inferred four-page group is checked for two independently supported pairs with weaker comparisons between them. A group of corroborated broad subjects can stay together through a chain of direct matches. Within settled windows containing at most 14 eligible tabs, the extension can check an inferred email pair or one ambiguous group of up to eight members. This extra check has a total budget of 28 comparisons. A thread attached to a single reference gets a separate check for contrary direct evidence, shared content and observed interaction.

### Difficult neighboring pages

A separate web-only experiment recombines 18 neighboring activity pages into 100 windows with invented neutral hostnames and globally batched embeddings. On 100 development windows from that generator the earlier local planner recovered 48.21% of intended links at 59.92% precision. The latest boundary and recovery models reached 49.51% recall and 58.35% precision, with 304 correct links, 217 incorrect links and 310 missed links. This diagnostic exposes a limitation when two small projects share vocabulary and the pages provide little specific context. Its embeddings were computed offline in a different batch layout from a cold browser window. The release reports use their own first-click windows and inputs. [Development windows, texts, judgments and raw comparisons](sibling-web-diagnostic.json.gz)
