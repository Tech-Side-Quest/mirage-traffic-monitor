// Panel renderers. Model text is always escaped and shown verbatim.
import { esc, fmtScore } from "./util.js";
import { colorFor } from "./colors.js";
import { attrsOf } from "./scene.js";

const notRequested = (what) => `<div class="ds-inline-empty">${esc(what)} not requested · enable it in the preset or settings</div>`;
const noneFound = (what) => `<div class="ds-inline-empty">${esc(what)}</div>`;

// ---------------------------------------------------------------- scene ----
export function renderScene(el, result, A) {
  if (!result) return void (el.innerHTML = noneFound("Waiting for the first inference"));
  if (!A.has.scene) return void (el.innerHTML = notRequested("Scene"));
  const scene = result.scene;
  const entries = scene && typeof scene === "object" ? Object.entries(scene) : [];
  if (!entries.length) return void (el.innerHTML = noneFound("Model returned no scene attributes for this frame"));
  el.innerHTML = `<div class="scene">${entries.map(([k, v]) =>
    `<span class="ds-tag ds-tag--key" title="${esc(k)}: ${esc(typeof v === "object" ? JSON.stringify(v) : v)}"><span>${esc(k.replace(/_/g, " "))}</span><span>${esc(typeof v === "object" ? JSON.stringify(v) : v)}</span></span>`).join("")}</div>`;
}

// -------------------------------------------------------------- objects ----
export function renderObjects(el, countEl, result, A, hl) {
  if (!result) { el.innerHTML = noneFound("  Waiting for the first inference"); countEl.textContent = "—"; return; }
  if (!A.has.objects) { el.innerHTML = `<div style="padding:0 12px">${notRequested("Objects")}</div>`; countEl.textContent = "—"; return; }
  const ents = [...A.entities.values()];
  countEl.innerHTML = `<b>${ents.length}</b> ENTITIES · <b>${A.instances.length}</b> INSTANCES`;
  if (!ents.length && !A.regions.length) { el.innerHTML = `<div style="padding:0 12px">${noneFound("No objects above the score threshold in this frame")}</div>`; return; }
  const hasScore = A.instances.some((o) => typeof o.score === "number");
  const rows = ents.map((e) => {
    const best = e.best || e.instances[0];
    const attrs = attrsOf(best).map(([k, v]) => `<b>${esc(k)}</b> ${esc(v)}`).join(" · ");
    const names = [...e.names];
    const alt = names.length > 1 ? ` <span class="inst">(also ${esc(names.slice(1).join(", "))})</span>` : "";
    const scores = e.instances.map((i) => fmtScore(i.score)).join(" ");
    const selected = hl?.ids?.has(e.id) ? "is-selected" : hl?.ids ? "is-dim" : "";
    return `<tr data-id="${esc(e.id)}" class="${selected}" tabindex="0" role="button" aria-pressed="false" aria-label="Inspect ${esc(e.name)} #${esc(e.id)}">
      <td><span class="sw" style="background:${colorFor(e.name)}"></span></td>
      <td class="num">${esc(e.id)}</td>
      <td><div class="nm">${esc(e.name ?? "?")}${alt}</div><div class="attrs">${attrs || "—"}</div>
        ${e.instances.length > 1 ? `<div class="inst">${e.instances.length} instances · scores ${scores}</div>` : ""}</td>
      <td class="num">${e.instances.length}</td>
      <td class="num">${hasScore ? fmtScore(best.score) : "—"}</td>
    </tr>`;
  });
  const regionRows = A.regions.map((r) => {
    const attrs = attrsOf(r).map(([k, v]) => `<b>${esc(k)}</b> ${esc(v)}`).join(" · ");
    return `<tr data-id="${esc(r.id)}" tabindex="0" role="button" aria-pressed="false" aria-label="Inspect region ${esc(r.name)}"><td><span class="sw" style="background:var(--muted)"></span></td><td class="num">${esc(r.id ?? "")}</td>
      <td><div class="nm">${esc(r.name ?? "?")}<span class="kind">REGION · NO BOX</span></div><div class="attrs">${attrs || "—"}</div></td><td class="num">—</td><td class="num">—</td></tr>`;
  });
  el.innerHTML = `<table class="ds-table obj-table"><thead><tr><th></th><th class="num">ID</th><th>Entity · attributes</th><th class="num">Inst</th><th class="num">Score</th></tr></thead>
    <tbody>${rows.join("")}${regionRows.join("")}</tbody></table>`;
}

