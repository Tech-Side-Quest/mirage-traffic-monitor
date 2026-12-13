// Local video input. The file is opened with an object URL, so the footage never
// leaves this browser tab: frames are decoded here and only JPEG frames go to the
// local backend on 127.0.0.1.

const once = (el, type) => new Promise((resolve, reject) => {
  const ok = () => { el.removeEventListener("error", bad); resolve(); };
  const bad = () => { el.removeEventListener(type, ok); reject(el.error || new Error("video error")); };
  el.addEventListener(type, ok, { once: true });
  el.addEventListener("error", bad, { once: true });
});
const hasVfc = typeof HTMLVideoElement !== "undefined" && "requestVideoFrameCallback" in HTMLVideoElement.prototype;

// Resolve with the metadata of the next frame the browser presents.
export function nextVideoFrame(video, timeoutMs = 250) {
  return new Promise((resolve) => {
    if (!hasVfc) return setTimeout(() => resolve({ mediaTime: video.currentTime }), 34);
    let done = false;
    const id = video.requestVideoFrameCallback((now, meta) => { done = true; resolve(meta); });
    setTimeout(() => { if (!done) { video.cancelVideoFrameCallback?.(id); resolve(null); } }, timeoutMs);
  });
}

// Load an uploaded video file into the <video> element and read its properties.
export async function loadVideo(file, video) {
  if (video.src?.startsWith("blob:")) URL.revokeObjectURL(video.src);
  video.muted = true;
  video.playsInline = true;
  video.src = URL.createObjectURL(file);           // local object URL: nothing is uploaded
  await once(video, "loadedmetadata");
  if (!video.videoWidth) throw new Error("this file has no video track the browser can decode");
  const fps = await measureFps(video);
  await seekTo(video, 0);
  return { name: file.name, bytes: file.size, type: file.type || "video", width: video.videoWidth, height: video.videoHeight,
           duration: video.duration, fps: fps ?? 30, fpsMeasured: fps != null };
}

// Browsers do not expose a video's frame rate. Play ~0.7 s muted and take the
// median gap between presented frames' media timestamps.
async function measureFps(video) {
  if (!hasVfc) return null;
  const times = [];
  const rate = video.playbackRate;
  video.playbackRate = 1;
  try { await video.play(); } catch { return null; }
  const t0 = performance.now();
  while (performance.now() - t0 < 700 && !video.ended) {
    const meta = await nextVideoFrame(video, 300);
    if (meta) times.push(meta.mediaTime);
  }
  video.pause();
  video.playbackRate = rate;
  const gaps = times.slice(1).map((t, i) => t - times[i]).filter((g) => g > 0.004 && g < 0.2).sort((a, b) => a - b);
  if (gaps.length < 5) return null;
  return 1 / gaps[Math.floor(gaps.length / 2)];
}

// Seek and wait until that frame is actually decoded and presented.
// Returns the presented frame's media timestamp when the browser reports it.
export async function seekTo(video, t) {
  const target = Math.max(0, Math.min(t, (video.duration || t) - 1e-3));
  if (Math.abs(video.currentTime - target) < 1e-4 && video.readyState >= 2) return video.currentTime;
  const presented = nextVideoFrame(video, 400);
  const seeked = once(video, "seeked");
  video.currentTime = target;
  await seeked;
  const meta = await presented;
  return meta?.mediaTime ?? video.currentTime;
}

// Draw the current video frame and encode it as the JPEG that Mirage will see.
const enc = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(2, 2) : null;
export async function grabFrame(video, maxSide = 1280, quality = 0.85) {
  const s = Math.min(1, maxSide / Math.max(video.videoWidth, video.videoHeight));
  const w = Math.round(video.videoWidth * s), h = Math.round(video.videoHeight * s);
  if (enc.width !== w || enc.height !== h) { enc.width = w; enc.height = h; }
  enc.getContext("2d").drawImage(video, 0, 0, w, h);
  return { blob: await enc.convertToBlob({ type: "image/jpeg", quality }), w, h };
}
