# Local multilingual encoder

The packaged ONNX model is the int8 export of multilingual-e5-small. Its upstream model card identifies the license as MIT. Model weights are reproduced exactly when concatenating model-part1.bin and model-part2.bin in that order. The complete weights have SHA-256 `f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193`. The package also contains a compact JSON serialization of the matching tokenizer data, with the original values preserved. [Upstream model and attribution](https://huggingface.co/intfloat/multilingual-e5-small/tree/614241f622f53c4eeff9890bdc4f31cfecc418b3) · [Pinned quantized export](https://huggingface.co/Xenova/multilingual-e5-small/tree/761b726dd34fb83930e26aab4e9ac3899aa1fa78) · [MIT license](MODEL-LICENSE).

The authors are Liang Wang, Nan Yang, Xiaolong Huang, Linjun Yang, Rangan Majumder and Furu Wei. [Model technical report](https://arxiv.org/abs/2402.05672).

The file `tokenizer.js` embeds the minified CommonJS distribution of @huggingface/tokenizers 0.2.0 in a local classic-script wrapper for the extension service worker. Apache License 2.0 applies to that library. [Library and attribution](https://www.npmjs.com/package/@huggingface/tokenizers/v/0.2.0) · [Apache license](TOKENIZERS-LICENSE).
