// Measured metrics only. Every value here comes from a timer or a counter.
export class Ring {
  constructor(n = 60) { this.n = n; this.a = []; }
  push(v) { if (v == null || !isFinite(v)) return; this.a.push(v); if (this.a.length > this.n) this.a.shift(); }
  clear() { this.a = []; }
  get last() { return this.a[this.a.length - 1]; }
  get mean() { return this.a.length ? this.a.reduce((s, v) => s + v, 0) / this.a.length : null; }
  pct(p) {
    if (!this.a.length) return null;
    const s = [...this.a].sort((x, y) => x - y);
    return s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))];
  }
}

// Events per second over a sliding window (timestamps in ms).
export class Rate {
  constructor(windowMs = 2000) { this.w = windowMs; this.t = []; }
  tick(now = performance.now()) { this.t.push(now); this.trim(now); }
  trim(now = performance.now()) { while (this.t.length && now - this.t[0] > this.w) this.t.shift(); }
  value(now = performance.now()) {
    this.trim(now);
    if (this.t.length < 2) return this.t.length ? null : 0;
    const span = Math.max(now - this.t[0], 1);
    return (this.t.length / span) * 1000;
  }
  clear() { this.t = []; }
}

export class Metrics {
  constructor() { this.reset(); }
  reset() {
    this.model = new Ring(60);
    this.e2e = new Ring(60);
    this.stages = { capture: new Ring(30), encode: new Ring(30), network: new Ring(30), queue: new Ring(30),
                    decode: new Ring(30), model: new Ring(30), render: new Ring(30) };
    this.infRate = new Rate(3000);
    this.camRate = new Rate(1000);
    this.dropped = 0;
    this.results = 0;
  }
}

// 60-bar latency strip. Bars in ink, latest bar in accent, dashed P95 rule.
export function drawChart(canvas, ring, p95, dark = false) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return null;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const data = ring.a;
  if (!data.length) return null;
  const max = Math.max(...data, p95 || 0) * 1.12;
  const top = 14, bottom = h - 2, span = bottom - top;
  const slot = w / ring.n, bw = Math.max(1, slot - 1.5);
  const x0 = w - data.length * slot;
  data.forEach((v, i) => {
    const bh = Math.max(1, (v / max) * span);
    ctx.fillStyle = dark ? (i === data.length - 1 ? "#FFFDF7" : "#E5FA42") : i === data.length - 1 ? "#E5FA42" : "#171717";
    ctx.fillRect(x0 + i * slot, bottom - bh, bw, bh);
    if (i === data.length - 1 && !dark) { ctx.strokeStyle = "#171717"; ctx.lineWidth = 1; ctx.strokeRect(x0 + i * slot + 0.5, bottom - bh + 0.5, bw - 1, bh - 1); }
  });
  if (p95) {
    const y = Math.round(bottom - (p95 / max) * span) + 0.5;
    ctx.setLineDash([4, 3]); ctx.strokeStyle = "#FF7676"; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); ctx.setLineDash([]);
  }
  return max / 1.12;
}
