# Offline Qwen tab comparisons

The extension includes a derived 4-bit ONNX version of Qwen3-Reranker-0.6B, developed by the Qwen team. The model compares a query tab and a candidate page and returns a signed score. All inference and tokenization run in the browser. The offscreen worker starts on demand, uses a local WebGPU adapter and releases GPU resources when idle. If hardware or models are unavailable, the sorter can use its other on-device evidence. [Upstream Qwen model card and Apache 2.0 license declaration](https://huggingface.co/Qwen/Qwen3-Reranker-0.6B/tree/e61197ed45024b0ed8a2d74b80b4d909f1255473) · [Apache License 2.0](MODEL-LICENSE)

## Weights and tokenizer

The source is the ONNX Community conversion at revision `9995c50e2310679108a55f5ccd16ba8be9f17c20`. Its `onnx/model_q4.onnx` has SHA-256 `787193952a9aa58374381ec7647b160ac6c200a386dbfc3bc998a3c458081330`. The unmodified tokenizer JSON from that revision has SHA-256 `aeb13307a71acd8fe81861d94ad54ab689df773318809eed3cbe794b4492dae4`. [Pinned ONNX conversion](https://huggingface.co/onnx-community/Qwen3-Reranker-0.6B-ONNX/tree/9995c50e2310679108a55f5ccd16ba8be9f17c20)

Comet Tab Archive replaced the vocabulary-wide output head with the difference between the final yes and no logits, compressed the input embedding table to scaled eight-bit rows, and retained the attention-cache outputs to reuse each query across candidate pages. The derived graph has 432,851,270 bytes. Concatenating `rank-01.bin` through `rank-09.bin` in order gives SHA-256 `0b63ad52f087ba13e61d5dcbc39374ea4deb8cd04fbec816a0044a06d8b39c72`. Every shipped part is 48 MiB or smaller. [Per-file checksums](SHA256SUMS) · [Rebuild script](../../tools/training/qwen/package_reranker.py)

The verified rebuild used Python 3.9, NumPy 1.26.4, ONNX 1.17.0 and Hugging Face tokenizers 0.20.3. Run from the repository root. Supply the pinned upstream model, tokenizer and an empty output directory.

```sh
python tools/training/qwen/package_reranker.py /path/to/model_q4.onnx /path/to/tokenizer.json /tmp/qwen-rebuilt
```

## Runtime

The unmodified WebGPU JavaScript and Asyncify WebAssembly runtime are from Microsoft’s `onnxruntime-web` package, version 1.31.1, under the MIT license. The runtime uses the same checked-in Hugging Face tokenizer library as the multilingual E5 encoder. [ONNX Runtime Web 1.31.1 distribution](https://www.npmjs.com/package/onnxruntime-web/v/1.31.1) · [MIT license](ORT-LICENSE) · [Upstream third-party notices](ORT-ThirdPartyNotices.txt) · [Tokenizer attribution](../e5/NOTICE.md)


## Verify browser inference

With the repository’s Playwright Chromium installation and WebGPU hardware available, run this command to compare a fictional dosimetry email against a physics reference and an unrelated grocery list. It uses a disposable, offline, headless Chromium profile and checks the result order and the in-memory score cache.

```sh
node tools/training/qwen/verify_browser.cjs
```
