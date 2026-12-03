# Reproducing the guarded multilingual E5 candidate

This directory preserves the exact E5 candidate evaluated before the addition of on-device translation. It combines the existing MiniLM encoder, an int8 multilingual E5 encoder and a trained scorer that estimates whether two tabs belong together. All measurements use fictional pages and mail. The frozen stage retains its development manifest version 3.4.1. Its combined inference file signature is `304841e4439095f84a9f57493424ad158507b26c8920e74a0a8e43bce7bfa283`. The later release also has a translation layer and should be measured separately.

## Model inputs

MiniLM processes the existing title, excerpt and purpose text. E5 encodes each eligible tab's combined title and excerpt, prefixed by `query: `. The bundled tokenizer truncates at 96 tokens including the end token. The encoder uses attention-masked mean pooling followed by L2 normalization, giving a 384-dimensional vector. The trained scorer compares seven measures of E5 similarity and relative rank alongside primary semantic, word-overlap and usage observations. Six learned factors also assess agreement with other tabs in the same window.

The complete E5 ONNX SHA-256 is `f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193`. Concatenating the two packaged model parts reproduces these bytes. The production adapter skips this secondary model above 72 tabs and falls back to the primary model if loading fails. The original stage and the split production adapter returned identical E5 float bytes for three controlled offline inputs. [Source revisions and license notices](../../../vendor/e5/NOTICE.md)

To regenerate the four packaged model and tokenizer files from local copies of the pinned Xenova export and the `@huggingface/tokenizers` 0.2.0 distribution, run:

```sh
python tools/training/e5/package_assets.py --weights /path/to/onnx/model_quantized.onnx \
  --tokenizer-data /path/to/tokenizer.json --tokenizer-library /path/to/dist/tokenizers.min.cjs \
  --output /tmp/e5-assets
```

The packager verifies the original and generated file hashes and expects an empty output directory.

## Recreate the trained scorer

From the extension checkout, the following command regenerates the exact JavaScript exported for browser inference. This step requires NumPy 1.26.4.

```sh
python tools/training/e5/restore_neural.py --output /tmp/purpose-semantic-check.js
```

The 19,211-byte [checkpoint](frozen-weights.npz) includes the fitted neural parameters and training normalization. Its SHA-256 is `b16ad31a482505f26b11683de272f2f7d23530d7225f8a17001fdd4ee0a50d27`. The exporter checks the regenerated JavaScript against `2880fcc1ae7b17141f1b0513b2486a2833a9b9f264b966b3afbefeaec732e186`. [Recorded training and export verification](training-verification.json)

To fit new weights, use Python and the versions in [train-requirements.txt](../train-requirements.txt), plus Node.js. The reference run used Python 3.9.6 on Apple arm64. From the checkout, run:

```sh
python tools/training/e5/prepare_from_sources.py --work /tmp/e5-fit
python tools/training/e5/train_neural.py --data /tmp/e5-fit/train-only.npz --output /tmp/e5-fit/refit.js
```

Preparation reconstructs the historical primary feature extractor and reads the authored documents and two training-window files in [data/open](../data/open). The broad-purpose set contributes 2,800 windows and the finer project set contributes 1,800. Their 399,389 within-window pairs enter each of eight training epochs. Some unlabelled development documents are encoded during preparation to preserve the original quantized batch composition. Training uses only the training-window labels, observations and normalization.

The verified training observations have SHA-256 `8c3c0fe8252b40e9001c08a632facff1e6f09c085ae9169017312d0d9b1cfe80`. Preparation verifies this digest. The reference CPU refit differed from the original run by up to 7.45 × 10⁻⁸ in its first-epoch parameters. Use the checkpoint export above when exact released weights are required.

## Replay the native first-click measurements

Install the project's Node dependencies and Comet or Playwright Chromium. From the checkout, run:

```sh
node tools/training/e5/evaluate_native.cjs /tmp/e5-canonical.json
node tools/training/e5/evaluate_independent.cjs release /tmp/e5-independent-410.json
node tools/training/e5/evaluate_independent.cjs multilingual /tmp/e5-independent-360.json
```

The canonical run uses the original ordered 1,000 general windows, 200 Gmail-rich windows, 96 historical windows and six authored examples. The combined input SHA-256 is `6bb783c65aed8014cd3c113b1d45afb94ec2d60d1c943508c5efbb6a53e66759`. Three separate, fresh browser profiles each process 434 consecutive inputs in order. The independent bank commands use one fresh profile per bank. Each worker loads the packaged networks directly with networking disabled. Every requested full-tab vector is checked. The extension's per-worker 768-entry caches and quantized batch order are preserved. Each window starts without existing groups. Only visible tab text, URLs and synthetic usage observations go to the worker.

The native executable defaults to Comet on macOS when installed and Playwright Chromium otherwise. Set `TAB_ARCHIVE_BROWSER_EXECUTABLE` to select a local Chromium-compatible executable. Runs write adjacent shard files with their concrete first-click placements. An interrupted run reuses completed shards with the same inputs and runtime. Choose a new output filename for a fully fresh run or to change browser versions.

Strict precision counts correct same-group pairs among all proposed pairs. Strict recall counts recovered pairs among all intended pairs. Per-tab coverage counts whether a tab found any correct companion, whether it acquired any unrelated companion, and whether its membership was exact. These measurements cover planning from supplied excerpts. The repository's browser integration tests cover actual DOM extraction and native tab group placement.

| Canonical first-click set | Windows | Correct pairs | Unrelated pairs formed | Related pairs missed | Strict precision | Strict recall |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| General | 1,000 | 16,296 | 547 | 712 | 96.75% | 95.81% |
| Gmail-rich | 200 | 2,668 | 144 | 198 | 94.88% | 93.09% |
| Gmail thread to reference page only | 200 | 1,881 | 68 | 142 | 96.51% | 92.98% |
| Historical | 96 | 2,134 | 75 | 224 | 96.60% | 90.50% |
| Examples | 6 | 21 | 0 | 0 | 100.00% | 100.00% |

Of 15,281 general tabs with a related tab available, 14,951 received a correct companion. Of 15,224 grouped general tabs, 749 received an unrelated companion. In the Gmail-rich windows, 1,257 of 1,334 threads found a related reference, 61 of 1,267 threads placed with a reference picked up an unrelated reference, and all 200 mailbox folders stayed separate. The entire first-click partition was exact in 640 general, 115 Gmail-rich, 38 historical and six example windows. [Full canonical report and examples](canonical-results.json)

The [recorded first-click placements](canonical-placements.json.gz) and report can be audited without running either neural network. The following checks every window by counting pairs in the intersections of its observed and intended groups. For a new run, pass its output filename to verify its adjacent shard files.

```sh
node tools/training/e5/audit_native.cjs
```

| Previously scored independent bank | Windows | Strict precision | Strict recall |
| --- | ---: | ---: | ---: |
| General, first bank | 200 | 90.57% | 94.16% |
| Gmail-rich, first bank | 200 | 87.58% | 91.56% |
| Separately handwritten | 10 | 100.00% | 96.67% |
| General, multilingual bank | 120 | 59.97% | 86.84% |
| Gmail-rich, multilingual bank | 240 | 75.08% | 83.77% |

These two banks had already been scored on earlier candidates. Unfamiliar and mixed-language scenarios show lower precision than the first bank. [First independent result](independent-410-results.json) · [Multilingual result](independent-360-results.json)
