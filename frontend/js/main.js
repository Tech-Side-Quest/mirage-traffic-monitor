// MIRAGE: controller. Captures webcam frames, sends the latest one to the local
// backend, and renders each prediction on the exact frame it was computed from.
import { $, $$, esc, fmtMs, fmtNum, fmtParams, fmtBytesMB, toast, download, stamp, copyText } from "./util.js";
import { Link, packFrame } from "./link.js";
import { Metrics, drawChart } from "./metrics.js";
import { analyze } from "./scene.js";
import { drawOverlay } from "./overlay.js";
import { inspection, sameInspection, hitAnnotation } from "./inspection.js";
import { bindSplit } from "./split.js";
import { highlight } from "./json.js";
import { renderScene, renderObjects, renderText, renderRelations, renderReasoning, renderForm, renderStage } from "./panels.js";

const DEFAULT_FORM = {
  people: { type: "integer", minimum: 0, maximum: 5 },
  setting: { enum: ["office", "home", "outdoors", "store", "vehicle"] },
  lighting: { enum: ["bright", "dim", "mixed"] },
  main_object: { type: "string", maxLength: 24 },
};

const S = {
  mode: "describe", preset: "full", view: "sync",
  layers: { boxes: true, masks: true, labels: true, scores: true, ids: true, ocr: true, relations: true, mirror: false, maskOpacity: 0.15 },
  opts: { sections: ["scene", "objects", "regions", "text", "relations", "events", "reasoning"], fields: ["bbox", "score", "mask", "position", "description"],
          mask_format: "polygons", conf: 0.3, text_conf: null, max_objects: null, max_text_lines: null, max_tokens: null, nms: null, agnostic_nms: null },
  language: "en",
  capture: { res: 640, interval: 0, inflight: 1, quality: 0.85, stale: 500, camRes: "1920x1080" },
  form: DEFAULT_FORM, formValid: true,
  presets: null, vocab: null, model: null, hardware: null,
  stream: null, deviceId: null, camOn: false,
  paused: false, frozen: false, source: "none",
  frames: new Map(), inflight: 0, seq: 0, lastSend: 0, capturing: false,
  display: null,   // {id, bitmap, owned, result, A, msg, t}
  latest: null,    // most recent result (for LIVE view)
  hl: null, hover: null, pin: null, inspectionFrozen: false, hits: [], relView: "list",
  present: null, rec: null, lastResultAt: 0, linkState: "connecting", upload: null,
};
const M = new Metrics();
const video = $("#video"), canvas = $("#view"), ctx = canvas.getContext("2d", { alpha: false });
const encCanvas = new OffscreenCanvas(640, 360), encCtx = encCanvas.getContext("2d");
const viewport = $("#viewport");

// ------------------------------------------------------------------ link ----
const proto = location.protocol === "https:" ? "wss" : "ws";
const link = new Link(`${proto}://${location.host}/ws`, {
  state: (s) => { S.linkState = s; updateStatus(); },
  open: () => { S.inflight = 0; for (const f of S.frames.values()) if (!f.shared) f.bitmap.close?.(); S.frames.clear(); sendSettings(true); },
  message: onMessage,
});

function onMessage(msg, tRecv) {
  if (msg.type === "hello") { applyModelInfo(msg.model, msg.hardware); return; }
  if (msg.type === "result") return onResult(msg, tRecv);
  if (msg.type === "dropped") {
    const f = S.frames.get(msg.frame?.id);
    if (f) { S.frames.delete(f.id); if (!f.shared) f.bitmap.close(); S.inflight = Math.max(0, S.inflight - 1); }
    M.dropped++;
    return;
  }
  if (msg.type === "error") {
    const f = msg.frame && S.frames.get(msg.frame.id);
    if (f) { S.frames.delete(f.id); if (!f.shared) f.bitmap.close(); S.inflight = Math.max(0, S.inflight - 1); }
    toast(`ENGINE: ${msg.message}`, 4000);
    return;
  }
}

// ------------------------------------------------------------ results ------
function onResult(msg, tRecv, local = null) {
  const fid = msg.frame?.id;
  const f = local || S.frames.get(fid);
  if (!local && f) { S.frames.delete(fid); S.inflight = Math.max(0, S.inflight - 1); }
  // drop anything older that is still waiting (superseded)
  if (!local) for (const [id, g] of S.frames) if (id < fid && !g.pending) { S.frames.delete(id); if (!g.shared) g.bitmap.close(); }
  if (!f) return; // frame unknown (e.g. after reconnect): never draw predictions on an unrelated frame
  if (!local && S.display && S.display.id > fid && S.display.src !== "upload") { if (!f.shared) f.bitmap.close(); return; }

  const A = analyze(msg.result);
  const T = msg.timings || {};
  const rtt = tRecv - f.tSend;
  const entry = { id: fid, src: msg.frame?.src || "camera", bitmap: f.bitmap, owned: !f.shared && !local?.keep, result: msg.result, A, msg, tCap: f.t0, tRecv };

  if (S.frozen && entry.src === "camera") { if (!f.shared) f.bitmap.close(); return; } // late frame after freeze
  setDisplay(entry);
  S.latest = entry;
  S.lastResultAt = performance.now();
  applySelection();

  const r0 = performance.now();
  draw();
  renderPanels();
  const r1 = performance.now();

  M.results++;
  M.infRate.tick(r1);
  M.model.push(T.model_ms);
  M.e2e.push(r1 - f.t0);
  M.stages.capture.push(f.t1 - f.t0);
  M.stages.encode.push(f.t2 - f.t1);
  M.stages.network.push(Math.max(0, rtt - (T.server_total_ms ?? 0)));
  M.stages.queue.push(T.queue_ms);
  M.stages.decode.push((T.decode_ms ?? 0) + (T.serialize_ms ?? 0));
  M.stages.model.push(T.model_ms);
  M.stages.render.push(r1 - tRecv);
  S.lastTimings = { ...T, rtt, e2e: r1 - f.t0, capture: f.t1 - f.t0, encode: f.t2 - f.t1, render: r1 - tRecv, bytes: f.bytes, inW: f.w, inH: f.h };
  S.system = msg.system;
  updateMetricsUi(true);
}

