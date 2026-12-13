// Feeds video frames to Mirage through the existing local WebSocket (/ws) and
// returns each result together with the exact frame it was computed on.
//   accurate: seek to every analysed frame in order and wait for its result,
//             so no frame in the plan is ever skipped and timestamps stay exact;
//   preview:  play the video and send the newest frame whenever Mirage is free;
//             frames that arrive while it is busy are skipped and counted.
import { packFrame } from "../link.js";
import { seekTo, grabFrame, nextVideoFrame } from "./video.js";

export class AnalysisRunner {
  constructor(link, video) {
    this.link = link;
    this.video = video;
    this.pending = new Map();   // frame id -> { resolve, reject, tSend }
    this.seq = 0;
    this.running = false;
  }

  // Called by the page for every message from the backend.
  onMessage(msg) {
    const id = msg.frame?.id;
    const p = id != null && this.pending.get(id);
    if (!p) return false;
    this.pending.delete(id);
    if (msg.type === "result") p.resolve({ ...msg, tRecv: performance.now(), rttMs: performance.now() - p.tSend });
    else p.reject(new Error(msg.type === "dropped" ? "frame dropped by the backend" : msg.message || "inference error"));
    return true;
  }

  failAll(reason) {
    for (const p of this.pending.values()) p.reject(new Error(reason));
    this.pending.clear();
  }

  // Send one JPEG frame to Mirage and wait for its result.
  async infer(blob, header) {
    const id = ++this.seq;
    const buf = await blob.arrayBuffer();
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, tSend: performance.now() });
      if (!this.link.sendBinary(packFrame({ ...header, id, src: "video" }, buf))) {
        this.pending.delete(id);
        reject(new Error("backend not connected"));
      }
      setTimeout(() => { if (this.pending.delete(id)) reject(new Error("inference timed out")); }, 30000);
    });
  }

  async #analyseFrame(frame, mediaTime, opts, extra = {}) {
    const t0 = performance.now();
    const { blob, w, h } = await grabFrame(this.video, opts.maxSide, opts.quality);
    const tEnc = performance.now();
    const msg = await this.infer(blob, { frame, t: mediaTime });
    return { frame, t: mediaTime, blob, w, h, result: msg.result, timings: msg.timings, system: msg.system,
             wall: { encodeMs: tEnc - t0, rttMs: msg.rttMs, ...extra } };
  }

  // Accurate mode: frames start, start+step, ... in order. onSample must be synchronous.
  async runAccurate({ fps, totalFrames, startFrame = 0, step = 1, ...opts }, onSample) {
    this.running = true;
    try {
      for (let frame = startFrame; frame < totalFrames && this.running; frame += step) {
        const t0 = performance.now();
        const mediaTime = await seekTo(this.video, (frame + 0.5) / fps);   // mid-frame: lands on frame `frame`
        const tSeek = performance.now();
        if (!this.running) break;
        const s = await this.#analyseFrame(frame, mediaTime, opts, { seekMs: tSeek - t0 });
        s.wall.totalMs = performance.now() - t0;
        onSample(s);
      }
    } finally { this.running = false; }
  }

  // Preview mode: real-time playback, newest frame whenever Mirage is free.
  async runPreview({ fps, rate = 1, lastT = -1, ...opts }, onSample) {
    this.running = true;
    const v = this.video;
    v.playbackRate = rate;
    let lastFrame = lastT >= 0 ? Math.round(lastT * fps) : null;
    try {
      await v.play();
      while (this.running && !v.paused && !v.ended) {
        const meta = await nextVideoFrame(v, 500);
        if (!meta || !this.running) continue;
        const frame = Math.round(meta.mediaTime * fps);
        if (lastFrame !== null && frame <= lastFrame) continue;
        const skipped = lastFrame === null ? frame : frame - lastFrame - 1;
        const t0 = performance.now();
        const s = await this.#analyseFrame(frame, meta.mediaTime, opts, { skippedBefore: skipped });
        s.wall.totalMs = performance.now() - t0;
        lastFrame = frame;
        onSample(s);
      }
    } finally {
      this.running = false;
      v.pause();
    }
  }

  stop() { this.running = false; }
}
