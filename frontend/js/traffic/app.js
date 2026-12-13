// MIRAGE · Traffic Monitor page controller.
// Wires the video, the Mirage frame runner, the analysis timeline and the dashboard.
// All traffic logic lives in the sibling modules; this file only connects them to the UI.
import { $, $$, esc, fmtMs, fmtNum, fmtParams, fmtBytesMB, toast, download, stamp } from "../util.js";
import { Link } from "../link.js";
import { bindSplit } from "../split.js";
import { hitAnnotation } from "../inspection.js";
import { CATEGORY_ORDER, colorOf, labelOf, LABEL_SYNONYMS, AMBIGUOUS_LABELS, MIRAGE_OPTIONS, DEFAULTS } from "./config.js";
import { parseDetections } from "./vehicles.js";
import { TrafficAnalysis } from "./analysis.js";
import { summarize, vehiclesPerMinute, flowSeries, cumulativeSeries, trackQuality, compareCounts, matchEvents } from "./analytics.js";
import { eventsToCsv, buildReport } from "./export.js";
import { loadVideo, seekTo } from "./video.js";
import { AnalysisRunner } from "./runner.js";
import { drawTraffic, drawCountingLine } from "./render.js";
import { drawDistribution, drawFlow, drawCumulative } from "./charts.js";