function setDisplay(entry) {
  const old = S.display;
  // Model ids are local to one result. Never carry them across inference frames.
  if (old !== entry) {
    S.hover = null; S.pin = null; S.hl = null; S.inspectionFrozen = false;
  }
  if (old && old.bitmap === entry.bitmap) entry.owned = old.owned;
  else if (old && old.owned) old.bitmap.close?.();
  S.display = entry;
}

// -------------------------------------------------------------- capture ----
function inputSize(w, h) {
  const long = Math.max(w, h), scale = Math.min(1, S.capture.res / long);
  return [Math.max(2, Math.round(w * scale)), Math.max(2, Math.round(h * scale))];
}

async function encode(bitmap, w, h) {
  if (encCanvas.width !== w || encCanvas.height !== h) { encCanvas.width = w; encCanvas.height = h; }
  encCtx.drawImage(bitmap, 0, 0, w, h);
  const blob = await encCanvas.convertToBlob({ type: "image/jpeg", quality: S.capture.quality });
  return blob.arrayBuffer();
}

async function sendBitmap(bitmap, src, shared) {
  const t0 = performance.now();
  const t1 = t0;
  const [w, h] = inputSize(bitmap.width, bitmap.height);
  const buf = await encode(bitmap, w, h);
  const t2 = performance.now();
  return transmit({ bitmap, t0, t1, t2, w, h, buf, src, shared });
}

function transmit(f) {
  const id = ++S.seq;
  const frame = { id, bitmap: f.bitmap, t0: f.t0, t1: f.t1, t2: f.t2, w: f.w, h: f.h, bytes: f.buf.byteLength, shared: !!f.shared, tSend: performance.now() };
  S.frames.set(id, frame);
  if (!link.sendBinary(packFrame({ id, w: f.w, h: f.h, src: f.src }, f.buf))) {
    S.frames.delete(id);
    if (!f.shared) f.bitmap.close();
    return false;
  }
  S.inflight++;
  S.lastSend = frame.tSend;
  return true;
}

async function pump(now) {
  if (S.capturing || !link.open || S.source !== "camera" || !S.camOn || S.paused || S.frozen) return;
  if (S.mode === "extract" && !S.formValid) return;
  if (S.inflight >= S.capture.inflight || now - S.lastSend < S.capture.interval) return;
  if (video.readyState < 2 || !video.videoWidth || link.buffered > 2e6) return;
  S.capturing = true;
  try {
    const t0 = performance.now();
    const bitmap = await createImageBitmap(video);
    const t1 = performance.now();
    const [w, h] = inputSize(bitmap.width, bitmap.height);
    const buf = await encode(bitmap, w, h);
    const t2 = performance.now();
    transmit({ bitmap, t0, t1, t2, w, h, buf, src: "camera" });
  } catch (e) {
    console.warn("capture failed", e);
  } finally {
    S.capturing = false;
  }
}

// Re-run inference on the frozen frame / uploaded image after a settings change.
async function reinfer() {
  if (S.source === "upload" && S.upload) return inferUpload();
  if (S.frozen && S.display?.bitmap && link.open) return sendBitmap(S.display.bitmap, "frozen", true);
}

// --------------------------------------------------------------- camera ----
async function startCamera(deviceId = S.deviceId) {
  clearInspection();
  stopCamera(false);
  const [w, h] = S.capture.camRes.split("x").map(Number);
  const constraints = { audio: false, video: { width: { ideal: w }, height: { ideal: h }, frameRate: { ideal: 30 } } };
  if (deviceId) constraints.video.deviceId = { exact: deviceId };
  showState("loading");
  try {
    S.stream = await navigator.mediaDevices.getUserMedia(constraints);
  } catch (e) {
    S.stream = null;
    return showState("error", e);
  }
  video.srcObject = S.stream;
  try { await video.play(); } catch {}
  S.camOn = true; S.source = "camera"; S.frozen = false; S.upload = null;
  const track = S.stream.getVideoTracks()[0];
  S.deviceId = track.getSettings().deviceId || deviceId;
  await listCameras();
  showState(null);
  updateButtons();
  watchVideoFrames();
}

function stopCamera(updateUi = true) {
  if (S.stream) for (const t of S.stream.getTracks()) t.stop();
  S.stream = null; S.camOn = false;
  video.srcObject = null;
  if (updateUi) {
    if (S.source === "camera") { S.source = "none"; showState("off"); }
    updateButtons();
  }
}

async function listCameras() {
  const sel = $("#camSelect");
  try {
    const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput");
    sel.innerHTML = devices.map((d, i) => `<option value="${esc(d.deviceId)}">${esc(d.label || `Camera ${i + 1}`)}</option>`).join("");
    if (S.deviceId) sel.value = S.deviceId;
    sel.disabled = devices.length < 2;
  } catch { sel.disabled = true; }
}

let vfcSeen = 0;
function watchVideoFrames() {
  if (!("requestVideoFrameCallback" in HTMLVideoElement.prototype)) return;
  const cb = (now, meta) => {
    vfcSeen = performance.now();
    M.camRate.tick(performance.now());
    S.videoDirty = true;
    if (S.stream) video.requestVideoFrameCallback(cb);
  };
  video.requestVideoFrameCallback(cb);
}
let lastPQ = { t: 0, n: 0 }, pqFps = null;
function cameraFps() {
  const now = performance.now();
  if (now - vfcSeen < 1000) return M.camRate.value(now);
  const q = video.getVideoPlaybackQuality?.();
  if (!q) return null;
  if (now - lastPQ.t > 900) { if (lastPQ.t) pqFps = ((q.totalVideoFrames - lastPQ.n) / (now - lastPQ.t)) * 1000; lastPQ = { t: now, n: q.totalVideoFrames }; }
  return pqFps;
}

