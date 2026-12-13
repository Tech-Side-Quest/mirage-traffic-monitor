"""MIRAGE: local vision playground server.

FastAPI + WebSocket. One Mirage model, loaded once at startup, runs on one dedicated
inference thread. Each WebSocket connection has a single-slot "latest frame" mailbox:
a frame that arrives while another is waiting replaces it (the replaced frame is
reported back as dropped), so frames never pile up no matter how slow inference is.

Binary frame message (client -> server):
    [u32 little-endian header length][UTF-8 JSON header][encoded image bytes]
    header = {"id": int, "w": int, "h": int, "src": "camera"|"upload", ...client timing}

Server -> client messages are JSON text: hello, result, dropped, error, settings.
Nothing received is written to disk.
"""
from __future__ import annotations

import asyncio
import json
import logging
import struct
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from urllib.parse import urlparse

import psutil
from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.middleware.trustedhost import TrustedHostMiddleware

from . import config
from .model import MirageEngine, decode_image
from .verify import hardware

log = logging.getLogger("mirage")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")

ENGINE = MirageEngine()
INFER_POOL = ThreadPoolExecutor(max_workers=1, thread_name_prefix="mirage-infer")
PROC = psutil.Process()
STATE = {"started": time.time(), "dropped": 0, "connections": 0, "errors": 0, "hardware": {}}
MAX_FRAME_BYTES = 12 * 1024 * 1024
MAX_SIDE = 2048


@asynccontextmanager
async def lifespan(app: FastAPI):
    loop = asyncio.get_running_loop()
    STATE["hardware"] = hardware()
    report = await loop.run_in_executor(INFER_POOL, ENGINE.load)
    log.info("Mirage loaded in %.1f ms · %s params · %s bytes · backend %s · verified=%s",
             ENGINE.init_ms, f"{report.get('parameters', 0):,}", f"{report.get('weights_bytes', 0):,}",
             report.get("backend", {}).get("label"), report.get("verified"))
    PROC.cpu_percent(None)
    yield
    INFER_POOL.shutdown(wait=True, cancel_futures=True)
    log.info("inference worker stopped")


app = FastAPI(title="MIRAGE: Local Vision Intelligence", lifespan=lifespan, docs_url=None, redoc_url=None)
# Local-only server. Rejecting foreign Host headers blocks DNS-rebinding pages, and the
# WebSocket Origin check below stops other websites open in the browser from using it.
LOCAL_HOSTS = ("localhost", "127.0.0.1", "::1")
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["localhost", "127.0.0.1", "[::1]", "testserver"])


def local_origin(origin: str | None) -> bool:
    """Browsers always send Origin on WebSocket upgrades; non-browser local clients may not."""
    return origin is None or urlparse(origin).hostname in LOCAL_HOSTS


def model_info() -> dict:
    v = ENGINE.verification
    cact = v.get("cact", {})
    return {
        "verified": bool(v.get("verified")),
        "checks": v.get("checks", []),
        "parameters": v.get("parameters"),
        "weights_bytes": v.get("weights_bytes"),
        "weights_sha256": v.get("weights_sha256"),
        "model_repo": v.get("model_repo"),
        "model_revision": v.get("model_revision"),
        "quantisation": cact.get("breakdown"),
        "dominant_quant": cact.get("dominant_quant"),
        "backend": v.get("backend", {}),
        "engine_version": v.get("engine_version"),
        "engine_is_project_copy": v.get("engine_is_project_copy"),
        "cactus_compute": v.get("cactus_compute"),
        "threads": v.get("threads"),
        "init_ms": ENGINE.init_ms,
        "first_inference_ms": ENGINE.first_inference_ms,
    }


def system_metrics() -> dict:
    mem = PROC.memory_info()
    return {"rss_mb": round(mem.rss / 2**20, 1), "cpu_percent": PROC.cpu_percent(None),
            "inferences": ENGINE.inferences, "dropped_total": STATE["dropped"]}


