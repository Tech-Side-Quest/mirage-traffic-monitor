// Inspection identities are deliberately scoped to one result frame, not tracks.
export function inspection(A, frame, kind, key) {
  if (!A) return null;
  if (kind === 'object') {
    const entity = [...A.entities.values()].find((e) => String(e.id) === String(key));
    const region = A.regions.find((r) => String(r.id) === String(key));
    if (!entity && !region) return null;
    const id = (entity || region).id;
    return { frame, kind, key: String(key), ids: new Set([id]), label: `${entity?.name ?? region?.name ?? 'Object'} #${id}` };
  }
  if (kind === 'text' && A.text[Number(key)]) {
    return { frame, kind, key: String(key), text: Number(key), label: `Text T${Number(key) + 1}` };
  }
  const rel = kind === 'relation' && A.relations[Number(key)];
  return rel ? { frame, kind, key: String(key), relation: rel.index, ids: new Set([rel.s.id, rel.o.id]), label: `Relation ${rel.index + 1}` } : null;
}

export const sameInspection = (a, b) => a === b || !!(a && b && a.frame === b.frame && a.kind === b.kind && a.key === b.key);

// Hit regions are returned by the renderer, including collision-adjusted labels.
// object-fit:contain and mirroring are accounted for in the same coordinate space.
export function hitAnnotation(canvas, regions, clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  const scale = Math.min(rect.width / canvas.width, rect.height / canvas.height);
  const x = (clientX - rect.left - (rect.width - canvas.width * scale) / 2) / scale;
  const y = (clientY - rect.top - (rect.height - canvas.height * scale) / 2) / scale;
  if (x < 0 || y < 0 || x > canvas.width || y > canvas.height) return null;
  const matches = regions.filter((r) => {
    if (r.box) return x >= r.box[0] && x <= r.box[2] && y >= r.box[1] && y <= r.box[3];
    const [a, b] = r.line, dx = b[0] - a[0], dy = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy) <= 6 / scale;
  });
  // Tags first, then exact OCR regions/lines, then the smallest overlapping box.
  matches.sort((a, b) => (b.priority || 0) - (a.priority || 0) ||
    (a.box ? (a.box[2] - a.box[0]) * (a.box[3] - a.box[1]) : 0) - (b.box ? (b.box[2] - b.box[0]) * (b.box[3] - b.box[1]) : 0));
  return matches[0] || null;
}
