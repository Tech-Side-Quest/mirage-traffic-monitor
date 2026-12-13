// The analysis timeline: one entry per analysed source frame, holding Mirage's raw
// detections. Tracks, crossings and every dashboard number are derived from it.
// Because derivation is deterministic, changing the line or a threshold simply
// re-derives everything, and replaying the video reads results by timestamp
// instead of counting again, so replays can never double-count.
import { filterVehicles } from "./vehicles.js";
import { Tracker } from "./tracker.js";
import { LineCounter } from "./counter.js";
import { DEFAULTS } from "./config.js";

export class TrafficAnalysis {
  constructor(settings = {}) {
    this.samples = [];              // sorted by source time t
    this.settings = { minScore: DEFAULTS.minScore, tracker: {}, counter: {}, line: null, ...settings };
    this.reset();
  }

  reset() {
    this.tracker = new Tracker(this.settings.tracker);
    this.counter = this.settings.line ? new LineCounter(this.settings.line, this.settings.counter) : null;
    this.trackSummary = new Map();  // id -> { id, firstT, lastT, firstBox, lastBox, category, confirmed, maxScore }
  }

  clear() {
    this.samples = [];
    this.reset();
  }

  configure(patch) {
    Object.assign(this.settings, patch);
    this.rebuild();
  }

  // Derive tracks and crossings for one analysed frame.
  #derive(s) {
    const t0 = performance.now();
    s.vehicles = filterVehicles(s.detections, this.settings.minScore);
    s.tracks = this.tracker.update(s.vehicles, s.t);
    s.crossings = this.counter ? this.counter.update(s.tracks, s.t, s.frame) : [];
    for (const tr of s.tracks) {
      const prev = this.trackSummary.get(tr.id);
      if (!tr.matched && prev) continue;
      this.trackSummary.set(tr.id, { id: tr.id, firstT: prev?.firstT ?? tr.firstT, lastT: tr.lastT, firstBox: prev?.firstBox ?? tr.box,
        lastBox: tr.box, category: tr.category, confirmed: tr.confirmed, maxScore: tr.maxScore });
    }
    s.trackMs = performance.now() - t0;
  }

  append(sample) {
    if (this.samples.length && sample.t <= this.samples[this.samples.length - 1].t) {
      throw new Error(`samples must arrive in source order (${sample.t} after ${this.samples[this.samples.length - 1].t})`);
    }
    this.samples.push(sample);
    this.#derive(sample);
    return sample;
  }

  rebuild() {
    this.reset();
    for (const s of this.samples) this.#derive(s);
  }

  get events() { return this.counter ? this.counter.events : []; }
  get suppressed() { return this.counter ? this.counter.suppressed : []; }
  get tracks() { return [...this.trackSummary.values()]; }
  get coverage() { return this.samples.length ? [this.samples[0].t, this.samples[this.samples.length - 1].t] : null; }

  // Index of the analysed frame shown at time t: the latest one at or before t.
  indexAt(t, eps = 1e-3) {
    let lo = 0, hi = this.samples.length - 1, best = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.samples[mid].t <= t + eps) { best = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return best;
  }
}
