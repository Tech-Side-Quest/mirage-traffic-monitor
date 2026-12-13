// Stage three: multi-object tracking.
// Mirage looks at one frame at a time; it has no memory, and its object ids only
// group instances inside a single result. The tracker links detections across
// frames so the same vehicle keeps one id:
//   1. predict where every live track should be now (constant velocity),
//   2. match predictions to new detections, best overlap (IoU) first,
//   3. update matched tracks, start tracks for unmatched detections,
//   4. retire tracks that have not been seen for maxGapS source seconds.
// Time is source-video seconds, so the same code works at 30 or 5 analysed frames per second.
import { iou, center, diagonal } from "./geometry.js";
import { DEFAULTS } from "./config.js";

const area = (b) => Math.max(1, (b[2] - b[0]) * (b[3] - b[1]));
const sizeRatio = (a, b) => Math.max(area(a), area(b)) / Math.min(area(a), area(b));

export class Tracker {
  constructor(options = {}) {
    this.o = { ...DEFAULTS.tracker, ...options };
    this.tracks = [];      // live tracks
    this.nextId = 1;
    this.stats = { created: 0, confirmed: 0, retired: 0, retiredUnconfirmed: 0, duplicatesSuppressed: 0 };
  }

  // Where a track's box should be at time t if it keeps its current velocity.
  predict(track, t) {
    const dt = t - track.lastT, [vx, vy] = track.velocity, b = track.box;
    return [b[0] + vx * dt, b[1] + vy * dt, b[2] + vx * dt, b[3] + vy * dt];
  }

  update(detections, t) {
    const o = this.o;
    const predicted = this.tracks.map((tr) => this.predict(tr, t));

    // Score every plausible (track, detection) pair: overlap first, centre distance as a fallback.
    // A vehicle cannot change size abruptly, so pairs whose box areas differ too much are never
    // matched: this stops a big box from jumping onto a small neighbour (an id switch).
    const pairs = [];
    this.tracks.forEach((tr, ti) => detections.forEach((d, di) => {
      if (sizeRatio(tr.box, d.box) > o.maxSizeRatio) return;
      const overlap = iou(predicted[ti], d.box);
      const [px, py] = center(predicted[ti]), [dx, dy] = center(d.box);
      const near = Math.hypot(px - dx, py - dy) < o.centerGate * Math.min(diagonal(tr.box), diagonal(d.box)) && d.category === tr.category;
      if (overlap >= o.iouMatch || near) pairs.push({ ti, di, cost: overlap + (near ? 0.01 : 0) });
    }));

    // Greedy assignment: the best-overlapping pairs claim each other first.
    pairs.sort((a, b) => b.cost - a.cost);
    const usedT = new Set(), usedD = new Set();
    for (const { ti, di } of pairs) {
      if (usedT.has(ti) || usedD.has(di)) continue;
      usedT.add(ti); usedD.add(di);
      this.#hit(this.tracks[ti], detections[di], t);
    }

    // Unmatched detections start new tracks (most confident first), unless they
    // duplicate a vehicle already claimed in this frame.
    const claimed = [...usedT].map((ti) => this.tracks[ti].box);
    detections.map((d, di) => ({ d, di })).filter(({ di }) => !usedD.has(di))
      .sort((x, y) => y.d.score - x.d.score)
      .forEach(({ d }) => {
        if (claimed.some((b) => iou(b, d.box) >= o.duplicateIou)) { this.stats.duplicatesSuppressed++; return; }
        claimed.push(d.box);
        this.tracks.push(this.#spawn(d, t));
      });

    // Tracks not matched in this frame keep their last box; retire them after maxGapS.
    for (const tr of this.tracks) tr.matched = tr.lastT === t;
    this.tracks = this.tracks.filter((tr) => {
      if (t - tr.lastT <= o.maxGapS) return true;
      this.stats.retired++;
      if (!tr.confirmed) this.stats.retiredUnconfirmed++;
      return false;
    });
    return this.snapshot(t);
  }

  #spawn(d, t) {
    this.stats.created++;
    const tr = { id: this.nextId++, box: d.box, velocity: [0, 0], firstT: t, lastT: t, hits: 1, confirmed: this.o.minHits <= 1,
                 votes: { [d.category]: d.score }, category: d.category, label: d.label, score: d.score, maxScore: d.score,
                 history: [{ t, box: d.box }], matched: true, mask: d.mask };
    if (tr.confirmed) this.stats.confirmed++;
    return tr;
  }

  #hit(tr, d, t) {
    const dt = t - tr.lastT;
    if (dt > 0) {
      const [cx, cy] = center(tr.box), [nx, ny] = center(d.box), a = this.o.velocitySmoothing;
      tr.velocity = [a * ((nx - cx) / dt) + (1 - a) * tr.velocity[0], a * ((ny - cy) / dt) + (1 - a) * tr.velocity[1]];
    }
    tr.box = d.box; tr.lastT = t; tr.hits++; tr.score = d.score; tr.maxScore = Math.max(tr.maxScore, d.score);
    tr.label = d.label; tr.mask = d.mask;
    // The category is a confidence-weighted vote over the whole track, so one odd frame cannot relabel it.
    tr.votes[d.category] = (tr.votes[d.category] || 0) + d.score;
    tr.category = Object.entries(tr.votes).sort((x, y) => y[1] - x[1])[0][0];
    tr.history.push({ t, box: d.box });
    while (tr.history.length > 2 && t - tr.history[0].t > 30) tr.history.shift();
    if (!tr.confirmed && tr.hits >= this.o.minHits) { tr.confirmed = true; this.stats.confirmed++; }
  }

  // Immutable per-frame copy for rendering, counting and replay.
  snapshot(t) {
    return this.tracks.map((tr) => ({
      id: tr.id, box: tr.box, category: tr.category, label: tr.label, score: tr.score, maxScore: tr.maxScore,
      confirmed: tr.confirmed, matched: tr.matched, hits: tr.hits, firstT: tr.firstT, lastT: tr.lastT, mask: tr.matched ? tr.mask : null,
      trail: tr.history.filter((h) => t - h.t <= this.o.trailS).map((h) => [(h.box[0] + h.box[2]) / 2, h.box[3]]),
    }));
  }
}
