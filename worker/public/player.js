import { $, h, icon, api, ask, attempt, clock, length, longDay, position, saveFile, size, stamp, toast } from "./ui.js";

const SPEEDS = [1, 2, 4, 8];

export class Player extends EventTarget {
  constructor() {
    super();
    this.box = $("player");
    this.speed = 1;
    this.box.addEventListener("close", () => this.stop());
    this.box.addEventListener("keydown", (e) => {
      if (e.target.matches("input")) return;
      if (e.key === " ") { e.preventDefault(); this.toggle(); }
      if (e.key === "ArrowLeft") this.seek(this.time - 5000);
      if (e.key === "ArrowRight") this.seek(this.time + 5000);
    });
  }

  // clips is the list in time order, so Previous and Next work.
  open(clip, clips) {
    this.stop();
    this.clip = clip;
    this.clips = clips;
    this.frames = [];
    this.time = 0;
    this.loaded = false;
    const token = (this.token = {});
    const i = clips.indexOf(clip);
    const button = (name, label, onclick, extra = {}) => h("button", { icon: name, onclick, ...extra }, label);

    this.canvas = h("canvas", { width: 640, height: 480 });
    this.note = h("p", { class: "stage-note" }, "Loading");
    this.range = h("input", { type: "range", min: 0, max: Math.max(1, clip.duration), value: 0, "aria-label": "Position", oninput: () => this.seek(Number(this.range.value)) });
    this.now = h("span", {}, "0:00");
    this.playButton = h("button", { class: "play", onclick: () => this.toggle() });
    this.star = button("star", clip.starred ? "Starred" : "Star", attempt(() => this.toggleStar()), { class: "star", "aria-pressed": String(!!clip.starred) });
    this.saveButton = button("save", "Save video", attempt(() => this.exportVideo()));

    this.box.replaceChildren(
      h("div", { class: "player-top" },
        h("div", {}, h("h2", {}, clock(clip.started)), h("p", {}, longDay(clip.started))),
        h("button", { class: "round", icon: "close", "aria-label": "Close", onclick: () => this.box.close() })),
      h("div", { class: "screen" }, this.canvas, this.note),
      h("div", { class: "controls" },
        h("div", { class: "scrub" }, this.now, this.range, h("span", {}, position(clip.duration))),
        h("div", { class: "transport" },
          h("button", { class: "round", icon: "prev", "aria-label": "Earlier recording", disabled: i <= 0, onclick: () => this.open(clips[i - 1], clips) }),
          h("button", { class: "speed", onclick: (e) => { this.speed = SPEEDS[(SPEEDS.indexOf(this.speed) + 1) % SPEEDS.length]; e.target.textContent = `${this.speed}×`; }, "aria-label": "Playback speed" }, `${this.speed}×`),
          this.playButton,
          h("button", { class: "speed", onclick: () => this.seek(this.time + 10000), "aria-label": "Skip 10 seconds" }, "+10 s"),
          h("button", { class: "round", icon: "next", "aria-label": "Later recording", disabled: i >= clips.length - 1, onclick: () => this.open(clips[i + 1], clips) }))),
      h("div", { class: "dock glass" }, this.star, this.saveButton,
        button("photo", "Save photo", attempt(() => this.savePhoto())),
        button("trash", "Delete", attempt(() => this.remove()))));
    if (!this.box.open) this.box.showModal();
    this.setPlaying(true);
    attempt(() => this.load(token))();
  }

  async load(token) {
    const { count } = await api(`/api/clips/${this.clip.id}/chunks`);
    for (let seq = 0; seq < count; seq++) {
      const res = await fetch(`/api/clips/${this.clip.id}/chunks/${seq}`);
      if (token !== this.token) return;
      if (!res.ok) throw new Error("Part of this recording couldn't be loaded.");
      const buffer = await res.arrayBuffer(), view = new DataView(buffer);
      for (let o = 0; o + 8 <= buffer.byteLength;) {
        const bytes = view.getUint32(o, true), at = view.getUint32(o + 4, true);
        this.frames.push({ at, blob: new Blob([new Uint8Array(buffer, o + 8, bytes)], { type: "image/jpeg" }) });
        o += 8 + bytes;
      }
      if (seq === 0) { this.note.textContent = ""; this.lastTick = performance.now(); this.loop(token); }
    }
    this.loaded = true;
    if (!count) this.note.textContent = "Still recording. Open it again in a few seconds.";
  }

  loop(token) {
    if (token !== this.token) return;
    const now = performance.now();
    if (this.playing) {
      const ready = this.frames.at(-1)?.at ?? 0;
      this.time += (now - this.lastTick) * this.speed;
      if (this.time >= ready) {
        this.time = ready;                       // wait here if more is still loading
        if (this.loaded) this.setPlaying(false);
      }
      this.draw();
    }
    this.lastTick = now;
    requestAnimationFrame(() => this.loop(token));
  }