const video = $("#video"), canvas = $("#view"), ctx = canvas.getContext("2d");
const STAGES = ["Raw video", "Detection", "Class colours", "Tracking", "Counting", "Full analytics"];
const S = {
  model: null, source: null, stage: 5, version: 0,
  layers: { labels: true, trails: true, masks: false, raw: false }, maskOpacity: 0.18,
  runMode: "accurate", rate: 0, conf: MIRAGE_OPTIONS.conf, maxSide: 1280, masks: true, quality: 0.85,
  running: null, following: false, plan: null, run: { frames: 0, wallMs: 0, startedWall: 0, planned: 0 },
  hits: [], hoverId: null, pinId: null, hoverText: "",
  lineEdit: null, drawMode: false, present: null, manualCounts: {}, manualEvents: [], recorder: null,
};
const analysis = new TrafficAnalysis({ minScore: DEFAULTS.minScore, tracker: {}, counter: {}, line: null });
const link = new Link(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`, {
  state: () => updateStatus(), open: sendSettings, close: () => runner.failAll("backend disconnected"), message: onMessage,
});
const runner = new AnalysisRunner(link, video);

// ------------------------------------------------------------ backend ------
function mirageOptions() {
  const o = { ...MIRAGE_OPTIONS, conf: S.conf };
  if (!S.masks) { o.fields = o.fields.filter((f) => f !== "mask"); delete o.mask_format; }
  return o;
}
function sendSettings() { link.sendJSON({ type: "settings", options: mirageOptions(), language: null, max_side: S.maxSide }); }

function onMessage(msg) {
  if (runner.onMessage(msg)) return;
  if (msg.type === "hello") applyModelInfo(msg.model);
  else if (msg.type === "error" && !msg.frame) toast(`ENGINE: ${msg.message}`, 4000);
}

function applyModelInfo(model) {
  S.model = model;
  const v = model?.verified;
  const set = (id, val) => { const el = $(id); el.textContent = val; el.classList.toggle("is-unverified", !v); };
  set("#mParams", v ? `${fmtParams(model.parameters)} ✓` : "UNVERIFIED");
  set("#mSize", v ? fmtBytesMB(model.weights_bytes) : "UNVERIFIED");
  $("#mBackend").textContent = `${(model?.backend?.label || "—").replace("ARM64 ", "")} · ${model?.threads || "auto"}T`;
  $("#prSpec").textContent = v ? `${fmtParams(model.parameters)} params · ${fmtBytesMB(model.weights_bytes)} · on-device` : "MODEL NOT VERIFIED";
  updateStatus();
}

function updateStatus() {
  const el = $("#mStatus");
  const [text, cls] = !link.open ? [link.state === "connecting" ? "CONNECTING" : "OFFLINE", "ds-status--error"]
    : S.running ? ["ANALYSING", "ds-status--info ds-status--live"] : ["READY · LOCAL", "ds-status--ok"];
  el.textContent = text; el.className = `ds-status ${cls}`;
  $("#btnRun").disabled = !S.source || !link.open || !!S.running;
}

// -------------------------------------------------------------- video ------
async function openFile(file) {
  if (!file) return;
  stopRun();
  try {
    S.source = null;
    const src = await loadVideo(file, video);
    S.source = src;
    canvas.width = src.width; canvas.height = src.height;
    clearResults();
    S.rate = src.duration <= 60 ? 0 : src.duration <= 300 ? 10 : 5;   // keeps stored frames bounded on long clips
    $("#rateSelect").value = String(S.rate);
    setLine(loadLine() || defaultLine(), false);
    $("#vpState").hidden = true;
    $("#mSource").textContent = `${src.name} · ${src.width}×${src.height} · ${src.fps.toFixed(2)} FPS${src.fpsMeasured ? "" : " (ASSUMED)"} · ${src.duration.toFixed(1)} S`;
    $("#mSource").title = src.name;
    $("#scrubRange").max = String(src.duration);
    $("#scrubRange").step = String(1 / src.fps);
    $("#tDur").textContent = src.duration.toFixed(2);
    updateRunUi();
    toast(`Loaded ${src.width}×${src.height} · ${src.duration.toFixed(1)} s. Press Analyse.`, 2600);
  } catch (e) {
    toast(`Cannot open this video: ${e.message}`, 5000);
    $("#vpState").hidden = false;
  }
  updateStatus();
}

// The counting line is stored in source-video pixels, per video.
const lineKey = () => S.source && `mirage.traffic.line:${S.source.name}|${S.source.width}x${S.source.height}|${S.source.duration.toFixed(2)}`;
const defaultLine = () => ({ a: [S.source.width * 0.06, S.source.height * 0.62], b: [S.source.width * 0.94, S.source.height * 0.62] });
function loadLine() { try { const l = JSON.parse(localStorage.getItem(lineKey())); return l?.a && l?.b ? l : null; } catch { return null; } }
function setLine(line, persist = true) {
  analysis.configure({ line });
  if (persist) try { localStorage.setItem(lineKey(), JSON.stringify(line)); } catch { /* optional */ }
  S.version++;
}

// ---------------------------------------------------------------- run ------
const stepFor = () => (S.rate ? Math.max(1, Math.round(S.source.fps / S.rate)) : 1);
const planOf = () => `${S.runMode}|${S.runMode === "accurate" ? stepFor() : "rt"}|${S.conf}|${S.maxSide}|${S.masks}`;

async function startRun() {
  if (!S.source || S.running || !link.open) return;
  if (analysis.samples.length && S.plan !== planOf()) { clearResults(); toast("Analysis settings changed: starting from the beginning", 2400); }
  S.plan = planOf();
  sendSettings();
  const fps = S.source.fps, totalFrames = Math.round(S.source.duration * fps), last = analysis.samples.at(-1);
  const opts = { fps, maxSide: S.maxSide, quality: S.quality };
  S.running = S.runMode; S.following = S.runMode === "accurate";
  S.run.startedWall = performance.now();
  video.pause();
  updateRunUi(); updateStatus();
  try {
    if (S.runMode === "accurate") {
      const step = stepFor(), startFrame = last ? last.frame + step : 0;
      S.run.planned = Math.ceil(totalFrames / step);
      if (startFrame >= totalFrames) toast("Every planned frame is analysed. Clear to run again.", 2400);
      await runner.runAccurate({ ...opts, totalFrames, startFrame, step }, onSample);
    } else {
      S.run.planned = null;
      await seekTo(video, last ? last.t : 0);
      await runner.runPreview({ ...opts, rate: Number($("#speedSelect").value), lastT: last ? last.t : -1 }, onSample);
    }
  } catch (e) {
    toast(`Analysis stopped: ${e.message}`, 4000);
  } finally {
    S.run.wallMs += performance.now() - S.run.startedWall;
    S.running = null; S.following = false;
    updateRunUi(); updateStatus(); S.version++;
  }
}

function onSample(s) {
  s.detections = parseDetections(s.result, S.source.width, S.source.height);
  s.result = null;               // detections keep everything the dashboard needs
  try { analysis.append(s); } catch { return; }
  s.e2eMs = s.wall.totalMs + s.trackMs;
  S.run.frames++;
  S.version++;
}

function stopRun() { runner.stop(); }

function clearResults() {
  stopRun();
  analysis.clear();
  closeBitmaps();
  S.plan = null; S.run = { frames: 0, wallMs: 0, startedWall: 0, planned: 0 };
  S.pinId = S.hoverId = null;
  S.version++;
}

function updateRunUi() {
  const running = !!S.running;
  $("#progress").hidden = !running;
  $("#btnRun").textContent = analysis.samples.length && !running ? "Resume" : "Analyse";
  for (const id of ["#btnPlay", "#btnPrev", "#btnNext", "#btnRestart", "#scrubRange", "#btnClearRun", "#rateSelect"]) $(id).disabled = running || !S.source;
  $("#rateSelect").disabled ||= S.runMode === "preview";
  $$("#runModeSeg button").forEach((b) => (b.disabled = running));
  $("#btnCsv").disabled = $("#btnJson").disabled = !analysis.samples.length;
}

function progressText() {
  const n = analysis.samples.length, wall = S.run.wallMs + (S.running ? performance.now() - S.run.startedWall : 0);
  const fps = wall > 0 ? (S.run.frames / wall) * 1000 : null;
  if (S.running === "accurate") {
    const pct = S.run.planned ? (n / S.run.planned) * 100 : 0, eta = fps ? (S.run.planned - n) / fps : null;
    $("#progressFill").style.width = `${Math.min(100, pct)}%`;
    return `${n}/${S.run.planned} FRAMES · ${pct.toFixed(0)}% · ${fmtNum(fps)} FPS · ETA ${eta == null ? "—" : `${Math.ceil(eta)} S`}`;
  }
  const t = video.currentTime;
  $("#progressFill").style.width = `${(t / S.source.duration) * 100}%`;
  return `LIVE PREVIEW · ${n} ANALYSED · ${skippedTotal()} SKIPPED · ${fmtNum(fps)} FPS`;
}
const skippedTotal = () => analysis.samples.reduce((k, s) => k + (s.wall.skippedBefore || 0), 0);

// ------------------------------------------------------------ display ------
// Display time: while an accurate run is in progress the view follows the newest
// analysed frame; otherwise it follows the video playhead.
const viewT = () => (S.following && analysis.samples.length ? analysis.samples.at(-1).t : video.currentTime);
function holdS() {
  const n = analysis.samples.length, fps = S.source.fps;
  if (n < 2) return 1.5 / fps;
  return Math.max(1.5 / fps, 1.5 * ((analysis.samples[n - 1].t - analysis.samples[0].t) / (n - 1)));
}

// Decoded sample frames (LRU). A result is only ever drawn on the JPEG it was computed from.
const bitmaps = new Map();
function bitmapFor(i) {
  const hit = bitmaps.get(i);
  if (hit instanceof ImageBitmap) { bitmaps.delete(i); bitmaps.set(i, hit); return hit; }
  if (!hit) {
    const p = createImageBitmap(analysis.samples[i].blob).then((b) => { if (bitmaps.get(i) === p) bitmaps.set(i, b); else b.close(); }, () => bitmaps.delete(i));
    bitmaps.set(i, p);
    while (bitmaps.size > 90) {
      const [k, v] = bitmaps.entries().next().value;
      bitmaps.delete(k);
      if (v instanceof ImageBitmap && v !== S.drawn?.bmp) v.close();   // never close the frame on screen
    }
  }
  return null;
}
function closeBitmaps() { for (const v of bitmaps.values()) if (v instanceof ImageBitmap) v.close(); bitmaps.clear(); S.drawn = null; }

function eventsUpTo(t) { return analysis.events.filter((e) => e.t <= t + 1e-6); }

function render() {
  requestAnimationFrame(render);
  if (!S.source) return;
  const t = viewT(), W = canvas.width, H = canvas.height;
  const i = analysis.indexAt(t), sample = i >= 0 ? analysis.samples[i] : null;
  const fresh = !!sample && t - sample.t <= holdS();
  let shown = null;
  if (S.stage > 0 && fresh) {
    const bmp = bitmapFor(i);
    for (let k = 1; k <= 6 && i + k < analysis.samples.length; k++) bitmapFor(i + k);   // decode ahead for playback
    if (bmp) S.drawn = { i, bmp, sample };
    else {
      // Not decoded yet: show the newest decoded analysed frame before it (with its own results).
      for (let j = i - 1; j >= Math.max(0, i - 8) && j > (S.drawn?.i ?? -1); j--) {
        const b = bitmaps.get(j);
        if (b instanceof ImageBitmap) { S.drawn = { i: j, bmp: b, sample: analysis.samples[j] }; break; }
      }
    }
    shown = S.drawn;
  }
  const focusId = S.pinId ?? S.hoverId;
  if (shown) {
    ctx.drawImage(shown.bmp, 0, 0, W, H);
    const recent = analysis.events.filter((e) => e.t <= shown.sample.t + 1e-6 && e.t > shown.sample.t - 0.8);
    S.hits = drawTraffic(ctx, W, H, {
      stage: S.stage, sample: shown.sample, layers: S.layers, maskOpacity: S.maskOpacity, focusId,
      line: analysis.settings.line, recentEvents: recent, flash: recent.some((e) => e.t > shown.sample.t - 0.3),
    });
  } else {
    if (video.readyState >= 2) ctx.drawImage(video, 0, 0, W, H);
    S.hits = [];
  }
  const s = Math.max(W, H) / 1280;
  if (S.lineEdit?.draft) drawCountingLine(ctx, S.lineEdit.draft, s, { draft: true });
  else if (analysis.settings.line && (S.drawMode || (S.stage >= 4 && !shown))) drawCountingLine(ctx, analysis.settings.line, s);
  updateOverlayUi(t, shown, fresh);
  maybeUpdatePanels(t, shown?.sample ?? null);
}

function updateOverlayUi(t, shown, fresh) {
  const badges = [`<span class="vp-badge vp-badge--accent">${String(S.stage).padStart(2, "0")} · ${STAGES[S.stage]}</span>`];
  if (S.running) badges.push(`<span class="vp-badge vp-badge--rec">${S.running === "accurate" ? "ANALYSING" : "LIVE PREVIEW"}</span>`);
  if (S.stage > 0 && !fresh) badges.push(`<span class="vp-badge vp-badge--warn">${analysis.samples.length ? "NOT ANALYSED · RAW FRAME" : "NOT ANALYSED YET"}</span>`);
  if (S.drawMode) badges.push(`<span class="vp-badge vp-badge--warn">DRAG TO DRAW THE LINE · ESC CANCELS</span>`);
  if (S.recorder) badges.push(`<span class="vp-badge vp-badge--rec">REC</span>`);
  const html = badges.join("");
  if (html !== S.badgeHtml) { $("#vpBadges").innerHTML = html; S.badgeHtml = html; }
  const sm = shown?.sample;
  $("#vpMeta").innerHTML = sm
    ? `F <b>${sm.frame}</b> · <b>${sm.t.toFixed(2)}</b> S · MIRAGE <b>${fmtMs(sm.timings?.model_ms)}</b> MS · <b>${sm.vehicles.length}</b> VEHICLES`
    : `F <b>${Math.round(t * S.source.fps)}</b> · <b>${t.toFixed(2)}</b> S · VIDEO`;
  if (!$("#scrubRange").matches(":active")) $("#scrubRange").value = String(t);
  $("#tCur").textContent = t.toFixed(2);
  $("#tFrame").textContent = sm ? sm.frame : Math.round(t * S.source.fps);
  $("#btnPlay").textContent = $("#btnPrPlay").textContent = video.paused ? "Play" : "Pause";
  if (S.running) $("#progressText").textContent = progressText();
}

// ------------------------------------------------------------- panels ------
let lastPanelKey = "", lastPanelAt = 0;
function maybeUpdatePanels(t, sample) {
  const key = `${S.version}|${sample?.frame}|${S.stage}|${S.pinId}|${S.hoverId}|${t.toFixed(2)}|${S.present}`;
  const now = performance.now();
  if (key === lastPanelKey || now - lastPanelAt < 90) return;
  lastPanelKey = key; lastPanelAt = now;
  updatePanels(t, sample);
}

const uniqueCache = { version: -1, series: [] };
function uniqueTracksAt(i) {
  if (uniqueCache.version !== S.version) {
    const seen = new Set();
    uniqueCache.series = analysis.samples.map((s) => { for (const tr of s.tracks) if (tr.confirmed && tr.matched) seen.add(tr.id); return seen.size; });
    uniqueCache.version = S.version;
  }
  return i >= 0 ? uniqueCache.series[i] : 0;
}

const arrowOf = (dx, dy) => ["→", "↘", "↓", "↙", "←", "↖", "↑", "↗"][((Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) % 8) + 8) % 8];
function directionArrows() {
  const { a, b } = analysis.settings.line || { a: [0, 0], b: [1, 0] };
  const nx = -(b[1] - a[1]), ny = b[0] - a[0];       // normal towards the positive ("forward") side
  return { fwd: arrowOf(nx, ny), rev: arrowOf(-nx, -ny) };
}

function updatePanels(t, sample) {
  if (!S.source) return;
  const events = eventsUpTo(t), sum = summarize(events), arrows = directionArrows();
  const i = analysis.indexAt(t);
  const active = sample ? sample.tracks.filter((tr) => tr.confirmed && tr.matched).length : 0;
  $$("[data-stage-min]").forEach((el) => el.classList.toggle("is-stage-hidden", S.stage < Number(el.dataset.stageMin)));

  // 01 counts
  $("#cTotal").textContent = analysis.samples.length ? sum.total : "—";
  $("#cAsOf").textContent = `AS OF ${t.toFixed(2)} S`;
  $("#cFwdLabel").textContent = `Forward ${arrows.fwd}`;
  $("#cFwd").textContent = sum.byDirection.forward;
  $("#cRev").parentElement.querySelector("dt").textContent = `Reverse ${arrows.rev}`;
  $("#cRev").textContent = sum.byDirection.reverse;
  $("#catGrid").innerHTML = CATEGORY_ORDER.map((c) => `<div class="cat${sum.byCategory[c] ? "" : " is-zero"}"><i style="background:${colorOf(c)}"></i>
    <span class="cat__name">${esc(labelOf(c))}</span><b class="cat__n">${sum.byCategory[c]}</b>
    <span class="cat__dir">${arrows.fwd}${sum.byCategoryDirection.forward[c]} ${arrows.rev}${sum.byCategoryDirection.reverse[c]}</span></div>`).join("");
  if (S.stage >= 5) drawDistribution($("#distChart"), sum.byCategory);
  $("#countNote").textContent = countNote(t);

  // 02 this frame
  $("#fVisible").textContent = sample ? sample.vehicles.length : "—";
  $("#fActive").textContent = sample ? active : "—";
  $("#fUnique").textContent = sample ? uniqueTracksAt(i) : "—";
  $("#fCross").textContent = analysis.samples.length ? sum.total : "—";
  $("#fMeta").textContent = sample ? `F ${sample.frame} · ${sample.detections.length} MIRAGE OBJECTS` : "NO ANALYSED FRAME";
  $("#detTable").innerHTML = sample ? (S.stage >= 3 ? trackTable(sample) : detectionTable(sample)) : `<div class="empty-note t-mono">Analyse the video to see Mirage's detections for this frame.</div>`;

  // 03 legend
  $("#legend").innerHTML = CATEGORY_ORDER.map((c) => {
    const n = sample ? sample.vehicles.filter((d) => d.category === c).length : 0;
    return `<div class="legend__row"><i style="background:${colorOf(c)}"></i><span>${esc(labelOf(c))}</span><code>${colorOf(c)}</code><b>${n}<small> IN FRAME</small></b></div>`;
  }).join("");

  // 04 analytics
  if (S.stage >= 5) {
    const start = analysis.coverage?.[0] ?? 0, vpm = vehiclesPerMinute(events, t, Math.min(start, t));
    $("#aVpm").textContent = fmtNum(vpm.average);
    $("#aVpmRoll").textContent = fmtNum(vpm.rolling);
    $("#aMeta").textContent = vpm.average == null ? "NEEDS ≥ 1 S OF VIDEO" : `OVER ${vpm.elapsedS.toFixed(1)} S · ROLLING ${vpm.windowS.toFixed(0)} S`;
    const q = trackQuality(analysis.tracks);
    $("#aTrackS").innerHTML = q.medianTrackS == null ? "—" : `${q.medianTrackS.toFixed(1)}<small>S</small>`;
    drawFlow($("#flowChart"), flowSeries(analysis.events, S.source.duration, t), t);
    drawCumulative($("#cumChart"), cumulativeSeries(analysis.events, t), S.source.duration, t);
  }

  // 05 events
  if (S.stage >= 4) renderEvents(t, arrows);

  // 06 tracking quality
  if (S.stage >= 3) {
    const q = trackQuality(analysis.tracks), st = analysis.tracker.stats;
    $("#trackStats").innerHTML = [
      ["Tracks created", st.created], ["Confirmed", q.confirmed], ["Short-lived", q.unconfirmed, "Never reached the confirmation threshold: flicker or false detections"],
      ["Possible ID switches", q.possibleIdSwitches, "A track ended and a new one started at the same place within 0.5 s"],
      ["Duplicate boxes merged", st.duplicatesSuppressed, "Second boxes on an already-tracked vehicle, not given a new id"],
      ["Duplicate crossings", analysis.suppressed.length, "Crossings rejected as the same vehicle counted twice"],
    ].map(([k, v, tip]) => `<div${tip ? ` data-tip="${esc(tip)}"` : ""}><dt>${k}</dt><dd>${v}</dd></div>`).join("");
  }

  updatePerf();
  updateValidation();
  updateInspection();
  updateScrubMarks();
  if (S.present) updatePresentation(t, sample, sum, events);
}

