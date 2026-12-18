# Bundled offline inference assets

The public tab affinity weights were trained using Mozilla Smart Tab Grouping, th3nolo’s TabCrew synthetic tab sessions (CC BY 4.0), and assistant-authored examples. [Source revisions, attribution and training method](../tools/training/public-tabs/README.md)

The extension includes two locally trained purpose classifiers, a learned similarity measure for pairs of tabs, and models for forming and reviewing groups. Version 3.4.2 compares each possible grouping with other projects in the open window. It can recognize an unfamiliar task and leave an email ungrouped if its references are missing. Training used fictional correspondence and browsing windows. [Training method and corpus](../tools/training/transfer-training.md).

`minilm/model_quantized.onnx` is a modified MiniLM encoder. Comet Tab Archive fine-tuned the final Transformer block’s feed-forward output projection and LayerNorm parameters on synthetic tab-grouping pairs, then continued training on 10,000 distinct simulated browsing windows for version 3.3.3. Version 3.4.1 combines this adapted encoder and the original encoder in one model with shared layers and two outputs. Each single-output model can be recovered byte for byte from the bundled file. The vocabulary is the original unmodified file. The model and vocabulary are distributed under the [Apache License 2.0](minilm/LICENSE). See the [training instructions](../tools/training/versions-training.md) and [held-out measurements](../tools/training/versions-train-metrics.json). The compact 3.3.2 checkpoint in `tools/training/checkpoints` records the earlier modifications under the same license.

The upstream quantized ONNX weights have SHA-256 `afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1`. The source is the English sentence encoder distributed by Sentence Transformers and converted to ONNX by Xenova. [Upstream encoder](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2) · [Pinned ONNX conversion](https://huggingface.co/Xenova/all-MiniLM-L6-v2/tree/751bff37182d3f1213fa05d7196b954e230abad9).

`ort/ort.wasm.min.js` and `ort/ort-wasm-simd.wasm` are unmodified files from the `dist` directory of [onnxruntime-web 1.17.3](https://www.npmjs.com/package/onnxruntime-web/v/1.17.3), copyright Microsoft Corporation. The MIT license and upstream third-party notices are in `ort/LICENSE` and `ort/ThirdPartyNotices.txt`.

| File | SHA-256 |
| --- | --- |
| model_quantized.onnx | bf9687832c468b8ee7ec83f7290d5e5ac2d534d2f8008cd988c662afb4f2b0e3 |
| purpose-head.js | ada7719164cc1c5f9005b8b36852fbb449998711e328fc1df36b086bd8af1f68 |
| purpose-broad.js | 65083b36303d7cd94e925f9320d0ac9f7794bdeedd9b30daeba80f072150fff9 |
| purpose-metric.js | a5cf1b4785365422e1b8659088a7f93c2944c29e4778935d6dfc9445d926c5e1 |
| purpose-decoder.js | a7a3b7eea8f21c8224f45d31a9d93037b39dc70c3079898f15297fd7f399350d |
| purpose-open.js | c4b625a578d52415f820d8992e8a4c963ca5c3f71ba3f8d73482bc53488b47b7 |
| purpose-semantic-check.js | 2880fcc1ae7b17141f1b0513b2486a2833a9b9f264b966b3afbefeaec732e186 |
| vocab.txt | 07eced375cec144d27c900241f3e339478dec958f92fddbc551f295c992038a3 |
| purpose-boundary.js | 0427f3e33f6fe559e08fee1b9fffcb26c581b3f032e486df0f19185553d3cb14 |
| ort.wasm.min.js | 654435ead2d823e56d5893ec53be49f6ddb7e827096561aae63501071470cf23 |
| ort-wasm-simd.wasm | 6783fcd6647ce1b426a527c31412a9c40894552faa609e9c931b3239a3438071 |

Version 3.4.3 compares unfamiliar projects with an additional local multilingual encoder and can translate Spanish or French excerpts for the main grouping model. The model bytes, tokenizer, language files and runtimes ship inside the extension. [Multilingual encoder and tokenizer notices](e5/NOTICE.md) · [Translation engine and model notices](bergamot/NOTICE.md).

Version 3.4.4 also includes a locally trained scorer for separating closely related webpage projects. [Training examples, fitted parameters and reproduction](../tools/training/web-boundaries/method.md).

The optional Qwen3 reranker compares two pages using the local GPU. Its packaged weights, tokenizer, runtime versions, licenses and reproducible graph modifications are documented in the [Qwen model notice](qwen/NOTICE.md).

The public tab affinity weights also derive from CLINC150 (Larson et al., CC BY 3.0) and Banking77 (PolyAI, CC BY 4.0). Source links and transformations appear in the [training report](../tools/training/public-tabs/README.md). The optional whole-window model uses Qwen3.5, TabCrew and llama.cpp. [Attribution and checksums](tabcrew/NOTICE.md)

The expanded compact affinity model also learns from Stack Exchange duplicate page-title pairs published by Sentence Transformers and Mozilla’s Common Crawl topic labels. The training notes identify the exact snapshots and transformations. [Source records and attribution](../tools/training/public-tabs/README.md) · [Stack Exchange licensing](https://stackoverflow.com/help/licensing)

The topic and activity classifiers use MTOP, HuffPost News Category, AG News, DBpedia, SNIPS, 20 Newsgroups, Bitext customer support, arXiv, bioRxiv, medRxiv, Amazon MASSIVE, Mozilla topic labels and the Stack Exchange and Reddit portions of UKPLab’s TWEAC dataset. [Training and attribution](../tools/training/public-tabs/README.md#sources) · [Additional source files and SHA-256 checksums](../tools/training/public-tabs/subject-inputs.json)

The compact topic classifiers also use MTOP intent examples by Li et al. and the News Category Dataset by Rishabh Misra, sourced from HuffPost. The repository distributes the derived classifiers. The training script records source revisions and verifies each downloaded file. [MTOP](https://huggingface.co/datasets/mteb/mtop_intent) · [News Category Dataset](https://huggingface.co/datasets/heegyu/news-category-dataset) · [Training script](../tools/training/public-tabs/train-topics.py)
