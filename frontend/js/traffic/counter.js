// Stage four: virtual line counting.
// A vehicle is counted when its tracked road-contact point (bottom-centre of the box)
// moves from one side of the line A→B to the other. Safeguards against false counts:
//   * only confirmed tracks count, and only frames where the track was actually detected;
//   * a hysteresis band of ±marginPx around the line: a point inside it keeps its previous
//     side, so a box jittering on the line cannot flip back and forth;
//   * a track's starting side is only set outside the band, so a vehicle that first
//     appears on or past the line is never counted;
//   * the movement must cut the drawn segment, not its infinite extension;
//   * each track counts once; a second crossing close in time and space is recorded as
//     a suppressed possible duplicate (typically an id switch), not counted.
import { signedDistance, crossingParam, bottomCenter, center } from "./geometry.js";
import { DEFAULTS } from "./config.js";

export class LineCounter {
  constructor(line, options = {}) {
    this.line = line;                      // { a: [x, y], b: [x, y] } in source pixels
    this.o = { ...DEFAULTS.counter, ...options };
    this.state = new Map();                // track id -> { side, point, counted }
    this.events = [];                      // counted crossings
    this.suppressed = [];                  // crossings rejected as possible duplicates
  }

  refPoint(box) { return this.o.refPoint === "center" ? center(box) : bottomCenter(box); }

  update(tracks, t, frame = null) {
    const { a, b } = this.line, out = [];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 4) return out;
    for (const tr of tracks) {
      if (!tr.confirmed || !tr.matched) continue;
      const p = this.refPoint(tr.box);
      const d = signedDistance(p, a, b);
      if (Math.abs(d) <= this.o.marginPx) continue;              // inside the band: no decision
      const side = Math.sign(d);
      const st = this.state.get(tr.id);
      if (!st) { this.state.set(tr.id, { side, point: p, counted: false }); continue; }
      if (side !== st.side) {
        const u = crossingParam(st.point, p, a, b);              // where the path cuts A→B
        const tol = this.o.marginPx / len;
        if (!st.counted && u !== null && u >= -tol && u <= 1 + tol) {
          const ev = this.#event(tr, t, frame, side > 0 ? "forward" : "reverse", st.point, p);
          if (ev) st.counted = true;                             // once per track, counted or suppressed
          if (ev && !ev.duplicateOf) out.push(ev);
        }
      }
      st.side = side; st.point = p;
    }
    return out;
  }

  // Returns the counted event, a suppressed duplicate (has duplicateOf), or null when
  // the counting policy ignores this direction.
  #event(tr, t, frame, direction, from, to) {
    if (this.o.direction !== "both" && this.o.direction !== direction) return null;
    const ev = { t, frame, trackId: tr.id, category: tr.category, label: tr.label, direction,
                 confidence: +tr.maxScore.toFixed(3), point: [+((from[0] + to[0]) / 2).toFixed(1), +((from[1] + to[1]) / 2).toFixed(1)] };
    const radius = this.o.dedupeRadius * (tr.box[2] - tr.box[0]);
    const twin = this.events.find((e) => e.direction === direction && t - e.t <= this.o.dedupeWindowS &&
                                         Math.hypot(e.point[0] - ev.point[0], e.point[1] - ev.point[1]) < radius);
    if (twin) { const dup = { ...ev, duplicateOf: twin.trackId }; this.suppressed.push(dup); return dup; }
    this.events.push(ev);
    return ev;
  }
}