@app.get("/api/status")
async def status():
    return {"model": model_info(), "hardware": STATE["hardware"], "system": system_metrics(),
            "presets": config.PRESETS, "vocabulary": {
                "sections": config.SECTIONS, "fields": config.FIELDS,
                "mask_formats": config.MASK_FORMATS, "languages": config.LANGUAGES},
            "uptime_s": round(time.time() - STATE["started"], 1)}


def run_inference(data: bytes, options: dict, language: str | None, max_side: int | None) -> dict:
    """Executed on the dedicated inference thread. Returns the result envelope."""
    t_start = time.perf_counter_ns()
    rgb, w, h, decode_ms = decode_image(data, max_side or MAX_SIDE)
    result, model_ms = ENGINE.describe_rgb(rgb, w, h, options, language)
    t_ser = time.perf_counter_ns()
    raw = json.dumps(result, ensure_ascii=False)
    serialize_ms = round((time.perf_counter_ns() - t_ser) / 1e6, 3)
    return {"raw": raw, "decode_ms": decode_ms, "model_ms": model_ms, "serialize_ms": serialize_ms,
            "worker_ms": round((time.perf_counter_ns() - t_start) / 1e6, 3), "w": w, "h": h}


def envelope(header: dict, out: dict, t_recv_ns: int, t_start_ns: int, options: dict,
             language: str | None) -> str:
    """Build the result message without re-serialising the (possibly large) raw result."""
    meta = {
        "type": "result",
        "frame": header,
        "image": {"w": out["w"], "h": out["h"]},
        "options": options,
        "language": language or "en",
        "timings": {
            "queue_ms": round((t_start_ns - t_recv_ns) / 1e6, 3),
            "decode_ms": out["decode_ms"],
            "model_ms": out["model_ms"],
            "serialize_ms": out["serialize_ms"],
            "server_total_ms": round((time.perf_counter_ns() - t_recv_ns) / 1e6, 3),
        },
        "server_time": time.time(),
        "system": system_metrics(),
    }
    head = json.dumps(meta, ensure_ascii=False)
    return head[:-1] + ',"result":' + out["raw"] + "}"


@app.post("/api/describe")
async def describe_upload(request: Request):
    """Single still image (used by Upload). Body = encoded image bytes.
    Query: options=<json>, language=<code>."""
    data = await request.body()
    if not data or len(data) > MAX_FRAME_BYTES:
        return JSONResponse({"type": "error", "message": "empty or oversized image"}, status_code=400)
    try:
        options = config.sanitize_options(json.loads(request.query_params.get("options") or "{}"))
    except json.JSONDecodeError:
        return JSONResponse({"type": "error", "message": "options must be JSON"}, status_code=400)
    language = request.query_params.get("language") or None
    header = {"id": -1, "src": "upload"}
    t_recv = time.perf_counter_ns()
    loop = asyncio.get_running_loop()
    try:
        t_start = time.perf_counter_ns()
        out = await loop.run_in_executor(INFER_POOL, run_inference, data, options, language, None)
    except Exception as exc:  # engine validation errors are user-facing
        STATE["errors"] += 1
        return JSONResponse({"type": "error", "message": str(exc)}, status_code=422)
    return JSONResponse(content=json.loads(envelope(header, out, t_recv, t_start, options, language)))


class Mailbox:
    """Single-slot latest-frame buffer. put() returns the frame it displaced, if any."""

    def __init__(self):
        self.item = None
        self.event = asyncio.Event()

    def put(self, item):
        old, self.item = self.item, item
        self.event.set()
        return old

    async def take(self):
        while self.item is None:
            self.event.clear()
            await self.event.wait()
        item, self.item = self.item, None
        return item


def parse_frame(buf: bytes) -> tuple[dict, bytes]:
    if len(buf) < 4:
        raise ValueError("short frame")
    (n,) = struct.unpack_from("<I", buf, 0)
    if n <= 0 or n > 16384 or 4 + n > len(buf):
        raise ValueError("bad frame header length")
    header = json.loads(buf[4:4 + n].decode("utf-8"))
    if not isinstance(header, dict):
        raise ValueError("frame header must be an object")
    return header, buf[4 + n:]


