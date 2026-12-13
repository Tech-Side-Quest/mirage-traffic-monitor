// Draw one analysed frame with its own detections, tracks and the counting line.
// Canvas pixels = source-video pixels, so boxes, trails and the line need no conversion.
// Only observed boxes are drawn: a track that Mirage missed in this frame is not
// painted at a guessed position.
import { colorOf, labelOf } from "./config.js";
import { hexToRgba } from "../colors.js";

const INK = "#171717", PAPER = "#FFFDF7", ACCENT = "#E5FA42", MINT = "#B9EDC0", GREY = "#D6D3CB";

// Stage 2+: a colour-coded box: thick ink outline, category colour on top.
function vehicleBox(ctx, box, color, s, { dashed = false, focus = false } = {}) {
  const [x1, y1, x2, y2] = box;
  if (dashed) ctx.setLineDash([7 * s, 5 * s]);
  ctx.lineWidth = (focus ? 8 : 5) * s; ctx.strokeStyle = INK; ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
  ctx.lineWidth = (focus ? 4.5 : 2.6) * s; ctx.strokeStyle = color; ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
  ctx.setLineDash([]);
}

// Compact label tag: ink border, coloured fill, mono text. Kept inside the frame.
function tag(ctx, text, x, y, bg, s, W, fg = INK) {
  const px = Math.max(11, Math.round(13 * s));
  ctx.font = `700 ${px}px "IBM Plex Mono", ui-monospace, monospace`;
  const w = ctx.measureText(text).width + 8 * s, h = px + 6 * s;
  const tx = Math.min(Math.max(0, x), W - w), ty = Math.max(0, y - h);
  ctx.fillStyle = INK; ctx.fillRect(tx - 1.5 * s, ty - 1.5 * s, w + 3 * s, h + 3 * s);
  ctx.fillStyle = bg; ctx.fillRect(tx, ty, w, h);
  ctx.fillStyle = fg; ctx.textBaseline = "middle"; ctx.fillText(text, tx + 4 * s, ty + h / 2 + 0.5);
  return [tx, ty, tx + w, ty + h];
}

