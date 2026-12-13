"""Benchmark the installed Mirage model on this machine.

Measures, with time.perf_counter_ns():
  * cold start in fresh processes: import, model init, first inference
  * warm latency per processing preset (>= 30 measured runs after warm-up)
  * thread-count sweep, input-resolution sweep (separating JPEG encode / decode /
    model time), sustained throughput, process RSS and CPU utilisation.

Writes benchmarks/results.json and benchmarks/RESULTS.md. Nothing is copied from
the official Samsung Galaxy S26 numbers; every value here is measured.

    ./.venv/bin/python scripts/benchmark.py [--quick]
"""
from __future__ import annotations

import io
import json
import os
import platform
import statistics
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from backend import config  # noqa: E402

config.offline_environment()

import psutil  # noqa: E402
from PIL import Image  # noqa: E402

QUICK = "--quick" in sys.argv
N = 10 if QUICK else 40
WARMUP = 3 if QUICK else 5
IMAGES = ["coco_street.jpg", "coco_cats.jpg", "coco_stopsign.jpg", "synthetic_text.png"]


def stats(xs: list[float]) -> dict:
    xs = sorted(xs)
    n = len(xs)
    p95 = xs[min(n - 1, max(0, int(round(0.95 * (n - 1)))))]
    mean = statistics.fmean(xs)
    return {"n": n, "mean": round(mean, 2), "median": round(statistics.median(xs), 2),
            "p95": round(p95, 2), "min": round(xs[0], 2), "max": round(xs[-1], 2),
            "stdev": round(statistics.pstdev(xs), 2), "throughput_per_s": round(1000 / mean, 2)}


def ms(ns: int) -> float:
    return ns / 1e6


COLD_SNIPPET = r"""
import json, os, sys, time
t0 = time.perf_counter_ns()
sys.path.insert(0, {root!r})
from backend import config; config.offline_environment()
import cactus
t1 = time.perf_counter_ns()
cactus.set_threads({threads})
m = cactus.Mirage(weights={weights!r})
t2 = time.perf_counter_ns()
from PIL import Image
img = Image.open({image!r}).convert('RGB'); rgb = img.tobytes()
t3 = time.perf_counter_ns()
m.describe(rgb, width=img.width, height=img.height, **{opts!r})
t4 = time.perf_counter_ns()
m.describe(rgb, width=img.width, height=img.height, **{opts!r})
t5 = time.perf_counter_ns()
import psutil
print(json.dumps({{"import_ms": (t1-t0)/1e6, "init_ms": (t2-t1)/1e6, "first_inference_ms": (t4-t3)/1e6,
                  "second_inference_ms": (t5-t4)/1e6, "rss_mb": psutil.Process().memory_info().rss/2**20}}))
"""


def cold_start(runs: int = 3) -> list[dict]:
    out = []
    for _ in range(runs):
        code = COLD_SNIPPET.format(root=str(ROOT), threads=config.THREADS, weights=str(config.WEIGHTS_PATH),
                                   image=str(config.SAMPLES_DIR / "coco_street.jpg"),
                                   opts=config.PRESETS["full"])
        t0 = time.perf_counter_ns()
        res = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=120,
                             env={**os.environ, "CACTUS_TELEMETRY": "0", "HF_HUB_OFFLINE": "1"})
        wall = ms(time.perf_counter_ns() - t0)
        if res.returncode != 0:
            raise RuntimeError(res.stderr)
        row = json.loads(res.stdout.strip().splitlines()[-1])
        row["process_wall_ms"] = wall
        out.append({k: round(v, 2) for k, v in row.items()})
        time.sleep(1)
    return out


THREAD_SNIPPET = r"""
import json, sys
sys.path.insert(0, {root!r})
from backend import config; config.offline_environment()
import cactus
cactus.set_threads({threads})
m = cactus.Mirage(weights={weights!r})
sys.argv = ['x']
from scripts.benchmark import timed_runs, load_rgb
print(json.dumps(timed_runs(m, load_rgb('coco_street.jpg'), {opts!r}, {n}, 3)))
"""


def thread_run(threads: int, n: int) -> dict:
    code = THREAD_SNIPPET.format(root=str(ROOT), threads=threads, weights=str(config.WEIGHTS_PATH),
                                 opts=config.PRESETS["full"], n=n)
    res = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=300,
                         cwd=str(ROOT), env={**os.environ, "CACTUS_TELEMETRY": "0", "HF_HUB_OFFLINE": "1"})
    if res.returncode != 0:
        raise RuntimeError(res.stderr)
    return json.loads(res.stdout.strip().splitlines()[-1])