function showState(kind, err) {
  const el = $("#vpState");
  if (!kind) { el.hidden = true; return; }
  el.hidden = false;
  if (kind === "loading") {
    el.innerHTML = `<div class="ds-loading vp-card"><span class="ds-loading__title">Requesting camera</span><span class="ds-loading__bar"></span><span>Allow access in the browser prompt.</span></div>`;
  } else if (kind === "error") {
    const name = err?.name || "Error";
    const help = {
      NotAllowedError: "Camera permission was denied. Click the camera icon in the address bar to allow it. On macOS also check System Settings › Privacy & Security › Camera and enable your browser, then reload.",
      NotFoundError: "No camera was found. Connect a camera or upload an image instead.",
      NotReadableError: "The camera is busy in another app (FaceTime, Zoom, Photo Booth…). Close it and retry.",
      OverconstrainedError: "The selected camera does not support the requested resolution. Choose another resolution in Settings.",
      SecurityError: "Camera access requires a secure context. Open http://localhost:8000 (not an IP address).",
    }[name] || String(err?.message || err);
    el.innerHTML = `<div class="ds-error vp-card"><span class="ds-error__title">Camera unavailable · ${esc(name)}</span><span>${esc(help)}</span>
      <div class="ds-row u-mt"><button class="ds-btn ds-btn--primary" data-act="cam">Retry</button><button class="ds-btn" data-act="upload">Upload image</button></div></div>`;
  } else {
    el.innerHTML = `<div class="ds-empty vp-card"><span class="ds-empty__title">Camera off</span><span>Start the camera or upload an image. Frames are processed on this machine and never stored.</span>
      <div class="ds-row u-mt"><button class="ds-btn ds-btn--primary" data-act="cam">Start camera</button><button class="ds-btn" data-act="upload">Upload image</button></div></div>`;
  }
}

// --------------------------------------------------------------- upload ----
async function onUpload(file) {
  if (!file) return;
  clearInspection();
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const bytes = await file.arrayBuffer();
    if (S.upload?.bitmap && S.upload.bitmap !== bitmap) {
      if (S.display?.bitmap === S.upload.bitmap) S.display.owned = true; // let setDisplay release it
      else S.upload.bitmap.close();
    }
    S.upload = { bitmap, bytes, name: file.name };
    S.source = "upload"; S.frozen = false;
    showState(null);
    updateButtons();
    await inferUpload();
  } catch (e) {
    toast(`Could not read image: ${e.message || e}`, 3500);
  }
}

async function inferUpload() {
  if (!S.upload) return;
  const t0 = performance.now();
  const q = new URLSearchParams({ options: JSON.stringify(effectiveOptions()), language: S.language });
  let msg;
  try {
    const res = await fetch(`/api/describe?${q}`, { method: "POST", body: S.upload.bytes, headers: { "Content-Type": "application/octet-stream" } });
    msg = await res.json();
  } catch (e) {
    return toast(`Upload inference failed: ${e.message || e}`, 3500);
  }
  const tRecv = performance.now();
  if (msg.type === "error") return toast(`ENGINE: ${msg.message}`, 4000);
  msg.frame = { id: ++S.seq, src: "upload", name: S.upload.name };
  onResult(msg, tRecv, { bitmap: S.upload.bitmap, t0, t1: t0, t2: t0, tSend: t0, w: msg.image.w, h: msg.image.h, bytes: S.upload.bytes.byteLength, keep: true, shared: true });
}

// ------------------------------------------------------------- drawing ----
function liveSource() {
  return !S.hl && S.source === "camera" && S.camOn && !S.frozen && (S.view !== "sync" || S.paused);
}

function draw() {
  S.hits = [];
  let src = null, w = 0, h = 0;
  const live = liveSource();
  if (live && video.videoWidth) { src = video; w = video.videoWidth; h = video.videoHeight; }
  else if (S.display?.bitmap) { src = S.display.bitmap; w = src.width; h = src.height; }
  if (!src || !w) return;
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  ctx.save();
  if (S.layers.mirror) { ctx.translate(w, 0); ctx.scale(-1, 1); }
  try { ctx.drawImage(src, 0, 0, w, h); } catch { /* closed bitmap */ }
  ctx.restore();
  if (S.mode !== "describe") return;
  if (live) {
    if (S.view === "clean" || S.paused || !S.latest) return;
    const age = performance.now() - S.latest.tCap;
    if (age > S.capture.stale) return;
    drawOverlay(ctx, w, h, S.latest.A, S.layers, S.hl);
  } else if (S.display) {
    if (S.view === "clean" && S.source === "camera" && !S.frozen && !S.hl) return;
    S.hits = drawOverlay(ctx, w, h, S.display.A, S.layers, S.hl);
  }
}

// --------------------------------------------------------------- panels ----
function renderPanels() {
  const scroller = $("#intelScroll"), top = scroller.scrollTop;
  const anchor = [...scroller.children].find((el) => el.offsetTop + el.offsetHeight > scroller.offsetTop + top);
  const offset = anchor ? anchor.offsetTop - scroller.offsetTop - top : 0;
  const d = S.display, result = d?.result || null, A = d?.A || analyze(null);
  if (S.mode === "extract") renderForm($("#form"), result);
  else {
    renderScene($("#scene"), result, A);
    renderObjects($("#objects"), $("#objCount"), result, A, S.hl);
    renderText($("#text"), $("#txtCount"), result, A, S.hl);
    renderRelations($("#relations"), $("#relCount"), result, A, S.relView, S.hl?.relation);
    renderReasoning($("#reasoning"), result, A);
  }
  // Keep the section being read at the same screen position as earlier sections grow.
  scroller.scrollTop = top && anchor ? anchor.offsetTop - scroller.offsetTop - offset : top;
  renderRaw(false);
  if (S.present) {
    renderStage(stageEls, result, A, S.present === "portrait" ? { maxObj: 8, maxText: 5, maxRel: 5 } : { maxObj: 10, maxText: 5, maxRel: 6 });
    for (const el of [stageEls.objects, stageEls.text, stageEls.rel, stageEls.reason]) fitChildren(el);
  }
  updateInspectionUi();
}

let rawLast = 0;
function renderRaw(force) {
  const drawer = $("#rawDrawer");
  const d = S.display;
  $("#rawMeta").textContent = d ? `FRAME #${d.id} · ${fmtMs(d.msg.timings?.model_ms)} MS · EXPAND ▸` : "EXPAND ▸";
  if (drawer.hidden || !d) return;
  const now = performance.now();
  if (!force && now - rawLast < 500) return;
  rawLast = now;
  const t = d.msg.timings || {};
  $("#rawInfo").innerHTML = `<span>FRAME <b>#${d.id}</b> · ${esc(d.src)}</span><span>RECEIVED <b>${new Date((d.msg.server_time || Date.now() / 1000) * 1000).toISOString().slice(11, 23)}</b></span>
    <span>MODEL <b>${fmtMs(t.model_ms)} ms</b></span><span>INPUT <b>${d.msg.image?.w}×${d.msg.image?.h}</b></span>
    <span>OPTIONS <b>${esc(JSON.stringify(d.msg.options))}</b></span><span>LANG <b>${esc(d.msg.language)}</b></span>`;
  $("#rawCode").innerHTML = highlight(d.result);
}