function polygons(ctx, mask, W, H, color, opacity, s) {
  if (!Array.isArray(mask) || !mask.length) return;
  const polys = Array.isArray(mask[0]) ? mask : [mask];
  ctx.beginPath();
  for (const flat of polys) {
    for (let i = 0; i + 1 < flat.length; i += 2) {
      const x = (flat[i] / 1000) * W, y = (flat[i + 1] / 1000) * H;
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
    ctx.closePath();
  }
  ctx.fillStyle = hexToRgba(color, opacity); ctx.fill();
  ctx.lineWidth = 1.5 * s; ctx.strokeStyle = color; ctx.stroke();
}

// Stage 4: the counting line, its direction arrow and endpoint handles.
export function drawCountingLine(ctx, line, s, { flash = false, draft = false } = {}) {
  const { a, b } = line;
  ctx.lineCap = "square";
  ctx.setLineDash(draft ? [12 * s, 8 * s] : []);
  ctx.lineWidth = (flash ? 15 : 10) * s; ctx.strokeStyle = INK;
  ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
  ctx.lineWidth = (flash ? 9 : 5) * s; ctx.strokeStyle = flash ? MINT : ACCENT;
  ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
  ctx.setLineDash([]);
  if (draft) return;
  // Arrow from the midpoint towards the positive ("forward") side of A→B.
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const nx = -(b[1] - a[1]) / len, ny = (b[0] - a[0]) / len;      // unit normal, positive side
  const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2, L = 34 * s;
  ctx.lineWidth = 4 * s; ctx.strokeStyle = INK; ctx.fillStyle = ACCENT;
  ctx.beginPath(); ctx.moveTo(mx, my); ctx.lineTo(mx + nx * L, my + ny * L); ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(mx + nx * (L + 12 * s), my + ny * (L + 12 * s));
  ctx.lineTo(mx + nx * L - ny * 9 * s, my + ny * L + nx * 9 * s);
  ctx.lineTo(mx + nx * L + ny * 9 * s, my + ny * L - nx * 9 * s);
  ctx.closePath(); ctx.fill(); ctx.stroke();
  for (const [p, name] of [[a, "A"], [b, "B"]]) {
    const r = 9 * s;
    ctx.fillStyle = PAPER; ctx.fillRect(p[0] - r, p[1] - r, 2 * r, 2 * r);
    ctx.lineWidth = 2.5 * s; ctx.strokeStyle = INK; ctx.strokeRect(p[0] - r, p[1] - r, 2 * r, 2 * r);
    ctx.fillStyle = INK; ctx.font = `700 ${Math.round(11 * s)}px "IBM Plex Mono", monospace`;
    ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText(name, p[0], p[1] + 0.5); ctx.textAlign = "start";
  }
}

export function drawTraffic(ctx, W, H, v) {
  const hits = [];
  const s = Math.max(W, H) / 1280;
  const { stage, sample, layers } = v;
  if (!sample || stage < 1) return hits;
  const dim = (id) => v.focusId != null && id !== v.focusId;

  // All raw Mirage objects that did not pass the vehicle filter (the "how filtering works" view).
  if (layers.raw) {
    const kept = new Set(sample.vehicles.map((d) => d.index));
    for (const d of sample.detections) {
      if (kept.has(d.index)) continue;
      const [x1, y1, x2, y2] = d.box;
      ctx.setLineDash([5 * s, 4 * s]); ctx.lineWidth = 1.6 * s; ctx.strokeStyle = PAPER;
      ctx.strokeRect(x1, y1, x2 - x1, y2 - y1); ctx.setLineDash([]);
      if (layers.labels) tag(ctx, `${d.label} ${d.score.toFixed(2)}`, x1, y1, GREY, s * 0.85, W);
    }
  }

  if (stage <= 2) {
    // Stage 1: neutral boxes with Mirage's own label. Stage 2: colour by normalised category.
    for (const d of sample.vehicles) {
      const color = stage === 1 ? PAPER : colorOf(d.category);
      if (stage === 2 && layers.masks) polygons(ctx, d.mask, W, H, color, v.maskOpacity, s);
      vehicleBox(ctx, d.box, color, s);
      if (layers.labels) tag(ctx, stage === 1 ? `${d.label} ${d.score.toFixed(2)}` : `${labelOf(d.category).toUpperCase()} ${d.score.toFixed(2)}`, d.box[0], d.box[1], color, s, W);
      hits.push({ box: d.box, kind: "det", key: d.index });
    }
    return hits;
  }

  // Stage 3+: tracks with persistent ids.
  const visible = sample.tracks.filter((t) => t.matched);
  if (layers.masks) for (const t of visible) if (t.confirmed && !dim(t.id)) polygons(ctx, t.mask, W, H, colorOf(t.category), v.maskOpacity, s);
  if (layers.trails) {
    for (const t of visible) {
      if (!t.confirmed || t.trail.length < 2) continue;
      ctx.globalAlpha = dim(t.id) ? 0.25 : 1;
      // A jump of more than half a box height is Mirage resizing the box, not motion: break the trail there.
      const maxStep = 0.5 * (t.box[3] - t.box[1]);
      for (const [w, c] of [[5 * s, INK], [2.5 * s, colorOf(t.category)]]) {
        ctx.lineWidth = w; ctx.strokeStyle = c; ctx.lineJoin = "round";
        ctx.beginPath();
        t.trail.forEach(([x, y], i) => {
          const [px, py] = t.trail[i - 1] || [x, y];
          i && Math.hypot(x - px, y - py) <= maxStep ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
        });
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }
  }
  for (const t of visible) {
    const color = colorOf(t.category);
    ctx.globalAlpha = dim(t.id) ? 0.3 : 1;
    vehicleBox(ctx, t.box, color, s, { dashed: !t.confirmed, focus: t.id === v.focusId });
    if (layers.labels && t.confirmed) tag(ctx, `#${t.id} ${labelOf(t.category).toUpperCase()} ${t.score.toFixed(2)}`, t.box[0], t.box[1], color, s, W);
    ctx.globalAlpha = 1;
    if (t.confirmed) hits.push({ box: t.box, kind: "track", key: t.id, priority: 1 });
  }

  if (stage >= 4 && v.line) {
    drawCountingLine(ctx, v.line, s, { flash: v.flash });
    // "+1" markers where vehicles crossed in the last moments of source time.
    for (const e of v.recentEvents || []) tag(ctx, `+1 ${labelOf(e.category).toUpperCase()} #${e.trackId}`, e.point[0] + 10 * s, e.point[1] - 10 * s, colorOf(e.category), s * 1.15, W);
  }
  return hits;
}
