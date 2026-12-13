"""Download the official Mirage weights and Cactus engine once, verify, and copy them
into ./models so the app runs fully offline afterwards.

Uses the official downloader in cactus.agent.fetch, which downloads from a pinned Hugging Face
commit (see MIRAGE_REVISION) and checks SHA-256 for both the engine wheel and the weights. Only mirage.cact
(~21.6 MB) and the engine for this platform are downloaded; the 216 MB safetensors
training checkpoint is NOT downloaded.
"""
from __future__ import annotations

import json
import shutil
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import os  # noqa: E402

os.environ["CACTUS_TELEMETRY"] = "0"

from backend import config  # noqa: E402
from backend.verify import sha256, verify_model  # noqa: E402

# Mirage weights are downloaded from this Hugging Face revision of Cactus-Compute/mirage.
# cactus-compute 4.3.0 pins 76c1e9e533 (2026-11-05), which predates the model-card commit
# that declares the Apache-2.0 license (2026-11-06). 3d03cee88c is a later revision whose
# model card declares Apache-2.0, and its mirage.cact is byte-identical to the SDK's pin, so
# the SDK's SHA-256 check (fetch.MODEL_SHA256) still applies unchanged.
MIRAGE_REVISION = "3d03cee88c0acbe4e71b94b567ab14e6e55f40c9"


def main() -> int:
    from cactus.agent import fetch

    fetch.MODEL_REVISIONS[fetch.MIRAGE] = MIRAGE_REVISION
    config.MODELS_DIR.mkdir(parents=True, exist_ok=True)
    config.ENGINE_PATH.parent.mkdir(parents=True, exist_ok=True)

    if config.WEIGHTS_PATH.is_file() and sha256(config.WEIGHTS_PATH) == fetch.MODEL_SHA256[fetch.MIRAGE] \
            and config.ENGINE_PATH.is_file() and config.MANIFEST_PATH.is_file():
        print(f"[fetch] already installed: {config.WEIGHTS_PATH}")
    else:
        print(f"[fetch] engine {fetch.ENGINE_VERSION} @ {fetch.ENGINE_REVISION[:10]} (pinned, sha256-checked)")
        lib = fetch.fetch_library()
        print(f"[fetch] weights {fetch.MODEL_REPOS[fetch.MIRAGE]} @ {fetch.MODEL_REVISIONS[fetch.MIRAGE][:10]}")
        weights = fetch.fetch_weights(fetch.MIRAGE)
        shutil.copyfile(weights, config.WEIGHTS_PATH)
        shutil.copyfile(lib, config.ENGINE_PATH)
        manifest = {
            "installed_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "cactus_compute": __import__("cactus").__version__,
            "weights": {
                "file": "mirage.cact",
                "repo": fetch.MODEL_REPOS[fetch.MIRAGE],
                "revision": fetch.MODEL_REVISIONS[fetch.MIRAGE],
                "sha256": sha256(config.WEIGHTS_PATH),
                "bytes": config.WEIGHTS_PATH.stat().st_size,
            },
            "engine": {
                "file": "engine/libcactus.dylib",
                "repo": fetch.ENGINE_REPO,
                "version": fetch.ENGINE_VERSION,
                "revision": fetch.ENGINE_REVISION,
                "sha256": sha256(config.ENGINE_PATH),
                "bytes": config.ENGINE_PATH.stat().st_size,
            },
        }
        config.MANIFEST_PATH.write_text(json.dumps(manifest, indent=2))

    report = verify_model(config.WEIGHTS_PATH, config.ENGINE_PATH, config.MANIFEST_PATH)
    for c in report["checks"]:
        print(f"[verify] {'PASS' if c['ok'] else 'FAIL'}  {c['check']}")
    print(f"[verify] parameters={report.get('parameters'):,}  bytes={report.get('weights_bytes'):,}  "
          f"backend={report.get('backend', {}).get('label')}")
    return 0 if report["verified"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
