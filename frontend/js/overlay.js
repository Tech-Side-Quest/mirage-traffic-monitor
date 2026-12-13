// Draw Mirage predictions onto the frame they were computed from.
// Model coordinates are 0..1000 on each axis, [x1, y1, x2, y2], origin top-left
// (verified against bitmap masks). Mirroring flips coordinates, never text.
import { colorFor, hexToRgba, rgbOf } from "./colors.js";
import { fmtScore } from "./util.js";

const INK = "#171717", ACCENT = "#E5FA42", PAPER = "#FFFDF7";

function maskKind(m) {
  if (!m) return null;
  if (Array.isArray(m)) return Array.isArray(m[0]) ? "polygons" : "polygon";
  if (typeof m === "object" && Array.isArray(m.counts) && Array.isArray(m.size)) return "rle";
  return null;
}

// Column-major (COCO) uncompressed RLE -> canvas with the category colour.
function rleCanvas(mask, hex) {
  const [h, w] = mask.size;
  if (!(w > 0 && h > 0)) return null;
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext("2d");
  const img = ctx.createImageData(w, h);
  const d = img.data;
  const [r, g, b] = rgbOf(hex);
  let p = 0, on = false;
  for (const n of mask.counts) {
    if (on) {
      let left = n, q = p;
      while (left > 0) {
        const x = Math.floor(q / h), y = q % h;
        const run = Math.min(h - y, left);
        for (let k = 0; k < run; k++) {
          const i = ((y + k) * w + x) * 4;
          d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = 255;
        }
        q += run; left -= run;
      }
    }
    p += n; on = !on;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

// Cache a one-pixel contour for bitmap masks as well as polygon outlines.
function rleOutline(canvas) {
  const { width: w, height: h } = canvas;
  const src = canvas.getContext("2d").getImageData(0, 0, w, h);
  const out = new OffscreenCanvas(w, h), ctx = out.getContext("2d");
  const img = ctx.createImageData(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    if (src.data[i + 3] && (x === 0 || y === 0 || x === w - 1 || y === h - 1 ||
        !src.data[i - 4 + 3] || !src.data[i + 4 + 3] || !src.data[i - w * 4 + 3] || !src.data[i + w * 4 + 3])) {
      img.data.set(src.data.subarray(i, i + 4), i);
    }
  }
  ctx.putImageData(img, 0, 0);
  return out;
}

export function drawOverlay(ctx, W, H, A, layers, hl) {
  const hits = [];
  if (!A) return hits;
  const s = Math.max(W, H) / 1280;
  const mirror = !!layers.mirror;
  const X = (x) => (mirror ? W - (x / 1000) * W : (x / 1000) * W);
  const Y = (y) => (y / 1000) * H;
  const box = (b) => {
    let x1 = X(b[0]), x2 = X(b[2]);
    if (x1 > x2) [x1, x2] = [x2, x1];
    return [x1, Y(b[1]), x2, Y(b[3])];
  };
  const hlIds = hl?.ids || null;
  const dimmed = (id) => !!hl && !hlIds?.has(id);
  const entityId = (o) => o.id ?? `idx${o.index}`;
  const fillOpacity = layers.maskOpacity ?? 0.15;
  const fontPx = Math.max(12, Math.round(15 * s));
  const placed = [];

  const polyPath = (flat) => {
    ctx.beginPath();
    for (let i = 0; i + 1 < flat.length; i += 2) {
      const px = X(flat[i]), py = Y(flat[i + 1]);
      i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py);
    }
    ctx.closePath();
  };

  // 1. segmentation masks
  if (layers.masks) {
    for (const o of A.instances) {
      const kind = maskKind(o.mask);
      if (!kind) continue;
      const col = colorFor(o.name);
      const dim = dimmed(entityId(o));
      const on = hlIds?.has(entityId(o));
      ctx.globalAlpha = dim ? 0.16 : 1;
      if (kind === "rle") {
        if (!o._rle) o._rle = rleCanvas(o.mask, col);
        if (o._rle) {
          ctx.save();
          ctx.globalAlpha = dim ? fillOpacity * 0.16 : on ? Math.max(fillOpacity, 0.3) : fillOpacity;
          if (mirror) { ctx.translate(W, 0); ctx.scale(-1, 1); }
          ctx.drawImage(o._rle, 0, 0, W, H);
          if (!o._rleOutline) o._rleOutline = rleOutline(o._rle);
          ctx.globalAlpha = dim ? 0.16 : 1;
          ctx.drawImage(o._rleOutline, 0, 0, W, H);
          if (on) for (const [dx, dy] of [[-2, 0], [2, 0], [0, -2], [0, 2]]) {
            ctx.drawImage(o._rleOutline, dx * s, dy * s, W, H);
          }
          ctx.restore();
        }
      } else {
        const polys = kind === "polygons" ? o.mask : [o.mask];
        for (const flat of polys) {
          if (!Array.isArray(flat) || flat.length < 6) continue;
          polyPath(flat);
          ctx.fillStyle = hexToRgba(col, on ? Math.max(fillOpacity, 0.3) : fillOpacity);
          ctx.fill();
          ctx.lineWidth = (on ? 4 : 2) * s; ctx.strokeStyle = col; ctx.stroke();
        }
      }
      if (Array.isArray(o.bbox)) hits.push({ kind: "object", key: entityId(o), box: box(o.bbox) });
      ctx.globalAlpha = 1;
    }
  }

  // 2. object boxes
  if (layers.boxes) {
    for (const o of A.instances) {
      if (!Array.isArray(o.bbox)) continue;
      const [x1, y1, x2, y2] = box(o.bbox);
      hits.push({ kind: "object", key: entityId(o), box: [x1, y1, x2, y2] });
      const col = colorFor(o.name);
      const on = hlIds && hlIds.has(entityId(o));
      ctx.globalAlpha = dimmed(entityId(o)) ? 0.22 : 1;
      ctx.lineJoin = "miter";
      ctx.lineWidth = (on ? 8 : 5) * s; ctx.strokeStyle = INK; ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
      ctx.lineWidth = (on ? 4.5 : 2.6) * s; ctx.strokeStyle = col; ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
      ctx.globalAlpha = 1;
    }
  }

  // 3. relation connectors (between each entity's highest-scoring instance)
  const relTags = [];
  if (layers.relations) {
    for (const r of A.relations) {
      if (r.s.kind !== "object" || r.o.kind !== "object") continue;
      const a = r.s.entity.best?.bbox, b = r.o.entity.best?.bbox;
      if (!a || !b) continue;
      const sel = hl?.relation === r.index;
      const alpha = hl && !sel && (hl.relation != null || !hlIds?.has(r.s.id) && !hlIds?.has(r.o.id)) ? 0.14 : 1;
      ctx.globalAlpha = alpha;
      const [ax1, ay1, ax2, ay2] = box(a), [bx1, by1, bx2, by2] = box(b);
      const p = [(ax1 + ax2) / 2, (ay1 + ay2) / 2], q = [(bx1 + bx2) / 2, (by1 + by2) / 2];
      hits.push({ kind: "relation", key: r.index, line: [p, q], priority: 1 });
      ctx.lineWidth = (sel ? 7 : 5) * s; ctx.strokeStyle = PAPER;
      ctx.beginPath(); ctx.moveTo(...p); ctx.lineTo(...q); ctx.stroke();
      ctx.lineWidth = (sel ? 3.5 : 2.2) * s; ctx.strokeStyle = INK; ctx.setLineDash([8 * s, 5 * s]);
      ctx.beginPath(); ctx.moveTo(...p); ctx.lineTo(...q); ctx.stroke(); ctx.setLineDash([]);
      const ang = Math.atan2(q[1] - p[1], q[0] - p[0]), L = 14 * s;
      ctx.fillStyle = INK; ctx.beginPath(); ctx.moveTo(...q);
      ctx.lineTo(q[0] - L * Math.cos(ang - 0.45), q[1] - L * Math.sin(ang - 0.45));
      ctx.lineTo(q[0] - L * Math.cos(ang + 0.45), q[1] - L * Math.sin(ang + 0.45)); ctx.closePath(); ctx.fill();
      for (const c of [p, q]) { ctx.fillStyle = INK; ctx.fillRect(c[0] - 4 * s, c[1] - 4 * s, 8 * s, 8 * s); }
      relTags.push({ x: (p[0] + q[0]) / 2, y: (p[1] + q[1]) / 2, text: String(r.predicate || "?").replace(/_/g, " ").toUpperCase(), sel, alpha, index: r.index });
      ctx.globalAlpha = 1;
    }
  }

  // 4. OCR regions
  if (layers.ocr) {
    A.text.forEach((t, i) => {
      if (!Array.isArray(t.bbox)) return;
      const [x1, y1, x2, y2] = box(t.bbox);
      const on = hl?.text === i;
      hits.push({ kind: "text", key: i, box: [x1, y1, x2, y2], priority: 1 });
      ctx.globalAlpha = hl && !on ? 0.18 : 1;
      ctx.lineWidth = (on ? 7 : 5) * s; ctx.strokeStyle = INK; ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
      ctx.lineWidth = (on ? 4 : 2.6) * s; ctx.strokeStyle = ACCENT; ctx.setLineDash([7 * s, 4 * s]);
      ctx.strokeRect(x1, y1, x2 - x1, y2 - y1); ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    });
  }

  // 5. labels (object tags, then OCR tags), collision-avoided
  ctx.textBaseline = "middle";
  const tag = (x, y, text, bg, fg, below, alpha = 1, on = false, hit = null) => {
    const size = on ? Math.round(fontPx * 1.2) : fontPx;
    ctx.font = `700 ${size}px "IBM Plex Mono", ui-monospace, monospace`;
    const padX = 6 * s, h = Math.round(size + 9 * s);
    const w = Math.ceil(ctx.measureText(text).width + padX * 2);
    let tx = Math.max(0, Math.min(x, W - w));
    let ty = below ? y : y - h;
    if (ty < 0) ty = y;
    for (let k = 0; k < 6; k++) {
      const hit = placed.find((r) => tx < r[0] + r[2] && tx + w > r[0] && ty < r[1] + r[3] && ty + h > r[1]);
      if (!hit) break;
      ty = hit[1] + hit[3];
    }
    ty = Math.min(ty, H - h);
    placed.push([tx, ty, w, h]);
    if (hit) hits.push({ ...hit, box: [tx, ty, tx + w, ty + h], priority: 2 });
    ctx.globalAlpha = alpha;
    ctx.fillStyle = bg; ctx.fillRect(tx, ty, w, h);
    ctx.lineWidth = 2 * s; ctx.strokeStyle = INK; ctx.strokeRect(tx, ty, w, h);
    ctx.fillStyle = fg; ctx.fillText(text, tx + padX, ty + h / 2 + 1);
    ctx.globalAlpha = 1;
  };

  if (layers.labels || layers.scores || layers.ids) {
    const order = [...A.instances].sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
    for (const o of order) {
      if (!Array.isArray(o.bbox)) continue;
      const [x1, y1] = box(o.bbox);
      const parts = [];
      if (layers.ids && o.id != null) parts.push(`#${o.id}`);
      if (layers.labels && o.name) parts.push(String(o.name).toUpperCase());
      if (layers.scores && typeof o.score === "number") parts.push(fmtScore(o.score));
      if (!parts.length) continue;
      tag(x1, y1, parts.join(" "), colorFor(o.name), INK, false, dimmed(entityId(o)) ? 0.18 : 1, hlIds?.has(entityId(o)), { kind: "object", key: entityId(o) });
    }
  }
  if (layers.ocr) {
    A.text.forEach((t, i) => {
      if (!Array.isArray(t.bbox)) return;
      const [x1, , , y2] = box(t.bbox);
      const str = String(t.string ?? "");
      const short = str.length > 28 ? str.slice(0, 27) + "…" : str;
      const label = `T${i + 1} “${short}”${layers.scores && typeof t.score === "number" ? " " + fmtScore(t.score) : ""}`;
      tag(x1, y2 + 2 * s, label, INK, ACCENT, true, hl && hl.text !== i ? 0.18 : 1, hl?.text === i, { kind: "text", key: i });
    });
  }
  for (const t of relTags) {
    ctx.font = `700 ${Math.round(fontPx * (t.sel ? 1.15 : 0.9))}px "IBM Plex Mono", ui-monospace, monospace`;
    const w = ctx.measureText(t.text).width + 12 * s, h = fontPx * (t.sel ? 1.2 : 1) + 6 * s;
    hits.push({ kind: "relation", key: t.index, box: [t.x - w / 2, t.y - h / 2, t.x + w / 2, t.y + h / 2], priority: 3 });
    ctx.globalAlpha = t.alpha;
    ctx.fillStyle = t.sel ? ACCENT : PAPER; ctx.fillRect(t.x - w / 2, t.y - h / 2, w, h);
    ctx.lineWidth = 2 * s; ctx.strokeStyle = INK; ctx.strokeRect(t.x - w / 2, t.y - h / 2, w, h);
    ctx.fillStyle = INK; ctx.textAlign = "center"; ctx.fillText(t.text, t.x, t.y + 1); ctx.textAlign = "left";
    ctx.globalAlpha = 1;
  }
  return hits;
}
