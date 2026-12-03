# Fine-tuning on 10,000 browser windows

Each training window contributes six same-group and six different-group tab pairs. The encoder sees the synthetic pages’ titles and bodies. The windows also include timing, opener links, and tab switches for the browser organizer. A supply tab whose purpose can only be inferred from switching behavior is left out of the text loss.

The incremental run starts from the shipped v3.3.2 MiniLM weights. It trains 96 input channels of the last Transformer block’s feed-forward projection and that block’s LayerNorm gain and bias, totaling 37,632 trainable parameters. The original quantized graph supplies the frozen activation cache. Before training, the script verifies the release’s frozen weights, reconstructs the released integer FFN differences on the selected channels, and copies the released LayerNorm parameters. It then differentiates the normalized, pooled output of that actual block using the new pairing labels. Pairs repeated in different windows share a single total example weight. The trainer loads no additional copies of the earlier corpus’s training pairs into the loss.

Every epoch records the number of pair observations, the distinct version count, and a SHA-256 of the actual observed training version IDs. Training includes 120,000 observations from 10,000 windows. Another 1,000 windows are reserved for model selection, and 1,000 for final testing. The partitions use separate document IDs. These scenarios draw on the original synthetic page collection and reuse its purpose categories.

The selected epoch maximizes validation scenario pair ROC AUC while keeping the original validation pair ROC AUC within 0.003 of v3.3.2. The trainer exports and hashes the selected graph before scoring the test windows or the independent handwritten challenge. It evaluates both ONNX files using the same ONNX Runtime and the same local tokenizer. Its whole-window measurement uses complete-link clustering at a threshold fitted on validation data. The browser organizer has a separate evaluation covering its usage signals and project rules.

## Held-out results

The table compares the exported models on the 1,000 held-out windows and the earlier handwritten examples. The test windows contribute 12,000 evenly balanced supervised pairs. Whole-window figures in the table include the text-resolvable tabs and distractors, with usage-only supplies omitted.

| Measurement | v3.3.2 | Scenario-trained MiniLM |
| --- | ---: | ---: |
| Test tab-pair accuracy | 83.90% | 85.30% |
| Test tab-pair ROC AUC | 0.92115 | 0.93498 |
| Mean within-window pair F1 | 0.72624 | 0.73613 |
| Windows with every group exactly right | 23 of 1,000 | 30 of 1,000 |
| Original synthetic test pair balanced accuracy | 85.11% | 85.57% |
| Handwritten test pair accuracy | 82 of 100 | 85 of 100 |
| Handwritten nearest-neighbor accuracy | 90.74% | 94.44% |

All 120,000 unordered training pairs were unique. None repeated an earlier training pair. Each of the 16 epochs consumed all 10,000 training windows. The selected epoch was 16. The exported candidate’s SHA-256 is `ef8919c21a9c8aced28e60ba912168b8f5b591f2131e772ea0adfb1116aad845`. The [full results](versions-train-metrics.json) include the input hashes, per-epoch coverage, model-selection scores and other evaluation slices.

An independent run tested the browser’s full organizer with simulated activity on 96 held-out, cold-start windows containing 1,849 tabs. Of the tab pairs it grouped, 71.45% shared the target purpose, up from 68.19%. It found 37.79% of all matching pairs, up from 37.36%. Pair F1 rose from 48.27% to 49.43%. Both models placed every tab correctly in one of the 96 windows. The [browser benchmark](versions-planner-benchmark.json) records the model and input hashes, limitations and paired uncertainty estimate.

## Reproduce

Run from the extension root using the environment and pinned original model in the [first training run](train-notes.md). The shipped v3.3.2 checkpoint can be recreated from its compact restoration file. Intermediate activations occupy about 1 GB.

```sh
"$run_dir/env/bin/python" tools/training/restore_332.py \
  --upstream "$run_dir/upstream.onnx" --output "$run_dir/shipped-v3.3.2.onnx"
"$run_dir/env/bin/python" tools/training/train_encoder.py --scenario-versions \
  --baseline "$run_dir/upstream.onnx" --shipped "$run_dir/shipped-v3.3.2.onnx" \
  --activation-cache "$run_dir/activations" --work "$run_dir/scenario-run" \
  --output "$run_dir/scenario-candidate.onnx" --metrics "$run_dir/versions-train-metrics.json" \
  --epochs 16 --lr 0.006
```

The starting v3.3.2 model's SHA-256 is `b2d3db23f98513642ed91d9a7c5e97707bee8edf33bdaee6e6f130dd23a84361`. Version 3.3.3 ships the epoch 16 weights identified above. The original upstream model’s SHA-256 is `afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1`.

The [independent audit](versions-audit.json) checks normalized page text, purpose combinations, split isolation, pair labels and training coverage. To repeat the audit and the full-organizer comparison, use the browser test dependencies from the project README and run the following commands.

```sh
python3 tools/training/audit_versions.py --metrics "$run_dir/versions-train-metrics.json"
node tools/training/evaluate_windows.cjs evaluate "$run_dir/shipped-v3.3.2.onnx" "$run_dir/prior-windows.json"
node tools/training/evaluate_windows.cjs evaluate "$run_dir/scenario-candidate.onnx" "$run_dir/new-windows.json"
node tools/training/evaluate_windows.cjs compare "$run_dir/prior-windows.json" "$run_dir/new-windows.json" "$run_dir/comparison.json"
```
