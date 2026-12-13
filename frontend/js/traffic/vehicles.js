// Stage one: turn Mirage's raw describe() output into vehicle detections.
// Mirage boxes are [x1, y1, x2, y2] on a 0..1000 grid; we convert them to
// source-video pixels so tracking and the counting line share one coordinate space.
import { LABEL_SYNONYMS, AMBIGUOUS_LABELS } from "./config.js";

// Map one Mirage label to a vehicle category, or null for non-vehicles.
export function normalizeLabel(name, description = null) {
  const key = String(name ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  if (!key) return null;
  const head = key.split(" ").pop();
  for (const word of [key, head]) {
    if (word in LABEL_SYNONYMS) return LABEL_SYNONYMS[word];
    if (word in AMBIGUOUS_LABELS) {
      const text = description ? JSON.stringify(description) : "";
      for (const [category, pattern] of Object.entries(AMBIGUOUS_LABELS[word])) if (pattern.test(text)) return category;
      return "other"; // a vehicle, but Mirage did not say which kind
    }
  }
  return null;
}

// Every Mirage object as a detection in source pixels; category null = not a vehicle.
export function parseDetections(result, srcW, srcH) {
  const sx = srcW / 1000, sy = srcH / 1000;
  return (result?.objects || [])
    .filter((o) => Array.isArray(o.bbox) && o.bbox.length === 4)
    .map((o, index) => ({
      index,
      label: o.name,
      category: normalizeLabel(o.name, o.description),
      score: typeof o.score === "number" ? o.score : 0,
      box: [o.bbox[0] * sx, o.bbox[1] * sy, o.bbox[2] * sx, o.bbox[3] * sy],
      mask: o.mask ?? null,       // polygons stay on the 0..1000 grid; the renderer scales them
      entity: o.id ?? null,       // Mirage's per-frame entity id (NOT a track id)
    }));
}

// Keep confident vehicles only. Everything else is still available for the "raw" view.
export function filterVehicles(detections, minScore) {
  return detections.filter((d) => d.category !== null && d.score >= minScore);
}
