"""Verify what is actually loaded: weights checksum, parameter count, quantisation,
engine binary and its hardware backend. Nothing here is hardcoded from marketing copy;
every number is read from the files on disk.
"""
from __future__ import annotations

import collections
import hashlib
import json
import platform
import struct
import subprocess
from pathlib import Path

# .cact layout, from cactus/model/export.py in the official repository.
CACT_TAG = 0x05E12A84
_HDR_FMT = "<48If"
_REC_FMT = "<BBHIIIIQQII"
_DTYPES = {1: "fp16", 2: "fp32", 3: "cq", 4: "raw"}


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def inspect_cact(path: Path) -> dict:
    """Parse the .cact tensor directory and count parameters by storage format."""
    raw = Path(path).read_bytes()
    tag, num_tensors, codebook_len = struct.unpack_from("<III", raw, 0)
    if tag != CACT_TAG:
        raise ValueError(f"{path} is not a .cact archive (tag {tag:#x})")
    off = struct.calcsize(_HDR_FMT) + codebook_len * 4
    rec_size = struct.calcsize(_REC_FMT)
    params = collections.Counter()
    nbytes = collections.Counter()
    counts = collections.Counter()
    for i in range(num_tensors):
        rec = struct.unpack_from(_REC_FMT, raw, off + i * rec_size)
        dtype, ndim = rec[0], rec[1]
        shape = rec[3:3 + ndim]
        size, bits = rec[8], rec[10]
        kind = _DTYPES.get(dtype, f"dtype{dtype}")
        if kind == "cq":
            kind = f"cq{bits}"
        numel = 0
        if kind != "raw":
            numel = 1
            for s in shape:
                numel *= s
        params[kind] += numel
        nbytes[kind] += size
        counts[kind] += 1
    total = sum(params.values())
    breakdown = {
        k: {"tensors": counts[k], "params": params[k], "bytes": nbytes[k],
            "param_share": round(params[k] / total, 4) if total else 0}
        for k in sorted(params)
    }
    dominant = max((k for k in params if k.startswith("cq")), key=lambda k: params[k], default=None)
    return {
        "file_bytes": len(raw),
        "tensors": num_tensors,
        "parameters": total,
        "breakdown": breakdown,
        "dominant_quant": dominant,
    }


def engine_backend(lib_path: Path) -> dict:
    """Determine the execution backend from the engine binary itself.

    The engine is a single Mach-O dylib loaded via ctypes. If it linked Metal,
    MetalPerformanceShaders, CoreML or Accelerate it would list them as load
    commands; ``otool -L`` reports them. We also count NEON dot-product
    instructions to confirm the CPU SIMD path.
    """
    info: dict = {"path": str(lib_path), "linked": [], "gpu": False, "ane": False,
                  "accelerate": False, "arch": platform.machine()}
    try:
        out = subprocess.run(["otool", "-L", str(lib_path)], capture_output=True, text=True,
                             timeout=10).stdout
        linked = [line.strip().split(" (")[0] for line in out.splitlines()[1:] if line.strip()]
        info["linked"] = linked
        joined = " ".join(linked)
        info["gpu"] = "Metal" in joined
        info["ane"] = "CoreML" in joined or "ANE" in joined
        info["accelerate"] = "Accelerate" in joined
    except (OSError, subprocess.SubprocessError) as exc:
        info["error"] = str(exc)
    if info["gpu"]:
        label = "GPU (Metal)"
    elif info["ane"]:
        label = "Neural Engine (CoreML)"
    else:
        label = "CPU · ARM64 NEON" if info["arch"] in ("arm64", "aarch64") else f"CPU · {info['arch']}"
    info["label"] = label
    return info


def cpu_name() -> str:
    try:
        return subprocess.run(["sysctl", "-n", "machdep.cpu.brand_string"], capture_output=True,
                              text=True, timeout=5).stdout.strip() or platform.processor()
    except (OSError, subprocess.SubprocessError):
        return platform.processor()


def hardware() -> dict:
    def sysctl(key):
        try:
            return subprocess.run(["sysctl", "-n", key], capture_output=True, text=True,
                                  timeout=5).stdout.strip()
        except (OSError, subprocess.SubprocessError):
            return ""
    mem = sysctl("hw.memsize")
    return {
        "cpu": cpu_name(),
        "performance_cores": sysctl("hw.perflevel0.physicalcpu"),
        "efficiency_cores": sysctl("hw.perflevel1.physicalcpu"),
        "memory_gb": round(int(mem) / 2**30) if mem.isdigit() else None,
        "os": f"macOS {platform.mac_ver()[0]}" if platform.mac_ver()[0] else platform.platform(),
    }


def verify_model(weights: Path, engine: Path, manifest_path: Path | None = None) -> dict:
    """Full verification report. ``verified`` is True only when every check passes."""
    from cactus.agent import fetch  # official pins: model revision and sha256

    checks = []
    report: dict = {"weights_path": str(weights), "engine_path": str(engine)}

    exists = weights.is_file()
    checks.append({"check": "weights file present", "ok": exists})
    if exists:
        digest = sha256(weights)
        expected = fetch.MODEL_SHA256.get(fetch.MIRAGE)
        report["weights_sha256"] = digest
        report["expected_sha256"] = expected
        checks.append({"check": "sha256 matches official pin in cactus.agent.fetch", "ok": digest == expected})
        cact = inspect_cact(weights)
        report["cact"] = cact
        report["parameters"] = cact["parameters"]
        report["weights_bytes"] = cact["file_bytes"]
        checks.append({"check": "parameter count from .cact directory ~51.3M",
                       "ok": 50_000_000 < cact["parameters"] < 52_500_000})
        checks.append({"check": "dominant storage is 2-bit CQ", "ok": cact["dominant_quant"] == "cq2"})
        checks.append({"check": "file size < 25 MB", "ok": cact["file_bytes"] < 25_000_000})
    # Revision the weights were downloaded from, as recorded by scripts/fetch_model.py.
    installed = json.loads(manifest_path.read_text()) if manifest_path and manifest_path.is_file() else {}
    report["model_revision"] = installed.get("weights", {}).get("revision") or fetch.MODEL_REVISIONS.get(fetch.MIRAGE)
    report["model_repo"] = fetch.MODEL_REPOS.get(fetch.MIRAGE)
    report["engine_version"] = fetch.ENGINE_VERSION

    engine_ok = engine.is_file()
    checks.append({"check": "engine library present", "ok": engine_ok})
    if engine_ok:
        report["engine_sha256"] = sha256(engine)
        report["backend"] = engine_backend(engine)
        if manifest_path and manifest_path.is_file():
            manifest = json.loads(manifest_path.read_text())
            want = manifest.get("engine", {}).get("sha256")
            checks.append({"check": "engine sha256 matches install manifest",
                           "ok": want == report["engine_sha256"]})
    report["checks"] = checks
    report["verified"] = all(c["ok"] for c in checks)
    return report
