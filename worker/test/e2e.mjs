// Runs the real Worker locally with a fake camera and a fake Telegram.  npm test
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { fakeCamera, frames, packFrame } from "./fake-camera.mjs";
import { isArmed, msToNextSwitch } from "../src/schedule.js";

const PORT = 8799, BASE = `http://127.0.0.1:${PORT}`;
const PASSWORD = "test-password-only", TOKEN = "test-camera-token-0123456789";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) { const v = await fn(); if (v) return v; }
  throw new Error(`Timed out: ${what}`);
}
const step = async (name, fn) => { await fn(); console.log(`ok  ${name}`); };

const telegram = [];
const bot = http.createServer((req, res) => {
  const parts = [];
  req.on("data", (d) => parts.push(d)).on("end", () => { telegram.push({ url: req.url, body: Buffer.concat(parts).toString("latin1") }); res.end(JSON.stringify(req.url.endsWith("getUpdates") ? { ok: true, result: [{ message: { chat: { id: 77, type: "private", first_name: "Test" } } }] } : {})); });
}).listen(8798);

const pushes = [];
let pushStatus = 201;
const pushService = http.createServer((req, res) => { pushes.push({ url: req.url, headers: req.headers }); res.statusCode = pushStatus; res.end(); }).listen(8797);
const PHONE = "http://127.0.0.1:8797/phone-1";

