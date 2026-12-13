// Consistent category colours across frames: the first time a category name is
// seen it takes the next palette slot, and keeps it for the session.
const PALETTE = ["#E5FA42", "#B8B5F5", "#B9EDC0", "#FFD166", "#FF7676", "#A8D8FF", "#FFA96B", "#F2A7D8", "#7FE3D2", "#D9C2A0"];
const assigned = new Map();

export function colorFor(name) {
  const key = String(name || "?").trim().toLowerCase();
  if (!assigned.has(key)) assigned.set(key, PALETTE[assigned.size % PALETTE.length]);
  return assigned.get(key);
}

export function hexToRgba(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

export function rgbOf(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
