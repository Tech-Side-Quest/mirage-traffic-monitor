"""Backend tests. Run with:  ./.venv/bin/python -m pytest -q

The unit tests need no model. The integration tests at the bottom run only when
./setup.sh has downloaded the weights and engine into ./models; otherwise they skip.
"""
from __future__ import annotations

import asyncio
import json
import struct

import pytest

from backend import config
from backend.server import Mailbox, parse_frame
from backend.verify import CACT_TAG, _HDR_FMT, _REC_FMT, inspect_cact


# -- option sanitising -------------------------------------------------------

def test_sanitize_keeps_only_known_vocabulary():
    out = config.sanitize_options({
        "sections": ["objects", "text", "bogus"],
        "fields": ["bbox", "nope"],
        "mask_format": "polygons",
        "conf": "0.45",
        "max_objects": 12.0,
        "nms": True,
        "agnostic_nms": "yes",          # not a bool: dropped
        "unknown_key": 1,
    })
    assert out == {"sections": ["objects", "text"], "fields": ["bbox"],
                   "mask_format": "polygons", "conf": 0.45, "max_objects": 12, "nms": True}


def test_sanitize_rejects_bad_values():
    assert config.sanitize_options("not a dict") == {}
    out = config.sanitize_options({"mask_format": "jpeg", "conf": "abc", "text_conf": ""})
    assert out == {}


def test_sanitize_passes_form_through():
    form = {"color": {"type": "string", "enum": ["red", "blue"]}}
    assert config.sanitize_options({"form": form}) == {"form": form}
    assert "form" not in config.sanitize_options({"form": {}})


def test_presets_use_only_valid_options():
    for name, preset in config.PRESETS.items():
        assert config.sanitize_options(preset) == preset, name


def test_server_binds_localhost_by_default(monkeypatch):
    monkeypatch.delenv("MIRAGE_HOST", raising=False)
    import importlib
    cfg = importlib.reload(config)
    assert cfg.HOST == "127.0.0.1"


# -- .cact parsing -----------------------------------------------------------

def _record(dtype, shape, size, bits=0):
    dims = list(shape) + [0] * (4 - len(shape))
    return struct.pack(_REC_FMT, dtype, len(shape), 0, *dims, 0, size, 0, bits)


def test_inspect_cact_counts_parameters(tmp_path):
    records = [
        _record(3, (64, 32), 512, bits=2),   # 2-bit codebook-quantised matrix
        _record(1, (32,), 64),               # fp16 vector
        _record(4, (1,), 100),               # raw blob: not counted as parameters
    ]
    header = struct.pack(_HDR_FMT, CACT_TAG, len(records), 2, *([0] * 45), 0.0)
    path = tmp_path / "tiny.cact"
    path.write_bytes(header + struct.pack("<2f", 0.0, 1.0) + b"".join(records))
    info = inspect_cact(path)
    assert info["tensors"] == 3
    assert info["parameters"] == 64 * 32 + 32
    assert info["breakdown"]["cq2"]["params"] == 2048
    assert info["breakdown"]["fp16"]["params"] == 32
    assert info["breakdown"]["raw"]["params"] == 0
    assert info["dominant_quant"] == "cq2"


def test_inspect_cact_rejects_other_files(tmp_path):
    path = tmp_path / "x.cact"
    path.write_bytes(b"\0" * 256)
    with pytest.raises(ValueError):
        inspect_cact(path)


# -- WebSocket framing + latest-frame mailbox --------------------------------

def _frame(header: dict, payload: bytes) -> bytes:
    h = json.dumps(header).encode()
    return struct.pack("<I", len(h)) + h + payload


def test_parse_frame_roundtrip():
    header, payload = parse_frame(_frame({"seq": 7, "w": 640}, b"\xff\xd8jpeg"))
    assert header == {"seq": 7, "w": 640}
    assert payload == b"\xff\xd8jpeg"


@pytest.mark.parametrize("buf", [
    b"\x01\x00",                                   # too short
    struct.pack("<I", 0) + b"{}",                  # zero-length header
    struct.pack("<I", 99) + b"{}",                 # header longer than buffer
    struct.pack("<I", 2) + b"[]",                  # header is not an object
])
def test_parse_frame_rejects_malformed(buf):
    with pytest.raises(ValueError):
        parse_frame(buf)


def test_mailbox_keeps_only_latest_frame():
    async def run():
        box = Mailbox()
        assert box.put("frame-1") is None
        assert box.put("frame-2") == "frame-1"     # displaced: reported as dropped
        assert await box.take() == "frame-2"
        waiter = asyncio.create_task(box.take())
        await asyncio.sleep(0)
        assert not waiter.done()                   # empty mailbox blocks
        box.put("frame-3")
        assert await asyncio.wait_for(waiter, 1) == "frame-3"
    asyncio.run(run())


# -- local-only access ------------------------------------------------------

def test_foreign_host_header_rejected():
    from fastapi.testclient import TestClient
    from backend.server import app
    client = TestClient(app)
    assert client.get("/static/index.html").status_code == 200
    assert client.get("/static/index.html", headers={"host": "evil.example"}).status_code == 400


def test_traffic_page_served_alongside_explorer():
    from fastapi.testclient import TestClient
    from backend.server import app
    client = TestClient(app)
    explorer, traffic = client.get("/"), client.get("/traffic")
    assert explorer.status_code == traffic.status_code == 200
    assert 'href="/traffic"' in explorer.text and "/static/js/main.js" in explorer.text
    assert "/static/js/traffic/app.js" in traffic.text
    assert traffic.headers["cache-control"] == "no-store"
    assert client.get("/static/js/traffic/config.js").status_code == 200


def test_websocket_rejects_foreign_origin():
    from fastapi.testclient import TestClient
    from starlette.websockets import WebSocketDisconnect
    from backend.server import app, local_origin
    assert local_origin(None) and local_origin("http://localhost:8000") and local_origin("http://127.0.0.1:8001")
    assert not local_origin("https://evil.example") and not local_origin("http://localhost.evil.example")
    client = TestClient(app)
    with pytest.raises(WebSocketDisconnect) as exc:
        with client.websocket_connect("/ws", headers={"origin": "https://evil.example"}) as ws:
            ws.receive_text()
    assert exc.value.code == 1008


# -- integration (needs ./setup.sh) -----------------------------------------

needs_model = pytest.mark.skipif(
    not (config.WEIGHTS_PATH.is_file() and config.ENGINE_PATH.is_file()),
    reason="model not downloaded; run ./setup.sh",
)


@pytest.fixture(scope="module")
def engine():
    config.offline_environment()
    from backend.model import MirageEngine
    eng = MirageEngine()
    eng.load()
    return eng


@needs_model
def test_downloaded_model_verifies(engine):
    v = engine.verification
    assert v["verified"], v
    assert v["parameters"] == 51_258_312


@needs_model
def test_ocr_on_synthetic_text(engine):
    from backend.model import decode_image
    data = (config.SAMPLES_DIR / "synthetic_text.png").read_bytes()
    rgb, w, h, _ = decode_image(data)
    result, ms = engine.describe_rgb(rgb, w, h, {"sections": ["text"], "fields": ["bbox", "score"]})
    strings = " ".join(t["string"] for t in result.get("text", [])).upper()
    assert ms > 0
    assert strings, result