// --------------------------------------------------------------- metrics ---
const STAGES = [
  ["capture", "Cap", "#D6D3CB"], ["encode", "Enc", "#A8D8FF"], ["network", "WS", "#B8B5F5"], ["queue", "Q", "#FFD166"],
  ["decode", "Dec", "#B9EDC0"], ["model", "Model", "#E5FA42"], ["render", "Draw", "#FF7676"],
];
let lastUi = 0;
function updateMetricsUi(force = false) {
  const now = performance.now();
  if (!force && now - lastUi < 250) return;
  lastUi = now;
  const last = M.model.last, avg = M.model.mean, p95 = M.model.pct(0.95);
  const ifps = M.infRate.value(now), cfps = cameraFps();
  $("#pLatency").textContent = fmtMs(last);
  $("#pFrame").textContent = S.display ? `MODEL API · FRAME #${S.display.id}` : "MODEL API · —";
  $("#pAvg").innerHTML = `${fmtMs(avg)}<small>ms</small>`;
  $("#pP95").innerHTML = `${fmtMs(p95)}<small>ms</small>`;
  $("#pIfps").textContent = ifps == null ? "—" : fmtNum(ifps, 1);
  $("#pE2e").innerHTML = `${fmtMs(M.e2e.last)}<small>ms</small>`;
  $("#pCfps").textContent = S.camOn && cfps != null ? fmtNum(cfps, 0) : "—";
  $("#pRes").textContent = S.lastTimings ? `${S.lastTimings.inW}×${S.lastTimings.inH}` : "—";
  $("#pRss").textContent = S.system ? `${Math.round(S.system.rss_mb)} MB` : "—";
  $("#pCpu").textContent = S.system ? `${Math.round(S.system.cpu_percent)}%` : "—";
  $("#pCpu").title = "Backend process CPU: 100% = one core fully busy";
  $("#pDrop").textContent = String(M.dropped);
  const max = drawChart($("#chart"), M.model, p95);
  $("#chartMax").textContent = max ? `MAX ${fmtMs(max)} · P95 – –` : "";

  // pipeline breakdown (median of last 30, all measured)
  const vals = STAGES.map(([k]) => M.stages[k].pct(0.5) ?? 0);
  const total = vals.reduce((a, b) => a + b, 0);
  $("#pipeline").title = "Median of the last 30 frames, all measured: capture, JPEG encode, WebSocket transport, server queue, decode + serialise, model API, parse + draw";
  $("#pipeline").innerHTML = total ? `<div class="pipeline__bar">${STAGES.map(([k, , c], i) => `<span title="${k} ${fmtMs(vals[i])} ms" style="width:${(vals[i] / total) * 100}%;background:${c}"></span>`).join("")}</div>
    <div class="pipeline__legend">${STAGES.map(([k, label, c], i) => `<span><i style="background:${c}"></i>${label} <b>${fmtMs(vals[i])}</b></span>`).join("")}</div>`
    : `<div class="pipeline__legend">Latency breakdown · after first frame</div>`;

  // viewport meta + badges
  const d = S.display;
  const age = S.latest ? now - S.latest.tCap : null;
  let meta = "NO FRAME";
  if (S.source === "upload" && d) meta = `UPLOAD <b>${esc(S.upload?.name || "")}</b> · ${d.msg.image.w}×${d.msg.image.h}`;
  else if (d) meta = `FRAME <b>#${d.id}</b> · INPUT ${d.msg.image.w}×${d.msg.image.h} · ${liveSource() ? `PRED AGE <b>${fmtMs(age)} MS</b>` : "PREDICTIONS ON THEIR SOURCE FRAME"}`;
  $("#vpMeta").innerHTML = meta;
  const badges = [];
  if (S.hl) badges.push([`${S.pin ? "Pinned" : "Inspecting"} · source frame #${S.hl.frame}`, "accent"]);
  else if (S.source === "upload") badges.push(["Upload · still image", "accent"]);
  else if (S.frozen) badges.push(["Frozen frame", "warn"]);
  else if (S.paused) badges.push(["Inference paused", "warn"]);
  else if (S.camOn && S.view === "sync") badges.push(["Sync · exact source frame", "accent"]);
  else if (S.camOn && S.view === "live") badges.push([age != null && age > S.capture.stale ? "Live · predictions stale, hidden" : "Live video · latest predictions", age != null && age > S.capture.stale ? "warn" : "accent"]);
  else if (S.camOn) badges.push(["Clean · no overlays", ""]);
  if (S.mode === "extract") badges.push(["Extract mode", ""]);
  if (S.rec) badges.push(["● Rec", "rec"]);
  $("#vpBadges").innerHTML = badges.map(([t, k]) => `<span class="vp-badge ${k ? "vp-badge--" + k : ""}">${esc(t)}</span>`).join("");
  updateStatus();
  if (S.present) { updatePresentLive(ifps); const pc = $("#prChart"); if (S.present === "portrait") drawChart(pc, M.model, p95, true); }
}

function updateStatus() {
  const el = $("#mStatus");
  let cls = "ds-status", text = "Connecting";
  if (S.linkState !== "open") { cls += " ds-status--error"; text = "Backend offline · retrying"; }
  else if (S.model && !S.model.verified) { cls += " ds-status--error"; text = "Model unverified"; }
  else if (S.paused) { cls += " ds-status--warn"; text = "Paused"; }
  else if (performance.now() - S.lastResultAt < 1500) { cls += " ds-status--ok ds-status--live"; text = "Live · local"; }
  else { cls += " ds-status--info"; text = "Ready · local"; }
  if (el.className !== cls) el.className = cls;
  if (el.textContent !== text) el.textContent = text;
}

