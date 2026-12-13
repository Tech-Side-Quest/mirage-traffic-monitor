export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ESC[c]);

export const fmtMs = (v) => (v == null || !isFinite(v) ? "—" : v >= 100 ? Math.round(v).toString() : v.toFixed(1));
export const fmtNum = (v, d = 1) => (v == null || !isFinite(v) ? "—" : v.toFixed(d));
export const fmtScore = (v) => (typeof v === "number" ? v.toFixed(2) : "—");

export function fmtParams(n) {
  if (!n) return "—";
  return `${(n / 1e6).toFixed(1)}M`;
}
export function fmtBytesMB(n) {
  if (!n) return "—";
  return `${(n / 1e6).toFixed(1)} MB`;
}

let toastTimer = 0;
export function toast(msg, ms = 1800) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), ms);
}

export function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  }
}
