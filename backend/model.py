"""The single Mirage instance used by the whole process, with precise timing.

The official ``cactus.Mirage`` object is created exactly once and reused. All
calls into the native engine are serialized (the SDK holds a process-wide lock),
so the server runs inference on one dedicated worker thread.
"""
from __future__ import annotations

import io
import os
import threading
import time

from . import config

config.offline_environment()


def _ms(ns: int) -> float:
    return round(ns / 1e6, 3)


class MirageEngine:
    def __init__(self, weights=None, engine=None, threads: int | None = None):
        self.weights = weights or config.WEIGHTS_PATH
        self.engine_path = engine or config.ENGINE_PATH
        self.threads = config.THREADS if threads is None else threads
        self.model = None
        self.verification: dict = {}
        self.init_ms: float | None = None
        self.first_inference_ms: float | None = None
        self.inferences = 0
        self._lock = threading.Lock()

    # -- lifecycle ---------------------------------------------------------
    def load(self) -> dict:
        from .verify import verify_model
        if not self.weights.is_file() or not self.engine_path.is_file():
            raise FileNotFoundError(
                "Mirage weights or engine missing in ./models. Run ./install.sh (needs network once).")
        os.environ["CACTUS_LIB_PATH"] = str(self.engine_path)
        self.verification = verify_model(self.weights, self.engine_path, config.MANIFEST_PATH)
        t0 = time.perf_counter_ns()
        import cactus
        cactus.set_threads(self.threads)
        self.model = cactus.Mirage(weights=str(self.weights))
        self.init_ms = _ms(time.perf_counter_ns() - t0)
        from cactus.agent import runtime
        loaded = runtime._library_path()
        self.verification["engine_loaded_from"] = loaded
        self.verification["engine_is_project_copy"] = os.path.samefile(loaded, self.engine_path)
        self.verification["threads"] = self.threads
        self.verification["cactus_compute"] = cactus.__version__
        return self.verification

    # -- inference ---------------------------------------------------------
    def describe_rgb(self, rgb: bytes, width: int, height: int, options: dict,
                     language: str | None = None) -> tuple[dict, float]:
        """Run the official describe() on packed RGB. Returns (raw result, model ms)."""
        if self.model is None:
            raise RuntimeError("model not loaded")
        with self._lock:
            t0 = time.perf_counter_ns()
            result = self.model.describe(rgb, width=width, height=height,
                                         options=dict(options), language=language or None)
            dt = _ms(time.perf_counter_ns() - t0)
            if self.first_inference_ms is None:
                self.first_inference_ms = dt
            self.inferences += 1
        return result, dt


def decode_image(data: bytes, max_side: int | None = None) -> tuple[bytes, int, int, float]:
    """Decode JPEG/PNG/WebP bytes to packed RGB. Returns (rgb, w, h, decode ms)."""
    from PIL import Image, ImageOps
    t0 = time.perf_counter_ns()
    with Image.open(io.BytesIO(data)) as im:
        im.draft("RGB", (max_side, max_side) if max_side else im.size)
        im = ImageOps.exif_transpose(im).convert("RGB")
        if max_side and max(im.size) > max_side:
            im.thumbnail((max_side, max_side), Image.BILINEAR)
        rgb, w, h = im.tobytes(), im.width, im.height
    return rgb, w, h, _ms(time.perf_counter_ns() - t0)
