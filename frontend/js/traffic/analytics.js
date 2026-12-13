// Stage five: traffic analytics. Pure functions over the recorded crossing events
// and track summaries, so every number on the dashboard can be recomputed exactly.
import { CATEGORY_ORDER } from "./config.js";
import { center, diagonal } from "./geometry.js";

const zeroCounts = () => Object.fromEntries(CATEGORY_ORDER.map((c) => [c, 0]));

// Totals by category and by direction for events up to time t (inclusive).
export function summarize(events, t = Infinity) {
  const byCategory = zeroCounts(), byDirection = { forward: 0, reverse: 0 };
  const byCategoryDirection = { forward: zeroCounts(), reverse: zeroCounts() };
  let total = 0;
  for (const e of events) {
    if (e.t > t) continue;
    total++;
    byCategory[e.category] = (byCategory[e.category] || 0) + 1;
    byDirection[e.direction]++;
    byCategoryDirection[e.direction][e.category] = (byCategoryDirection[e.direction][e.category] || 0) + 1;
  }
  return { total, byCategory, byDirection, byCategoryDirection };
}

// Vehicles per minute = crossings ÷ minutes of video analysed so far.
// "rolling" uses only the last windowS seconds (or everything, for shorter clips).
export function vehiclesPerMinute(events, t, startT = 0, windowS = 60) {
  const elapsed = Math.max(0, t - startT);
  if (elapsed < 1) return { average: null, rolling: null, elapsedS: elapsed, windowS: Math.min(windowS, elapsed) };
  const counted = events.filter((e) => e.t <= t);
  const window = Math.min(windowS, elapsed);
  const recent = counted.filter((e) => e.t > t - window).length;
  return { average: counted.length / (elapsed / 60), rolling: recent / (window / 60), elapsedS: elapsed, windowS: window };
}

// Crossings per time bin, per category. Bin width adapts to the clip length (≤ 30 bars).
export function flowSeries(events, durationS, t = Infinity) {
  const binS = [1, 2, 5, 10, 15, 30, 60, 120, 300].find((s) => durationS / s <= 30) || 600;
  const n = Math.max(1, Math.ceil(durationS / binS));
  const bins = Array.from({ length: n }, (_, i) => ({ t0: i * binS, counts: zeroCounts(), total: 0 }));
  for (const e of events) {
    if (e.t > t) continue;
    const bin = bins[Math.min(n - 1, Math.floor(e.t / binS))];
    bin.counts[e.category]++; bin.total++;
  }
  return { binS, bins };
}

// Step series of the running total: [[t, count], ...].
export function cumulativeSeries(events, t = Infinity) {
  let n = 0;
  return events.filter((e) => e.t <= t).sort((a, b) => a.t - b.t).map((e) => [e.t, ++n]);
}

// Tracking quality signals that can be measured without ground truth:
// short-lived (never confirmed) tracks, and "possible id switches": a track that
// ends and, within gapS, a new one starts where the old one was.
export function trackQuality(tracks, gapS = 0.5) {
  const confirmed = tracks.filter((t) => t.confirmed);
  let switches = 0;
  for (const a of confirmed) {
    const [ax, ay] = center(a.lastBox);
    if (confirmed.some((b) => b.id !== a.id && b.firstT > a.lastT && b.firstT - a.lastT <= gapS &&
        Math.hypot(center(b.firstBox)[0] - ax, center(b.firstBox)[1] - ay) < 0.5 * diagonal(a.lastBox))) switches++;
  }
  const durations = confirmed.map((t) => t.lastT - t.firstT).sort((x, y) => x - y);
  return {
    tracks: tracks.length, confirmed: confirmed.length, unconfirmed: tracks.length - confirmed.length,
    possibleIdSwitches: switches, medianTrackS: durations.length ? durations[Math.floor(durations.length / 2)] : null,
  };
}

// Validation against a manual reference count per category.
export function compareCounts(auto, manual) {
  const rows = CATEGORY_ORDER.filter((c) => manual[c] != null || auto[c]).map((c) => {
    const m = manual[c] ?? null, a = auto[c] || 0;
    return { category: c, manual: m, auto: a, diff: m == null ? null : a - m,
             missed: m == null ? null : Math.max(0, m - a), extra: m == null ? null : Math.max(0, a - m),
             errorPct: m ? (Math.abs(a - m) / m) * 100 : null };
  });
  const withRef = rows.filter((r) => r.manual != null);
  const manualTotal = withRef.reduce((s, r) => s + r.manual, 0), autoTotal = withRef.reduce((s, r) => s + r.auto, 0);
  return { rows, manualTotal, autoTotal, errorPct: manualTotal ? (Math.abs(autoTotal - manualTotal) / manualTotal) * 100 : null };
}

// Event-level validation: pair each manual crossing with the closest automatic crossing
// in the same direction within toleranceS. Unpaired automatic events are false positives
// (including duplicates); unpaired manual events are misses.
export function matchEvents(auto, manual, toleranceS = 1.0) {
  const pairs = [];
  for (const m of manual) for (const a of auto) {
    const dt = Math.abs(a.t - m.t);
    if (dt <= toleranceS && a.direction === m.direction) pairs.push({ m, a, dt });
  }
  pairs.sort((x, y) => x.dt - y.dt);
  const usedM = new Set(), usedA = new Set(), matched = [];
  for (const p of pairs) {
    if (usedM.has(p.m) || usedA.has(p.a)) continue;
    usedM.add(p.m); usedA.add(p.a); matched.push(p);
  }
  const tp = matched.length, fp = auto.length - tp, fn = manual.length - tp;
  return { tp, fp, fn, precision: auto.length ? tp / auto.length : null, recall: manual.length ? tp / manual.length : null,
           categoryMismatches: matched.filter((p) => p.a.category !== p.m.category).length, matched };
}
