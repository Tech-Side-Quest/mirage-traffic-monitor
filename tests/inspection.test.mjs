// No dependencies or fabricated predictions: use the repository's recorded output.
// Run: node --test tests/inspection.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { analyze } from '../frontend/js/scene.js';
import { drawOverlay } from '../frontend/js/overlay.js';
import { inspection, sameInspection, hitAnnotation } from '../frontend/js/inspection.js';

const load = (name) => {
  const data = JSON.parse(readFileSync(new URL(`../samples/${name}`, import.meta.url)));
  return analyze(data.result ?? data);
};
const A = load('raw_street.json'), T = load('coco_stopsign_raw.json');
const layers = { boxes: true, labels: true, scores: true, ids: true, ocr: true, relations: true };
const ctx = () => {
  const calls = [];
  return {
    calls, globalAlpha: 1, measureText: (s) => ({ width: s.length * 8 }),
    beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, setLineDash() {},
    stroke() { calls.push({ type: 'stroke', alpha: this.globalAlpha, width: this.lineWidth }); },
    fill() {}, fillRect() {},
    strokeRect(...box) { calls.push({ type: 'box', box, alpha: this.globalAlpha, width: this.lineWidth }); },
    fillText(text) { calls.push({ type: 'text', text, alpha: this.globalAlpha }); },
  };
};

test('selection identities never match between source frames', () => {
  const id = A.instances[0].id;
  assert(sameInspection(inspection(A, 1, 'object', id), inspection(A, 1, 'object', String(id))));
  assert(!sameInspection(inspection(A, 1, 'object', id), inspection(A, 2, 'object', id)));
  assert(!sameInspection(inspection(T, 1, 'text', 0), inspection(T, 2, 'text', 0)));
  assert(!sameInspection(inspection(A, 1, 'relation', 0), inspection(A, 2, 'relation', 0)));
});
test('missing objects, text and relations are not inspectable', () => {
  assert.equal(inspection(A, 1, 'object', 'absent'), null);
  assert.equal(inspection(A, 1, 'text', 999), null);
  assert.equal(inspection(A, 1, 'relation', 999), null);
});
test('relation selection resolves both actual entity ids', () => {
  const r = A.relations[0], selected = inspection(A, 1, 'relation', 0);
  assert.deepEqual([...selected.ids], [...new Set([r.s.id, r.o.id])]);
});
test('object inspection strengthens its outline and dims unrelated boxes', () => {
  const selected = inspection(A, 1, 'object', A.instances[0].id), c = ctx();
  drawOverlay(c, 1280, 720, A, layers, selected);
  assert(c.calls.some((x) => x.type === 'box' && x.width === 8 && x.alpha === 1));
  assert(c.calls.some((x) => x.type === 'box' && x.alpha < 0.3));
});
test('OCR inspection dims object labels and retains exact region coordinates', () => {
  const c = ctx(), hits = drawOverlay(c, 1280, 720, T, layers, inspection(T, 1, 'text', 0));
  const expected = T.text[0].bbox.map((n, i) => n / 1000 * (i % 2 ? 720 : 1280));
  assert.deepEqual(hits.find((h) => h.kind === 'text' && h.priority === 1).box, expected);
  assert(c.calls.some((x) => x.type === 'text' && x.text.startsWith('T1') && x.alpha === 1));
  assert(c.calls.filter((x) => x.type === 'text' && x.text.startsWith('#')).every((x) => x.alpha < 0.3));
});
test('relationship inspection dims other connectors rather than removing them', () => {
  const c = ctx(), baseline = drawOverlay(ctx(), 1280, 720, A, layers, null);
  const hits = drawOverlay(c, 1280, 720, A, layers, inspection(A, 1, 'relation', 0));
  assert.equal(hits.filter((h) => h.line).length, baseline.filter((h) => h.line).length);
  assert(c.calls.some((x) => x.type === 'stroke' && x.alpha === 0.14));
});
test('mirrored boxes and OCR hit regions use the rendered coordinates', () => {
  const normal = drawOverlay(ctx(), 1280, 720, T, layers, null);
  const mirrored = drawOverlay(ctx(), 1280, 720, T, { ...layers, mirror: true }, null);
  for (let i = 0; i < normal.length; i++) {
    if (!normal[i].box || normal[i].priority >= 2) continue;
    const [x1, y1, x2, y2] = normal[i].box;
    assert.deepEqual(mirrored[i].box, [1280 - x2, y1, 1280 - x1, y2]);
  }
});
test('reverse hover respects letterboxing across panel sizes', () => {
  const hits = drawOverlay(ctx(), 1280, 720, A, layers, null);
  const hit = hits.find((h) => h.kind === 'object' && h.priority === 2);
  for (const [width, height] of [[800, 700], [1200, 600], [520, 800]]) {
    const canvas = { width: 1280, height: 720, getBoundingClientRect: () => ({ left: 12, top: 150, width, height }) };
    const s = Math.min(width / 1280, height / 720);
    const x = 12 + (width - 1280 * s) / 2 + (hit.box[0] + hit.box[2]) / 2 * s;
    const y = 150 + (height - 720 * s) / 2 + (hit.box[1] + hit.box[3]) / 2 * s;
    assert.equal(hitAnnotation(canvas, [hit], x, y), hit);
    assert.equal(hitAnnotation(canvas, hits, 0, 0), null);
  }
});
test('disabled overlay layers expose no invisible hit targets', () => {
  assert.deepEqual(drawOverlay(ctx(), 1280, 720, A, {}, null), []);
});
