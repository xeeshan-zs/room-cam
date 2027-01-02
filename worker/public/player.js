import { $, h, icon, api, attempt, clock, longDay, position, saveFile, size, stamp, toast } from "./ui.js";
import { download, loadFrames, makeVideo } from "./video.js";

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
    this.saveButton = button("save", "Download", attempt(() => this.exportVideo()));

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
    const count = await loadFrames(this.clip.id, (frames) => {
      const first = !this.frames.length;
      this.frames.push(...frames);
      if (first) { this.note.textContent = ""; this.lastTick = performance.now(); this.loop(token); }
    }, () => token === this.token);
    if (token !== this.token) return;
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
    await api("/api/clips/bulk", "POST", { action: "trash", ids: [this.clip.id] });
    this.box.close();
    toast("Moved to trash. You can restore it for 7 days.");
    this.dispatchEvent(new Event("changed"));
  }

  async exportVideo() {
    if (!this.loaded) throw new Error("Wait until the recording has loaded.");
    const { clip, frames } = this, label = this.saveButton.lastChild;
    this.saveButton.disabled = true;
    try {
      const blob = await makeVideo(frames, (pct) => (label.textContent = `${pct}%`));
      download(blob, clip.started);
      toast(`Downloaded, ${size(blob.size)}`);
    } finally {
      this.saveButton.disabled = false;
      label.textContent = "Download";
    }
  }
}
