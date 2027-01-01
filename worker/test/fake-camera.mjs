// Stands in for the ESP32, speaking the same protocol.
import WebSocket from "ws";
import { readdirSync, readFileSync } from "node:fs";

const dir = new URL("./frames/", import.meta.url);
export const frames = readdirSync(dir).sort().map((f) => readFileSync(new URL(f, dir)));

export function packFrame(jpeg, flags, at, age = 0) {
  const head = Buffer.alloc(8);
  head[0] = 1; head[1] = flags; head.writeUInt16LE(Math.round(age / 10), 2); head.writeUInt32LE(at >>> 0, 4);
  return Buffer.concat([head, jpeg]);
}
export function fakeCamera(base, token) {
  const ws = new WebSocket(`${base.replace(/^http/, "ws")}/ws/camera`, { headers: { Authorization: `Bearer ${token}` } });
  ws.lines = [];
  ws.on("message", (m, binary) => { if (!binary) ws.lines.push(m.toString()); });
  return new Promise((ok, no) => { ws.on("open", () => ok(ws)); ws.on("error", no); ws.on("unexpected-response", (_, r) => no(new Error(`HTTP ${r.statusCode}`))); });
}
