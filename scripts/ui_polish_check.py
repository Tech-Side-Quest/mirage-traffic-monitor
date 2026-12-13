"""Regression checks for resizing and frame-scoped inspection against the REAL model.

Run with the existing server, environment and a photographic MJPEG/Y4M webcam:
  .venv/bin/python scripts/ui_polish_check.py --cam /path/to/camera.mjpeg
No predictions or confidence scores are injected. A full-preset camera frame must
contain objects, OCR and relationships; coco_stopsign.jpg (scripts/fetch_samples.sh) works.
Screenshots and a JSON report go to --out. The browser uses an isolated profile.
"""
import argparse
import json
import shutil
import subprocess
import tempfile
import time
import urllib.request
from pathlib import Path
from ui_check import CDP, CHROME, LAYOUT_CHECK

def run(c, args, out):
    c.call('Page.enable')
    c.call('Runtime.enable')
    c.viewport(1470, 956)
    c.call('Page.addScriptToEvaluateOnNewDocument', source="window.__errors=[];addEventListener('error',e=>__errors.push(e.message));addEventListener('unhandledrejection',e=>__errors.push(String(e.reason)))")
    c.call('Page.navigate', url=args.url)
    time.sleep(1.5)
    c.js("document.querySelector('#btnCam').click()")
    time.sleep(4)
    c.js("document.querySelector('#btnFreeze').click()")
    report = {}

    def check(name, expr):
        v = c.js(expr)
        report[name] = v
        assert v, (name, v)

    def click(sel):
        c.js(f'document.querySelector({json.dumps(sel)}).click()')

    def move(sel):
        c.js(f"document.querySelector({json.dumps(sel)}).scrollIntoView({{block:'center'}})")
        time.sleep(0.2)
        p = c.js(f'(() => {{ const r=document.querySelector({json.dumps(sel)}).getBoundingClientRect();return {{x:r.x+r.width/2,y:r.y+r.height/2}}; }})()')
        c.call('Input.dispatchMouseEvent', type='mouseMoved', **p)
        time.sleep(0.1)

    def shot(name):
        c.shot(out / (name + '.png'))
    check('real_inference', "document.querySelectorAll('#objects [data-id]').length>0")
    check('ocr_available', "document.querySelectorAll('#text [data-text]').length>0")
    check('relations_available', "document.querySelectorAll('#relations [data-rel]').length>0")
    for w, h, dpr in [(1470, 956, 1), (1280, 832, 2), (1440, 900, 1), (1920, 1080, 1)]:
        c.viewport(w, h, dpr)
        time.sleep(0.25)
        layout = c.js(LAYOUT_CHECK)
        report[f'layout_{w}x{h}'] = layout
        assert not layout['issues'], layout
        check(f'single_scroll_{w}', "[...document.querySelectorAll('#intelScroll .sec__body')].every(e=>e.scrollHeight<=e.clientHeight+1)")
        c.js("document.querySelector('#intelScroll').scrollTop=0")
        shot(f'after-{w}x{h}-top')
    c.viewport(1470, 956)
    time.sleep(0.3)
    move('#objects [data-id]')
    check('object_hover', "document.querySelector('#objects [data-id]').classList.contains('is-selected')")
    shot('after-object-hover')
    check('hover_keeps_dom', "(() => {const r=document.querySelector('#objects [data-id]');r.dataset.testIdentity='retained';r.dispatchEvent(new PointerEvent('pointermove',{bubbles:true}));return document.querySelector('#objects [data-id]').dataset.testIdentity==='retained'})()")
    click('#objects [data-id]')
    check('object_pin', "!!document.querySelector('#objects .is-pinned')")
    shot('after-object-pinned')
    f = c.js("document.querySelector('#pFrame').textContent")
    time.sleep(0.6)
    assert f == c.js("document.querySelector('#pFrame').textContent")
    click('#objects [data-id]')
    check('object_unpin', "!document.querySelector('#objects .is-pinned')")
    move('#text [data-text]')
    check('ocr_hover', "!!document.querySelector('#text .is-selected')")
    shot('after-ocr-hover')
    click('#text [data-text]')
    check('ocr_pin', "!!document.querySelector('#text .is-pinned')")
    check('ocr_pinned_background', "getComputedStyle(document.querySelector('#text .is-pinned')).backgroundColor==='rgb(229, 250, 66)'")
    c.call('Input.dispatchKeyEvent', type='keyDown', key='Escape')
    c.call('Input.dispatchKeyEvent', type='keyUp', key='Escape')
    check('escape', "document.querySelector('#btnUnpin').hidden")
    move('#relations [data-rel]')
    check('relationship_hover', "!!document.querySelector('#relations .is-selected') && document.querySelectorAll('#objects .is-selected').length===2")
    shot('after-relation-hover')
    click('#relations [data-rel]')
    check('relationship_pin', "!!document.querySelector('#relations .is-pinned')")
    click('[data-rv=graph]')
    check('graph_pin_preserved', "!!document.querySelector('#relations g.is-pinned')")
    shot('after-relation-graph')
    click('#btnUnpin')
    check('graph_highlight_clears', "[...document.querySelectorAll('#relations g[data-rel] rect')].every(r=>getComputedStyle(r).fill==='rgb(23, 23, 23)')")
    click('[data-rv=list]')
    click('#btnRaw')
    result = c.js("JSON.parse(document.querySelector('#rawCode').textContent)")
    click('#btnRawClose')
    c.js('window.testResult=' + json.dumps(result))
    # Derive hit coordinates from actual model output, not injected predictions.
    coords = c.js("(async()=>{const {drawOverlay}=await import('/static/js/overlay.js');const {analyze}=await import('/static/js/scene.js');const v=document.querySelector('#view'), c=document.createElement('canvas');c.width=v.width;c.height=v.height;window.testHits=drawOverlay(c.getContext('2d'),v.width,v.height,analyze(testResult),{boxes:true,masks:true,labels:true,scores:true,ids:true,ocr:true,relations:true},null);return testHits.filter(h=>h.kind==='object'&&h.priority===2)[0]})()")

    def move_hit(hit):
        p = c.js(f"(()=>{{const h={json.dumps(hit)},v=document.querySelector('#view'),r=v.getBoundingClientRect(),s=Math.min(r.width/v.width,r.height/v.height);return {{x:r.x+(r.width-v.width*s)/2+(h.box[0]+h.box[2])/2*s,y:r.y+(r.height-v.height*s)/2+(h.box[1]+h.box[3])/2*s}}}})()")
        c.call('Input.dispatchMouseEvent', type='mouseMoved', **p)
        return p
    move_hit(coords)
    check('canvas_reverse_hover', f'''document.querySelector('#objects [data-id="{coords['key']}"]').classList.contains('is-selected')''')
    c.call('Input.dispatchMouseEvent', type='mouseMoved', x=5, y=5)
    # Resizing must preserve source pixels; the browser scales the image and annotations together.
    canvas_before = c.js("document.querySelector('#view').toDataURL()")
    d = c.js("(()=>{const r=document.querySelector('#panelDivider').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()")
    c.call('Input.dispatchMouseEvent', type='mousePressed', button='left', clickCount=1, **d)
    c.call('Input.dispatchMouseEvent', type='mouseMoved', button='left', buttons=1, x=780, y=d['y'])
    c.call('Input.dispatchMouseEvent', type='mouseReleased', button='left', clickCount=1, x=780, y=d['y'])
    check('divider_drag', "Number(document.querySelector('#panelDivider').getAttribute('aria-valuenow'))<60")
    assert canvas_before == c.js("document.querySelector('#view').toDataURL()"), 'resize changed source pixels'
    report['resize_preserves_source_pixels'] = True
    move_hit(coords)
    check('canvas_hover_after_resize', f'''document.querySelector('#objects [data-id="{coords['key']}"]').classList.contains('is-selected')''')
    shot('after-resize')
    c.js("document.querySelector('#panelDivider').focus()")
    c.call('Input.dispatchKeyEvent', type='keyDown', key='Home')
    check('divider_keyboard_reset', "document.querySelector('#panelDivider').getAttribute('aria-valuenow')==='65'")
    click('#btnFreeze')
    time.sleep(0.7)
    click('#objects [data-id]')
    check('live_pin_freezes', "!!document.querySelector('#objects .is-pinned') && document.querySelector('#btnFreeze').classList.contains('is-active')")
    f = c.js("document.querySelector('#pFrame').textContent")
    time.sleep(0.8)
    assert f == c.js("document.querySelector('#pFrame').textContent")
    click('#btnUnpin')
    time.sleep(0.8)
    check('live_resumes', f"document.querySelector('#pFrame').textContent!=={json.dumps(f)}")
    c.js("document.querySelector('#intelScroll').scrollTop=600")
    before = c.js("document.querySelector('#intelScroll').scrollTop")
    time.sleep(1)
    after = c.js("document.querySelector('#intelScroll').scrollTop")
    report['scroll_drift_px'] = after - before
    assert abs(after - before) < 3
    click('#btnFreeze')
    c.js("document.querySelector('#intelScroll').scrollTop=0")
    report['errors'] = c.js('window.__errors')
    assert not report['errors'], report['errors']
    (out / 'check-report.json').write_text(json.dumps(report, indent=2))
    print(json.dumps(report, indent=2))

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--url', default='http://localhost:8000')
    parser.add_argument('--cam', required=True)
    parser.add_argument('--out', default='/tmp/mirage-polish-check')
    parser.add_argument('--port', type=int, default=9336)
    args = parser.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    profile = tempfile.mkdtemp(prefix='mirage-polish-chrome-')
    proc = subprocess.Popen([CHROME, '--headless=new', f'--remote-debugging-port={args.port}', f'--user-data-dir={profile}', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', f'--use-file-for-fake-video-capture={Path(args.cam).resolve()}', '--autoplay-policy=no-user-gesture-required', '--no-first-run', '--no-default-browser-check', 'about:blank'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    c = None
    try:
        for _ in range(50):
            try:
                targets = json.load(urllib.request.urlopen(f'http://localhost:{args.port}/json/list'))
                page = next((p for p in targets if p['type'] == 'page'))
                break
            except Exception:
                time.sleep(0.2)
        else:
            raise RuntimeError('Chrome did not start')
        c = CDP(page['webSocketDebuggerUrl'])
        run(c, args, out)
    finally:
        if c:
            c.ws.close()
        proc.terminate()
        try:
            proc.wait(5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
        shutil.rmtree(profile, ignore_errors=True)
if __name__ == '__main__':
    main()