// ----------------------------------------------------------------- text ----
export function renderText(el, countEl, result, A, hl) {
  if (!result) { el.innerHTML = `<div style="padding:0 12px">${noneFound("Waiting for the first inference")}</div>`; countEl.textContent = "—"; return; }
  if (!A.has.text) { el.innerHTML = `<div style="padding:0 12px">${notRequested("Text recognition")}</div>`; countEl.textContent = "—"; return; }
  countEl.textContent = `${A.text.length} REGION${A.text.length === 1 ? "" : "S"}`;
  if (!A.text.length) { el.innerHTML = `<div style="padding:0 12px">${noneFound("No text detected in this frame")}</div>`; return; }
  el.innerHTML = A.text.map((t, i) => `<div class="ocr-row ${hl?.text === i ? "is-selected" : ""}" data-text="${i}" tabindex="0" role="button" aria-pressed="false" aria-label="Inspect text region T${i + 1}">
      <span class="ocr-row__id">T${i + 1}</span>
      <span class="ocr-row__text">${esc(t.string ?? "")}</span>
      <span class="ocr-row__meta">Score ${fmtScore(t.score)} · [${Array.isArray(t.bbox) ? t.bbox.join(",") : "—"}]</span>
    </div>`).join("");
}

// ------------------------------------------------------------ relations ----
const entLabel = (r) => r.kind === "unresolved" ? `#${esc(r.id)} ?` : `${esc(r.name ?? "?")} <small>#${esc(r.id)}</small>`;
const entSwatch = (r) => r.kind === "object" ? `<span class="ds-swatch" style="background:${colorFor(r.name)}"></span>` : `<span class="ds-swatch" style="background:var(--muted)"></span>`;

export function renderRelations(el, countEl, result, A, view, selected) {
  if (!result) { el.innerHTML = noneFound("Waiting for the first inference"); countEl.textContent = "—"; return; }
  if (!A.has.relations && !A.has.events) { el.innerHTML = notRequested("Relations and events"); countEl.textContent = "—"; return; }
  countEl.textContent = `${A.relations.length}R · ${A.events.length}E`;
  if (!A.relations.length && !A.events.length) { el.innerHTML = noneFound("No relations or events returned for this frame"); return; }
  if (view === "graph" && A.relations.length) { el.innerHTML = `<div class="rel-graph">${graphSvg(A)}</div>`; return; }
  const rels = A.relations.map((r) => {
    const unresolved = r.s.kind === "unresolved" || r.o.kind === "unresolved";
    return `<button class="rel ${unresolved ? "rel--unresolved" : ""} ${selected === r.index ? "is-selected" : ""}" data-rel="${r.index}" aria-pressed="false" title="subject ${esc(r.raw?.subject)} · predicate ${esc(r.predicate)} · object ${esc(r.raw?.object)}">
      <span class="rel__ent">${entSwatch(r.s)}<span>${entLabel(r.s)}</span></span>
      <span class="rel__arrow" aria-hidden="true">→</span><span class="rel__pred">${esc(String(r.predicate ?? "?").replace(/_/g, " "))}</span><span class="rel__arrow" aria-hidden="true">→</span>
      <span class="rel__ent"><span>${entLabel(r.o)}</span>${entSwatch(r.o)}</span>
    </button>`;
  });
  const evs = A.events.map((e) => `<div class="event-row">EVENT · ${esc(typeof e === "object" ? Object.entries(e).map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : v}`).join(" · ") : e)}</div>`);
  el.innerHTML = `<div class="rel-list">${rels.join("")}${evs.join("")}</div>`;
}

function graphSvg(A) {
  const ids = [];
  for (const r of A.relations) for (const e of [r.s, r.o]) if (!ids.find((x) => x.id === e.id)) ids.push(e);
  const W = 340, H = 170, cx = W / 2, cy = H / 2, rx = W / 2 - 60, ry = H / 2 - 24;
  const pos = new Map(ids.map((e, i) => {
    const a = (i / ids.length) * Math.PI * 2 - Math.PI / 2;
    return [e.id, [cx + rx * Math.cos(a), cy + ry * Math.sin(a)]];
  }));
  const edges = A.relations.map((r) => {
    const [x1, y1] = pos.get(r.s.id), [x2, y2] = pos.get(r.o.id);
    const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
    const pred = String(r.predicate ?? "?").replace(/_/g, " ");
    return `<g data-rel="${r.index}" tabindex="0" role="button" aria-pressed="false" aria-label="${esc(r.s.name ?? r.s.id)} ${esc(r.predicate)} ${esc(r.o.name ?? r.o.id)}" style="cursor:pointer">
      <line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#171717" stroke-width="1.5" marker-end="url(#arr)"/>
      <rect x="${mx - pred.length * 3.4 - 4}" y="${my - 7}" width="${pred.length * 6.8 + 8}" height="14" fill="#171717" stroke="#171717"/>
      <text x="${mx}" y="${my + 3.5}" font-size="10" text-anchor="middle" fill="#FFFDF7">${esc(pred)}</text></g>`;
  });
  const nodes = ids.map((e) => {
    const [x, y] = pos.get(e.id);
    const label = e.kind === "unresolved" ? `#${e.id} ?` : `${String(e.name ?? "?").toUpperCase()} #${e.id}`;
    const w = Math.min(130, label.length * 6.6 + 10);
    return `<g><rect x="${x - w / 2}" y="${y - 9}" width="${w}" height="18" fill="${e.kind === "object" ? colorFor(e.name) : "#D6D3CB"}" stroke="#171717" stroke-width="2"/>
      <text x="${x}" y="${y + 4}" font-size="10" text-anchor="middle" fill="#171717">${esc(label)}</text></g>`;
  });
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet"><defs><marker id="arr" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="#171717"/></marker></defs>${edges.join("")}${nodes.join("")}</svg>`;
}