def system_load() -> dict:
    """Load average + power source, recorded so noisy runs are visible in the report."""
    out = {"load_avg_1_5_15": [round(x, 2) for x in os.getloadavg()]}
    try:
        ps = subprocess.run(["pmset", "-g", "batt"], capture_output=True, text=True, timeout=5).stdout
        out["power"] = "AC" if "AC Power" in ps else ("battery" if "Battery Power" in ps else "unknown")
    except Exception:
        out["power"] = "unknown"
    return out


def load_rgb(name: str, max_side: int | None = None):
    im = Image.open(config.SAMPLES_DIR / name).convert("RGB")
    if max_side:
        im.thumbnail((max_side, max_side))
    return im


def timed_runs(model, im, opts, n, warmup):
    rgb = im.tobytes()
    for _ in range(warmup):
        model.describe(rgb, width=im.width, height=im.height, **opts)
    proc = psutil.Process()
    lat, last = [], None
    cpu0, w0 = proc.cpu_times(), time.perf_counter_ns()
    for _ in range(n):
        t0 = time.perf_counter_ns()
        last = model.describe(rgb, width=im.width, height=im.height, **opts)
        lat.append(ms(time.perf_counter_ns() - t0))
    cpu1, w1 = proc.cpu_times(), time.perf_counter_ns()
    busy = (cpu1.user - cpu0.user + cpu1.system - cpu0.system) / ((w1 - w0) / 1e9)
    s = stats(lat)
    s["avg_cpu_cores_busy"] = round(busy, 2)
    s["objects"] = len(last.get("objects", []))
    s["text_regions"] = len(last.get("text", []))
    s["relations"] = len(last.get("relations", []))
    return s