// ------------------------------------------------------------ model info ---
function applyModelInfo(model, hw) {
  S.model = model; S.hardware = hw;
  const v = model?.verified;
  const set = (id, val, ok = true) => { const el = $(id); el.textContent = val; el.classList.toggle("is-unverified", !ok); };
  set("#mParams", v ? `${fmtParams(model.parameters)} ✓` : "UNVERIFIED", v);
  set("#mSize", v ? fmtBytesMB(model.weights_bytes) : "UNVERIFIED", v);
  const q = model?.dominant_quant === "cq2" ? "2-BIT CQ" : (model?.dominant_quant || "—").toUpperCase();
  const share = model?.quantisation?.[model?.dominant_quant]?.param_share;
  set("#mQuant", share ? `${q} · ${Math.round(share * 100)}%` : q);
  const be = model?.backend?.label || "—";
  set("#mBackend", `${be.replace("ARM64 ", "")} · ${model?.threads || "auto"}T`);
  set("#mHw", hw ? `${(hw.cpu || "").replace("Apple ", "")} · ${hw.memory_gb} GB` : "—");
  $("#mParams").parentElement.dataset.tip = v ? `${model.parameters.toLocaleString()} parameters counted from the tensor directory of mirage.cact (sha256 ${model.weights_sha256.slice(0, 12)}…, matches the official pin)` : "Verification failed: see /api/status";
  $("#prSpecLine").textContent = v ? `${fmtParams(model.parameters)} parameters · ${fmtBytesMB(model.weights_bytes)} model · on-device AI` : "MODEL NOT VERIFIED";
  updateStatus();
}

async function loadStatus() {
  try {
    const st = await (await fetch("/api/status")).json();
    S.presets = st.presets; S.vocab = st.vocabulary;
    applyModelInfo(st.model, st.hardware);
    buildSettings();
  } catch { setTimeout(loadStatus, 1500); }
}

// ------------------------------------------------------------- settings ----
function effectiveOptions() {
  if (S.mode === "extract") return { form: S.form };
  const o = { sections: [...S.opts.sections], fields: [...S.opts.fields] };
  if (o.fields.includes("mask")) o.mask_format = S.opts.mask_format;
  o.conf = S.opts.conf;
  for (const k of ["text_conf", "max_objects", "max_text_lines", "max_tokens", "nms", "agnostic_nms"]) if (S.opts[k] != null) o[k] = S.opts[k];
  return o;
}

let settingsTimer = 0;
function sendSettings(immediate = false) {
  clearTimeout(settingsTimer);
  const go = () => {
    link.sendJSON({ type: "settings", options: effectiveOptions(), language: S.language });
    $("#setEffective").textContent = JSON.stringify({ ...effectiveOptions(), language: S.language }, null, 2);
    reinfer();
  };
  immediate ? go() : (settingsTimer = setTimeout(go, 120));
}

function matchPreset() {
  if (!S.presets) return null;
  for (const [name, p] of Object.entries(S.presets)) {
    const same = (a, b) => a.length === b.length && a.every((x) => b.includes(x));
    if (same(p.sections, S.opts.sections) && same(p.fields, S.opts.fields) && (!p.fields.includes("mask") || p.mask_format === S.opts.mask_format)) return name;
  }
  return null;
}

function applyPreset(name) {
  const p = S.presets?.[name];
  if (!p) return;
  S.opts.sections = [...p.sections];
  S.opts.fields = [...p.fields];
  if (p.mask_format) S.opts.mask_format = p.mask_format;
  syncControls();
  sendSettings();
}