// ------------------------------------------------------------ reasoning ----
export function splitReasoning(text) {
  return String(text).split(" | ").map((s) => s.trim()).filter(Boolean);
}

export function renderReasoning(el, result, A) {
  if (!result) return void (el.innerHTML = noneFound("Waiting for the first inference"));
  if (!A.has.reasoning) return void (el.innerHTML = notRequested("Reasoning"));
  const text = result.reasoning;
  if (typeof text !== "string" || !text.trim()) return void (el.innerHTML = noneFound("Reasoning unavailable for this frame: the model returned an empty trace"));
  const parts = splitReasoning(text);
  el.innerHTML = `<div class="reason"><ol>${parts.map((p) => `<li><span>${esc(p)}</span></li>`).join("")}</ol>
    <div class="reason__note">Generated text from Mirage's decoder · split at “ | ” for display · not a verified explanation of internal computation</div></div>`;
}

// ----------------------------------------------------------------- form ----
export function renderForm(el, result) {
  if (!result) return void (el.innerHTML = noneFound("Waiting for the first inference"));
  const form = result.form;
  if (!form || typeof form !== "object") return void (el.innerHTML = noneFound("No form returned. Check the form definition in Settings."));
  el.innerHTML = Object.entries(form).map(([name, f]) => {
    const probs = f && typeof f.probabilities === "object" ? Object.entries(f.probabilities).sort((a, b) => b[1] - a[1]) : null;
    const single = f && typeof f.probability === "number" ? f.probability : null;
    return `<div class="form-field"><div class="form-field__head"><span class="form-field__name">${esc(name)}</span>
      <span class="form-field__value">${esc(typeof f?.value === "object" ? JSON.stringify(f.value) : f?.value ?? "—")}</span></div>
      <div class="form-probs">${probs ? probs.map(([k, p], i) => `<div class="form-prob ${i === 0 ? "is-top" : ""}"><span>${esc(k)}</span>
        <span class="ds-bar ${i === 0 ? "ds-bar--accent" : ""}"><span style="width:${(p * 100).toFixed(1)}%"></span></span><span class="t-right">${p.toFixed(3)}</span></div>`).join("")
        : single != null ? `<div class="form-prob is-top"><span>probability</span><span class="ds-bar ds-bar--accent"><span style="width:${(single * 100).toFixed(1)}%"></span></span><span class="t-right">${single.toFixed(3)}</span></div>` : ""}</div></div>`;
  }).join("");
}