function countNote(t) {
  if (!analysis.samples.length) return "No analysed frames yet: counts appear after analysis. Nothing here is estimated.";
  const [a, b] = analysis.coverage, notes = [];
  if (b < S.source.duration - 2 / S.source.fps) notes.push(`ANALYSED ${a.toFixed(1)}–${b.toFixed(1)} S OF ${S.source.duration.toFixed(1)} S.`);
  const skipped = skippedTotal();
  if (skipped) notes.push(`LIVE PREVIEW SKIPPED ${skipped} FRAMES (${((skipped / (skipped + analysis.samples.length)) * 100).toFixed(0)}%): COUNTS MAY MISS VEHICLES. USE ACCURATE MODE FOR COUNTING.`);
  notes.push("Categories are Mirage's own labels, normalised (Settings → mapping). Not validated against a manual count unless section 08 says so.");
  return notes.join(" ");
}

function detectionTable(sample) {
  const rows = sample.detections.filter((d) => d.category || S.layers.raw).sort((x, y) => (y.category ? 1 : 0) - (x.category ? 1 : 0) || y.score - x.score);
  if (!rows.length) return `<div class="empty-note t-mono">No objects in this frame.</div>`;
  const kept = new Set(sample.vehicles.map((d) => d.index));
  return `<table class="ds-table det-table"><thead><tr><th></th><th>Mirage label</th><th>Category</th><th class="num">Score</th></tr></thead><tbody>${rows.map((d) =>
    `<tr class="${kept.has(d.index) ? "" : "is-dropped"}"><td><i class="sw" style="background:${d.category ? colorOf(d.category) : "transparent"}"></i></td><td>${esc(d.label)}</td>
     <td>${d.category ? esc(labelOf(d.category)) : "not a vehicle"}${d.category && !kept.has(d.index) ? " · below threshold" : ""}</td><td class="num">${d.score.toFixed(2)}</td></tr>`).join("")}</tbody></table>`;
}

