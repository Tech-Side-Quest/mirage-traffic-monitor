// WebSocket link to the local backend with automatic reconnection.
export class Link {
  constructor(url, handlers) {
    this.url = url;
    this.h = handlers;
    this.ws = null;
    this.backoff = 500;
    this.state = "idle";
    this.timer = 0;
  }
  connect() {
    clearTimeout(this.timer);
    this.state = "connecting";
    this.h.state?.(this.state);
    let ws;
    try { ws = new WebSocket(this.url); } catch { return this.retry(); }
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    ws.onopen = () => { this.backoff = 500; this.state = "open"; this.h.state?.(this.state); this.h.open?.(); };
    ws.onmessage = (ev) => {
      const tRecv = performance.now();
      if (typeof ev.data !== "string") return;
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      this.h.message?.(msg, tRecv);
    };
    ws.onclose = () => { if (this.ws === ws) { this.state = "closed"; this.h.state?.(this.state); this.h.close?.(); this.retry(); } };
    ws.onerror = () => { try { ws.close(); } catch {} };
  }
  retry() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.connect(), this.backoff);
    this.backoff = Math.min(this.backoff * 1.7, 5000);
  }
  get open() { return this.ws && this.ws.readyState === WebSocket.OPEN; }
  sendJSON(obj) { if (this.open) this.ws.send(JSON.stringify(obj)); }
  sendBinary(buf) { if (this.open) { this.ws.send(buf); return true; } return false; }
  get buffered() { return this.ws ? this.ws.bufferedAmount : 0; }
}

const enc = new TextEncoder();
export function packFrame(header, bytes) {
  const h = enc.encode(JSON.stringify(header));
  const out = new Uint8Array(4 + h.length + bytes.byteLength);
  new DataView(out.buffer).setUint32(0, h.length, true);
  out.set(h, 4);
  out.set(new Uint8Array(bytes), 4 + h.length);
  return out.buffer;
}
