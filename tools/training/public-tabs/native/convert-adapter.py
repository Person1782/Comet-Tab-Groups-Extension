"""Convert the pinned TabCrew Qwen3.5 SFT adapter to llama.cpp's GGUF LoRA layout."""

import argparse
import hashlib
import json
import re
import struct
from pathlib import Path

import gguf
import numpy as np

parser = argparse.ArgumentParser()
parser.add_argument("safetensors", type=Path)
parser.add_argument("output", type=Path)
args = parser.parse_args()
data = args.safetensors.read_bytes()
if (
    hashlib.sha256(data).hexdigest()
    != "8ab0141ca7f1e59b64c5f48fe905cd31c3224cd6c5bd86604398546da3a9b8b1"
):
    raise ValueError("Expected the published TabCrew mixed-SFT adapter")
(size,) = struct.unpack_from("<Q", data)
tensors = json.loads(data[8 : 8 + size])
writer = gguf.GGUFWriter(str(args.output), "qwen35")
writer.add_type("adapter")
writer.add_string("adapter.type", "lora")
writer.add_float32("adapter.lora.alpha", 16.0)
names = {
    "up_proj": "ffn_up",
    "down_proj": "ffn_down",
    "gate_proj": "ffn_gate",
    "q_proj": "attn_q",
    "k_proj": "attn_k",
    "v_proj": "attn_v",
    "o_proj": "attn_output",
}
for key, tensor in tensors.items():
    if key == "__metadata__":
        continue
    layer, name, side = re.search(
        r"layers\.(\d+)\.[^.]+\.([a-z_]+)\.lora_([AB])\.weight$", key
    ).groups()
    start, end = tensor["data_offsets"]
    if tensor["dtype"] != "F32":
        raise ValueError("Unexpected tensor precision")
    values = np.frombuffer(
        data[8 + size + start : 8 + size + end], dtype="<f4"
    ).reshape(tensor["shape"])
    writer.add_tensor(
        f"blk.{layer}.{names[name]}.weight.lora_{side.lower()}", values.astype("f2")
    )
writer.write_header_to_file()
writer.write_kv_data_to_file()
writer.write_tensors_to_file()
writer.close()
