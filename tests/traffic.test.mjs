// Traffic Monitor logic tests. Synthetic detections only (deterministic); the app
// itself never uses synthetic data. Run: node --test tests/traffic.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeLabel, parseDetections, filterVehicles } from '../frontend/js/traffic/vehicles.js';
import { iou, signedDistance, crossingParam } from '../frontend/js/traffic/geometry.js';
import { Tracker } from '../frontend/js/traffic/tracker.js';
import { LineCounter } from '../frontend/js/traffic/counter.js';
import { TrafficAnalysis } from '../frontend/js/traffic/analysis.js';
import { summarize, vehiclesPerMinute, flowSeries, cumulativeSeries, compareCounts, matchEvents, trackQuality } from '../frontend/js/traffic/analytics.js';
import { eventsToCsv } from '../frontend/js/traffic/export.js';
import { VEHICLE_CLASSES, colorOf } from '../frontend/js/traffic/config.js';

const det = (box, category = 'car', score = 0.8, label = category) => ({ box, category, score, label });
// A 60×40 vehicle whose bottom-centre is at (cx, bottom).
const car = (cx, bottom, category = 'car', score = 0.8) => det([cx - 30, bottom - 40, cx + 30, bottom], category, score);
// Drive a tracker + counter through a list of frames: [[t, [detections]], ...].
function run(frames, line, counterOpts = {}, trackerOpts = {}) {
  const tracker = new Tracker(trackerOpts), counter = line && new LineCounter(line, counterOpts), snaps = [];
  for (const [t, dets] of frames) {
    const tracks = tracker.update(dets, t);
    snaps.push(tracks);
    if (counter) counter.update(tracks, t);
  }
  return { tracker, counter, snaps };
}
const H_LINE = { a: [0, 500], b: [1000, 500] };   // horizontal line at y = 500, A on the left

test('Mirage labels normalise to vehicle categories; non-vehicles are dropped', () => {
  assert.equal(normalizeLabel('car'), 'car');
  assert.equal(normalizeLabel('Yellow Car'), 'car');            // head noun
  assert.equal(normalizeLabel('police car'), 'car');
  assert.equal(normalizeLabel('car door'), null);               // a part, not a vehicle
  assert.equal(normalizeLabel('pedestrian'), null);
  assert.equal(normalizeLabel('motorbike'), 'motorcycle');
  assert.equal(normalizeLabel('auto rickshaw'), 'auto_rickshaw');
  assert.equal(normalizeLabel('minibus'), 'bus');
  assert.equal(normalizeLabel('lorry'), 'truck');
  assert.equal(normalizeLabel('van'), 'other');
  assert.equal(normalizeLabel('bike'), 'other');                // ambiguous without context
  assert.equal(normalizeLabel('bike', { type: 'motor scooter' }), 'motorcycle');
  assert.equal(normalizeLabel('bike', { type: 'pedal bicycle' }), 'bicycle');
});

test('every category has a fixed palette colour', () => {
  assert.deepEqual(Object.fromEntries(Object.entries(VEHICLE_CLASSES).map(([k, v]) => [k, v.color])), {
    car: '#E5FA42', motorcycle: '#B8B5F5', bus: '#A8D8FF', truck: '#FF7676', auto_rickshaw: '#B9EDC0', bicycle: '#FFD166', other: '#D6D3CB' });
  assert.equal(colorOf('unknown'), '#D6D3CB');
});

test('Mirage 0..1000 boxes convert to source pixels and filter by score', () => {
  const result = { objects: [
    { id: 1, name: 'car', bbox: [100, 200, 300, 400], score: 0.6 },
    { id: 2, name: 'pedestrian', bbox: [0, 0, 10, 10], score: 0.9 },
    { id: 1, name: 'car', bbox: [500, 500, 600, 600], score: 0.2 },
  ] };
  const d = parseDetections(result, 720, 1280);
  assert.deepEqual(d[0].box, [72, 256, 216, 512]);
  assert.equal(d[0].entity, 1);
  assert.deepEqual(filterVehicles(d, 0.25).map((x) => x.index), [0]);
});

test('geometry: IoU, signed distance and crossing position', () => {
  assert.equal(iou([0, 0, 10, 10], [5, 0, 15, 10]), 1 / 3);
  assert.equal(iou([0, 0, 10, 10], [20, 20, 30, 30]), 0);
  assert.equal(signedDistance([5, 3], [0, 0], [10, 0]), 3);
  assert.equal(signedDistance([5, -3], [0, 0], [10, 0]), -3);
  assert.equal(crossingParam([5, -1], [5, 1], [0, 0], [10, 0]), 0.5);
  assert.equal(crossingParam([0, 1], [10, 1], [0, 0], [10, 0]), null);   // parallel
});