function trackTable(sample) {
  const rows = sample.tracks.filter((tr) => tr.matched).sort((x, y) => Number(y.confirmed) - Number(x.confirmed) || x.id - y.id);
  if (!rows.length) return `<div class="empty-note t-mono">No tracked vehicles in this frame.</div>`;
  const focus = S.pinId ?? S.hoverId;
  return `<table class="ds-table det-table"><thead><tr><th></th><th>Track</th><th>Category</th><th class="num">Score</th><th class="num">Age</th></tr></thead><tbody>${rows.map((tr) =>
    `<tr data-track="${tr.id}" class="${tr.confirmed ? "" : "is-dropped"}${tr.id === focus ? " is-selected" : ""}"><td><i class="sw" style="background:${colorOf(tr.category)}"></i></td>
     <td>#${tr.id}${tr.confirmed ? "" : " · tentative"}</td><td>${esc(labelOf(tr.category))}</td><td class="num">${tr.score.toFixed(2)}</td><td class="num">${(sample.t - tr.firstT).toFixed(1)}s</td></tr>`).join("")}</tbody></table>`;
}

function renderEvents(t, arrows) {
  const list = [...eventsUpTo(t).map((e) => ({ ...e, dup: false })), ...analysis.suppressed.filter((e) => e.t <= t + 1e-6).map((e) => ({ ...e, dup: true }))]
    .sort((x, y) => y.t - x.t).slice(0, 60);
  $("#eMeta").textContent = `${eventsUpTo(t).length} COUNTED · ${analysis.suppressed.filter((e) => e.t <= t + 1e-6).length} REJECTED`;
  const html = list.length ? list.map((e) => `<button class="ev${e.dup ? " is-dup" : ""}${e.trackId === S.pinId ? " is-pinned" : ""}" data-t="${e.t}" data-track="${e.trackId}">
      <span class="ev__t">${e.t.toFixed(2)}s</span><i style="background:${colorOf(e.category)}"></i>
      <span class="ev__cat">${esc(labelOf(e.category))}</span><span class="ev__id">#${e.trackId}</span>
      <span class="ev__dir">${e.direction === "forward" ? arrows.fwd : arrows.rev}</span><span class="ev__conf">${e.dup ? "DUP? NOT COUNTED" : e.confidence.toFixed(2)}</span></button>`).join("")
    : `<div class="empty-note t-mono">No crossings yet at ${t.toFixed(2)} s.</div>`;
  if (html !== S.eventsHtml) { $("#events").innerHTML = html; S.eventsHtml = html; }
}

// ------------------------------------------------------------ perf ---------
const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : null);
const pctl = (a, p) => { if (!a.length) return null; const b = [...a].sort((x, y) => x - y); return b[Math.min(b.length - 1, Math.floor(p * b.length))]; };
const perfCache = { version: -1, v: null };
function perfStats() {
  if (perfCache.version === S.version) return perfCache.v;
  const sm = analysis.samples, pick = (f) => sm.map(f).filter((v) => typeof v === "number" && isFinite(v));
  const model = pick((s) => s.timings?.model_ms), wall = S.run.wallMs + (S.running ? performance.now() - S.run.startedWall : 0);
  const v = {
    frames: sm.length, modelAvg: mean(model), modelP95: pctl(model, 0.95), e2eAvg: mean(pick((s) => s.e2eMs)), trackAvg: mean(pick((s) => s.trackMs)),
    processedFps: wall > 0 && S.run.frames ? (S.run.frames / wall) * 1000 : null, skipped: skippedTotal(),
    storedBytes: sm.reduce((k, s) => k + (s.blob?.size || 0), 0), system: sm.at(-1)?.system ?? null,
    parts: {
      seek: mean(pick((s) => s.wall.seekMs)), encode: mean(pick((s) => s.wall.encodeMs)),
      transport: mean(pick((s) => s.wall.rttMs - (s.timings?.server_total_ms ?? 0))), queue: mean(pick((s) => s.timings?.queue_ms)),
      decode: mean(pick((s) => s.timings?.decode_ms)), model: mean(model), serialize: mean(pick((s) => s.timings?.serialize_ms)), track: mean(pick((s) => s.trackMs)),
    },
  };
  perfCache.version = S.version; perfCache.v = v;
  return v;
}

