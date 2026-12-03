# Fine-tuning the bundled MiniLM encoder

The training job uses the synthetic tab corpus in `data`. It reads the visible title and body of each synthetic page. Document IDs, target labels, and project IDs never enter the tokenizer. Pairs labeled solely by tab switching are excluded from the text loss. The extension can still use switch counts alongside its text embeddings.

The job freezes the first five Transformer blocks. In the sixth block it trains 96 of the feed-forward output projection's 1,536 input channels and the final LayerNorm gain and bias. Mean pooling and unit normalization follow the extension's inference implementation. The job computes gradients on labeled pairs, accumulates them per document, and propagates them back through the actual last block. This avoids running the entire encoder again for every pair.

Training rounds updates into the upstream per-channel integer format. The export writes the updated FFN rows and LayerNorm values into the original ONNX graph. The tokenizer, input signatures, 384 output dimensions, and browser inference runtime are the same as in the upstream encoder. For model selection the job uses only validation text-pair ROC AUC. It measures the exported ONNX file again on the held-out partitions.

## December 2026 training run

The run used 147,200 text-resolvable training pairs from 14,720 distinct training pages. A further 320 pairs had opposite labels for identical text under different tab-switching histories. Epoch 13 of 14 achieved the highest validation ROC AUC. Each encoder’s pair decision threshold was calibrated on the validation split before evaluating either test set.

| Held-out measure | Upstream MiniLM | Fine-tuned MiniLM |
| --- | ---: | ---: |
| Correct pair decisions on 29,440 balanced synthetic test pairs | 81.67% | 85.11% |
| Synthetic test ROC AUC | 0.90168 | 0.93119 |
| Highest-ranked labeled neighbor in the correct group, 2,944 synthetic test pages | 99.08% | 99.02% |
| Correct pair decisions on 100 independently written challenge pairs | 83 | 82 |
| Challenge balanced accuracy | 76.43% | 79.52% |
| Highest-ranked labeled neighbor in the correct group, 54 challenge pages | 46 | 49 |

The challenge contains 30 positive pairs and 70 negatives, so balanced accuracy gives positive and negative examples equal weight. These figures measure text similarity. The in-browser sorter also uses tab switching, opener relationships, and project context. [Full measurements and reproducibility details](train-metrics.json).

## Reproduce

Run from the extension root with Python 3.9, a few gigabytes of temporary space, and the original quantized MiniLM file. This example stores the upstream file, virtual environment, cached activations, and candidate weights outside the extension. The extension loads the exported ONNX file. The only network steps are downloading the public upstream weights and installing the pinned Python packages. Training itself uses local files.

```sh
run_dir="$(mktemp -d)"
python3.9 -m venv "$run_dir/env"
"$run_dir/env/bin/pip" install -r tools/training/train-requirements.txt
curl --fail --location 'https://huggingface.co/Xenova/all-MiniLM-L6-v2/resolve/751bff37182d3f1213fa05d7196b954e230abad9/onnx/model_quantized.onnx' --output "$run_dir/upstream.onnx"
"$run_dir/env/bin/python" tools/training/train_encoder.py \
  --baseline "$run_dir/upstream.onnx" --work "$run_dir/activations" \
  --output "$run_dir/tab-grouping.onnx" --metrics "$run_dir/metrics.json"
```

The job checks the upstream SHA-256 and automatically uses Apple Metal when available. Pass `--device cpu` for a CPU-only training run. Different numerical backends may produce slightly different weights. Validation thresholds are calibrated separately for each encoder and held fixed for testing. The metrics also report the fraction of held-out tabs for which the highest-ranked labeled candidate belongs to the same intended group. These scores describe the synthetic test pages and the separate human-authored scenarios. Actual browsing can differ.