test('a moving vehicle keeps one id across frames, and two neighbours keep separate ids', () => {
  const frames = Array.from({ length: 20 }, (_, i) => [i / 30, [car(200, 100 + i * 10), car(320, 100 + i * 10)]]);
  const { snaps, tracker } = run(frames);
  const ids = snaps.at(-1).map((t) => t.id).sort();
  assert.deepEqual(ids, [1, 2]);
  assert.equal(tracker.stats.created, 2);
  assert(snaps.at(-1).every((t) => t.confirmed && t.hits === 20));
});

test('short detection gaps keep the id; long gaps retire the track', () => {
  const frames = [];
  for (let i = 0; i < 30; i++) if (i < 10 || i >= 14) frames.push([i / 30, [car(200, 100 + i * 8)]]);   // 4 missed frames ≈ 0.13 s
  assert.equal(run(frames).tracker.stats.created, 1);
  const long = [[0, [car(200, 100)]], [0.033, [car(200, 108)]], [0.066, [car(200, 116)]], [2, [car(200, 130)]]];
  assert.equal(run(long).tracker.stats.created, 2);
});

test('velocity prediction keeps ids at a low analysis rate (5 fps)', () => {
  const frames = Array.from({ length: 10 }, (_, i) => [i * 0.2, [car(200, 100 + i * 25)]]);
  assert.equal(run(frames).tracker.stats.created, 1);
});

test('duplicate boxes for one vehicle do not create a second track', () => {
  const frames = Array.from({ length: 5 }, (_, i) => [i / 30, [car(200, 100 + i * 5), det([171, 61 + i * 5, 231, 101 + i * 5])]]);
  const { tracker } = run(frames);
  assert.equal(tracker.stats.created, 1);
  assert.equal(tracker.stats.duplicatesSuppressed, 5);   // one per frame, including the first
});

test('a vehicle crossing the line is counted once, in the right direction', () => {
  const frames = Array.from({ length: 30 }, (_, i) => [i / 30, [car(300, 400 + i * 8)]]);   // bottom y 400 → 632
  const { counter } = run(frames, H_LINE);
  assert.equal(counter.events.length, 1);
  assert.equal(counter.events[0].direction, 'forward');
  assert.equal(counter.events[0].trackId, 1);
});

test('jitter around the line never adds counts', () => {
  const ys = [460, 470, 480, 496, 503, 497, 504, 498, 502, 496, 504];       // stays inside ±6 px after approaching
  const { counter } = run(ys.map((y, i) => [i / 30, [car(300, y)]]), H_LINE);
  assert.equal(counter.events.length, 0);
  const back = [440, 450, 460, 470, 520, 530, 470, 460, 520, 530];          // crosses, returns, crosses again
  assert.equal(run(back.map((y, i) => [i / 30, [car(300, y)]]), H_LINE).counter.events.length, 1);
});

test('vehicles that appear on or beyond the line, or beside the segment, are not counted', () => {
  const onLine = [499, 503, 515, 530, 545].map((y, i) => [i / 30, [car(300, y)]]);
  assert.equal(run(onLine, H_LINE).counter.events.length, 0);
  const short = { a: [0, 500], b: [100, 500] };
  const beside = Array.from({ length: 20 }, (_, i) => [i / 30, [car(600, 420 + i * 10)]]);
  assert.equal(run(beside, short).counter.events.length, 0);
});

test('unconfirmed tracks do not count', () => {
  const frames = [[0, [car(300, 480)]], [1 / 30, [car(300, 520)]]];   // only two hits, minHits = 3
  assert.equal(run(frames, H_LINE).counter.events.length, 0);
});

test('direction policy and directional counts', () => {
  const down = Array.from({ length: 20 }, (_, i) => [i / 30, [car(200, 420 + i * 10), car(700, 600 - i * 10)]]);
  const both = run(down, H_LINE).counter.events;
  assert.deepEqual(both.map((e) => e.direction).sort(), ['forward', 'reverse']);
  assert.deepEqual(run(down, H_LINE, { direction: 'forward' }).counter.events.map((e) => e.direction), ['forward']);
  assert.deepEqual(summarize(both).byDirection, { forward: 1, reverse: 1 });
});

test('size gate: a track never jumps onto a much smaller box inside it', () => {
  // The small box overlaps the big track enough to pass the IoU test (0.22) but is 4.4× smaller.
  const big = (bottom) => det([200, bottom - 200, 400, bottom]);
  const tracker = new Tracker();
  for (let i = 0; i < 4; i++) tracker.update([big(500 + i * 4)], i / 30);
  const snap = tracker.update([det([250, 400, 350, 490])], 4 / 30);
  assert.equal(snap.find((t) => t.id === 1).matched, false);
  assert.ok(snap.find((t) => t.id === 2 && t.matched));
  const loose = new Tracker({ maxSizeRatio: Infinity });
  for (let i = 0; i < 4; i++) loose.update([big(500 + i * 4)], i / 30);
  assert.equal(loose.update([det([250, 400, 350, 490])], 4 / 30).find((t) => t.id === 1).matched, true);
});

