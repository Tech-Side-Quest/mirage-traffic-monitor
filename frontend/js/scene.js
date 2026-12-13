// Structure the raw Mirage response for display WITHOUT changing it.
//  * objects sharing an `id` are instances of one entity (per the Cactus docs)
//  * relations/events reference entity ids; they are resolved against objects,
//    then regions. Anything that does not resolve is shown as unresolved.
export function analyze(result) {
  const out = { entities: new Map(), instances: [], regions: [], relations: [], events: [], text: [], has: {} };
  if (!result || typeof result !== "object") return out;
  for (const k of ["scene", "objects", "regions", "text", "relations", "events", "reasoning", "form"]) out.has[k] = k in result;

  (Array.isArray(result.objects) ? result.objects : []).forEach((o, index) => {
    const inst = { ...o, index };
    out.instances.push(inst);
    const id = o.id ?? `idx${index}`;
    let e = out.entities.get(id);
    if (!e) {
      e = { id, name: o.name, names: new Set(), instances: [], best: null };
      out.entities.set(id, e);
    }
    if (o.name) e.names.add(o.name);
    e.instances.push(inst);
    if (!e.best || (o.score ?? 0) > (e.best.score ?? 0)) e.best = inst;
  });

  out.regions = Array.isArray(result.regions) ? result.regions : [];
  const regionById = new Map(out.regions.filter((r) => r && r.id != null).map((r) => [r.id, r]));
  const resolve = (id) => {
    const e = out.entities.get(id);
    if (e) return { kind: "object", id, name: e.name, entity: e };
    const r = regionById.get(id);
    if (r) return { kind: "region", id, name: r.name };
    return { kind: "unresolved", id, name: null };
  };
  out.relations = (Array.isArray(result.relations) ? result.relations : []).map((r, index) => ({
    raw: r, index, predicate: r?.predicate, s: resolve(r?.subject), o: resolve(r?.object),
  }));
  out.events = Array.isArray(result.events) ? result.events : [];
  out.text = Array.isArray(result.text) ? result.text : [];
  return out;
}

export function attrsOf(o) {
  const parts = [];
  if (o.position) parts.push(["pos", o.position]);
  if (o.description && typeof o.description === "object") {
    for (const [k, v] of Object.entries(o.description)) parts.push([k, typeof v === "object" ? JSON.stringify(v) : v]);
  }
  return parts;
}
