"""Install the local whole-window model for this unpacked extension in Comet on Apple silicon."""

import argparse
import hashlib
import json
import os
import platform
import shutil
import subprocess
import tarfile
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
NAME = "com.comettabarchive.tabcrew"
VERSION = "b13435-q5-1"
FILES = {
    "model.gguf": (
        "https://huggingface.co/unsloth/Qwen3.5-0.8B-GGUF/resolve/6ab461498e2023f6e3c1baea90a8f0fe38ab64d0/Qwen3.5-0.8B-Q5_K_M.gguf",
        "c3ef5827b322c4be08a3a26ce424460d8b37daf593356c2cc1f4e40a7ab0581b",
    ),
    "runtime.tar.gz": (
        "https://github.com/ggml-org/llama.cpp/releases/download/b13435/llama-b13435-bin-macos-arm64.tar.gz",
        "b8fc9481304339d3cc5f65765c15a586ac23685a889e7f1c0d72a2e3218240b4",
    ),
}


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1048576), b""):
            h.update(block)
    return h.hexdigest()


def install(cache):
    if (platform.system(), platform.machine()) != ("Darwin", "arm64"):
        raise SystemExit(
            "The optional accelerated host currently supports Apple silicon macOS."
        )
    support = Path.home() / "Library/Application Support"
    base = support / "Comet Tab Archive"
    base.mkdir(exist_ok=True)
    cache.mkdir(parents=True, exist_ok=True)
    for name, (url, expected) in FILES.items():
        path = cache / name
        if not path.exists() or digest(path) != expected:
            with tempfile.NamedTemporaryFile(dir=cache) as temp:
                subprocess.run(
                    ["curl", "-fLsS", "--retry", "3", url, "-o", temp.name], check=True
                )
                if digest(Path(temp.name)) != expected:
                    raise ValueError("Unexpected checksum for " + name)
                shutil.copyfile(temp.name, path)
    # Publish a complete version only after the runtime and both model files are ready.
    dest = base / VERSION
    if not dest.is_dir():
        with tempfile.TemporaryDirectory(dir=base) as tmp:
            stage = Path(tmp) / "stage"
            stage.mkdir()
            runtime = stage / "runtime"
            runtime.mkdir()
            with tarfile.open(cache / "runtime.tar.gz") as archive:
                for entry in archive:
                    item = Path(entry.name).name
                    if not (
                        item.endswith(".dylib")
                        or item in ("llama-completion", "LICENSE")
                    ):
                        continue
                    if entry.isfile():
                        with (
                            archive.extractfile(entry) as src,
                            (runtime / item).open("wb") as out,
                        ):
                            shutil.copyfileobj(src, out)
                        (runtime / item).chmod(0o755)
                    elif entry.issym() and Path(entry.linkname).name == entry.linkname:
                        (runtime / item).symlink_to(entry.linkname)
            shutil.copyfile(cache / "model.gguf", stage / "model.gguf")
            shutil.copyfile(
                ROOT / "vendor/tabcrew/mixed-sft-lora.gguf", stage / "adapter.gguf"
            )
            shutil.copyfile(
                ROOT / "vendor/tabcrew/MODEL-LICENSE", stage / "MODEL-LICENSE"
            )
            stage.rename(dest)
    host = dest / "host.py"
    with tempfile.NamedTemporaryFile(dir=dest, delete=False) as out:
        out.write((HERE / "host.py").read_bytes())
    os.chmod(out.name, 0o755)
    os.replace(out.name, host)
    extension_id = "".join(
        chr(97 + int(c, 16))
        for c in hashlib.sha256(str(ROOT).encode()).hexdigest()[:32]
    )
    manifest = {
        "name": NAME,
        "description": "On-device tab grouping",
        "path": str(host),
        "type": "stdio",
        "allowed_origins": [f"chrome-extension://{extension_id}/"],
    }
    # Comet on macOS looks up per-user native hosts in the shared Chromium location.
    folder = support / "Google/Chrome/NativeMessagingHosts"
    folder.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=folder, mode="w", delete=False) as out:
        json.dump(manifest, out)
    os.replace(out.name, folder / (NAME + ".json"))
    print(folder / (NAME + ".json"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--cache", type=Path, default=Path.home() / "Library/Caches/Comet Tab Archive"
    )
    install(parser.parse_args().cache)