@app.websocket("/ws")
async def ws_endpoint(ws: WebSocket):
    if (ws.client and ws.client.host not in ("127.0.0.1", "::1", "localhost", "testclient")) \
            or not local_origin(ws.headers.get("origin")):
        await ws.close(code=1008)
        return
    await ws.accept()
    STATE["connections"] += 1
    settings = {"options": dict(config.PRESETS["full"]), "language": None, "max_side": None}
    mailbox = Mailbox()
    send_lock = asyncio.Lock()
    loop = asyncio.get_running_loop()

    async def send(text: str):
        async with send_lock:
            await ws.send_text(text)

    await send(json.dumps({"type": "hello", "model": model_info(), "hardware": STATE["hardware"],
                           "system": system_metrics(), "settings": settings}))

    async def worker():
        while True:
            header, data, t_recv = await mailbox.take()
            opts, lang = dict(settings["options"]), settings["language"]
            t_start = time.perf_counter_ns()
            try:
                out = await loop.run_in_executor(INFER_POOL, run_inference, data, opts, lang,
                                                 settings["max_side"])
            except Exception as exc:
                STATE["errors"] += 1
                await send(json.dumps({"type": "error", "frame": header, "message": str(exc)}))
                continue
            await send(envelope(header, out, t_recv, t_start, opts, lang))

    task = asyncio.create_task(worker())
    try:
        while True:
            msg = await ws.receive()
            if msg["type"] == "websocket.disconnect":
                break
            if msg.get("bytes") is not None:
                t_recv = time.perf_counter_ns()
                buf = msg["bytes"]
                if len(buf) > MAX_FRAME_BYTES:
                    await send(json.dumps({"type": "error", "message": "frame too large"}))
                    continue
                try:
                    header, data = parse_frame(buf)
                except (ValueError, UnicodeDecodeError, json.JSONDecodeError) as exc:
                    await send(json.dumps({"type": "error", "message": f"bad frame: {exc}"}))
                    continue
                header["recv_bytes"] = len(data)
                displaced = mailbox.put((header, data, t_recv))
                if displaced is not None:
                    STATE["dropped"] += 1
                    await send(json.dumps({"type": "dropped", "frame": displaced[0]}))
            elif msg.get("text") is not None:
                try:
                    cmd = json.loads(msg["text"])
                except json.JSONDecodeError:
                    continue
                if cmd.get("type") == "settings":
                    settings["options"] = config.sanitize_options(cmd.get("options", {}))
                    lang = cmd.get("language")
                    settings["language"] = lang if lang in config.LANGUAGES else None
                    ms = cmd.get("max_side")
                    settings["max_side"] = int(ms) if isinstance(ms, (int, float)) and 64 <= ms <= MAX_SIDE else None
                    await send(json.dumps({"type": "settings", "settings": settings}))
                elif cmd.get("type") == "ping":
                    await send(json.dumps({"type": "pong", "t": cmd.get("t"), "system": system_metrics()}))
    except WebSocketDisconnect:
        pass
    finally:
        task.cancel()
        try:
            await task
        except (asyncio.CancelledError, Exception):
            pass
        STATE["connections"] -= 1


@app.get("/")
async def index():
    return FileResponse(config.FRONTEND_DIR / "index.html", headers={"Cache-Control": "no-store"})


@app.get("/traffic")
async def traffic():
    # Traffic Monitor (Experiment 002): same backend and /ws protocol, separate page.
    return FileResponse(config.FRONTEND_DIR / "traffic.html", headers={"Cache-Control": "no-store"})


app.mount("/design-system", StaticFiles(directory=config.DESIGN_DIR, html=True), name="design-system")
app.mount("/static", StaticFiles(directory=config.FRONTEND_DIR), name="static")
app.mount("/samples", StaticFiles(directory=config.SAMPLES_DIR), name="samples")


def main():
    import uvicorn
    uvicorn.run(app, host=config.HOST, port=config.PORT, log_level="info", ws_max_size=MAX_FRAME_BYTES + 65536)


if __name__ == "__main__":
    main()