const PARTS = [["seek", "Seek", "#D6D3CB"], ["encode", "JPEG", "#FFFDF7"], ["transport", "WS", "#A8D8FF"], ["queue", "Queue", "#F5F3EB"],
  ["decode", "Decode", "#B8B5F5"], ["model", "Mirage", "#E5FA42"], ["serialize", "JSON", "#FFD166"], ["track", "Track", "#B9EDC0"]];
function updatePerf() {
  const p = perfStats();
  $("#pModel").textContent = fmtMs(p.modelAvg);
  $("#pFrames").textContent = `${p.frames} FRAMES`;
  $("#pP95").textContent = fmtMs(p.modelP95);
  $("#pE2e").textContent = fmtMs(p.e2eAvg);
  $("#pTrack").textContent = p.trackAvg == null ? "—" : p.trackAvg.toFixed(2);
  $("#pSrcFps").textContent = S.source ? `${S.source.fps.toFixed(2)}${S.source.fpsMeasured ? "" : "?"}` : "—";
  $("#pProcFps").textContent = fmtNum(p.processedFps);
  $("#pSkipped").textContent = analysis.samples.length ? String(p.skipped) : "—";
  $("#pRss").textContent = p.system ? `${p.system.rss_mb} MB` : "—";
  $("#pCpu").textContent = p.system ? `${Math.round(p.system.cpu_percent)}%` : "—";
  $("#pStored").textContent = `${(p.storedBytes / 1e6).toFixed(1)} MB`;
  const parts = PARTS.filter(([k]) => p.parts[k] > 0), total = parts.reduce((s, [k]) => s + p.parts[k], 0);
  $("#pipeline").innerHTML = total ? `<div class="pipeline__bar">${parts.map(([k, , c]) => `<span style="width:${(p.parts[k] / total) * 100}%;background:${c}" title="${k}"></span>`).join("")}</div>
    <div class="pipeline__legend">${parts.map(([k, name, c]) => `<span><i style="background:${c}"></i>${name} <b>${fmtMs(p.parts[k])}</b></span>`).join("")}</div>
    <div class="note t-mono">Mirage = model only · other parts are app overhead · avg ms per analysed frame</div>` : "";
}

// --------------------------------------------------------- validation ------
function buildValidationInputs() {
  $("#valInputs").innerHTML = CATEGORY_ORDER.map((c) => `<label class="ds-field"><span class="ds-field__label"><i class="sw" style="background:${colorOf(c)}"></i>${esc(labelOf(c))}</span>
    <input class="ds-input ds-input--sm" type="number" min="0" step="1" data-manual="${c}" placeholder="—"></label>`).join("");
  $("#markCat").innerHTML = CATEGORY_ORDER.map((c) => `<option value="${c}">${esc(labelOf(c))}</option>`).join("");
}

function validationResult() {
  const manual = Object.fromEntries(Object.entries(S.manualCounts).filter(([, v]) => v != null));
  const auto = summarize(analysis.events).byCategory;
  const counts = Object.keys(manual).length ? compareCounts(auto, manual) : null;
  const match = S.manualEvents.length ? matchEvents(analysis.events, S.manualEvents, 1.0) : null;
  return { counts, match };
}

function updateValidation() {
  if (S.stage < 5) return;
  const { counts, match } = validationResult();
  $("#markCount").textContent = `${S.manualEvents.length} MARKED`;
  $("#vStatus").textContent = counts || match ? "MANUAL REFERENCE" : "NOT VALIDATED";
  let html = "";
  const full = analysis.coverage && analysis.coverage[1] >= S.source.duration - 2 / S.source.fps;
  if ((counts || match) && !full) html += `<div class="note t-mono warn">Analysis does not cover the whole clip yet: comparisons use the analysed part only.</div>`;
  if (counts) {
    html += `<table class="ds-table val-table"><thead><tr><th>Category</th><th class="num">Manual</th><th class="num">Auto</th><th class="num">Missed</th><th class="num">Extra</th><th class="num">Error</th></tr></thead><tbody>${counts.rows.map((r) =>
      `<tr><td>${esc(labelOf(r.category))}</td><td class="num">${r.manual ?? "—"}</td><td class="num">${r.auto}</td><td class="num">${r.missed ?? "—"}</td><td class="num">${r.extra ?? "—"}</td><td class="num">${r.errorPct == null ? "—" : `${r.errorPct.toFixed(0)}%`}</td></tr>`).join("")}
      <tr class="is-total"><td>Total (with reference)</td><td class="num">${counts.manualTotal}</td><td class="num">${counts.autoTotal}</td><td></td><td></td><td class="num">${counts.errorPct == null ? "—" : `${counts.errorPct.toFixed(1)}%`}</td></tr></tbody></table>
      <div class="note t-mono">Per-category missed/extra are net differences: they cannot tell a miss from a mislabel. Mark events below for precision and recall.</div>`;
  }
  if (match) {
    html += `<dl class="ds-readout" style="--cols:3"><div><dt>Matched</dt><dd>${match.tp}</dd></div><div><dt>False / duplicate</dt><dd>${match.fp}</dd></div><div><dt>Missed</dt><dd>${match.fn}</dd></div>
      <div><dt>Precision</dt><dd>${match.precision == null ? "—" : `${(match.precision * 100).toFixed(0)}%`}</dd></div><div><dt>Recall</dt><dd>${match.recall == null ? "—" : `${(match.recall * 100).toFixed(0)}%`}</dd></div>
      <div><dt>Wrong category</dt><dd>${match.categoryMismatches}</dd></div></dl><div class="note t-mono">Events match when in the same direction within ±1.0 s.</div>`;
  }
  if (html !== S.valHtml) { $("#valResult").innerHTML = html; S.valHtml = html; }
}

function markManual(direction) {
  if (!S.source) return;
  S.manualEvents.push({ t: viewT(), direction, category: $("#markCat").value });
  S.manualEvents.sort((a, b) => a.t - b.t);
  S.version++;
  toast(`Manual ${direction} ${labelOf($("#markCat").value)} at ${viewT().toFixed(2)} s`);
}

