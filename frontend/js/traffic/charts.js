// Flat, ruled charts for the traffic dashboard (no gradients, no rounded marks).
import { CATEGORY_ORDER, colorOf, labelOf } from "./config.js";

const INK = "#171717", MUTED = "#D6D3CB", INK3 = "#5E5C57", ACCENT = "#E5FA42";

function surface(canvas) {
  const dpr = window.devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return null;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.font = '500 10px "IBM Plex Mono", monospace';
  ctx.textBaseline = "middle";
  return { ctx, w, h };
}

// Vehicle class distribution: one horizontal bar per category.
export function drawDistribution(canvas, byCategory, big = false) {
  const g = surface(canvas); if (!g) return;
  const { ctx, w, h } = g;
  const max = Math.max(1, ...CATEGORY_ORDER.map((c) => byCategory[c] || 0));
  const rowH = h / CATEGORY_ORDER.length, labelW = big ? 190 : 104, numW = big ? 60 : 34;
  ctx.font = `700 ${big ? 17 : 10}px "IBM Plex Mono", monospace`;
  CATEGORY_ORDER.forEach((c, i) => {
    const n = byCategory[c] || 0, y = i * rowH, bh = Math.max(4, rowH - (big ? 10 : 6));
    ctx.fillStyle = n ? INK : INK3;
    ctx.fillText(labelOf(c).toUpperCase(), 0, y + rowH / 2);
    const bw = ((w - labelW - numW) * n) / max;
    ctx.fillStyle = MUTED; ctx.fillRect(labelW, y + (rowH - bh) / 2, w - labelW - numW, bh);
    if (n) {
      ctx.fillStyle = colorOf(c); ctx.fillRect(labelW, y + (rowH - bh) / 2, bw, bh);
      ctx.lineWidth = 1.5; ctx.strokeStyle = INK; ctx.strokeRect(labelW + 0.75, y + (rowH - bh) / 2 + 0.75, Math.max(0, bw - 1.5), bh - 1.5);
    }
    ctx.fillStyle = INK; ctx.textAlign = "right"; ctx.fillText(String(n), w, y + rowH / 2); ctx.textAlign = "start";
  });
}

// Crossings per time bin, stacked by category, with a marker at the current time.
export function drawFlow(canvas, flow, t) {
  const g = surface(canvas); if (!g) return;
  const { ctx, w, h } = g;
  const top = 16, bottom = h - 14, n = flow.bins.length, slot = w / n, bw = Math.max(2, slot - 3);
  const max = Math.max(1, ...flow.bins.map((b) => b.total));
  flow.bins.forEach((bin, i) => {
    let y = bottom;
    for (const c of CATEGORY_ORDER) {
      const k = bin.counts[c]; if (!k) continue;
      const bh = ((bottom - top) * k) / max;
      ctx.fillStyle = colorOf(c); ctx.fillRect(i * slot + 1, y - bh, bw, bh);
      ctx.lineWidth = 1; ctx.strokeStyle = INK; ctx.strokeRect(i * slot + 1.5, y - bh + 0.5, bw - 1, bh - 1);
      y -= bh;
    }
  });
  ctx.fillStyle = INK; ctx.fillRect(0, bottom, w, 2);
  ctx.fillStyle = INK3;
  const every = Math.ceil(n / 6);
  flow.bins.forEach((bin, i) => { if (i % every === 0) ctx.fillText(`${bin.t0}s`, i * slot + 1, h - 6); });
  ctx.fillText(`MAX ${max} / ${flow.binS}S BIN`, 0, 7);
  if (isFinite(t)) { const x = Math.min(w - 2, (t / (n * flow.binS)) * w); ctx.fillStyle = ACCENT; ctx.fillRect(x - 1, top - 6, 3, bottom - top + 6); ctx.strokeStyle = INK; ctx.lineWidth = 1; ctx.strokeRect(x - 1.5, top - 6, 4, bottom - top + 6); }
}

// Running total of counted vehicles over source time (step line).
export function drawCumulative(canvas, series, duration, t) {
  const g = surface(canvas); if (!g) return;
  const { ctx, w, h } = g;
  const top = 16, bottom = h - 14, maxN = Math.max(1, series.length ? series[series.length - 1][1] : 0);
  const X = (s) => (Math.min(s, duration) / Math.max(duration, 1e-6)) * w, Y = (n) => bottom - ((bottom - top) * n) / maxN;
  ctx.fillStyle = INK; ctx.fillRect(0, bottom, w, 2);
  ctx.beginPath(); ctx.moveTo(0, bottom);
  let n = 0;
  for (const [ts, k] of series) { ctx.lineTo(X(ts), Y(n)); ctx.lineTo(X(ts), Y(k)); n = k; }
  ctx.lineTo(X(isFinite(t) ? t : duration), Y(n));
  ctx.lineWidth = 3; ctx.strokeStyle = INK; ctx.stroke();
  ctx.fillStyle = INK3; ctx.fillText(`TOTAL ${n}`, 0, 7);
  ctx.textAlign = "right"; ctx.fillText(`${duration.toFixed(1)}s`, w, h - 6); ctx.textAlign = "start"; ctx.fillText("0s", 0, h - 6);
}
