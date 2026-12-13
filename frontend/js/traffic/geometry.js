// Small 2-D geometry helpers used by tracking and line counting. Points are [x, y]
// and boxes are [x1, y1, x2, y2], all in source-video pixels.

export function iou(a, b) {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  if (w <= 0 || h <= 0) return 0;
  const inter = w * h;
  return inter / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter);
}

export const center = (b) => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
export const bottomCenter = (b) => [(b[0] + b[2]) / 2, b[3]];
export const diagonal = (b) => Math.hypot(b[2] - b[0], b[3] - b[1]);

// Which side of the line A→B is point P on? The 2-D cross product
// (B − A) × (P − A) is positive on one side, negative on the other and zero on
// the line. Dividing by |AB| turns it into a signed distance in pixels.
export function signedDistance(p, a, b) {
  const cross = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
  return cross / (Math.hypot(b[0] - a[0], b[1] - a[1]) || 1);
}

// Where along A→B (0 = A, 1 = B) does the movement P→Q cut the line?
// Returns null when P→Q is parallel to the line.
export function crossingParam(p, q, a, b) {
  const rx = q[0] - p[0], ry = q[1] - p[1], sx = b[0] - a[0], sy = b[1] - a[1];
  const den = sx * ry - sy * rx;            // (B − A) × (Q − P)
  if (Math.abs(den) < 1e-9) return null;
  return ((p[0] - a[0]) * ry - (p[1] - a[1]) * rx) / den;
}