function syncControls() {
  S.preset = matchPreset();
  $$("#presetSeg button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.preset === S.preset)));
  $("#segToggle").checked = S.opts.fields.includes("mask");
  $("#maskSelect").value = S.opts.mask_format;
  $("#maskSelect").disabled = !S.opts.fields.includes("mask");
  $$("#setSections input").forEach((i) => (i.checked = S.opts.sections.includes(i.value)));
  $$("#setFields input").forEach((i) => (i.checked = S.opts.fields.includes(i.value)));
  $$("#modeSeg button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === S.mode)));
  $$("#viewSeg button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === S.view)));
  $("#intel").classList.toggle("mode-describe", S.mode === "describe");
  $("#intel").classList.toggle("mode-extract", S.mode === "extract");
  $("#setEffective").textContent = JSON.stringify({ ...effectiveOptions(), language: S.language }, null, 2);
}

function buildSettings() {
  const vocab = S.vocab || { sections: S.opts.sections, fields: S.opts.fields };
  $("#setSections").innerHTML = vocab.sections.map((s) => `<label class="ds-check"><input type="checkbox" value="${s}">${s}</label>`).join("");
  $("#setFields").innerHTML = vocab.fields.map((s) => `<label class="ds-check"><input type="checkbox" value="${s}">${s}</label>`).join("");
  $("#setForm").value = JSON.stringify(S.form, null, 2);
  syncControls();
}

function updateButtons() {
  const cam = $("#btnCam");
  cam.textContent = S.camOn ? "Stop camera" : "Start camera";
  cam.classList.toggle("ds-btn--primary", !S.camOn);
  $("#btnPause").textContent = S.paused ? "Resume" : "Pause";
  $("#btnPause").classList.toggle("is-active", S.paused);
  const live = S.source === "upload" || S.frozen;
  $("#btnFreeze").textContent = live ? "Resume live" : "Freeze";
  $("#btnFreeze").classList.toggle("is-active", S.frozen);
  $("#btnFreeze").disabled = !S.camOn && S.source !== "upload";
  $("#btnRec").classList.toggle("is-recording", !!S.rec);
  $("#btnRec").textContent = S.rec ? "Stop rec" : "Rec";
}

// ------------------------------------------------------------ selection ----
function applySelection() {
  S.hl = S.pin?.frame === S.display?.id ? S.pin : S.hover?.frame === S.display?.id ? S.hover : null;
}
function fromElement(el) {
  if (!el) return null;
  const kind = el.hasAttribute("data-id") ? "object" : el.hasAttribute("data-text") ? "text" : "relation";
  return inspection(S.display?.A, S.display?.id, kind, el.dataset.id ?? el.dataset.text ?? el.dataset.rel);
}
function updateInspectionUi() {
  const selected = S.hl;
  for (const el of $$("#objects [data-id], #text [data-text], #relations [data-rel], #prObjects [data-id], #prText [data-text], #prRel [data-rel]")) {
    const item = fromElement(el), exact = sameInspection(item, selected);
    const related = item?.kind === "object" && selected?.ids?.has([...item.ids][0]);
    el.classList.toggle("is-selected", exact || !!related);
    el.classList.toggle("is-pinned", sameInspection(item, S.pin));
    el.classList.toggle("is-dim", !!selected && !exact && !related);
    el.setAttribute("aria-pressed", String(sameInspection(item, S.pin)));
  }
  $("#inspectionStatus").textContent = selected
    ? `${S.pin ? "Pinned" : "Inspecting"} · ${selected.label} · Frame #${selected.frame}`
    : "Hover to inspect · Click to pin";
  $("#inspectionStatus").parentElement.classList.toggle("is-pinned", !!S.pin);
  $("#btnUnpin").hidden = !S.pin;
}
function refreshInspection() { applySelection(); draw(); updateInspectionUi(); updateMetricsUi(true); }
function clearInspection() {
  S.hover = null; S.pin = null;
  if (S.inspectionFrozen) S.frozen = false;
  S.inspectionFrozen = false;
  refreshInspection(); updateButtons();
}
function hoverInspection(item) {
  if (S.pin || sameInspection(S.hover, item)) return;
  S.hover = item;
  refreshInspection();
}
function pinInspection(item) {
  if (!item || sameInspection(S.pin, item)) return clearInspection();
  S.pin = item; S.hover = null;
  if (S.source === "camera" && S.camOn && !S.frozen) {
    S.frozen = true; S.inspectionFrozen = true;
  }
  refreshInspection(); updateButtons();
}

// -------------------------------------------------------- presentation ----
const stageEls = {
  scene: $("#prScene"), objects: $("#prObjects"), objCount: $("#prObjCount"), text: $("#prText"), txtCount: $("#prTxtCount"),
  rel: $("#prRel"), relCount: $("#prRelCount"), reason: $("#prReason"),
};
function enterPresent(layout) {
  S.present = layout;
  const host = $("#presentHost"), stage = $("#stage");
  host.hidden = false;
  stage.className = `ds-stage present is-${layout}`;
  $$("#prLayout button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.layout === layout)));
  $("#prVideo").appendChild(canvas);
  fitStage();
  renderPanels();
  updateMetricsUi(true);
  idleControls();
}
function exitPresent() {
  S.present = null;
  $("#presentHost").hidden = true;
  viewport.insertBefore(canvas, $("#vpState"));
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
}
function fitStage() {
  if (!S.present) return;
  const stage = $("#stage");
  const W = S.present === "portrait" ? 1080 : 1920, H = S.present === "portrait" ? 1920 : 1080;
  const sc = Math.min(innerWidth / W, innerHeight / H);
  stage.style.position = "absolute"; stage.style.left = "0"; stage.style.top = "0"; stage.style.transformOrigin = "0 0";
  stage.style.transform = `translate(${(innerWidth - W * sc) / 2}px, ${(innerHeight - H * sc) / 2}px) scale(${sc})`;
}
// Hide rows that would be clipped mid-line; say how many are hidden.
function fitChildren(el) {
  const content = el.firstElementChild?.classList.contains("pr-reason") ? el.firstElementChild : el;
  const kids = [...content.children].filter((k) => !k.classList.contains("pr-more"));
  kids.forEach((k) => (k.style.display = ""));
  const H = el.clientHeight;
  let hidden = 0;
  for (const k of kids) if (k.offsetTop + k.offsetHeight > H) { k.style.display = "none"; hidden++; }
  if (hidden) {
    const more = document.createElement("div");
    more.className = "pr-more";
    more.textContent = `+${hidden} more`;
    content.appendChild(more);
    if (more.offsetTop + more.offsetHeight > H) { const vis = kids.filter((k) => k.style.display !== "none"); if (vis.length) { vis[vis.length - 1].style.display = "none"; more.textContent = `+${hidden + 1} more`; } }
  }
}

function updatePresentLive(ifps) {
  const m = S.model, d = S.display, A = d?.A;
  const v = m?.verified;
  $("#prLatency").textContent = fmtMs(M.model.last);
  $("#prFrameTag").textContent = d ? `#${d.id}` : "";
  const tiles = S.present === "portrait"
    ? [["Model size", v ? (m.weights_bytes / 1e6).toFixed(1) : "—", "MB", "accent"], ["Parameters", v ? (m.parameters / 1e6).toFixed(1) : "—", "M"],
       ["Inference", ifps == null ? "—" : fmtNum(ifps, 1), "FPS"], ["Runs", "LOCAL", "", "ok"]]
    : [["Model size", v ? (m.weights_bytes / 1e6).toFixed(1) : "—", "MB", "accent"], ["Parameters", v ? (m.parameters / 1e6).toFixed(1) : "—", "M"],
       ["Inference", ifps == null ? "—" : fmtNum(ifps, 1), "FPS"], ["Avg · 60", fmtMs(M.model.mean), "MS"],
       ["Objects", A ? String(A.instances.length) : "—", ""], ["Runs", "LOCAL", "", "ok"]];
  $("#prTiles").innerHTML = tiles.map(([k, val, u, c]) => `<dl class="pr-tile ${c ? "pr-tile--" + c : ""}"><dt>${k}</dt><dd>${esc(val)}${u ? `<small>${u}</small>` : ""}</dd></dl>`).join("");
  const hw = S.hardware;
  const be = m?.backend?.label || "";
  if (S.present === "portrait") {
    $("#prFoot").innerHTML = `<span><i class="dot"></i>On-device</span><span class="sep">/</span><span>${esc((hw?.cpu || "").toUpperCase())} · CPU</span><span class="sep">/</span><span>NO CLOUD</span><span class="sep">/</span>
      <span class="acc">${d ? `#${d.id} · E2E ${fmtMs(M.e2e.last)} MS` : "WAITING"}</span>`;
    return;
  }
  $("#prFoot").innerHTML = `<span><i class="dot"></i>On-device inference</span><span class="sep">/</span><span>${esc((hw?.cpu || "").toUpperCase())} · ${esc(be.toUpperCase())} · ${m?.threads || ""} THREADS</span>
    <span class="sep">/</span><span>LOCALHOST · NO CLOUD</span><span class="sep">/</span>
    <span class="acc">${d ? `FRAME #${d.id} · E2E ${fmtMs(M.e2e.last)} MS · ${S.source === "upload" ? "STILL IMAGE" : liveSource() ? "LIVE VIEW" : "SYNCED FRAME"}` : "WAITING FOR FRAMES"}</span>`;
}
let idleTimer = 0;
function idleControls() {
  const c = $("#prControls");
  c.classList.remove("is-idle");
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => c.classList.add("is-idle"), 2500);
}

// ----------------------------------------------------- capture outputs ----
function shot() {
  if (!S.display && !S.camOn) return toast("Nothing to capture yet");
  canvas.toBlob((b) => { download(b, `mirage-annotated-${stamp()}.png`); toast("Annotated frame saved"); }, "image/png");
}
function toggleRec() {
  if (S.rec) { S.rec.stop(); return; }
  if (!window.MediaRecorder) return toast("Recording not supported in this browser");
  const mime = ["video/mp4;codecs=avc1.640028", "video/mp4", "video/webm;codecs=vp9", "video/webm"].find((m) => MediaRecorder.isTypeSupported(m));
  const stream = canvas.captureStream(30);
  const rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 12_000_000 } : undefined);
  const chunks = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  rec.onstop = () => {
    const type = rec.mimeType || mime || "video/webm";
    download(new Blob(chunks, { type }), `mirage-annotated-${stamp()}.${type.includes("mp4") ? "mp4" : "webm"}`);
    for (const t of stream.getTracks()) t.stop();
    S.rec = null; updateButtons(); toast("Recording saved locally");
  };
  rec.start(1000);
  S.rec = rec; updateButtons(); toast("Recording annotated feed");
}
async function snapUI() {
  document.body.classList.add("is-capturing");
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: "browser" }, audio: false, preferCurrentTab: true, selfBrowserSurface: "include" });
    const v = document.createElement("video");
    v.srcObject = stream; v.muted = true; await v.play();
    await new Promise((r) => setTimeout(r, 400));
    const c = new OffscreenCanvas(v.videoWidth, v.videoHeight);
    c.getContext("2d").drawImage(v, 0, 0);
    for (const t of stream.getTracks()) t.stop();
    download(await c.convertToBlob({ type: "image/png" }), `mirage-dashboard-${stamp()}.png`);
    toast(`Dashboard saved · ${c.width}×${c.height}`);
  } catch { toast("Screen capture cancelled"); }
  finally { document.body.classList.remove("is-capturing"); }
}