// ======================================================= presentation stage ==
export function renderStage(els, result, A, opts) {
  const { maxObj = 8, maxText = 4, maxRel = 4 } = opts;
  if (!result) {
    for (const k of ["scene", "objects", "text", "rel", "reason"]) els[k].innerHTML = `<div class="pr-empty">Waiting for inference…</div>`;
    return;
  }
  const scene = result.scene && typeof result.scene === "object" ? Object.entries(result.scene) : [];
  els.scene.innerHTML = !A.has.scene ? `<div class="pr-empty">Not requested</div>` : scene.length
    ? `<div class="pr-scene">${scene.slice(0, 6).map(([k, v]) => `<span class="ds-tag ds-tag--key"><span>${esc(k.replace(/_/g, " "))}</span><span>${esc(typeof v === "object" ? JSON.stringify(v) : v)}</span></span>`).join("")}</div>`
    : `<div class="pr-empty">No scene attributes</div>`;

  const ents = [...A.entities.values()].sort((a, b) => (b.best?.score ?? 0) - (a.best?.score ?? 0));
  els.objCount.textContent = A.has.objects ? `${ents.length} ENT · ${A.instances.length} INST` : "";
  els.objects.innerHTML = !A.has.objects ? `<div class="pr-empty">Not requested</div>` : ents.length ? ents.slice(0, maxObj).map((e) => {
    const attrs = attrsOf(e.best).map(([, v]) => v).join(" · ");
    return `<div class="pr-obj" data-id="${esc(e.id)}" tabindex="0" role="button" aria-pressed="false" aria-label="Inspect ${esc(e.name)} #${esc(e.id)}"><i style="background:${colorFor(e.name)}"></i><div style="min-width:0"><div class="pr-obj__name">${esc(e.name)}${e.instances.length > 1 ? ` ×${e.instances.length}` : ""}</div><div class="pr-obj__attrs">#${esc(e.id)} · ${esc(attrs)}</div></div><span class="pr-obj__score">${fmtScore(e.best?.score)}</span></div>`;
  }).join("") : `<div class="pr-empty">None above threshold</div>`;

  els.txtCount.textContent = A.has.text ? `${A.text.length}` : "";
  els.text.innerHTML = !A.has.text ? `<div class="pr-empty">Not requested</div>` : A.text.length
    ? A.text.slice(0, maxText).map((t, i) => `<div class="pr-txt" data-text="${i}" tabindex="0" role="button" aria-pressed="false" aria-label="Inspect text region T${i + 1}"><span>“${esc(t.string)}”</span><small>${fmtScore(t.score)}</small></div>`).join("")
    : `<div class="pr-empty">No text in frame</div>`;

  els.relCount.textContent = A.has.relations ? `${A.relations.length}` : "";
  els.rel.innerHTML = !A.has.relations ? `<div class="pr-empty">Not requested</div>` : A.relations.length
    ? A.relations.slice(0, maxRel).map((r) => `<div class="pr-rel" data-rel="${r.index}" tabindex="0" role="button" aria-pressed="false" aria-label="Inspect relation ${r.index + 1}"><span>${esc(r.s.name ?? `#${r.s.id}?`)}</span><em>${esc(String(r.predicate).replace(/_/g, " "))}</em><span>${esc(r.o.name ?? `#${r.o.id}?`)}</span></div>`).join("")
    : `<div class="pr-empty">None returned</div>`;

  els.reason.innerHTML = !A.has.reasoning ? `<div class="pr-empty">Not requested</div>` : typeof result.reasoning === "string" && result.reasoning.trim()
    ? `<div class="pr-reason">${splitReasoning(result.reasoning).slice(0, 6).map((p) => `<p>${esc(p)}</p>`).join("")}</div>`
    : `<div class="pr-empty">Reasoning unavailable for this frame</div>`;
}