def main() -> int:
    missing = [n for n in IMAGES if not (config.SAMPLES_DIR / n).is_file()]
    if missing:
        print(f"[bench] missing benchmark images: {', '.join(missing)}\n"
              "        run ./scripts/fetch_samples.sh first (downloads them from images.cocodataset.org)")
        return 2
    import cactus
    report: dict = {"generated_at": time.strftime("%Y-%m-%d %H:%M:%S %Z"), "quick": QUICK,
                    "measured_runs_per_config": N, "warmup_runs": WARMUP,
                    "system_at_start": system_load()}
    from backend.verify import verify_model, hardware
    ver = verify_model(config.WEIGHTS_PATH, config.ENGINE_PATH, config.MANIFEST_PATH)
    report["machine"] = {**hardware(), "python": platform.python_version(),
                         "cactus_compute": cactus.__version__}
    report["model"] = {"parameters": ver["parameters"], "weights_bytes": ver["weights_bytes"],
                       "weights_sha256": ver["weights_sha256"], "verified": ver["verified"],
                       "quantisation": ver["cact"]["breakdown"], "backend": ver["backend"]["label"],
                       "engine_linked_libraries": ver["backend"]["linked"], "threads_default": config.THREADS}

    print("[bench] cold start (3 fresh processes)…", flush=True)
    report["cold_start"] = cold_start(1 if QUICK else 3)
    print(json.dumps(report["cold_start"], indent=1), flush=True)

    proc = psutil.Process()
    rss_before = proc.memory_info().rss / 2**20
    cactus.set_threads(config.THREADS)
    model = cactus.Mirage(weights=str(config.WEIGHTS_PATH))
    report["rss_mb"] = {"before_load": round(rss_before, 1),
                        "after_load": round(proc.memory_info().rss / 2**20, 1)}

    # ---- presets x images ---------------------------------------------------
    report["presets"] = {}
    for preset, opts in config.PRESETS.items():
        report["presets"][preset] = {"options": opts, "images": {}}
        for name in IMAGES:
            im = load_rgb(name)
            s = timed_runs(model, im, opts, N, WARMUP)
            s["resolution"] = f"{im.width}x{im.height}"
            report["presets"][preset]["images"][name] = s
            print(f"[bench] {preset:12s} {name:20s} median {s['median']:7.1f} ms  p95 {s['p95']:7.1f}  "
                  f"cpu {s['avg_cpu_cores_busy']} cores", flush=True)
    report["rss_mb"]["after_presets"] = round(proc.memory_info().rss / 2**20, 1)

    # ---- thread sweep --------------------------------------------------------
    # cactus.set_threads() only applies to models loaded AFTER the call, so every
    # thread count runs in its own fresh process.
    report["threads"] = {}
    for th in [1, 2, 4, 6, 10, 0]:
        s = thread_run(th, max(10, N // 2))
        report["threads"][str(th)] = s
        print(f"[bench] threads={th:2d} median {s['median']:7.1f} ms p95 {s['p95']:7.1f} "
              f"cpu {s['avg_cpu_cores_busy']} cores", flush=True)

    # ---- input resolution sweep with encode / decode separated --------------
    report["resolution"] = {}
    src = Image.open(config.SAMPLES_DIR / "coco_street.jpg").convert("RGB").resize((1280, 852))
    for width in [320, 480, 640, 960, 1280]:
        h = round(width * src.height / src.width)
        frame = src.resize((width, h))
        enc, dec, mdl = [], [], []
        for i in range(WARMUP + max(10, N // 2)):
            t0 = time.perf_counter_ns()
            buf = io.BytesIO()
            frame.save(buf, "JPEG", quality=80)
            t1 = time.perf_counter_ns()
            with Image.open(io.BytesIO(buf.getvalue())) as d:
                d = d.convert("RGB")
                rgb = d.tobytes()
            t2 = time.perf_counter_ns()
            model.describe(rgb, width=width, height=h, **config.PRESETS["full"])
            t3 = time.perf_counter_ns()
            if i >= WARMUP:
                enc.append(ms(t1 - t0)); dec.append(ms(t2 - t1)); mdl.append(ms(t3 - t2))
        report["resolution"][f"{width}x{h}"] = {
            "jpeg_bytes": len(buf.getvalue()), "encode_ms_median": round(statistics.median(enc), 2),
            "decode_ms_median": round(statistics.median(dec), 2), "model": stats(mdl)}
        print(f"[bench] {width}x{h}: encode {statistics.median(enc):.1f} decode {statistics.median(dec):.1f} "
              f"model {statistics.median(mdl):.1f} ms", flush=True)

    # ---- sustained throughput (fanless MacBook Air: watch for throttling) ---
    duration = 10 if QUICK else 60
    im = load_rgb("coco_street.jpg")
    rgb = im.tobytes()
    lat, stamps = [], []
    t_end = time.perf_counter() + duration
    while time.perf_counter() < t_end:
        t0 = time.perf_counter_ns()
        model.describe(rgb, width=im.width, height=im.height, **config.PRESETS["full"])
        lat.append(ms(time.perf_counter_ns() - t0)); stamps.append(time.perf_counter())
    first = [l for l, s in zip(lat, stamps) if s - stamps[0] < 10]
    last = [l for l, s in zip(lat, stamps) if stamps[-1] - s < 10]
    report["sustained"] = {"seconds": duration, "inferences": len(lat),
                           "throughput_per_s": round(len(lat) / duration, 2),
                           "median_first_10s": round(statistics.median(first), 2),
                           "median_last_10s": round(statistics.median(last), 2), "all": stats(lat)}
    print(f"[bench] sustained {duration}s: {len(lat)} inferences, "
          f"{report['sustained']['throughput_per_s']}/s, first10 {report['sustained']['median_first_10s']} "
          f"last10 {report['sustained']['median_last_10s']}", flush=True)
    report["rss_mb"]["peak_end"] = round(proc.memory_info().rss / 2**20, 1)

    config.BENCH_DIR.mkdir(exist_ok=True)
    report["system_at_end"] = system_load()
    (config.BENCH_DIR / "results.json").write_text(json.dumps(report, indent=2))
    (config.BENCH_DIR / "RESULTS.md").write_text(render_markdown(report))
    print("[bench] wrote benchmarks/results.json and benchmarks/RESULTS.md")
    return 0


def render_markdown(r: dict) -> str:
    m, mc = r["model"], r["machine"]
    L = [f"# Mirage benchmark: measured on this machine",
         "",
         f"Generated {r['generated_at']} by `scripts/benchmark.py`"
         f"{' (quick mode)' if r['quick'] else ''}. {r['measured_runs_per_config']} measured runs per "
         f"configuration after {r['warmup_runs']} warm-up runs; timer `time.perf_counter_ns()`.",
         "",
         "> These are **not** the official Samsung Galaxy S26 figures (74 ms NPU / 107 ms CPU). "
         "Every number below was measured locally.",
         "",
         "## Machine and model",
         "",
         f"| | |\n|---|---|\n| CPU | {mc['cpu']} ({mc['performance_cores']}P + {mc['efficiency_cores']}E cores) |",
         f"| Memory | {mc['memory_gb']} GB |\n| OS | {mc['os']} |\n| Python | {mc['python']} |",
         f"| cactus-compute | {mc['cactus_compute']} |",
         f"| Parameters (counted from .cact) | {m['parameters']:,} |",
         f"| Weights on disk | {m['weights_bytes']:,} bytes ({m['weights_bytes']/1e6:.1f} MB) |",
         f"| Checksum verified | {m['verified']} |",
         f"| Backend | {m['backend']}; engine links only {', '.join(x.split('/')[-1] for x in m['engine_linked_libraries'])} |",
         f"| Engine threads | {m['threads_default']} |",
         *([f"| Load average (1/5/15 min) at start → end | {r['system_at_start']['load_avg_1_5_15']} → "
            f"{r['system_at_end']['load_avg_1_5_15']} |",
            f"| Power source | {r['system_at_start']['power']} |"] if "system_at_start" in r else []),
         "",
         "### Quantisation (from the .cact tensor directory)",
         "",
         "| Storage | Tensors | Parameters | Share | Bytes |", "|---|---:|---:|---:|---:|"]
    for k, v in m["quantisation"].items():
        L.append(f"| {k} | {v['tensors']} | {v['params']:,} | {v['param_share']*100:.1f}% | {v['bytes']:,} |")
    L += ["", "## Cold start (fresh process each)", "",
          "| Run | import ms | init ms | first inference ms | second inference ms | RSS MB |",
          "|---|---:|---:|---:|---:|---:|"]
    for i, c in enumerate(r["cold_start"], 1):
        L.append(f"| {i} | {c['import_ms']} | {c['init_ms']} | {c['first_inference_ms']} | "
                 f"{c['second_inference_ms']} | {c['rss_mb']:.0f} |")
    L += ["", "## Warm latency by preset (model API call only)", "",
          "| Preset | Image | Res | Mean | Median | P95 | Min | Max | Inf/s | CPU cores busy | Objects | Text |",
          "|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|"]
    for p, d in r["presets"].items():
        for img, s in d["images"].items():
            L.append(f"| {p} | {img} | {s['resolution']} | {s['mean']} | {s['median']} | {s['p95']} | {s['min']} | "
                     f"{s['max']} | {s['throughput_per_s']} | {s['avg_cpu_cores_busy']} | {s['objects']} | {s['text_regions']} |")
    L += ["", "## Thread sweep (full preset, coco_street.jpg)", "",
          "| Threads | Median ms | P95 ms | Inf/s |", "|---:|---:|---:|---:|"]
    for th, s in r["threads"].items():
        L.append(f"| {th if th != '0' else '0 (auto)'} | {s['median']} | {s['p95']} | {s['throughput_per_s']} |")
    L += ["", "## Input resolution (full preset): stages separated", "",
          "| Input | JPEG bytes | JPEG encode ms | Decode ms | Model median ms | Model P95 ms |",
          "|---|---:|---:|---:|---:|---:|"]
    for res, s in r["resolution"].items():
        L.append(f"| {res} | {s['jpeg_bytes']:,} | {s['encode_ms_median']} | {s['decode_ms_median']} | "
                 f"{s['model']['median']} | {s['model']['p95']} |")
    s = r["sustained"]
    L += ["", f"## Sustained ({s['seconds']} s back-to-back, full preset)", "",
          f"{s['inferences']} inferences, **{s['throughput_per_s']} inferences/s**. Median first 10 s: "
          f"{s['median_first_10s']} ms; last 10 s: {s['median_last_10s']} ms; overall P95 {s['all']['p95']} ms.",
          "", "## Memory (RSS of the benchmark process)", ""]
    for k, v in r["rss_mb"].items():
        L.append(f"- {k}: {v} MB")
    L += ["", "## Notes and limitations", "",
          "- Latency here is the `Mirage.describe()` call only. Browser capture, JPEG encode, WebSocket "
          "transport, server decode and canvas rendering are measured separately, live, in the dashboard.",
          "- Latency depends on scene content: the decoder generates the reasoning trace and object "
          "references token by token, so busy scenes take longer than empty ones.",
          "- The engine runs on the CPU. No GPU / Metal / Neural Engine path is linked into this "
          "engine build, so none is used.",
          "- The MacBook Air is fanless; long sessions can throttle. Compare the first and last 10 s above.",
          ""]
    return "\n".join(L)


if __name__ == "__main__":
    raise SystemExit(main())