// -------------------------------------------------------------- wiring ----
function bind() {
  document.addEventListener("click", (e) => {
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (act === "cam") startCamera();
    if (act === "upload") $("#fileInput").click();
  });
  $("#btnCam").onclick = () => (S.camOn ? stopCamera() : startCamera());
  $("#camSelect").onchange = (e) => startCamera(e.target.value);
  $("#btnUpload").onclick = () => $("#fileInput").click();
  $("#fileInput").onchange = (e) => { onUpload(e.target.files[0]); e.target.value = ""; };
  $("#btnPause").onclick = () => { S.paused = !S.paused; updateButtons(); updateMetricsUi(true); };
  $("#btnFreeze").onclick = toggleFreeze;
  $$("#modeSeg button").forEach((b) => (b.onclick = () => { clearInspection(); S.mode = b.dataset.mode; syncControls(); sendSettings(); renderPanels(); draw(); }));
  $$("#presetSeg button").forEach((b) => (b.onclick = () => applyPreset(b.dataset.preset)));
  $$("#viewSeg button").forEach((b) => (b.onclick = () => { S.view = b.dataset.view; syncControls(); draw(); updateMetricsUi(true); }));
  $("#confRange").oninput = (e) => { S.opts.conf = Number(e.target.value); $("#confOut").textContent = S.opts.conf.toFixed(2); sendSettings(); };
  $("#langSelect").onchange = (e) => { S.language = e.target.value; sendSettings(); };
  $("#segToggle").onchange = (e) => {
    const f = new Set(S.opts.fields); e.target.checked ? f.add("mask") : f.delete("mask");
    S.opts.fields = S.vocab ? S.vocab.fields.filter((x) => f.has(x)) : [...f];
    syncControls(); sendSettings();
  };
  $("#maskSelect").onchange = (e) => { S.opts.mask_format = e.target.value; syncControls(); sendSettings(); };
  $$("#layers input").forEach((i) => (i.onchange = () => { S.layers[i.dataset.layer] = i.checked; draw(); }));

  $("#maskOpacity").oninput = (e) => {
    S.layers.maskOpacity = Number(e.target.value) / 100;
    $("#maskOpacityOut").textContent = `${e.target.value}%`;
    draw();
  };
  bindSplit($("#body"), $("#panelDivider"), () => updateMetricsUi(true));
  $("#btnUnpin").onclick = clearInspection;

  $("#setSections").addEventListener("change", () => { S.opts.sections = $$("#setSections input").filter((i) => i.checked).map((i) => i.value); syncControls(); sendSettings(); });
  $("#setFields").addEventListener("change", () => { S.opts.fields = $$("#setFields input").filter((i) => i.checked).map((i) => i.value); syncControls(); sendSettings(); });
  const num = (id, key, int) => ($(id).onchange = (e) => { const v = e.target.value; S.opts[key] = v === "" ? null : int ? parseInt(v, 10) : Number(v); sendSettings(); });
  num("#setTextConf", "text_conf"); num("#setMaxObj", "max_objects", true); num("#setMaxText", "max_text_lines", true); num("#setMaxTok", "max_tokens", true);
  const tri = (id, key) => ($(id).onchange = (e) => { S.opts[key] = e.target.value === "" ? null : e.target.value === "true"; sendSettings(); });
  tri("#setNms", "nms"); tri("#setAgn", "agnostic_nms");
  $("#setRes").onchange = (e) => { S.capture.res = Number(e.target.value); reinfer(); };
  $("#setInterval").onchange = (e) => (S.capture.interval = Math.max(0, Number(e.target.value) || 0));
  $("#setInflight").onchange = (e) => (S.capture.inflight = Number(e.target.value));
  $("#setQuality").onchange = (e) => (S.capture.quality = Math.min(1, Math.max(0.5, Number(e.target.value) || 0.85)));
  $("#setStale").onchange = (e) => (S.capture.stale = Math.max(50, Number(e.target.value) || 500));
  $("#setCamRes").onchange = (e) => { S.capture.camRes = e.target.value; if (S.camOn) startCamera(); };
  $("#btnApplyForm").onclick = () => {
    try {
      const f = JSON.parse($("#setForm").value);
      if (!f || typeof f !== "object" || Array.isArray(f) || !Object.keys(f).length) throw new Error("form must be a non-empty object");
      S.form = f; S.formValid = true; $("#formMsg").textContent = "Applied. The engine validates it on the next frame.";
      sendSettings(true);
    } catch (e) { S.formValid = false; $("#formMsg").textContent = `Invalid JSON: ${e.message}`; }
  };
  $("#btnEditForm").onclick = () => openDrawer("settings");
  $("#btnSettings").onclick = () => openDrawer($("#settingsDrawer").hidden ? "settings" : null);
  $("#btnSettingsClose").onclick = () => openDrawer(null);
  $("#btnRaw").onclick = () => openDrawer($("#rawDrawer").hidden ? "raw" : null);
  $("#btnRawClose").onclick = () => openDrawer(null);
  $("#btnCopyJson").onclick = async () => { if (S.display) { await copyText(JSON.stringify(S.display.result, null, 2)); toast("JSON copied"); } };
  $("#btnDlJson").onclick = () => {
    if (!S.display) return;
    const d = S.display;
    const payload = { frame_id: d.id, source: d.src, received_at: new Date((d.msg.server_time || 0) * 1000).toISOString(), image: d.msg.image,
      options: d.msg.options, language: d.msg.language, timings_ms: d.msg.timings, result: d.result };
    download(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }), `mirage-frame-${d.id}-${stamp()}.json`);
  };
  $("#btnCopyText").onclick = async () => {
    const t = S.display?.A?.text || [];
    if (!t.length) return toast("No text in the current frame");
    await copyText(t.map((x) => x.string).join("\n")); toast(`Copied ${t.length} text region${t.length > 1 ? "s" : ""}`);
  };
  $("#btnClear").onclick = () => { M.reset(); updateMetricsUi(true); toast("Metrics cleared"); };
  $("#btnShot").onclick = shot;
  $("#btnRec").onclick = toggleRec;
  $("#btnPresent").onclick = () => enterPresent("landscape");
  $$("#prLayout button").forEach((b) => (b.onclick = () => enterPresent(b.dataset.layout)));
  $("#btnPrExit").onclick = exitPresent;
  $("#btnPrFull").onclick = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {});
  $("#btnPrSnap").onclick = snapUI;
  $("#presentHost").addEventListener("mousemove", idleControls);
  addEventListener("resize", () => { fitStage(); updateMetricsUi(true); });

  // Delegated events retain row DOM and scroll position during inspection.
  for (const container of [$("#objects"), $("#text"), $("#relations"), stageEls.objects, stageEls.text, stageEls.rel]) {
    const target = (e) => e.target.closest("[data-id], [data-text], [data-rel]");
    container.addEventListener("pointermove", (e) => hoverInspection(fromElement(target(e))));
    container.addEventListener("pointerleave", () => hoverInspection(null));
    container.addEventListener("focusin", (e) => hoverInspection(fromElement(target(e))));
    container.addEventListener("focusout", () => hoverInspection(null));
    container.addEventListener("click", (e) => { const el = target(e); if (el) pinInspection(fromElement(el)); });
    container.addEventListener("keydown", (e) => {
      if (!["Enter", " "].includes(e.key) || !target(e)) return;
      e.preventDefault(); e.stopPropagation(); pinInspection(fromElement(target(e)));
    });
  }
  const canvasItem = (e) => {
    if (liveSource()) return null; // Live overlays intentionally refer to an older frame.
    const hit = hitAnnotation(canvas, S.hits, e.clientX, e.clientY);
    return hit ? inspection(S.display?.A, S.display?.id, hit.kind, hit.key) : null;
  };
  canvas.addEventListener("pointermove", (e) => {
    const item = canvasItem(e);
    canvas.style.cursor = item ? "pointer" : "default";
    hoverInspection(item);
  });
  canvas.addEventListener("pointerleave", () => hoverInspection(null));
  canvas.addEventListener("click", (e) => { const item = canvasItem(e); if (item) pinInspection(item); });
  $$("#relView button").forEach((b) => (b.onclick = () => { S.relView = b.dataset.rv; $$("#relView button").forEach((x) => x.setAttribute("aria-pressed", String(x === b))); renderPanels(); }));

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && (S.pin || S.hover)) { e.preventDefault(); clearInspection(); return; }
    if (e.target.closest("input, textarea, select") || e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === " " && !e.target.closest("button, [role=button], [role=separator]")) { e.preventDefault(); $("#btnPause").click(); }
    else if (k === "f") toggleFreeze();
    else if (k === "s") e.shiftKey ? snapUI() : shot();
    else if (k === "r") toggleRec();
    else if (k === "p") S.present ? enterPresent(S.present === "landscape" ? "portrait" : "landscape") : enterPresent("landscape");
    else if (k === "escape" && S.present) exitPresent();
    else if (k === "1") applyPreset("performance");
    else if (k === "2") applyPreset("balanced");
    else if (k === "3") applyPreset("full");
    else if (k === "v") { const v = ["sync", "live", "clean"]; S.view = v[(v.indexOf(S.view) + 1) % 3]; syncControls(); draw(); }
    else if (k === "m") { const i = $('#layers input[data-layer="mirror"]'); i.checked = !i.checked; i.onchange(); }
  });
  addEventListener("beforeunload", () => stopCamera(false));
}

