"""Paths, environment and processing presets shared by the server, scripts and tests.

Everything here is local. Importing this module sets the environment variables that
keep the official Cactus SDK from contacting the network at runtime:

* ``CACTUS_TELEMETRY=0`` disables the SDK's anonymous usage counter.
* ``HF_HUB_OFFLINE=1`` stops huggingface_hub from making requests.
* ``CACTUS_LIB_PATH`` points the SDK at the project-local, checksum-verified engine,
  so it never fetches the engine manifest.

The weights are passed explicitly to ``cactus.Mirage(weights=...)``, which bypasses
``fetch.fetch_weights`` (that function pings Hugging Face on every call to count
downloads).
"""
from __future__ import annotations

import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MODELS_DIR = ROOT / "models"
WEIGHTS_PATH = Path(os.environ.get("MIRAGE_WEIGHTS", MODELS_DIR / "mirage.cact"))
ENGINE_PATH = Path(os.environ.get("MIRAGE_ENGINE", MODELS_DIR / "engine" / "libcactus.dylib"))
MANIFEST_PATH = MODELS_DIR / "MANIFEST.json"
FRONTEND_DIR = ROOT / "frontend"
DESIGN_DIR = ROOT / "design-system"
SAMPLES_DIR = ROOT / "samples"
BENCH_DIR = ROOT / "benchmarks"

HOST = os.environ.get("MIRAGE_HOST", "127.0.0.1")
PORT = int(os.environ.get("MIRAGE_PORT", "8000"))
# 4 = the M4's performance cores. Measured fastest and most stable on this machine
# (see benchmarks/RESULTS.md); 0 lets the engine pick.
THREADS = int(os.environ.get("MIRAGE_THREADS", "4"))


def offline_environment() -> None:
    os.environ["CACTUS_TELEMETRY"] = "0"
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ.setdefault("DO_NOT_TRACK", "1")
    if ENGINE_PATH.is_file():
        os.environ["CACTUS_LIB_PATH"] = str(ENGINE_PATH)


# ---------------------------------------------------------------------------
# Option vocabulary, discovered by probing the native engine (cactus 4.3.0,
# engine 4.2.2). Invalid values are rejected by the engine with a message.
# ---------------------------------------------------------------------------
SECTIONS = ["scene", "objects", "regions", "text", "relations", "events", "reasoning"]
FIELDS = ["bbox", "score", "mask", "position", "description"]
MASK_FORMATS = ["largest", "merged", "polygons", "bitmap"]
LANGUAGES = ["en", "de", "fr", "es", "it", "nl", "pl"]

# Numeric option keys the engine accepts (validated natively).
NUMERIC_OPTIONS = {"conf": float, "text_conf": float, "max_objects": int,
                   "max_text_lines": int, "max_tokens": int}
BOOL_OPTIONS = {"nms", "agnostic_nms"}

PRESETS = {
    # Objects with boxes and scores only: the least output to parse and draw.
    "performance": {
        "sections": ["objects"],
        "fields": ["bbox", "score"],
    },
    # Objects, scene description and OCR, no masks.
    "balanced": {
        "sections": ["scene", "objects", "text"],
        "fields": ["bbox", "score", "position", "description"],
    },
    # Everything the engine supports.
    "full": {
        "sections": list(SECTIONS),
        "fields": list(FIELDS),
        "mask_format": "polygons",
    },
}


def sanitize_options(raw: dict) -> dict:
    """Keep only keys the engine understands; the engine still validates the values.

    Unknown top-level keys are silently ignored by the engine, so filtering here makes
    the options shown in the UI exactly the options that took effect.
    """
    out: dict = {}
    if not isinstance(raw, dict):
        return out
    for key in ("sections", "fields"):
        if key in raw and isinstance(raw[key], list):
            vocab = SECTIONS if key == "sections" else FIELDS
            out[key] = [v for v in raw[key] if v in vocab]
    if raw.get("mask_format") in MASK_FORMATS:
        out["mask_format"] = raw["mask_format"]
    for key, kind in NUMERIC_OPTIONS.items():
        if raw.get(key) is not None and raw.get(key) != "":
            try:
                out[key] = kind(raw[key])
            except (TypeError, ValueError):
                pass
    for key in BOOL_OPTIONS:
        if isinstance(raw.get(key), bool):
            out[key] = raw[key]
    if isinstance(raw.get("form"), dict) and raw["form"]:
        out["form"] = raw["form"]
    return out
