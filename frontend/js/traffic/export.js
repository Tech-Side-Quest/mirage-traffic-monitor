// CSV and JSON export of a traffic analysis. Everything exported is a recorded
// application output; nothing is estimated or filled in.
import { summarize, vehiclesPerMinute, flowSeries, trackQuality } from "./analytics.js";
import { labelOf } from "./config.js";

const csvCell = (v) => {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function eventsToCsv(events) {
  const head = ["time_s", "frame", "track_id", "category", "mirage_label", "direction", "confidence", "x", "y"];
  const rows = events.map((e) => [e.t.toFixed(3), e.frame ?? "", e.trackId, labelOf(e.category), e.label, e.direction,
                                  e.confidence, e.point?.[0], e.point?.[1]]);
  return [head, ...rows].map((r) => r.map(csvCell).join(",")).join("\n") + "\n";
}

export function buildReport({ analysis, source, model, run, perf, validation }) {
  const events = analysis.events, end = analysis.coverage?.[1] ?? 0, start = analysis.coverage?.[0] ?? 0;
  return {
    app: "MIRAGE PLAYGROUND · Traffic Monitor",
    generated_at: new Date().toISOString(),
    source: source && { name: source.name, width: source.width, height: source.height, duration_s: source.duration,
                        fps: source.fps, fps_measured: source.fpsMeasured },
    model: model && { parameters: model.parameters, weights_bytes: model.weights_bytes, backend: model.backend?.label,
                      threads: model.threads, verified: model.verified },
    run: { ...run, analysed_frames: analysis.samples.length, coverage_s: analysis.coverage },
    settings: { min_score: analysis.settings.minScore, tracker: analysis.tracker.o,
                counter: analysis.counter?.o ?? null, line: analysis.settings.line },
    summary: { ...summarize(events), vehicles_per_minute: vehiclesPerMinute(events, end, start),
               flow: flowSeries(events, Math.max(end, 1)), tracking: { ...trackQuality(analysis.tracks), ...analysis.tracker.stats },
               suppressed_duplicates: analysis.suppressed.length },
    events,
    suppressed_events: analysis.suppressed,
    performance: perf,
    validation: validation ?? { status: "not validated: no manual reference provided" },
    frames: analysis.samples.map((s) => ({ t: +s.t.toFixed(4), frame: s.frame, detections: s.detections.length,
      vehicles: s.vehicles.length, active_tracks: s.tracks.filter((t) => t.confirmed).length,
      model_ms: s.timings?.model_ms ?? null, track_ms: +s.trackMs.toFixed(3), e2e_ms: s.e2eMs ?? null,
      // Mirage's own objects for this frame: [label, score, x1, y1, x2, y2] in source pixels (masks omitted).
      objects: s.detections.map((d) => [d.label, d.score, ...d.box.map((v) => +v.toFixed(2))]) })),
  };
}