// --------------------------------------------------------- inspection ------
function updateInspection() {
  const id = S.pinId ?? S.hoverId;
  $("#btnUnpin").hidden = S.pinId == null;
  $(".inspection-bar").classList.toggle("is-pinned", S.pinId != null);
  if (id == null) { $("#inspectionStatus").textContent = S.hoverText || "Hover a vehicle to inspect · Click to pin"; return; }
  const tr = analysis.trackSummary.get(id);
  if (!tr) { $("#inspectionStatus").textContent = `Track #${id}`; return; }
  const ev = analysis.events.find((e) => e.trackId === id), dup = analysis.suppressed.find((e) => e.trackId === id);
  $("#inspectionStatus").textContent = `#${id} ${labelOf(tr.category).toUpperCase()} · SEEN ${tr.firstT.toFixed(2)}–${tr.lastT.toFixed(2)} S · MAX ${tr.maxScore.toFixed(2)}`
    + (ev ? ` · COUNTED ${ev.direction.toUpperCase()} AT ${ev.t.toFixed(2)} S` : dup ? ` · CROSSING REJECTED AS DUPLICATE OF #${dup.duplicateOf}` : tr.confirmed ? " · NOT COUNTED" : " · TENTATIVE (NEVER CONFIRMED)");
}

// ----------------------------------------------------- scrubber marks ------
let marksVersion = -1;
function updateScrubMarks() {
  if (marksVersion === S.version || !S.source) return;
  marksVersion = S.version;
  const d = S.source.duration, cov = analysis.coverage;
  $("#scrubCover").style.left = cov ? `${(cov[0] / d) * 100}%` : "0";
  $("#scrubCover").style.width = cov ? `${((cov[1] - cov[0]) / d) * 100}%` : "0";
  $("#scrubTicks").innerHTML = analysis.events.map((e) => `<i style="left:${(e.t / d) * 100}%;background:${colorOf(e.category)}"></i>`).join("");
}

// ------------------------------------------------------------ canvas UI ----
function toCanvas(e) {
  const rect = canvas.getBoundingClientRect();
  const scale = Math.min(rect.width / canvas.width, rect.height / canvas.height);
  return { p: [(e.clientX - rect.left - (rect.width - canvas.width * scale) / 2) / scale, (e.clientY - rect.top - (rect.height - canvas.height * scale) / 2) / scale], scale };
}
function nearHandle(p, scale) {
  const line = analysis.settings.line;
  if (!line || S.stage < 4) return null;
  for (const k of ["a", "b"]) if (Math.hypot(line[k][0] - p[0], line[k][1] - p[1]) <= 16 / scale) return k;
  return null;
}
const clampPt = ([x, y]) => [Math.max(0, Math.min(canvas.width, x)), Math.max(0, Math.min(canvas.height, y))];

function bindCanvas() {
  canvas.addEventListener("pointerdown", (e) => {
    if (!S.source || e.button !== 0) return;
    const { p, scale } = toCanvas(e), handle = nearHandle(p, scale);
    if (S.drawMode) S.lineEdit = { kind: "new", draft: { a: clampPt(p), b: clampPt(p) } };
    else if (handle) S.lineEdit = { kind: handle, draft: { ...analysis.settings.line, [handle]: clampPt(p) } };
    else {
      const hit = hitAnnotation(canvas, S.hits, e.clientX, e.clientY);
      S.pinId = hit?.kind === "track" ? (S.pinId === hit.key ? null : hit.key) : null;
      S.version++;
      return;
    }
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!S.source) return;
    const { p, scale } = toCanvas(e);
    if (S.lineEdit && canvas.hasPointerCapture(e.pointerId)) {
      if (S.lineEdit.kind === "new") S.lineEdit.draft.b = clampPt(p);
      else S.lineEdit.draft[S.lineEdit.kind] = clampPt(p);
      return;
    }
    canvas.style.cursor = S.drawMode ? "crosshair" : nearHandle(p, scale) ? "grab" : "";
    const hit = hitAnnotation(canvas, S.hits, e.clientX, e.clientY);
    const id = hit?.kind === "track" ? hit.key : null;
    const det = hit?.kind === "det" ? S.drawn?.sample.detections[hit.key] : null;
    S.hoverText = det ? `${det.label.toUpperCase()} → ${labelOf(det.category).toUpperCase()} · SCORE ${det.score.toFixed(2)} · MIRAGE OBJECT ${det.index}` : "";
    if (id !== S.hoverId || det) { S.hoverId = id; updateInspection(); }
  });
  const finish = (e) => {
    if (!S.lineEdit) return;
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    const { a, b } = S.lineEdit.draft;
    S.lineEdit = null;
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 20) { toast("Line too short: drag further"); return; }
    setDrawMode(false);
    setLine({ a: a.map(Math.round), b: b.map(Math.round) });
    if (S.stage < 4) setStage(4);
    toast(`Line set · ${analysis.events.length} crossings re-counted from stored detections`, 2200);
  };
  canvas.addEventListener("pointerup", finish);
  canvas.addEventListener("pointercancel", finish);
  canvas.addEventListener("pointerleave", () => { if (!S.lineEdit && S.hoverId != null) { S.hoverId = null; S.version++; } });
}

function setDrawMode(on) {
  S.drawMode = on;
  $("#btnDraw").classList.toggle("ds-btn--primary", on);
  canvas.style.cursor = on ? "crosshair" : "";
}

// ------------------------------------------------------------ transport ----
function setStage(n) {
  S.stage = n;
  $$("#stageSeg button").forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.stage) === n)));
  S.version++;
}
async function seekView(t) {
  if (!S.source || S.running) return;
  video.pause();
  await seekTo(video, Math.max(0, Math.min(S.source.duration, t)));
}
function step(dir) {
  if (!S.source || S.running) return;
  const i = analysis.indexAt(video.currentTime);
  // Step between analysed frames when there are any; otherwise between source frames.
  if (analysis.samples.length && i >= 0) {
    const j = Math.max(0, Math.min(analysis.samples.length - 1, i + dir));
    seekView(analysis.samples[j].t + 1e-4);
  } else seekView(video.currentTime + dir / S.source.fps);
}
function togglePlay() {
  if (!S.source || S.running) return;
  if (video.paused) {
    if (video.ended || video.currentTime >= S.source.duration - 1e-3) video.currentTime = 0;
    video.playbackRate = Number($("#speedSelect").value);
    video.play().catch(() => {});
  } else video.pause();
}
function restart() { if (!S.source || S.running) return; video.currentTime = 0; video.playbackRate = Number($("#speedSelect").value); video.play().catch(() => {}); }