test('an id switch at the line is suppressed as a possible duplicate, neighbours are not', () => {
  // Track 1 crosses, disappears; track 2 appears just behind it and crosses the same spot 0.3 s later.
  const frames = [];
  for (let i = 0; i < 12; i++) frames.push([i / 30, [car(300, 470 + i * 6)]]);
  for (let i = 0; i < 12; i++) frames.push([(i + 12) / 30, [car(302, 466 + i * 6)]]);
  const tracker = { maxGapS: 0.01 };   // force the id switch
  const { counter } = run(frames, H_LINE, {}, tracker);
  assert.equal(counter.events.length, 1);
  assert.equal(counter.suppressed.length, 1);
  const side = Array.from({ length: 20 }, (_, i) => [i / 30, [car(200, 440 + i * 8), car(400, 440 + i * 8)]]);
  assert.equal(run(side, H_LINE).counter.events.length, 2);
});

test('re-deriving or replaying the timeline gives identical counts (no double counting)', () => {
  const a = new TrafficAnalysis({ line: H_LINE });
  for (let i = 0; i < 40; i++) a.append({ t: i / 30, frame: i, detections: [car(200, 400 + i * 8), car(500, 700 - i * 8)] });
  const first = JSON.stringify(a.events);
  a.rebuild(); a.rebuild();
  assert.equal(JSON.stringify(a.events), first);
  assert.equal(a.events.length, 2);
  assert.equal(summarize(a.events, a.samples[10].t).total, 0);   // counts as of an earlier replay time
  a.configure({ line: { a: [0, 2000], b: [1000, 2000] } });      // line moved off the road
  assert.equal(a.events.length, 0);
  assert.throws(() => a.append({ t: 0.1, frame: 3, detections: [] }));
  assert.equal(a.indexAt(0.5), 15);
  assert.equal(a.indexAt(-1), -1);
});

test('analytics: vehicles per minute, flow bins, cumulative series', () => {
  const ev = [3, 8, 12, 20, 25, 29].map((t, i) => ({ t, category: i % 2 ? 'bus' : 'car', direction: 'forward' }));
  const vpm = vehiclesPerMinute(ev, 30);
  assert.equal(vpm.average, 12);
  assert.equal(vpm.rolling, 12);
  assert.equal(vehiclesPerMinute(ev, 0.5).average, null);
  const flow = flowSeries(ev, 30);
  assert.equal(flow.binS, 1);
  assert.equal(flow.bins.reduce((s, b) => s + b.total, 0), 6);
  assert.deepEqual(cumulativeSeries(ev, 12), [[3, 1], [8, 2], [12, 3]]);
});

test('validation: count comparison and event matching', () => {
  const cmp = compareCounts({ car: 9, bus: 1 }, { car: 10, bus: 1, truck: 1 });
  assert.equal(cmp.rows.find((r) => r.category === 'car').missed, 1);
  assert.equal(cmp.manualTotal, 12);
  assert.equal(cmp.autoTotal, 10);
  const auto = [{ t: 1, direction: 'forward', category: 'car' }, { t: 1.2, direction: 'forward', category: 'car' }, { t: 5, direction: 'forward', category: 'car' }];
  const manual = [{ t: 1.1, direction: 'forward', category: 'car' }, { t: 5.5, direction: 'forward', category: 'auto_rickshaw' }, { t: 9, direction: 'forward', category: 'car' }];
  const m = matchEvents(auto, manual);
  assert.deepEqual([m.tp, m.fp, m.fn, m.categoryMismatches], [2, 1, 1, 1]);
  assert.equal(m.precision, 2 / 3);
});

test('track quality flags possible id switches', () => {
  const tracks = [
    { id: 1, confirmed: true, firstT: 0, lastT: 1, firstBox: [0, 0, 60, 40], lastBox: [100, 100, 160, 140] },
    { id: 2, confirmed: true, firstT: 1.2, lastT: 2, firstBox: [105, 105, 165, 145], lastBox: [200, 200, 260, 240] },
    { id: 3, confirmed: false, firstT: 0, lastT: 0.05, firstBox: [0, 0, 1, 1], lastBox: [0, 0, 1, 1] },
  ];
  const q = trackQuality(tracks);
  assert.equal(q.possibleIdSwitches, 1);
  assert.equal(q.unconfirmed, 1);
});

test('CSV export escapes labels and keeps one row per event', () => {
  const csv = eventsToCsv([{ t: 1.5, frame: 45, trackId: 3, category: 'car', label: 'car, white', direction: 'forward', confidence: 0.7, point: [10, 20] }]);
  const lines = csv.trim().split('\n');
  assert.equal(lines.length, 2);
  assert.equal(lines[1], '1.500,45,3,Car,"car, white",forward,0.7,10,20');
});