  frameAt(t) {
    let lo = 0, hi = this.frames.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (this.frames[mid].at <= t) lo = mid; else hi = mid - 1; }
    return this.frames[lo];
  }

  async draw() {
    this.range.value = this.time;
    this.range.style.setProperty("--at", `${(this.time / Math.max(1, this.clip.duration)) * 100}%`);
    this.now.textContent = position(this.time);
    const frame = this.frameAt(this.time);
    if (!frame || frame === this.shown || this.drawing) return;
    this.drawing = true;
    this.shown = frame;
    const canvas = this.canvas;
    try {
      const bitmap = await createImageBitmap(frame.blob);
      canvas.width = bitmap.width; canvas.height = bitmap.height;
      canvas.getContext("2d").drawImage(bitmap, 0, 0);
      bitmap.close();
    } catch { /* damaged frame */ }
    this.drawing = false;
    if (!this.playing && this.frameAt(this.time) !== frame) this.draw();
  }

  seek(t) { this.time = Math.min(Math.max(0, t), this.frames.at(-1)?.at ?? 0); this.draw(); }
  toggle() {
    if (!this.playing && this.loaded && this.time >= (this.frames.at(-1)?.at ?? 0)) this.time = 0;
    this.setPlaying(!this.playing);
  }
  setPlaying(on) {
    this.playing = on;
    this.playButton.replaceChildren(icon(on ? "pause" : "play"));
    this.playButton.setAttribute("aria-label", on ? "Pause" : "Play");
  }
  stop() { this.token = null; this.playing = false; this.frames = []; this.shown = null; }

  async toggleStar() {
    const starred = !this.clip.starred;
    await api(`/api/clips/${this.clip.id}`, "PATCH", { starred });
    this.clip.starred = +starred;
    this.star.setAttribute("aria-pressed", String(starred));
    this.star.lastChild.textContent = starred ? "Starred" : "Star";
    toast(starred ? "Starred. It won't be deleted automatically." : "Star removed");
    this.dispatchEvent(new Event("changed"));
  }

  async savePhoto() {
    const frame = this.frameAt(this.time);
    if (frame) await saveFile(frame.blob, `room_${stamp(this.clip.started + frame.at)}.jpg`);
  }

  async remove() {
    if (!(await ask("Delete this recording?", `${clock(this.clip.started)}, ${length(this.clip.duration)}. This can't be undone.`, "Delete"))) return;
    await api(`/api/clips/${this.clip.id}`, "DELETE");
    this.box.close();
    toast("Recording deleted");
    this.dispatchEvent(new Event("changed"));
  }

  // Turns the saved pictures into a normal MP4, on this device.
  async exportVideo() {
    if (!this.loaded) throw new Error("Wait until the recording has loaded.");
    if (!("VideoEncoder" in window)) throw new Error("This browser can't make MP4 files. Try Chrome.");
    const { clip, frames } = this, label = this.saveButton.lastChild;
    this.saveButton.disabled = true;
    try {
      // The camera changes picture size with its Wi-Fi, so draw every frame at one size.
      const width = 640, height = 480, page = new OffscreenCanvas(width, height), pen = page.getContext("2d");
      const config = { codec: "avc1.42001f", width, height, bitrate: 2_000_000, framerate: 5 };
      if (!(await VideoEncoder.isConfigSupported(config)).supported) throw new Error("This device can't make MP4 files.");
      const { Muxer, ArrayBufferTarget } = await import("./vendor/mp4-muxer.mjs");
      const muxer = new Muxer({ target: new ArrayBufferTarget(), video: { codec: "avc", width, height }, fastStart: "in-memory", firstTimestampBehavior: "offset" });
      let failed;
      const encoder = new VideoEncoder({ output: (c, m) => muxer.addVideoChunk(c, m), error: (e) => (failed = e) });
      encoder.configure(config);
      let lastAt = -1;
      for (let i = 0; i < frames.length; i++) {
        if (failed) throw failed;
        const { at, blob } = frames[i];
        if (at <= lastAt) continue;
        let bitmap;
        try { bitmap = await createImageBitmap(blob); } catch { continue; }
        const next = frames[i + 1]?.at ?? at + 200;
        pen.drawImage(bitmap, 0, 0, width, height);
        const frame = new VideoFrame(page, { timestamp: at * 1000, duration: Math.max(1, next - at) * 1000 });
        encoder.encode(frame, { keyFrame: i % 25 === 0 });
        frame.close(); bitmap.close();
        lastAt = at;
        label.textContent = `${Math.round((i / frames.length) * 100)}%`;
        while (encoder.encodeQueueSize > 10) await new Promise((r) => setTimeout(r, 10));
      }
      await encoder.flush();
      if (failed) throw failed;
      muxer.finalize();
      const blob = new Blob([muxer.target.buffer], { type: "video/mp4" });
      await saveFile(blob, `room_${stamp(clip.started)}.mp4`);
      toast(`Video ready, ${size(blob.size)}`);
    } finally {
      this.saveButton.disabled = false;
      label.textContent = "Save video";
    }
  }
}
