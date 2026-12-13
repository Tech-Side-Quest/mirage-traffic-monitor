"""Standalone Mirage smoke test: load once, describe a sample image, print the complete
raw response and a schema summary. Runs fully offline from ./models.

    ./.venv/bin/python scripts/smoke_test.py [image] [--full]
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from backend import config  # noqa: E402
from backend.model import MirageEngine, decode_image  # noqa: E402


def schema(value, depth=0):
    """Compact type sketch of a JSON value."""
    if isinstance(value, dict):
        return {k: schema(v, depth + 1) for k, v in value.items()}
    if isinstance(value, list):
        if not value:
            return "list[empty]"
        if all(isinstance(v, (int, float)) for v in value):
            return f"list[number] (len {len(value)})"
        return [schema(value[0], depth + 1), f"... {len(value)} items"]
    return type(value).__name__


def main() -> int:
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    image = Path(args[0]) if args else config.SAMPLES_DIR / "demo_desk.jpg"
    engine = MirageEngine()
    report = engine.load()
    print("== verification ==")
    for c in report["checks"]:
        print(f"  {'PASS' if c['ok'] else 'FAIL'}  {c['check']}")
    print(f"  parameters      {report['parameters']:,}")
    print(f"  weights bytes   {report['weights_bytes']:,}")
    print(f"  backend         {report['backend']['label']}  (linked: {', '.join(report['backend']['linked'])})")
    print(f"  engine loaded   {report['engine_loaded_from']}")
    print(f"  init            {engine.init_ms} ms")

    data = image.read_bytes()
    rgb, w, h, decode_ms = decode_image(data)
    options = dict(config.PRESETS["full"])
    t0 = time.perf_counter_ns()
    result, model_ms = engine.describe_rgb(rgb, w, h, options)
    total = (time.perf_counter_ns() - t0) / 1e6
    print(f"\n== inference on {image.name} ({w}x{h}) ==")
    print(f"  decode {decode_ms} ms · model {model_ms} ms (first call) · wall {total:.1f} ms")
    print("\n== schema ==")
    print(json.dumps(schema(result), indent=2))
    print("\n== complete raw response ==")
    print(json.dumps(result, indent=2, ensure_ascii=False))
    out = config.SAMPLES_DIR / "sample_inference.json"
    out.write_text(json.dumps({"image": image.name, "width": w, "height": h, "options": options,
                               "model_ms_first_call": model_ms, "result": result},
                              indent=2, ensure_ascii=False))
    print(f"\nsaved {out}")
    ok = report["verified"] and isinstance(result, dict) and "objects" in result
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
