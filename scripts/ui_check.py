"""Render the running app in headless Chrome and capture screenshots + layout checks.

Feeds Chrome a fake webcam made from a real video/MJPEG file, so the real model
runs on real frames end to end. Requires Google Chrome and a running server.

    ./.venv/bin/python scripts/ui_check.py --cam fake.mjpeg --out ui-shots
"""
from __future__ import annotations

import argparse
import base64
import itertools
import json
import os
import shutil
import subprocess
import tempfile
import time
import urllib.request
from pathlib import Path

from websockets.sync.client import connect

CHROME = os.environ.get("MIRAGE_CHROME", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")


class CDP:
    def __init__(self, ws_url):
        self.ws = connect(ws_url, max_size=64 * 1024 * 1024)
        self.ids = itertools.count(1)

    def call(self, method, **params):
        mid = next(self.ids)
        self.ws.send(json.dumps({"id": mid, "method": method, "params": params}))
        while True:
            msg = json.loads(self.ws.recv())
            if msg.get("id") == mid:
                if "error" in msg:
                    raise RuntimeError(f"{method}: {msg['error']}")
                return msg.get("result", {})

    def js(self, expr):
        r = self.call("Runtime.evaluate", expression=expr, awaitPromise=True, returnByValue=True)
        if "exceptionDetails" in r:
            raise RuntimeError(r["exceptionDetails"].get("exception", {}).get("description", r["exceptionDetails"]))
        return r.get("result", {}).get("value")

    def viewport(self, w, h, dpr=1):
        self.call("Emulation.setDeviceMetricsOverride", width=w, height=h, deviceScaleFactor=dpr, mobile=False)

    def shot(self, path):
        data = self.call("Page.captureScreenshot", format="png", captureBeyondViewport=False)["data"]
        Path(path).write_bytes(base64.b64decode(data))


LAYOUT_CHECK = r"""
(() => {
  const vw = innerWidth, vh = innerHeight, issues = [];
  if (document.documentElement.scrollHeight > vh + 1) issues.push(`page scrolls vertically ${document.documentElement.scrollHeight} > ${vh}`);
  if (document.documentElement.scrollWidth > vw + 1) issues.push(`page scrolls horizontally ${document.documentElement.scrollWidth} > ${vw}`);
  for (const el of document.querySelectorAll('.ds-masthead__cell dd, .ds-readout dd, .ds-btn, .ds-section-head, .pr-tile dd, .t-metric')) {
    if (el.offsetParent === null) continue;
    if (el.scrollWidth > el.clientWidth + 2) issues.push(`overflow-x ${el.className || el.tagName}: "${el.textContent.trim().slice(0,40)}" ${el.scrollWidth}>${el.clientWidth}`);
  }
  const vp = document.querySelector('#viewport').getBoundingClientRect();
  const panel = document.querySelector('#intel').getBoundingClientRect();
  return {issues, viewport: [Math.round(vp.width), Math.round(vp.height)], panel: [Math.round(panel.width), Math.round(panel.height)],
          share: +(vp.width / (vp.width + panel.width)).toFixed(3)};
})()
"""

STATE = r"""
(() => ({
  latency: document.querySelector('#pLatency').textContent,
  avg: document.querySelector('#pAvg').textContent, p95: document.querySelector('#pP95').textContent,
  ifps: document.querySelector('#pIfps').textContent, cfps: document.querySelector('#pCfps').textContent,
  e2e: document.querySelector('#pE2e').textContent, objects: document.querySelector('#objCount').textContent,
  text: document.querySelector('#txtCount').textContent, rel: document.querySelector('#relCount').textContent,
  status: document.querySelector('#mStatus').textContent, meta: document.querySelector('#vpMeta').textContent,
  pipeline: document.querySelector('#pipeline').textContent.replace(/\s+/g,' ').trim(),
}))()
"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default="http://localhost:8000")
    ap.add_argument("--cam", required=True, help="MJPEG or Y4M file used as the fake webcam")
    ap.add_argument("--out", default="ui-shots")
    ap.add_argument("--port", type=int, default=9333)
    ap.add_argument("--scenarios", default="all")
    a = ap.parse_args()
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    profile = tempfile.mkdtemp(prefix="mirage-chrome-")
    proc = subprocess.Popen([CHROME, "--headless=new", f"--remote-debugging-port={a.port}", f"--user-data-dir={profile}",
                             "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
                             f"--use-file-for-fake-video-capture={a.cam}", "--autoplay-policy=no-user-gesture-required",
                             "--window-size=1470,956", "--hide-scrollbars", "--no-first-run", "--no-default-browser-check",
                             "about:blank"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    report = {}
    try:
        for _ in range(50):
            try:
                targets = json.load(urllib.request.urlopen(f"http://127.0.0.1:{a.port}/json/list"))
                page = next(t for t in targets if t["type"] == "page")
                break
            except Exception:
                time.sleep(0.2)
        cdp = CDP(page["webSocketDebuggerUrl"])
        cdp.call("Page.enable")
        cdp.call("Runtime.enable")
        cdp.call("Page.addScriptToEvaluateOnNewDocument", source="window.__errors=[]; addEventListener('error',e=>__errors.push(e.message)); addEventListener('unhandledrejection',e=>__errors.push(String(e.reason)));")
        cdp.viewport(1470, 956)
        cdp.call("Page.navigate", url=a.url)
        time.sleep(2.5)
        cdp.shot(out / "00-idle.png")
        report["idle_layout"] = cdp.js(LAYOUT_CHECK)

        cdp.js("document.querySelector('#btnCam').click()")
        time.sleep(7)
        cdp.shot(out / "01-desktop-1470x956-full.png")
        report["desktop_1470"] = {"layout": cdp.js(LAYOUT_CHECK), "state": cdp.js(STATE)}

        for w, h in [(1440, 900), (1920, 1080), (1280, 832), (1710, 1112)]:
            cdp.viewport(w, h)
            time.sleep(2)
            cdp.shot(out / f"02-desktop-{w}x{h}.png")
            report[f"desktop_{w}x{h}"] = cdp.js(LAYOUT_CHECK)
        cdp.viewport(1470, 956)

        # hover an object row -> highlight
        cdp.js("(() => { const r = document.querySelector('#objects tr[data-id]'); if (r) r.dispatchEvent(new PointerEvent('pointermove', {bubbles:true})); })()")
        time.sleep(0.3)
        cdp.shot(out / "03-hover-object.png")
        cdp.js("document.querySelector('#objects').dispatchEvent(new PointerEvent('pointerleave'))")

        # raw JSON drawer
        cdp.js("document.querySelector('#btnRaw').click()")
        time.sleep(1)
        cdp.shot(out / "04-raw-json.png")
        cdp.js("document.querySelector('#btnRawClose').click()")
        # settings drawer
        cdp.js("document.querySelector('#btnSettings').click()")
        time.sleep(0.6)
        cdp.shot(out / "05-settings.png")
        cdp.js("document.querySelector('#btnSettingsClose').click()")

        # presets
        for p in ["performance", "balanced"]:
            cdp.js(f"document.querySelector('[data-preset={p}]').click()")
            time.sleep(4)
            cdp.shot(out / f"06-preset-{p}.png")
            report[f"preset_{p}"] = cdp.js(STATE)
        cdp.js("document.querySelector('[data-preset=full]').click()")

        # live view
        cdp.js("document.querySelector('[data-view=live]').click()")
        time.sleep(3)
        cdp.shot(out / "07-live-view.png")
        report["live"] = cdp.js(STATE)
        cdp.js("document.querySelector('[data-view=sync]').click()")

        # extract mode
        cdp.js("document.querySelector('[data-mode=extract]').click()")
        time.sleep(4)
        cdp.shot(out / "08-extract.png")
        cdp.js("document.querySelector('[data-mode=describe]').click()")
        time.sleep(2)

        # presentation landscape / portrait
        cdp.viewport(1920, 1080)
        cdp.js("document.querySelector('#btnPresent').click()")
        time.sleep(4)
        cdp.shot(out / "09-present-landscape-1920.png")
        report["present_landscape"] = cdp.js("(() => { const s = document.querySelector('#stage').getBoundingClientRect(); return [s.width, s.height]; })()")
        cdp.viewport(1080, 1920)
        cdp.js("document.querySelector('[data-layout=portrait]').click()")
        time.sleep(4)
        cdp.shot(out / "10-present-portrait-1080x1920.png")
        cdp.viewport(1470, 956)
        time.sleep(1)
        cdp.shot(out / "11-present-portrait-on-laptop.png")
        cdp.js("document.querySelector('#btnPrExit').click()")
        time.sleep(1)

        # mirror + stopsign text check happens in the mjpeg; final full-state screenshot
        cdp.shot(out / "12-after-present.png")
        report["final"] = cdp.js(STATE)
        console = cdp.js("(() => window.__errors || [])()")
        report["console_errors"] = console
    finally:
        proc.terminate()
        try:
            proc.wait(5)
        except subprocess.TimeoutExpired:
            proc.kill()
        shutil.rmtree(profile, ignore_errors=True)
    (out / "report.json").write_text(json.dumps(report, indent=2))
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