function toggleFreeze() {
  if (S.pin) {
    const wasAutomatic = S.inspectionFrozen;
    clearInspection();
    if (wasAutomatic) return;
  }
  S.hover = null; applySelection(); updateInspectionUi();
  if (S.source === "upload") {
    if (S.camOn) { S.source = "camera"; S.frozen = false; showState(null); }
    else { S.source = "none"; showState("off"); }
  } else if (S.camOn) {
    S.frozen = !S.frozen;
  }
  updateButtons(); draw(); updateMetricsUi(true);
}

function openDrawer(which) {
  $("#rawDrawer").hidden = which !== "raw";
  $("#settingsDrawer").hidden = which !== "settings";
  $("#btnRaw").setAttribute("aria-expanded", String(which === "raw"));
  $("#btnSettings").classList.toggle("is-active", which === "settings");
  if (which === "raw") renderRaw(true);
}

// ----------------------------------------------------------------- loop ----
function loop() {
  requestAnimationFrame(loop);
  const now = performance.now();
  pump(now);
  if (liveSource() && (S.videoDirty || now - vfcSeen > 200)) { S.videoDirty = false; draw(); }
  updateMetricsUi();
}

bind();
buildSettings();
renderPanels();
updateButtons();
showState("off");
loadStatus();
link.connect();
requestAnimationFrame(loop);
