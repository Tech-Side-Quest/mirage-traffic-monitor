"""End-to-end check of the Traffic Monitor in headless Chrome, on YOUR video.

    MIRAGE_PORT=8001 python -m backend.server        # or ./start.sh (port 8000)
    python scripts/traffic_check.py --video /path/to/clip.mp4 --url http://localhost:8001

It uploads the clip through the page's own file input, runs accurate analysis,
draws a counting line with the mouse, steps through all six demo stages, replays
the clip, opens both presentation layouts, exports CSV/JSON and checks that the
Explorer page still works. Screenshots and reports go to --out (git-ignored):
they show your footage, so keep them out of the repository.
"""
from __future__ import annotations

import argparse
import json
import subprocess
import tempfile
import time
import urllib.request
from pathlib import Path

from ui_check import CDP, CHROME, LAYOUT_CHECK

READ = r"""
(() => {
  const q = (s) => document.querySelector(s)?.textContent.trim() ?? null;
  return { status: q('#mStatus'), source: q('#mSource'), total: q('#cTotal'), fwd: q('#cFwd'), rev: q('#cRev'),
    model: q('#pModel'), p95: q('#pP95'), e2e: q('#pE2e'), track: q('#pTrack'), srcFps: q('#pSrcFps'), procFps: q('#pProcFps'),
    skipped: q('#pSkipped'), rss: q('#pRss'), cpu: q('#pCpu'), stored: q('#pStored'), frames: q('#pFrames'),
    visible: q('#fVisible'), active: q('#fActive'), unique: q('#fUnique'), events: q('#eMeta'), meta: q('#vpMeta'),
    badges: q('#vpBadges'), pipeline: q('#pipeline')?.replace(/\s+/g, ' '), progressHidden: document.querySelector('#progress').hidden,
    trackStats: [...document.querySelectorAll('#trackStats > div')].map((d) => d.textContent.trim()),
    cats: [...document.querySelectorAll('#catGrid .cat')].map((d) => d.textContent.replace(/\s+/g, ' ').trim()),
    errors: window.__errors };
})()
"""


def wait(cdp, expr, timeout, every=0.5):
    t0 = time.time()
    while time.time() - t0 < timeout:
        if cdp.js(expr):
            return True
        time.sleep(every)
    return False


def click(cdp, sel):
    cdp.js(f"document.querySelector({json.dumps(sel)}).click()")


def seek(cdp, t):
    cdp.js(f"(() => {{ const r = document.querySelector('#scrubRange'); r.value = '{t}'; r.dispatchEvent(new Event('input')); }})()")
    time.sleep(0.8)


