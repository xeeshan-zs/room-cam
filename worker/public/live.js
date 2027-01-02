import { $, forCam } from "./ui.js";

// One connection carries state updates and, while the live page is open, video frames.
export class Live extends EventTarget {
  constructor() {
    super();
    this.canvas = $("video");
    this.glow = $("glow").getContext("2d");
    this.ctx = this.canvas.getContext("2d");
    this.want = false;
    this.times = [];
    this.retry = 1000;
    document.addEventListener("visibilitychange", () => (document.hidden ? this.close() : this.open()));
    setInterval(() => this.tick(), 1000);
    setInterval(() => { if (this.ws?.readyState === 1) this.ws.send("state"); }, 15000);
    this.zoom();
  }

  open() {
    if (this.ws || !this.active || document.hidden) return;
    const ws = (this.ws = new WebSocket(`${location.origin.replace(/^http/, "ws")}${forCam("/ws/view")}`));
    ws.binaryType = "arraybuffer";
    ws.onopen = () => { this.retry = 1000; this.sendWant(); };
    ws.onmessage = (e) => (typeof e.data === "string" ? this.dispatchEvent(new CustomEvent("message", { detail: JSON.parse(e.data) })) : this.frame(e.data));
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.dispatchEvent(new Event("down"));
      this.timer = setTimeout(() => this.open(), this.retry);
      this.retry = Math.min(this.retry * 2, 15000);
    };
  }
  start() { this.active = true; this.open(); }
  stop() { this.active = false; this.close(); }
  close() {
    clearTimeout(this.timer);
    const ws = this.ws;
    this.ws = null;
    ws?.close();
    this.times = [];
  }
  show(on) { this.want = on; this.times = []; this.sendWant(); }
  sendWant() { if (this.ws?.readyState === 1) this.ws.send(this.want ? "live 1" : "live 0"); }

  async frame(buffer) {
    const ws = this.ws;
    this.last = new Blob([new Uint8Array(buffer, 4)], { type: "image/jpeg" });
    try {
      const bitmap = await createImageBitmap(this.last);
      if (this.canvas.width !== bitmap.width) { this.canvas.width = bitmap.width; this.canvas.height = bitmap.height; }
      this.ctx.drawImage(bitmap, 0, 0);
      // A few blurred squares of the picture become the light behind the glass. Blending slowly keeps it calm.
      this.glow.globalAlpha = this.lastAt ? 0.12 : 1;
      this.glow.drawImage(bitmap, 0, 0, 12, 9);
      $("glow").classList.add("on");
      bitmap.close();
      this.lastAt = Date.now();
      this.times.push(performance.now());
      if (this.times.length === 1) this.dispatchEvent(new Event("playing"));
    } catch { /* a damaged frame: wait for the next one */ }
    if (ws?.readyState === 1) ws.send("k");   // ready for another
  }

  tick() {
    const now = performance.now();
    this.times = this.times.filter((t) => now - t < 5000);
    const span = this.times.length > 1 ? (this.times.at(-1) - this.times[0]) / 1000 : 0;
    this.fps = span ? (this.times.length - 1) / span : 0;
    this.dispatchEvent(new Event("tick"));
  }

  // Pinch or double-tap to zoom, drag to look around.
  zoom() {
    const stage = $("stage"), points = new Map();
    let k = 1, x = 0, y = 0, pinch = 0, tapAt = 0;
    const draw = () => {
      const r = stage.getBoundingClientRect();
      k = Math.min(5, Math.max(1, k));
      x = Math.min(0, Math.max(r.width * (1 - k), x));
      y = Math.min(0, Math.max(r.height * (1 - k), y));
      this.canvas.style.transform = k === 1 ? "" : `translate(${x}px,${y}px) scale(${k})`;
      stage.classList.toggle("zoomed", k > 1);
    };
    const zoomAt = (cx, cy, next) => {
      const r = stage.getBoundingClientRect(), px = cx - r.left, py = cy - r.top;
      next = Math.min(5, Math.max(1, next));
      x = px - ((px - x) * next) / k; y = py - ((py - y) * next) / k; k = next; draw();
    };
    stage.addEventListener("pointerdown", (e) => {
      points.set(e.pointerId, e);
      if (points.size === 2) { const [a, b] = [...points.values()]; pinch = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY); stage.classList.add("zoomed"); }
      if (points.size === 1) {
        if (e.timeStamp - tapAt < 300) { zoomAt(e.clientX, e.clientY, k > 1 ? 1 : 2.5); tapAt = 0; } else tapAt = e.timeStamp;
      }
    });
    stage.addEventListener("pointermove", (e) => {
      const before = points.get(e.pointerId);
      if (!before) return;
      points.set(e.pointerId, e);
      if (points.size === 2) {
        const [a, b] = [...points.values()], d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
        if (pinch) zoomAt((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2, (k * d) / pinch);
        pinch = d;
      } else if (k > 1) { x += e.clientX - before.clientX; y += e.clientY - before.clientY; draw(); }
    });
    for (const type of ["pointerup", "pointercancel", "pointerleave"]) stage.addEventListener(type, (e) => { points.delete(e.pointerId); pinch = 0; draw(); });
    stage.addEventListener("wheel", (e) => { if (!e.ctrlKey && k === 1 && e.deltaY > 0) return; e.preventDefault(); zoomAt(e.clientX, e.clientY, k * (e.deltaY < 0 ? 1.2 : 1 / 1.2)); }, { passive: false });
  }
}