const store = mkdtempSync(join(tmpdir(), "room-"));
const vars = { VIEW_PASSWORD: PASSWORD, CAMERA_TOKEN: TOKEN, TELEGRAM_BOT_TOKEN: "1:test", TELEGRAM_CHAT_ID: "5", TELEGRAM_API: "http://127.0.0.1:8798", PUSH_TEST_ORIGIN: "http://127.0.0.1:8797" };
const server = spawn("npx", ["wrangler", "dev", "--port", PORT, "--persist-to", store, ...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`])],
  { shell: process.platform === "win32", detached: process.platform !== "win32", env: { ...process.env, CI: "1" } });
let log = "";
server.stdout.on("data", (d) => (log += d)); server.stderr.on("data", (d) => (log += d));

let cookie = "";
const call = (path, method = "GET", body, headers = {}) => fetch(BASE + path, {
  method, body: body && JSON.stringify(body), headers: { Cookie: cookie, ...(method === "GET" ? {} : { Origin: BASE }), ...headers } });
const state = async () => (await call("/api/state")).json();
const clips = async () => (await call("/api/clips")).json();

let failed = false;
try {
  await step("schedule handles midnight and time zones", () => {
    const s = { mode: "auto", start: "23:00", end: "07:00", tz: "Asia/Karachi" };
    assert.equal(isArmed(s, Date.UTC(2027, 0, 1, 18, 0)), true);    // 23:00 local
    assert.equal(isArmed(s, Date.UTC(2027, 0, 1, 1, 59)), true);    // 06:59
    assert.equal(isArmed(s, Date.UTC(2027, 0, 1, 2, 0)), false);    // 07:00
    assert.equal(isArmed(s, Date.UTC(2027, 0, 1, 17, 59)), false);  // 22:59
    assert.equal(msToNextSwitch(s, Date.UTC(2027, 0, 1, 17, 59)), 60000);
  });
  await until(() => fetch(BASE).then((r) => r.ok, () => false), "server start", 60000);

  await step("nothing is open without logging in", async () => {
    for (const p of ["/api/state", "/api/clips", "/api/clips/1/thumb", "/api/push/key", "/api/push/latest"]) assert.equal((await call(p)).status, 401, p);
    assert.equal((await call("/api/record", "POST", { on: true })).status, 401);
    await assert.rejects(fakeCamera(BASE, "wrong-token"), /401/);
  });
  await step("login works, and other sites can't use it", async () => {
    assert.equal((await call("/api/login", "POST", { password: "nope" })).status, 401);
    const res = await call("/api/login", "POST", { password: PASSWORD });
    assert.equal(res.status, 200);
    const set = res.headers.get("set-cookie");
    for (const flag of ["HttpOnly", "Secure", "SameSite=Strict"]) assert.ok(set.includes(flag));
    cookie = set.split(";")[0];
    assert.equal((await call("/api/state")).status, 200);
    assert.equal((await call("/api/record", "POST", { on: true }, { Origin: "https://evil.example" })).status, 403);
    const forged = cookie; cookie = `session=${Date.now() + 1e9}.${"0".repeat(64)}`;
    assert.equal((await call("/api/state")).status, 401);
    cookie = forged;
  });

  let cam = await fakeCamera(BASE, TOKEN);
  await step("camera gets its settings and answers pings", async () => {
    await until(() => cam.lines.some((l) => l.startsWith("C 0 0 3 0 0 14 ")), "settings line");
    cam.send("ping");
    await until(() => cam.lines.includes("pong"), "pong");
    cam.send("S -50 100 48 20");
    await until(async () => (await state()).health?.rssi === -50, "health");
    assert.equal((await state()).online, true);
  });

  const viewer = new WebSocket(`${BASE.replace("http", "ws")}/ws/view`, { headers: { Cookie: cookie, Origin: BASE } });
  const got = [];
  let pushed = 0;
  viewer.on("message", (m, binary) => { if (binary) got.push(m); else if (JSON.parse(m).type === "state") pushed++; });
  await new Promise((r) => viewer.on("open", r));
  await step("live video reaches the viewer, and slow viewers skip frames", async () => {
    const had = pushed;
    viewer.send("state");
    await until(() => pushed > had, "state on request");
    viewer.send("live 1");
    await until(() => cam.lines.at(-1).startsWith("C 1 "), "live on");
    for (let i = 0; i < 6; i++) cam.send(packFrame(frames[i], 2, 1000 + i * 200));
    await until(() => got.length === 3, "three frames");
    await sleep(200);
    assert.equal(got.length, 3);
    assert.deepEqual(got[0].subarray(4), frames[0]);
    for (let i = 0; i < 3; i++) viewer.send("k");
    await sleep(100);
    cam.send(packFrame(frames[6], 2, 3000));
    await until(() => got.length === 4, "next frame");
    assert.equal((await clips()).length, 0);
  });

  await step("movement is ignored while guarding is off", async () => {
    cam.send(packFrame(frames[0], 1 | 4, 4000));
    await sleep(200);
    assert.equal((await clips()).length, 0);
    assert.equal(telegram.length, 0);
  });

  await step("movement is saved with the seconds before it, and sends one alert", async () => {
    assert.equal((await call("/api/settings", "PATCH", { mode: "on", tz: "Asia/Karachi" })).status, 200);
    await until(() => cam.lines.at(-1).startsWith("C 1 1 "), "armed");
    for (let i = 0; i < 5; i++) cam.send(packFrame(frames[i], 1, 10000 + i * 200, 1000 - i * 200));
    cam.send(packFrame(frames[5], 1 | 2 | 4, 11000));
    for (let i = 6; i < 40; i++) cam.send(packFrame(frames[i], 1 | 2, 10000 + i * 200));
    cam.send("M 0");
    const [clip] = await until(async () => { const c = await clips(); return c[0]?.frames === 40 && c; }, "clip");
    assert.equal(clip.duration, 39 * 200);
    assert.equal(clip.kind, "motion");
    await until(() => telegram.length === 1, "alert");
    assert.match(telegram[0].url, /sendPhoto$/);
    const thumb = Buffer.from(await (await call(`/api/clips/${clip.id}/thumb`)).arrayBuffer());
    assert.deepEqual(thumb, frames[5]);
    const { count } = await (await call(`/api/clips/${clip.id}/chunks`)).json();
    let n = 0;
    for (let s = 0; s < count; s++) {
      const b = Buffer.from(await (await call(`/api/clips/${clip.id}/chunks/${s}`)).arrayBuffer());
      for (let o = 0; o < b.length; n++) { const len = b.readUInt32LE(o); assert.equal(b.readUInt32LE(o + 4), n * 200); assert.deepEqual(b.subarray(o + 8, o + 8 + len), frames[n]); o += 8 + len; }
    }
    assert.equal(n, 40);
    assert.equal((await state()).storage.used, clip.bytes);
    cam.send(packFrame(frames[1], 1 | 4, 60000)); cam.send("M 0");
    await until(async () => (await clips()).length === 2, "second clip");
    await sleep(200);
    assert.equal(telegram.length, 1, "the cooldown should hold the second alert");
  });

  await step("manual recording, star and delete", async () => {
    await call("/api/settings", "PATCH", { mode: "off" });
    await call("/api/record", "POST", { on: true });
    for (let i = 0; i < 10; i++) cam.send(packFrame(frames[i], 2, 90000 + i * 200));
    await sleep(1500);            // a slow CI machine needs time to take them all in
    await sleep(200);
    await call("/api/record", "POST", { on: false });
    const list = await clips();
    assert.equal(list[0].kind, "manual");
    assert.equal(list[0].frames, 10);
    await call(`/api/clips/${list[0].id}`, "PATCH", { starred: true });
    assert.equal((await clips())[0].starred, 1);
    const id = list[0].id, bulk = (action, ids = [id]) => call("/api/clips/bulk", "POST", { action, ids });
    const find = async () => (await clips()).find((c) => c.id === id);
    await call(`/api/clips/${id}`, "DELETE");
    assert.ok((await find()).deleted > 0, "delete moves it to the trash");
    assert.equal((await call(`/api/clips/${id}/chunks/0`)).status, 200);
    await bulk("restore");
    assert.equal((await find()).deleted, 0);
    assert.equal((await (await bulk("delete")).json()).done, 0, "only the trash can be deleted for good");
    for (const bad of [["x", [id]], ["trash", []], ["trash", ["1"]], ["trash", "1"]]) assert.equal((await bulk(...bad)).status, 400);
    const all = (await clips()).map((c) => c.id);
    assert.equal((await (await bulk("trash", all)).json()).done, 3);
    assert.equal((await (await bulk("restore", all)).json()).done, 3);
    await bulk("trash");
    await bulk("delete");
    assert.equal((await clips()).length, 2);
    assert.equal((await call(`/api/clips/${id}/chunks/0`)).status, 404);
  });

  await step("turning the camera off stops everything, and it comes back on", async () => {
    await call("/api/settings", "PATCH", { mode: "on", power: false });
    await until(() => /^C 0 0 .* 0$/.test(cam.lines.at(-1)), "off line");
    const before = (await clips()).length, seen = got.length;
    viewer.send("k"); viewer.send("k"); viewer.send("k");
    cam.send(packFrame(frames[0], 1 | 2 | 4, 200000));
    await sleep(200);
    assert.equal(got.length, seen);
    assert.equal((await clips()).length, before);
    assert.equal((await state()).armed, false);
    assert.equal((await call("/api/record", "POST", { on: true })).status, 409);
    await call("/api/settings", "PATCH", { mode: "off", power: true });
    await until(() => /^C 1 0 .* 1$/.test(cam.lines.at(-1)), "on line");
  });

  await step("the Telegram chat can be connected from the app", async () => {
    assert.deepEqual(await (await call("/api/telegram/find", "POST", {})).json(), { id: "77", name: "Test" });
    assert.equal((await call("/api/telegram/connect", "POST", { id: "x" })).status, 400);
    assert.equal((await call("/api/telegram/connect", "POST", { id: "77" })).status, 200);
    assert.equal((await call("/api/alert-test", "POST", {})).status, 200);
    assert.match(telegram.at(-1).body, /name="chat_id"\r\n\r\n77/);
  });

  await step("phone notifications are signed, work without Telegram, and forget dead phones", async () => {
    const push = (action, endpoint = PHONE) => call(`/api/push/${action}`, "POST", { endpoint });
    for (const bad of ["https://evil.example/x", "http://fcm.googleapis.com/x", 5]) assert.equal((await push("on", bad)).status, 400);
    assert.equal((await push("test")).status, 409);
    assert.equal((await push("on")).status, 200);
    assert.equal((await push("test")).status, 200);
    const { key } = await (await call("/api/push/key")).json();
    const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(pushes[0].headers.authorization);
    assert.equal(k, key);
    const [head, claims, signature] = jwt.split(".");
    const publicKey = await crypto.subtle.importKey("raw", Buffer.from(key, "base64url"), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    assert.ok(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, publicKey, Buffer.from(signature, "base64url"), Buffer.from(`${head}.${claims}`)));
    assert.equal(JSON.parse(Buffer.from(claims, "base64url")).aud, "http://127.0.0.1:8797");

    await call("/api/settings", "PATCH", { mode: "on", cooldown: 0, alerts: false });
    const sent = telegram.length;
    cam.send(packFrame(frames[0], 1 | 4, 300000)); cam.send("M 0");
    await until(() => pushes.length === 2, "motion push");
    assert.equal(telegram.length, sent, "Telegram photo is switched off");
    const latest = await (await call("/api/push/latest")).json();
    assert.match(latest.text, /^Something moved/);
    assert.equal((await call(latest.image)).status, 200);
    await call("/api/settings", "PATCH", { mode: "off", cooldown: 2, alerts: true });

    pushStatus = 410;
    assert.equal((await push("test")).status, 502);
    assert.equal((await push("test")).status, 409, "a gone phone is removed");
    pushStatus = 201;
    await push("on");
  });

  await step("bad settings are refused", async () => {
    for (const bad of [{ mode: "x" }, { sensitivity: 9 }, { start: "25:00" }, { tz: "Mars/Base" }, { mask: "zz" }, { __proto__x: 1 }, { keepDays: 0 }]) {
      assert.equal((await call("/api/settings", "PATCH", bad)).status, 400, JSON.stringify(bad));
    }
  });

  await step("a dropped camera shows as offline, and a new one takes over", async () => {
    cam.terminate();
    await until(async () => !(await state()).online, "offline");
    cam = await fakeCamera(BASE, TOKEN);
    const newer = await fakeCamera(BASE, TOKEN);
    await until(() => cam.readyState >= WebSocket.CLOSING, "old one closed");
    newer.lines.length = 0;
    await call("/api/settings", "PATCH", { sensitivity: 4 });
    await until(() => newer.lines.some((l) => l.startsWith("C 1 0 4 ")), "settings reach the new one");
    await until(async () => (await state()).online, "online");
    newer.close();
  });

  await step("the password can be changed, and other devices are logged out", async () => {
    const old = cookie, next = "a-brand-new-password";
    assert.equal((await call("/api/password", "POST", { current: "wrong", next })).status, 403);
    assert.equal((await call("/api/password", "POST", { current: PASSWORD, next: "short" })).status, 400);
    const res = await call("/api/password", "POST", { current: PASSWORD, next });
    assert.equal(res.status, 200);
    cookie = res.headers.get("set-cookie").split(";")[0];
    assert.equal((await call("/api/state")).status, 200);
    assert.equal((await call("/api/push/test", "POST", { endpoint: PHONE })).status, 409, "other phones stop getting alerts");
    const fresh = cookie; cookie = old;
    assert.equal((await call("/api/state")).status, 401, "the old session should stop working");
    assert.equal((await call("/api/login", "POST", { password: PASSWORD })).status, 401, "the old password too");
    assert.equal((await call("/api/login", "POST", { password: next })).status, 200);
    cookie = fresh;
  });

  await step("invited accounts work once, and can't touch the camera or other accounts", async () => {
    const mine = cookie, post = (path, body) => call(path, "POST", body);
    const { token } = await (await post("/api/users", { email: "Friend@Example.test" })).json();
    assert.equal((await post("/api/users", { email: "friend@example.test" })).status, 400);
    cookie = "";
    assert.deepEqual(await (await post("/api/link", { token })).json(), { email: "friend@example.test", username: null });
    assert.equal((await post("/api/join", { token, username: "admin", password: "friend-password-1" })).status, 400);
    assert.equal((await post("/api/join", { token, username: "friend", password: "short" })).status, 400);
    const both = await Promise.all([1, 2].map(() => post("/api/join", { token, username: "friend", password: "friend-password-1" })));
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 410], "a link works once, even when sent twice at once");
    assert.equal((await post("/api/link", { token })).status, 410);
    const login = await post("/api/login", { user: "FRIEND@example.test", password: "friend-password-1" });
    assert.equal(login.status, 200, "email works as well as username");
    cookie = login.headers.get("set-cookie").split(";")[0];
    assert.deepEqual(await (await call("/api/me")).json(), { id: 1, username: "friend", email: "friend@example.test", admin: false });
    for (const [method, path] of [["GET", "/api/state"], ["GET", "/api/clips"], ["GET", "/api/clips/1/thumb"], ["GET", "/api/clips/1/chunks/0"],
      ["DELETE", "/api/clips/1"], ["PATCH", "/api/clips/1"], ["POST", "/api/clips/bulk"], ["PATCH", "/api/settings"], ["POST", "/api/record"],
      ["POST", "/api/telegram/find"], ["POST", "/api/telegram/connect"], ["POST", "/api/alert-test"],
      ["GET", "/api/users"], ["POST", "/api/users"], ["DELETE", "/api/users/1"], ["POST", "/api/users/1/link"]]) {
      assert.equal((await call(path, method, method === "GET" ? undefined : {})).status, 403, `${method} ${path}`);
    }
    await assert.rejects(new Promise((ok, no) => {
      const ws = new WebSocket(`${BASE.replace("http", "ws")}/ws/view`, { headers: { Cookie: cookie, Origin: BASE } });
      ws.on("open", ok); ws.on("error", no);
    }), /403/);

    // Their own camera: separate recordings, and closed to everyone else, admin included.
    const added = await (await post("/api/cameras", { name: "Shop", tz: "Asia/Karachi" })).json();
    const q = `?cam=${added.id}`;
    assert.equal(added.token, undefined);
    const pairFor = async (id) => (await (await post(`/api/cameras/${id}/pair`, {})).json()).code;
    // A board sends no cookie and no origin.
    const swap = (code) => fetch(`${BASE}/api/pair`, { method: "POST", body: JSON.stringify({ code }) });
    const old = await pairFor(added.id), code = await pairFor(added.id);
    assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.equal((await swap(old)).status, 410, "only the newest code works");
    const theirToken = (await (await swap(code.toLowerCase())).json()).token;
    assert.equal((await swap(code)).status, 410, "a code works once");
    assert.equal((await post("/api/cameras/1/pair", {})).status, 404, "not their camera");
    const board = await fakeCamera(BASE, theirToken);
    await assert.rejects(fakeCamera(BASE, `${added.id}.wrong`), /401/);
    assert.equal((await (await call(`/api/state${q}`)).json()).settings.name, "Shop");
    assert.equal((await post(`/api/record${q}`, { on: true })).status, 200);
    for (let i = 0; i < 5; i++) board.send(packFrame(frames[20 + i], 2, 500000 + i * 200));
    await sleep(1500);
    await post(`/api/record${q}`, { on: false });
    const [their] = await (await call(`/api/clips${q}`)).json();
    assert.equal(their.frames, 5);
    assert.deepEqual(Buffer.from(await (await call(`/api/clips/${their.id}/thumb${q}`)).arrayBuffer()), frames[20]);
    assert.deepEqual((await (await call("/api/cameras")).json()).map((c) => [c.name, c.online]), [["Shop", true]]);
    assert.equal((await call("/api/state?cam=1")).status, 403);
    assert.equal((await call("/api/state?cam=999")).status, 403);
    assert.equal((await call("/api/cameras/1", "DELETE")).status, 404);
    await post("/api/push/on", { endpoint: "http://127.0.0.1:8797/friend" });
    await call(`/api/settings${q}`, "PATCH", { mode: "on" });
    const before = pushes.length, sent = telegram.length;
    board.send(packFrame(frames[0], 1 | 4, 600000)); board.send("M 0");
    await until(() => pushes.length === before + 1, "their alert");
    assert.equal(pushes.at(-1).url, "/friend", "only the owner's phone is told");
    assert.equal(telegram.length, sent, "Telegram is admin's own");
    assert.match((await (await call("/api/push/latest")).json()).text, /Shop/);

    const friendCookie = cookie;
    cookie = mine;
    for (const path of [`/api/state${q}`, `/api/clips${q}`, `/api/clips/${their.id}/thumb${q}`]) assert.equal((await call(path)).status, 403, `admin: ${path}`);
    assert.equal((await call(`/api/cameras/${added.id}`, "DELETE")).status, 404);
    assert.equal((await (await call("/api/state")).json()).storage.cap, 4.2e9);
    assert.ok((await (await call("/api/cameras")).json()).every((c) => c.name !== "Shop"));
    cookie = "";
    assert.equal((await call(`/api/state${q}`)).status, 401);
    assert.equal((await call(`/api/state${q}`, "GET", undefined, { "X-Owner": "1" })).status, 401, "nobody else can claim to be the owner");
    cookie = friendCookie;
    assert.equal((await call(`/api/cameras/${added.id}`, "DELETE")).status, 200);
    await until(() => board.readyState >= WebSocket.CLOSING, "removed camera disconnected");
    await assert.rejects(fakeCamera(BASE, theirToken), /401/);
    assert.equal((await call(`/api/clips${q}`)).status, 403);
    const again = await (await post("/api/cameras", { name: "Gate", tz: "UTC" })).json();
    assert.notEqual(again.id, added.id);
    const gate = await fakeCamera(BASE, (await (await swap(await pairFor(again.id))).json()).token);
    const leftover = await pairFor(again.id);

    const theirs = cookie;
    await post("/api/logout-all", {});
    assert.equal((await call("/api/me")).status, 401, "log out everywhere ends the session");
    assert.equal((await post("/api/forgot", { user: "friend" })).status, 200);
    assert.equal((await post("/api/forgot", { user: "nobody" })).status, 200);
    cookie = mine;
    const [friend] = await (await call("/api/users")).json();
    assert.equal(friend.asked, 1);
    const reset = (await (await post(`/api/users/${friend.id}/link`, {})).json()).token;
    cookie = "";
    const done = await post("/api/join", { token: reset, username: "ignored", password: "friend-password-2" });
    assert.equal(done.status, 200);
    cookie = done.headers.get("set-cookie").split(";")[0];
    assert.equal((await (await call("/api/me")).json()).username, "friend", "a reset keeps the username");
    assert.equal((await post("/api/password", { current: "friend-password-2", next: "friend-password-3" })).status, 200);
    assert.equal((await post("/api/login", { user: "friend", password: "friend-password-2" })).status, 401);
    const signedIn = (await post("/api/login", { user: "friend", password: "friend-password-3" })).headers.get("set-cookie").split(";")[0];
    cookie = mine;
    await call(`/api/users/${friend.id}`, "DELETE");
    cookie = signedIn;
    assert.equal((await call("/api/me")).status, 401, "a removed account is logged out");
    await until(() => gate.readyState >= WebSocket.CLOSING, "their camera goes with them");
    assert.equal((await fetch(`${BASE}/api/pair`, { method: "POST", body: JSON.stringify({ code: leftover }) })).status, 410, "codes go with the camera");
    cookie = mine;
    assert.equal((await (await call("/api/state")).json()).storage.cap, 4.5e9);
    const mineCode = (await (await call("/api/cameras/1/pair", "POST", {})).json()).code;
    const first = await (await fetch(`${BASE}/api/pair`, { method: "POST", body: JSON.stringify({ code: mineCode }) })).json();
    assert.equal(first.token, TOKEN, "admin can set up the first camera again");
    assert.notEqual(theirs, mine);
  });

  await step("password guessing is blocked", async () => {
    const all = await Promise.all([...Array(20)].map((_, i) => call("/api/login", "POST", { password: `guess${i}` })));
    assert.equal(all.filter((r) => r.status === 401).length, 5, "only five guesses get checked, even at once");
    assert.equal((await call("/api/login", "POST", { password: "a-brand-new-password" })).status, 429);
  });
  viewer.close();
  console.log("\nAll tests passed");
} catch (e) {
  failed = true;
  console.error(e, "\n--- server log ---\n", log.slice(-3000));
} finally {
  bot.close(); bot.closeAllConnections();
  pushService.close(); pushService.closeAllConnections();
  if (process.platform === "win32") spawn("taskkill", ["/pid", server.pid, "/t", "/f"]); else process.kill(-server.pid);
  await sleep(500);
  try { rmSync(store, { recursive: true, force: true }); } catch {}
  process.exit(failed ? 1 : 0);
}