// --------------------------------------------------------------- export ----
function exportJson() {
  const { counts, match } = validationResult();
  const p = perfStats();
  const validation = counts || match ? {
    status: "manual reference provided", manual_counts: S.manualCounts, count_comparison: counts,
    manual_events: S.manualEvents, event_matching: match && { ...match, matched: match.matched.map((m) => ({ manual_t: m.m.t, auto_t: m.a.t, track_id: m.a.trackId, dt: +m.dt.toFixed(3) })) },
  } : null;
  const report = buildReport({
    analysis, source: S.source, model: S.model, validation,
    run: { mode: S.plan?.split("|")[0] ?? S.runMode, frame_step: S.plan?.split("|")[1], mirage_options: mirageOptions(), max_side: S.maxSide, jpeg_quality: S.quality,
           wall_s: +(S.run.wallMs / 1000).toFixed(2), processed_fps: p.processedFps, skipped_frames: p.skipped },
    perf: { model_ms_avg: p.modelAvg, model_ms_p95: p.modelP95, e2e_ms_avg: p.e2eAvg, track_ms_avg: p.trackAvg, breakdown_ms_avg: p.parts,
            source_fps: S.source.fps, source_fps_measured: S.source.fpsMeasured, backend_rss_mb: p.system?.rss_mb ?? null, backend_cpu_percent: p.system?.cpu_percent ?? null,
            hardware_note: S.model?.backend?.label ?? null },
  });
  download(new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }), `mirage-traffic-${stamp()}.json`);
}

function toggleRecord() {
  if (S.recorder) { S.recorder.stop(); return; }
  const chunks = [], rec = new MediaRecorder(canvas.captureStream(30), { mimeType: MediaRecorder.isTypeSupported("video/webm;codecs=vp9") ? "video/webm;codecs=vp9" : "video/webm" });
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  rec.onstop = () => { S.recorder = null; $("#btnRec").classList.remove("is-recording"); download(new Blob(chunks, { type: "video/webm" }), `mirage-traffic-${stamp()}.webm`); };
  rec.start(500); S.recorder = rec; $("#btnRec").classList.add("is-recording");
}