def drag_on_canvas(cdp, a, b):
    """Drag between two points given as fractions of the source frame."""
    rect = cdp.js("""(() => { const c = document.querySelector('#view'), r = c.getBoundingClientRect();
      const s = Math.min(r.width / c.width, r.height / c.height);
      return { x: r.left + (r.width - c.width * s) / 2, y: r.top + (r.height - c.height * s) / 2, w: c.width * s, h: c.height * s }; })()""")
    pt = lambda f: (rect["x"] + f[0] * rect["w"], rect["y"] + f[1] * rect["h"])
    (x0, y0), (x1, y1) = pt(a), pt(b)
    cdp.call("Input.dispatchMouseEvent", type="mouseMoved", x=x0, y=y0)
    cdp.call("Input.dispatchMouseEvent", type="mousePressed", x=x0, y=y0, button="left", clickCount=1)
    for i in range(1, 11):
        cdp.call("Input.dispatchMouseEvent", type="mouseMoved", x=x0 + (x1 - x0) * i / 10, y=y0 + (y1 - y0) * i / 10, button="left", buttons=1)
    cdp.call("Input.dispatchMouseEvent", type="mouseReleased", x=x1, y=y1, button="left", clickCount=1)
    time.sleep(0.5)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--video", required=True)
    ap.add_argument("--url", default="http://localhost:8000")
    ap.add_argument("--out", default="traffic-shots")
    ap.add_argument("--port", type=int, default=9334)
    ap.add_argument("--preview", action="store_true", help="also run live-preview mode first (adds one clip duration)")
    a = ap.parse_args()
    out = Path(a.out).resolve()
    out.mkdir(parents=True, exist_ok=True)
    proc = subprocess.Popen([CHROME, "--headless=new", f"--remote-debugging-port={a.port}", f"--user-data-dir={tempfile.mkdtemp(prefix='mirage-traffic-')}",
                             "--autoplay-policy=no-user-gesture-required", "--window-size=1470,956", "--hide-scrollbars",
                             "--no-first-run", "--no-default-browser-check", "about:blank"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    report = {"video": Path(a.video).name}
    try:
        for _ in range(50):
            try:
                page = next(t for t in json.load(urllib.request.urlopen(f"http://127.0.0.1:{a.port}/json/list")) if t["type"] == "page")
                break
            except Exception:
                time.sleep(0.2)
        cdp = CDP(page["webSocketDebuggerUrl"])
        cdp.call("Page.enable"); cdp.call("Runtime.enable"); cdp.call("DOM.enable")
        cdp.call("Browser.setDownloadBehavior", behavior="allow", downloadPath=str(out))
        cdp.call("Page.addScriptToEvaluateOnNewDocument", source="window.__errors=[]; addEventListener('error',e=>__errors.push(e.message)); addEventListener('unhandledrejection',e=>__errors.push(String(e.reason)));")
        cdp.viewport(1470, 956)

        # 1. Explorer still works: page loads, connects, describes an uploaded image.
        cdp.call("Page.navigate", url=a.url + "/")
        ok = wait(cdp, "/ready|live/i.test(document.querySelector('#mStatus').textContent)", 30)
        doc = cdp.call("DOM.getDocument")["root"]["nodeId"]
        node = cdp.call("DOM.querySelector", nodeId=doc, selector="#fileInput")["nodeId"]
        cdp.call("DOM.setFileInputFiles", nodeId=node, files=[str(Path(__file__).resolve().parent.parent / "samples" / "demo_desk.jpg")])
        described = wait(cdp, "document.querySelector('#objCount').textContent.trim() !== '—'", 30)
        cdp.shot(out / "explorer.png")
        report["explorer"] = {"ready": ok, "described_upload": described, "objects": cdp.js("document.querySelector('#objCount').textContent"),
                              "mode_link": cdp.js("!!document.querySelector('.app-modes a[href=\"/traffic\"]')"), "errors": cdp.js("window.__errors")}

        # 2. Traffic Monitor: upload the clip.
        cdp.call("Page.navigate", url=a.url + "/traffic")
        wait(cdp, "document.querySelector('#mStatus').textContent.includes('READY')", 30)
        cdp.shot(out / "t00-empty.png")
        report["empty_layout"] = cdp.js(LAYOUT_CHECK)
        doc = cdp.call("DOM.getDocument")["root"]["nodeId"]
        node = cdp.call("DOM.querySelector", nodeId=doc, selector="#fileInput")["nodeId"]
        cdp.call("DOM.setFileInputFiles", nodeId=node, files=[str(Path(a.video).resolve())])
        report["loaded"] = wait(cdp, "!document.querySelector('#mSource').textContent.includes('NONE')", 20)
        report["after_load"] = cdp.js(READ)

        if a.preview:
            click(cdp, "#runModeSeg [data-run=preview]"); click(cdp, "#btnRun")
            time.sleep(2)
            cdp.shot(out / "t01-preview-running.png")
            wait(cdp, "document.querySelector('#progress').hidden", 120)
            report["preview"] = cdp.js(READ)
            click(cdp, "#runModeSeg [data-run=accurate]")

        # 3. Accurate analysis, every frame.
        t0 = time.time()
        click(cdp, "#btnRun")
        time.sleep(3)
        cdp.shot(out / "t02-accurate-running.png")
        report["accurate_running"] = cdp.js(READ)
        done = wait(cdp, "document.querySelector('#progress').hidden", 900, 1.0)
        report["accurate"] = {"finished": done, "wall_s": round(time.time() - t0, 1), **cdp.js(READ)}

        # 4. Stages at a mid-clip frame.
        mid = cdp.js("+document.querySelector('#scrubRange').max") * 0.45
        seek(cdp, mid)
        for s in range(6):
            cdp.js(f"document.querySelector('#stageSeg [data-stage=\"{s}\"]').click()")
            time.sleep(0.6)
            cdp.shot(out / f"t1{s}-stage{s}.png")
            report[f"stage{s}"] = {"layout": cdp.js(LAYOUT_CHECK), "state": cdp.js(READ)}

        # 5. Line: draw a new one with the mouse; counts are re-derived without re-inference.
        frames_before = cdp.js("document.querySelector('#pFrames').textContent")
        click(cdp, "#btnDraw")
        drag_on_canvas(cdp, (0.05, 0.5), (0.95, 0.5))
        seek(cdp, 999)
        report["line_custom"] = {**cdp.js(READ), "frames_before": frames_before, "line": cdp.js("Object.entries(localStorage).filter(([k]) => k.startsWith('mirage.traffic.line'))")}
        cdp.shot(out / "t20-line-custom.png")
        click(cdp, "#btnLineReset")
        time.sleep(0.4)
        seek(cdp, 999)
        report["line_reset_end"] = cdp.js(READ)

        # 6. Replay: play the whole clip at 2x; counts at the end must not change.
        cdp.js("document.querySelector('#speedSelect').value = '2'")
        click(cdp, "#btnRestart")
        time.sleep(1.5)
        report["replay_early"] = cdp.js(READ)
        wait(cdp, "document.querySelector('#video').ended", 60)
        time.sleep(0.5)
        report["replay_end"] = cdp.js(READ)

        # 7. Hover / pin on a tracked vehicle at mid clip.
        seek(cdp, mid)
        cdp.js("document.querySelector('#detTable tr[data-track]')?.click()")
        time.sleep(0.4)
        report["pin"] = cdp.js("document.querySelector('#inspectionStatus').textContent")
        cdp.shot(out / "t30-pinned.png")
        cdp.js("document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape'}))")

        # 8. Presentation layouts.
        for layout in ("landscape", "portrait"):
            cdp.viewport(1920, 1080) if layout == "landscape" else cdp.viewport(1080, 1920)
            click(cdp, "#btnPresent")
            cdp.js(f"document.querySelector('#prLayout [data-layout={layout}]').click()")
            time.sleep(1)
            cdp.shot(out / f"t4-present-{layout}.png")
            if layout == "portrait":
                click(cdp, "#prSafeToggle"); time.sleep(0.3)
                cdp.shot(out / "t4-present-portrait-safe.png")
                report["portrait_safe"] = cdp.js("""(() => { const sc = document.querySelector('#stage').getBoundingClientRect().width / 1080;
                  const s = document.querySelector('#stage').getBoundingClientRect();
                  return ['.tpr-head', '.tpr-panel'].map((sel) => { const r = document.querySelector(sel).getBoundingClientRect();
                    return { sel, top: Math.round((r.top - s.top) / sc), left: Math.round((r.left - s.left) / sc),
                             right: Math.round(1080 - (r.right - s.left) / sc), bottom: Math.round(1920 - (r.bottom - s.top) / sc) }; }); })()""")
                click(cdp, "#prSafeToggle")
            cdp.js("document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape'}))")
        cdp.viewport(1470, 956)

        # 9. Exports (downloaded into --out).
        click(cdp, "#btnCsv"); click(cdp, "#btnJson")
        time.sleep(2)
        report["errors"] = cdp.js("window.__errors")
    finally:
        proc.terminate()
        try:
            proc.wait(5)
        except Exception:
            proc.kill()
    (out / "report.json").write_text(json.dumps(report, indent=2))
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
