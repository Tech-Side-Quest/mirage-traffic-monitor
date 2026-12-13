import { esc } from "./util.js";

// Pretty-print JSON with syntax highlighting. Arrays of numbers (boxes, mask
// polygons, RLE counts) stay on one line so the structure remains readable.
// Values are never altered: this is a view of the exact parsed response.
export function highlight(value, indent = 0) {
  const pad = "  ".repeat(indent);
  const pad1 = "  ".repeat(indent + 1);
  const P = (s) => `<span class="j-punc">${s}</span>`;
  if (value === null) return '<span class="j-null">null</span>';
  if (typeof value === "number") return `<span class="j-num">${value}</span>`;
  if (typeof value === "boolean") return `<span class="j-bool">${value}</span>`;
  if (typeof value === "string") return `<span class="j-str">${esc(JSON.stringify(value))}</span>`;
  if (Array.isArray(value)) {
    if (!value.length) return P("[]");
    if (value.every((v) => typeof v === "number")) {
      return P("[") + `<span class="j-num">${value.join(", ")}</span>` + P("]");
    }
    if (value.every((v) => Array.isArray(v) && v.every((x) => typeof x === "number"))) {
      return P("[") + "\n" + value.map((v) => pad1 + highlight(v, indent + 1)).join(P(",") + "\n") + "\n" + pad + P("]");
    }
    return P("[") + "\n" + value.map((v) => pad1 + highlight(v, indent + 1)).join(P(",") + "\n") + "\n" + pad + P("]");
  }
  const keys = Object.keys(value);
  if (!keys.length) return P("{}");
  return (
    P("{") + "\n" +
    keys.map((k) => `${pad1}<span class="j-key">${esc(JSON.stringify(k))}</span>${P(":")} ${highlight(value[k], indent + 1)}`).join(P(",") + "\n") +
    "\n" + pad + P("}")
  );
}