// --------------------------------------------------------- presentation ----
function enterPresent(layout) {
  S.present = layout;
  $("#presentHost").hidden = false;
  $("#stage").className = `ds-stage tpr is-${layout}`;
  $$("#prLayout button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.layout === layout)));
  $("#prVideo").appendChild(canvas);
  fitStage(); S.version++;
}
function exitPresent() {
  S.present = null;
  $("#presentHost").hidden = true;
  $("#viewport").insertBefore(canvas, $("#vpState"));
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
}
function fitStage() {
  if (!S.present) return;
  const stage = $("#stage"), W = S.present === "portrait" ? 1080 : 1920, H = S.present === "portrait" ? 1920 : 1080;
  const sc = Math.min(innerWidth / W, innerHeight / H);
  Object.assign(stage.style, { position: "absolute", left: "0", top: "0", transformOrigin: "0 0",
    transform: `translate(${(innerWidth - W * sc) / 2}px, ${(innerHeight - H * sc) / 2}px) scale(${sc})` });
}
function updatePresentation(t, sample, sum, events) {
  const p = perfStats(), arrows = directionArrows();
  const start = analysis.coverage?.[0] ?? 0, vpm = vehiclesPerMinute(events, t, Math.min(start, t));
  $("#prTotal").textContent = analysis.samples.length ? sum.total : "—";
  $("#prVpm").textContent = fmtNum(vpm.average);
  $("#prVpmLabel").textContent = vpm.average == null ? "Veh / min" : `Veh / min · ${vpm.elapsedS.toFixed(0)} s`;
  $("#prActive").textContent = sample ? sample.tracks.filter((tr) => tr.confirmed && tr.matched).length : "—";
  $("#prLatency").innerHTML = `${fmtMs(p.modelAvg)}<small>ms</small>`;
  $("#prFps").innerHTML = `${fmtNum(p.processedFps)}<small>fps</small>`;
  const counted = S.stage >= 4;
  $("#prCountMeta").textContent = counted ? "COUNTED" : "IN FRAME";
  $("#prCats").innerHTML = CATEGORY_ORDER.map((c) => {
    const n = counted ? sum.byCategory[c] : sample ? sample.vehicles.filter((d) => d.category === c).length : 0;
    return `<div class="tpr-cat${n ? "" : " is-zero"}"><i style="background:${colorOf(c)}"></i><span>${esc(labelOf(c))}</span><b>${n}</b></div>`;
  }).join("");
  if (S.stage >= 5) drawFlow($("#prFlow"), flowSeries(analysis.events, S.source.duration, t), t);
  $("#prEvents").innerHTML = events.slice(-5).reverse().map((e) => `<div class="tpr-ev"><span>${e.t.toFixed(1)}s</span><i style="background:${colorOf(e.category)}"></i><b>${esc(labelOf(e.category))}</b><span>#${e.trackId} ${e.direction === "forward" ? arrows.fwd : arrows.rev}</span></div>`).join("")
    || `<div class="tpr-empty">No crossings yet</div>`;
  $$("#stage [data-stage-min]").forEach((el) => el.classList.toggle("is-stage-hidden", S.stage < Number(el.dataset.stageMin)));
  $("#prFoot").innerHTML = `<span class="dot"></span>LOCAL · ${esc((S.model?.backend?.label || "CPU").replace("ARM64 ", ""))}<span class="sep">/</span>STAGE ${String(S.stage).padStart(2, "0")} ${esc(STAGES[S.stage].toUpperCase())}<span class="sep">/</span>${sample ? `F ${sample.frame} · ${sample.t.toFixed(2)} S` : `${t.toFixed(2)} S`}<span class="sep">/</span><span class="acc">NOTHING LEAVES THIS MACHINE</span>`;
}

// ------------------------------------------------------------- settings ----
function getPath(path) { return path.split(".").reduce((o, k) => o?.[k], { minScore: analysis.settings.minScore, tracker: { ...DEFAULTS.tracker, ...analysis.settings.tracker }, counter: { ...DEFAULTS.counter, ...analysis.settings.counter } }); }
function applySetting(path, raw) {
  const value = typeof getPath(path) === "number" ? Number(raw) : raw;
  if (typeof value === "number" && !isFinite(value)) return;
  const [group, key] = path.split(".");
  analysis.configure(key ? { [group]: { ...analysis.settings[group], [key]: value } } : { [group]: value });
  S.version++;
}
function buildSettings() {
  $$("[data-set]").forEach((el) => { el.value = String(getPath(el.dataset.set)); });
  $("#setConf").value = String(S.conf);
  $("#setEffective").textContent = JSON.stringify(mirageOptions(), null, 2);
  const groups = {};
  for (const [word, cat] of Object.entries(LABEL_SYNONYMS)) (groups[cat] ||= []).push(word);
  const seen = new Map();
  for (const s of analysis.samples) for (const d of s.detections) seen.set(d.label, { category: d.category, n: (seen.get(d.label)?.n || 0) + 1 });
  $("#mapping").innerHTML = CATEGORY_ORDER.map((c) => `<div><i class="sw" style="background:${colorOf(c)}"></i><b>${esc(labelOf(c))}</b> ← ${esc((groups[c] || []).join(", ") || "(no Mirage label maps here)")}</div>`).join("")
    + `<div><b>bike</b> → ${Object.keys(AMBIGUOUS_LABELS.bike).map(labelOf).join(" / ")} only if Mirage's description says which, else Other vehicle</div>`
    + (seen.size ? `<div class="mapping__seen"><b>Labels Mirage returned for this video</b>${[...seen].sort((a, b) => b[1].n - a[1].n).map(([label, v]) =>
      `<span>${esc(label)} ×${v.n} → ${v.category ? esc(labelOf(v.category)) : "ignored"}</span>`).join("")}</div>` : "");
}

// --------------------------------------------------------------- init ------
function bind() {
  $("#btnUpload").onclick = () => $("#fileInput").click();
  $("[data-act=upload]").onclick = () => $("#fileInput").click();
  $("#fileInput").onchange = (e) => { openFile(e.target.files[0]); e.target.value = ""; };
  $("#viewport").addEventListener("dragover", (e) => e.preventDefault());
  $("#viewport").addEventListener("drop", (e) => { e.preventDefault(); const f = [...e.dataTransfer.files].find((x) => x.type.startsWith("video/")); if (f) openFile(f); });

  $$("#runModeSeg button").forEach((b) => (b.onclick = () => {
    S.runMode = b.dataset.run;
    $$("#runModeSeg button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    $("#rateSelect").disabled = S.runMode === "preview";
  }));
  $("#rateSelect").onchange = (e) => (S.rate = Number(e.target.value));
  $("#btnRun").onclick = startRun;
  $("#btnStop").onclick = stopRun;
  $("#btnClearRun").onclick = () => { clearResults(); updateRunUi(); toast("Results cleared"); };
  $$("#stageSeg button").forEach((b) => (b.onclick = () => setStage(Number(b.dataset.stage))));
  $$("[data-layer]").forEach((el) => (el.onchange = () => { S.layers[el.dataset.layer] = el.checked; S.version++; }));
  $("#maskOpacity").oninput = (e) => { S.maskOpacity = Number(e.target.value) / 100; $("#maskOpacityOut").textContent = `${e.target.value}%`; };

  $("#btnPlay").onclick = $("#btnPrPlay").onclick = togglePlay;
  $("#btnRestart").onclick = $("#btnPrRestart").onclick = restart;
  $("#btnPrev").onclick = () => step(-1);
  $("#btnNext").onclick = () => step(1);
  $("#speedSelect").onchange = (e) => (video.playbackRate = Number(e.target.value));
  $("#scrubRange").oninput = (e) => seekView(Number(e.target.value));

  $("#btnDraw").onclick = () => setDrawMode(!S.drawMode);
  $("#btnSwap").onclick = () => { const l = analysis.settings.line; if (l) setLine({ a: l.b, b: l.a }); };
  $("#btnLineReset").onclick = () => { if (S.source) { setLine(defaultLine()); toast("Line reset"); } };
  $("#dirSelect").onchange = (e) => applySetting("counter.direction", e.target.value);

  $("#events").addEventListener("click", (e) => {
    const b = e.target.closest(".ev"); if (!b) return;
    S.pinId = Number(b.dataset.track);
    seekView(Number(b.dataset.t) + 1e-4); S.version++;
  });
  $("#detTable").addEventListener("click", (e) => { const r = e.target.closest("[data-track]"); if (r) { S.pinId = Number(r.dataset.track); S.version++; } });
  $("#btnUnpin").onclick = () => { S.pinId = null; S.version++; };

  $("#btnSettings").onclick = () => { buildSettings(); $("#settingsDrawer").hidden = false; };
  $("#btnSettingsClose").onclick = () => ($("#settingsDrawer").hidden = true);
  $$("[data-set]").forEach((el) => (el.onchange = () => { applySetting(el.dataset.set, el.value); buildSettings(); }));
  $("#setConf").onchange = (e) => { S.conf = Math.min(0.95, Math.max(0.05, Number(e.target.value) || MIRAGE_OPTIONS.conf)); buildSettings(); toast("Applies to the next analysis run"); };
  $("#setMaxSide").onchange = (e) => { S.maxSide = Number(e.target.value); toast("Applies to the next analysis run"); };
  $("#setMasks").onchange = (e) => { S.masks = e.target.value === "1"; buildSettings(); toast("Applies to the next analysis run"); };

  $("#valInputs").addEventListener("input", (e) => {
    const c = e.target.dataset.manual; if (!c) return;
    S.manualCounts[c] = e.target.value === "" ? null : Math.max(0, Math.round(Number(e.target.value)));
    S.version++;
  });
  $("#btnMarkFwd").onclick = () => markManual("forward");
  $("#btnMarkRev").onclick = () => markManual("reverse");
  $("#btnMarkUndo").onclick = () => { S.manualEvents.pop(); S.version++; };

  $("#btnCsv").onclick = () => download(new Blob([eventsToCsv(analysis.events)], { type: "text/csv" }), `mirage-traffic-${stamp()}.csv`);
  $("#btnJson").onclick = exportJson;
  $("#btnShot").onclick = () => canvas.toBlob((b) => b && download(b, `mirage-traffic-frame-${stamp()}.png`), "image/png");
  $("#btnRec").onclick = toggleRecord;

  $("#btnPresent").onclick = () => enterPresent(S.source && S.source.height > S.source.width ? "portrait" : "landscape");
  $$("#prLayout button").forEach((b) => (b.onclick = () => enterPresent(b.dataset.layout)));
  $("#prSafeToggle").onchange = (e) => ($("#prSafe").hidden = !e.target.checked);
  $("#btnPrExit").onclick = exitPresent;
  $("#btnPrFull").onclick = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {});
  addEventListener("resize", fitStage);
  video.addEventListener("seeked", () => S.version++);

  document.addEventListener("keydown", (e) => {
    if (e.target.closest?.("input, select, textarea") || e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key;
    if (k === " ") { e.preventDefault(); togglePlay(); }
    else if (k === "ArrowLeft" || k === "ArrowRight") { e.preventDefault(); step(k === "ArrowLeft" ? -1 : 1); }
    else if (k === "Home") { e.preventDefault(); seekView(0); }
    else if (/^[0-5]$/.test(k)) setStage(Number(k));
    else if (k === "l" || k === "L") setDrawMode(!S.drawMode);
    else if (k === "p" || k === "P") S.present ? exitPresent() : $("#btnPresent").click();
    else if (k === "s" || k === "S") $("#btnShot").click();
    else if (k === "r" || k === "R") toggleRecord();
    else if (k === "f" || k === "F") { if (S.present) $("#btnPrFull").click(); }
    else if (k === "Escape") {
      if (S.drawMode || S.lineEdit) { S.lineEdit = null; setDrawMode(false); }
      else if (S.pinId != null) { S.pinId = null; S.version++; }
      else if (S.present) exitPresent();
      else $("#settingsDrawer").hidden = true;
    }
  });
}

async function loadStatus() {
  try { applyModelInfo((await (await fetch("/api/status")).json()).model); } catch { setTimeout(loadStatus, 1500); }
}

bind();
bindCanvas();
buildValidationInputs();
bindSplit($("#body"), $("#panelDivider"), () => { lastPanelKey = ""; });
updateRunUi();
setStage(5);
loadStatus();
link.connect();
requestAnimationFrame(render);
