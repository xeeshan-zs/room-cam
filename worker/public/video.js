// Loads a recording and turns its saved pictures into a normal MP4, on this device.
import { api, forCam, h, stamp } from "./ui.js";

// Calls onFrames with each part as it arrives. Stops early once stillWanted() is false.
export async function loadFrames(id, onFrames, stillWanted = () => true) {
  const { count } = await api(`/api/clips/${id}/chunks`);
  for (let seq = 0; seq < count; seq++) {
    const res = await fetch(forCam(`/api/clips/${id}/chunks/${seq}`));
    if (!stillWanted()) return count;
    if (!res.ok) throw new Error("Part of this recording couldn't be loaded.");
    const buffer = await res.arrayBuffer(), view = new DataView(buffer), frames = [];
    for (let o = 0; o + 8 <= buffer.byteLength;) {
      const bytes = view.getUint32(o, true), at = view.getUint32(o + 4, true);
      frames.push({ at, blob: new Blob([new Uint8Array(buffer, o + 8, bytes)], { type: "image/jpeg" }) });
      o += 8 + bytes;
    }
    onFrames(frames);
  }
  return count;
}

export async function makeVideo(frames, progress) {
  if (!("VideoEncoder" in window)) throw new Error("This browser can't make MP4 files. Try Chrome.");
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
    progress(Math.round((i / frames.length) * 100));
    while (encoder.encodeQueueSize > 10) await new Promise((r) => setTimeout(r, 10));
  }
  await encoder.flush();
  if (failed) throw failed;
  muxer.finalize();
  return new Blob([muxer.target.buffer], { type: "video/mp4" });
}

// Straight to the phone's Downloads, not the share sheet.
export function download(blob, started) {
  const url = URL.createObjectURL(blob);
  h("a", { href: url, download: `room_${stamp(started)}.mp4` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
