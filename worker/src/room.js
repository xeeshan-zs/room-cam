import { DurableObject } from "cloudflare:workers";
import { Auth, cameraToken, cookie, hex } from "./auth.js";
import { Accounts, address } from "./accounts.js";
import { isArmed, msToNextSwitch } from "./schedule.js";
import { isPushAddress, newKeys, sendPush } from "./push.js";

const MINUTE = 60000, DAY = 86400000;
const CAP_BYTES = 4.5e9;            // the free plan allows 5 GB
const CHUNK_BYTES = 512 * 1024;
const CHUNK_MS = 8000;
const MAX_CLIP_MS = 10 * MINUTE;
const MAX_MANUAL_MS = 5 * MINUTE;
const TRASH_DAYS = 7;
const MAX_PHONES = 10;                                  // for each account
const EXTRA_CAP = 0.3e9;                                // each added camera's share of the storage
const MAX_CAMERAS = 8, MAX_EACH = 4;                    // on the whole server, and per account
const PAIR_MINUTES = 60;
const PAIR_LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";   // nothing that looks like something else
const ONLINE_MS = 75000;            // the camera pings every 20 s
const MAX_UNREAD = 3;               // frames a slow viewer may have in flight

const RECORD = 1, LIVE = 2, ALERT = 4;

const DEFAULTS = {
  name: "My room", power: true, mode: "off", start: "23:00", end: "07:00", tz: "UTC",
  alerts: true, cooldown: 2, offlineAlert: true,
  sensitivity: 3, mask: "0".repeat(48),
  flip: false, brightness: 0, quality: "standard", keepDays: 7,
};

const isTime = (v) => typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const intIn = (lo, hi) => (v) => Number.isInteger(v) && v >= lo && v <= hi;
const isBool = (v) => typeof v === "boolean";
const RULES = {
  name: (v) => typeof v === "string" && v.trim().length > 0 && v.length <= 40,
  mode: (v) => ["off", "auto", "on"].includes(v),
  start: isTime, end: isTime,
  tz: (v) => { try { new Intl.DateTimeFormat("en", { timeZone: v }); return typeof v === "string"; } catch { return false; } },
  power: isBool, alerts: isBool, offlineAlert: isBool, flip: isBool,
  cooldown: intIn(0, 60), sensitivity: intIn(1, 5), brightness: intIn(-2, 2), keepDays: intIn(1, 30),
  mask: (v) => typeof v === "string" && /^[0-9a-f]{48}$/.test(v),
  quality: (v) => ["light", "standard", "sharp"].includes(v),
};

const json = (data, status = 200, headers = {}) => Response.json(data, { status, headers: { "Cache-Control": "no-store", ...headers } });

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE IF NOT EXISTS clips (
        id INTEGER PRIMARY KEY AUTOINCREMENT, started INTEGER NOT NULL, duration INTEGER NOT NULL DEFAULT 0,
        frames INTEGER NOT NULL DEFAULT 0, bytes INTEGER NOT NULL DEFAULT 0,
        kind TEXT NOT NULL, starred INTEGER NOT NULL DEFAULT 0, thumb BLOB);
      CREATE INDEX IF NOT EXISTS clips_started ON clips (started);
      CREATE TABLE IF NOT EXISTS chunks (clip INTEGER NOT NULL, seq INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (clip, seq));
      CREATE TABLE IF NOT EXISTS phones (endpoint TEXT PRIMARY KEY, added INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS logins (ip TEXT PRIMARY KEY, fails INTEGER NOT NULL, until INTEGER NOT NULL);
    `);
    // Added after 1.5.0: when a clip was moved to the trash, and when it was last taken out.
    const columns = this.sql.exec("SELECT name FROM pragma_table_info('clips')").toArray().map((c) => c.name);
    for (const name of ["deleted", "restored"]) {
      if (!columns.includes(name)) this.sql.exec(`ALTER TABLE clips ADD COLUMN ${name} INTEGER NOT NULL DEFAULT 0`);
    }
    this.settings = { ...DEFAULTS, ...this.get("settings", {}) };
    this.used = this.sql.exec("SELECT COALESCE(SUM(bytes), 0) AS n FROM clips").one().n;
    this.clip = null;          // the recording being written
    this.manualUntil = 0;
    this.unread = new WeakMap();
    this.health = this.get("health", null);
    // The first Room also keeps the accounts, the phones and the list of cameras.
    this.isHub = ctx.id.equals(env.ROOM.idFromName("room"));
    this.info = this.isHub ? { id: 1, owner: 0 } : this.get("camera", null);
    this.auth = new Auth(env, () => this.get("password", null), (value) => this.set("password", value));
    // Answers the camera's pings without waking this object, which keeps idle time free.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    ctx.blockConcurrencyWhile(async () => {
      if (!this.isHub) return;
      this.accounts = new Accounts(this);
      this.sql.exec("CREATE TABLE IF NOT EXISTS cameras (id INTEGER PRIMARY KEY, owner INTEGER NOT NULL)");
      this.sql.exec("CREATE TABLE IF NOT EXISTS pairs (hash TEXT PRIMARY KEY, camera INTEGER NOT NULL UNIQUE, expires INTEGER NOT NULL)");
      if (!this.sql.exec("SELECT name FROM pragma_table_info('phones')").toArray().some((c) => c.name === "owner")) {
        this.sql.exec("ALTER TABLE phones ADD COLUMN owner INTEGER NOT NULL DEFAULT 0");
      }
      // A new VIEW_PASSWORD set from the computer is a reset: forget the phones that were getting admin's alerts.
      const print = hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${env.CAMERA_TOKEN}:${env.VIEW_PASSWORD}`)));
      if (this.get("adminPrint", print) !== print) this.sql.exec("DELETE FROM phones WHERE owner = 0");
      this.set("adminPrint", print);
      this.pushKeys = this.get("pushKeys", null);
      if (!this.pushKeys) this.set("pushKeys", this.pushKeys = await newKeys());
      if ((await ctx.storage.getAlarm()) === null) await ctx.storage.setAlarm(Date.now() + MINUTE);
    });
  }

  // Less for the first camera as others are added, so all of them fit the free 5 GB.
  cap() { return this.isHub ? CAP_BYTES - this.get("extras", 0) * EXTRA_CAP : EXTRA_CAP; }

  get(key, fallback) {
    const row = this.sql.exec("SELECT value FROM kv WHERE key = ?", key).toArray()[0];
    return row ? JSON.parse(row.value) : fallback;
  }
  set(key, value) {
    this.sql.exec("INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)", key, JSON.stringify(value));
  }

  // ---------- cameras (first Room only) ----------
  other(id) { return this.env.ROOM.get(this.env.ROOM.idFromName(`cam-${id}`)); }
  owned(owner) {
    const ids = this.sql.exec("SELECT id FROM cameras WHERE owner = ? ORDER BY id", owner).toArray().map((c) => c.id);
    return owner === 0 ? [1, ...ids] : ids;
  }

  // Asked by the Worker before it lets anyone near an added camera. Admin gets no exception.
  async access(cookies, id) {
    const me = await this.accounts.who(new Request("https://room/", { headers: { Cookie: cookies } }));
    if (!me) return { error: "Log in first", status: 401 };
    return this.owned(me.id).includes(id) ? { owner: me.id } : { error: "That isn't your camera.", status: 403 };
  }

  // Other devices must not keep watching or being told things. This one reconnects and signs up again.
  async sessionsEnded(owner) {
    this.sql.exec("DELETE FROM phones WHERE owner = ?", owner);
    for (const id of this.owned(owner)) {
      if (id === 1) this.closeViewers(); else await this.other(id).closeViewers();
    }
  }
  closeViewers() {
    for (const ws of this.ctx.getWebSockets("viewer")) { try { ws.close(4001, "Logged out"); } catch {} }
  }

  async cameras(method, path, body, me) {
    if (path === "/api/cameras" && method === "GET") {
      return json(await Promise.all(this.owned(me.id).map((id) => (id === 1 ? this.summary() : this.other(id).summary()))));
    }
    if (path === "/api/cameras" && method === "POST") {
      const name = typeof body.name === "string" ? body.name.trim() : "";
      if (!RULES.name(name) || !RULES.tz(body.tz)) return json({ error: "Give the camera a name of up to 40 characters." }, 400);
      const extras = this.get("extras", 0);
      if (this.owned(me.id).length >= MAX_EACH) return json({ error: `One account can have ${MAX_EACH} cameras.` }, 409);
      if (extras + 1 >= MAX_CAMERAS) return json({ error: "This server has as many cameras as its free storage allows." }, 409);
      // Never delete the first camera's recordings to make room.
      if (this.used > CAP_BYTES - (extras + 1) * EXTRA_CAP) return json({ error: "Storage is too full. Delete some recordings first." }, 409);
      const id = this.get("lastCamera", 1) + 1;
      this.set("lastCamera", id);            // never reused, so an old token can't reach a new camera
      await this.other(id).setup({ id, owner: me.id }, name, body.tz);
      this.sql.exec("INSERT INTO cameras (id, owner) VALUES (?, ?)", id, me.id);
      this.set("extras", extras + 1);
      return json({ id });
    }
    const match = /^\/api\/cameras\/(\d+)(\/pair)?$/.exec(path), id = Number(match?.[1]);
    if (!match || !this.owned(me.id).includes(id)) return json({ error: "That camera isn't yours to change." }, 404);
    if (method === "POST" && match[2]) return this.pairCode(id);
    if (method === "DELETE" && !match[2] && id !== 1) {
      await this.removeCamera(id);
      return json({ ok: true });
    }
    return json({ error: "Not found" }, 404);
  }
  // A short code that a new board swaps, once, for its camera's token.
  async pairCode(camera) {
    const code = [...crypto.getRandomValues(new Uint8Array(8))].map((n) => PAIR_LETTERS[n % PAIR_LETTERS.length]).join("");
    const hash = hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code)));
    this.sql.exec("DELETE FROM pairs WHERE expires < ?", Date.now());
    this.sql.exec("INSERT OR REPLACE INTO pairs (hash, camera, expires) VALUES (?, ?, ?)", hash, camera, Date.now() + PAIR_MINUTES * MINUTE);
    return json({ code: `${code.slice(0, 4)}-${code.slice(4)}`, minutes: PAIR_MINUTES });
  }
  async pair(request, body) {
    const refused = this.accounts.limit(`pair:${address(request)}`, 10);
    if (refused) return refused;
    const code = String(body.code ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
    const hash = hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code)));
    const found = this.sql.exec("DELETE FROM pairs WHERE hash = ? AND expires > ? RETURNING camera", hash, Date.now()).toArray()[0];
    if (!found) return json({ error: "That code is wrong or has expired." }, 410);
    return json({ token: found.camera === 1 ? this.env.CAMERA_TOKEN : await cameraToken(this.env, found.camera) });
  }
  async removeCamera(id) {
    this.sql.exec("DELETE FROM pairs WHERE camera = ?", id);
    this.sql.exec("DELETE FROM cameras WHERE id = ?", id);
    this.set("extras", Math.max(0, this.get("extras", 0) - 1));
    await this.other(id).wipe();
  }

  // ---------- one camera, as seen by the first Room ----------
  async setup(info, name, tz) {
    this.set("camera", this.info = info);
    this.settings = { ...DEFAULTS, name, tz };
    this.set("settings", this.settings);
    await this.scheduleAlarm();
  }
  summary() { return { id: this.info?.id, name: this.settings.name, online: this.online() }; }
  async wipe() {
    this.info = null;
    this.clip = null;
    this.used = 0;
    this.closeViewers();
    for (const ws of this.ctx.getWebSockets("camera")) { try { ws.close(4000, "Removed"); } catch {} }
    for (const table of ["kv", "clips", "chunks"]) this.sql.exec(`DELETE FROM ${table}`);
    this.settings = { ...DEFAULTS };
    await this.ctx.storage.deleteAlarm();
  }

  // ---------- phone notifications ----------
  async phone(action, endpoint, owner) {
    if (!isPushAddress(endpoint, this.env.PUSH_TEST_ORIGIN)) return json({ error: "This browser's notification service isn't supported." }, 400);
    if (action === "on") {
      this.sql.exec("INSERT OR REPLACE INTO phones (endpoint, added, owner) VALUES (?, ?, ?)", endpoint, Date.now(), owner);
      this.sql.exec("DELETE FROM phones WHERE owner = ?1 AND endpoint NOT IN (SELECT endpoint FROM phones WHERE owner = ?1 ORDER BY added DESC LIMIT ?2)", owner, MAX_PHONES);
    } else if (action === "off") {
      this.sql.exec("DELETE FROM phones WHERE endpoint = ? AND owner = ?", endpoint, owner);
    } else if (action === "test") {
      if (!this.sql.exec("SELECT 1 FROM phones WHERE endpoint = ? AND owner = ?", endpoint, owner).toArray().length) return json({ error: "Turn notifications on first." }, 409);
      this.set(`latestAlert:${owner}`, { text: "Test alert from your room camera. Notifications are working." });
      const status = await this.push(endpoint);
      if (status < 200 || status > 299) return json({ error: `The notification service refused it (${status || "no reply"}). Turn notifications off and on.` }, 502);
    } else return json({ error: "Not found" }, 404);
    return json({ ok: true });
  }

  async push(endpoint) {
    const status = await sendPush(endpoint, this.pushKeys);
    if (status === 404 || status === 410) this.sql.exec("DELETE FROM phones WHERE endpoint = ?", endpoint);   // that phone is gone
    return status;
  }

  // Every alert goes to its owner's phones, and admin's to Telegram too. Neither waits for the other.
  async notify(text, { jpeg, telegram = true, clip } = {}) {
    const alert = { text, jpeg, telegram, camera: this.info.id, clip };
    if (this.isHub) return this.alert(this.info.owner, alert);
    return this.env.ROOM.get(this.env.ROOM.idFromName("room")).alert(this.info.owner, alert);
  }
  async alert(owner, { text, jpeg, telegram, camera, clip }) {
    const image = clip ? `/api/clips/${clip}/thumb?cam=${camera}` : undefined;
    this.set(`latestAlert:${owner}`, { text, image, camera });
    const phones = this.sql.exec("SELECT endpoint FROM phones WHERE owner = ?", owner).toArray();
    await Promise.allSettled([...phones.map((p) => this.push(p.endpoint)), telegram && owner === 0 && this.telegram(text, jpeg)]);
  }

  // ---------- state ----------
  // A replaced connection can linger while it closes, so always use the newest one.
  camera() {
    let newest;
    for (const ws of this.ctx.getWebSockets("camera")) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      if (!newest || ws.deserializeAttachment().id > newest.deserializeAttachment().id) newest = ws;
    }
    return newest;
  }

  lastSeen() {
    const ws = this.camera();
    if (!ws) return this.get("lastSeen", 0);
    const pinged = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() || 0;
    return Math.max(pinged, ws.deserializeAttachment()?.seen || 0);
  }
  online() { return !!this.camera() && Date.now() - this.lastSeen() < ONLINE_MS; }

  wantsLive(except) {
    if (!this.settings.power) return false;
    return Date.now() < this.manualUntil ||
      this.ctx.getWebSockets("viewer").some((ws) => ws !== except && ws.deserializeAttachment()?.live);
  }

  state() {
    return {
      type: "state", settings: this.settings, armed: isArmed(this.settings), online: this.online(),
      lastSeen: this.lastSeen(), recording: this.clip?.kind || null,
      manual: Date.now() < this.manualUntil, health: this.health,
      storage: { used: this.used, cap: this.cap() }, telegram: !!(this.isHub && this.env.TELEGRAM_BOT_TOKEN && this.chatId()), telegramBot: this.isHub && !!this.env.TELEGRAM_BOT_TOKEN,
    };
  }

  tellViewers(message = this.state()) {
    const text = JSON.stringify(message);
    for (const ws of this.ctx.getWebSockets("viewer")) { try { ws.send(text); } catch {} }
  }

  // One line the camera can read with sscanf: live armed sensitivity flip brightness quality mask power
  tellCamera(except) {
    const s = this.settings;
    const quality = { light: 20, standard: 14, sharp: 10 }[s.quality];
    const line = `C ${+this.wantsLive(except)} ${+isArmed(s)} ${s.sensitivity} ${+s.flip} ${s.brightness} ${quality} ${s.mask} ${+s.power}`;
    try { this.camera()?.send(line); } catch {}
  }

  // ---------- requests ----------
  // Accounts, phones and the camera list. Returns nothing if the request is for the first camera itself.
  async hubRequest(request, path, method, body) {
    const accounts = this.accounts;
    if (path === "/api/login" && method === "POST") return accounts.login(request, body);
    if (path === "/api/pair" && method === "POST") return this.pair(request, body);   // from a board: no login
    if (["/api/link", "/api/join", "/api/forgot"].includes(path) && method === "POST") return accounts.public(request, path, body);
    const me = await accounts.who(request);
    if (!me) return json({ error: "Log in first" }, 401);

    // Logging out also empties the browser's cache, so recording pictures don't stay behind.
    const out = { "Set-Cookie": cookie("", 0), "Clear-Site-Data": '"cache"' };
    if (path === "/api/me") return json(me);
    if (path === "/api/logout" && method === "POST") return json({ ok: true }, 200, out);
    if (path === "/api/logout-all" && method === "POST") { await accounts.logoutAll(me); return json({ ok: true }, 200, out); }
    if (path === "/api/password" && method === "POST") return accounts.changePassword(request, me, body);
    if (path === "/api/cameras" || path.startsWith("/api/cameras/")) return this.cameras(method, path, body, me);
    if (path === "/api/push/key" && method === "GET") return json({ key: this.pushKeys.publicKey });
    if (path === "/api/push/latest" && method === "GET") return json(this.get(`latestAlert:${me.id}`, {}));
    if (path.startsWith("/api/push/") && method === "POST") return this.phone(path.slice(10), body.endpoint, me.id);

    // Everything below is admin's: the accounts, Telegram and the first camera. Anyone else stops here.
    if (!me.admin) return json({ error: "That isn't your camera." }, 403);
    if (path === "/api/users" || path.startsWith("/api/users/")) return accounts.manage(method, path, body);
    if (path === "/api/telegram/find" && method === "POST") return this.findChat();
    if (path === "/api/telegram/connect" && method === "POST") {
      if (!/^\d{1,20}$/.test(body.id)) return json({ error: "That isn't a chat." }, 400);
      this.set("telegramChat", body.id);
      this.tellViewers();
      return json(this.state());
    }
    if (path === "/api/alert-test" && method === "POST") {
      const error = await this.telegram("Test alert from your room camera. Alerts are working.");
      return error ? json({ error }, 502) : json({ ok: true });
    }
  }

  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === "/ws/camera") return this.info ? this.connect(request, true) : json({ error: "That camera was removed." }, 401);   // its token was checked by the Worker
    const method = request.method;
    const body = method === "GET" || method === "DELETE" ? {} : (await request.json().catch(() => null)) ?? {};
    if (this.isHub) {
      const answer = await this.hubRequest(request, path, method, body);
      if (answer) return answer;
    } else if (!this.info || request.headers.get("X-Owner") !== String(this.info.owner)) {
      return json({ error: "That isn't your camera." }, 403);
    }
    if (path === "/ws/view") return this.connect(request, false);

    if (path === "/api/state") return json(this.state());

    if (path === "/api/settings" && method === "PATCH") {
      for (const [key, value] of Object.entries(body)) {
        if (!Object.hasOwn(RULES, key) || !RULES[key](value)) return json({ error: `That value for "${key}" doesn't work.` }, 400);
      }
      this.settings = { ...this.settings, ...body };
      this.set("settings", this.settings);
      if (body.keepDays) this.cleanUp();
      if (!this.settings.power) { this.manualUntil = 0; this.endClip(); }
      if (!isArmed(this.settings) && this.clip?.kind === "motion") this.endClip();
      this.tellCamera();
      this.tellViewers();
      await this.scheduleAlarm();
      return json(this.state());
    }

    if (path === "/api/record" && method === "POST") {
      if (body.on && !this.settings.power) return json({ error: "Turn the camera on first." }, 409);
      if (body.on && !this.online()) return json({ error: "The camera is offline." }, 409);
      this.manualUntil = body.on ? Date.now() + MAX_MANUAL_MS : 0;
      if (!body.on && this.clip?.kind === "manual") this.endClip();
      this.tellCamera();
      this.tellViewers();
      return json(this.state());
    }

    if (path === "/api/telegram/find" && method === "POST") return this.findChat();
    if (path === "/api/telegram/connect" && method === "POST") {
      if (!/^\d{1,20}$/.test(body.id)) return json({ error: "That isn't a chat." }, 400);
      this.set("telegramChat", body.id);
      this.tellViewers();
      return json(this.state());
    }

    if (path === "/api/alert-test" && method === "POST") {
      const error = await this.telegram("Test alert from your room camera. Alerts are working.");
      return error ? json({ error }, 502) : json({ ok: true });
    }

    if (path === "/api/push/key" && method === "GET") return json({ key: this.pushKeys.publicKey });
    if (path === "/api/push/latest" && method === "GET") return json(this.get("latestAlert", {}));
    if (path.startsWith("/api/push/") && method === "POST") return this.phone(path.slice(10), body.endpoint);

    if (path === "/api/clips") {
      return json(this.sql.exec(
        "SELECT id, started, duration, frames, bytes, kind, starred, deleted FROM clips WHERE frames > 0 ORDER BY started DESC LIMIT 2000").toArray());
    }

    if (path === "/api/clips/bulk" && method === "POST") return this.bulk(body);

    const match = /^\/api\/clips\/(\d+)(?:\/(thumb|chunks)(?:\/(\d+))?)?$/.exec(path);
    if (match) return this.clipRequest(method, Number(match[1]), match[2], match[3], body);
    return json({ error: "Not found" }, 404);
  }

  clipRequest(method, id, part, seq, body) {
    const clip = this.sql.exec("SELECT id, bytes FROM clips WHERE id = ?", id).toArray()[0];
    if (!clip) return json({ error: "That recording is gone." }, 404);
    const blob = (data, type) => new Response(data, { headers: { "Content-Type": type, "Cache-Control": "private, max-age=604800, immutable" } });

    if (method === "GET" && part === "thumb") {
      const { thumb } = this.sql.exec("SELECT thumb FROM clips WHERE id = ?", id).one();
      return thumb ? blob(thumb, "image/jpeg") : json({ error: "No picture" }, 404);
    }
    if (method === "GET" && part === "chunks" && seq === undefined) {
      return json({ count: this.sql.exec("SELECT COUNT(*) AS n FROM chunks WHERE clip = ?", id).one().n });
    }
    if (method === "GET" && part === "chunks") {
      const row = this.sql.exec("SELECT data FROM chunks WHERE clip = ? AND seq = ?", id, Number(seq)).toArray()[0];
      return row ? blob(row.data, "application/octet-stream") : json({ error: "Not found" }, 404);
    }
    if (method === "PATCH" && !part && isBool(body.starred)) {
      this.sql.exec("UPDATE clips SET starred = ? WHERE id = ?", +body.starred, id);
      return json({ ok: true });
    }
    if (method === "DELETE" && !part) {
      if (this.clip?.id === id) return json({ error: "This is still recording." }, 409);
      return this.bulk({ action: "trash", ids: [id] });
    }
    return json({ error: "Not found" }, 404);
  }

  // One action on many recordings. Only something already in the trash can be deleted for good.
  bulk({ action, ids }) {
    const actions = ["trash", "restore", "delete", "star", "unstar"];
    if (!actions.includes(action) || !Array.isArray(ids) || !ids.length || ids.length > 2000 || !ids.every(Number.isInteger)) {
      return json({ error: "That isn't something you can do to recordings." }, 400);
    }
    const now = Date.now();
    let done = 0;
    for (const id of ids) {
      if (this.clip?.id === id && (action === "trash" || action === "delete")) continue;
      const clip = this.sql.exec("SELECT id, bytes, deleted FROM clips WHERE id = ?", id).toArray()[0];
      if (!clip) continue;
      if (action === "trash" && !clip.deleted) this.sql.exec("UPDATE clips SET deleted = ? WHERE id = ?", now, id);
      else if (action === "restore" && clip.deleted) this.sql.exec("UPDATE clips SET deleted = 0, restored = ? WHERE id = ?", now, id);
      else if (action === "delete" && clip.deleted) this.removeClip(clip);
      else if (action === "star" || action === "unstar") this.sql.exec("UPDATE clips SET starred = ? WHERE id = ?", +(action === "star"), id);
      else continue;
      done++;
    }
    this.tellViewers();
    return json({ ok: true, done });
  }

  nextId() {
    const id = this.get("connection", 0) + 1;
    this.set("connection", id);
    return id;
  }

  connect(request, isCamera) {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return json({ error: "WebSocket only" }, 426);
    if (isCamera) for (const old of this.ctx.getWebSockets("camera")) { try { old.close(4000, "Replaced"); } catch {} }
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [isCamera ? "camera" : "viewer"]);
    server.serializeAttachment(isCamera ? { camera: true, id: this.nextId(), seen: Date.now() } : { live: false });
    if (isCamera) {
      this.set("lastSeen", Date.now());
      this.endClip();
      this.tellCamera();
      this.tellViewers();
      if (this.get("offlineTold", false)) {
        this.set("offlineTold", false);
        this.ctx.waitUntil(this.notify(`${this.settings.name}: the camera is back online.`));
      }
    } else {
      server.send(JSON.stringify(this.state()));
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  // ---------- WebSocket events ----------
  webSocketMessage(ws, message) {
    const info = ws.deserializeAttachment() || {};
    if (!info.camera) return this.viewerMessage(ws, message);
    if (ws !== this.camera()) return;
    if (typeof message !== "string") return this.frame(message);

    ws.serializeAttachment({ ...info, seen: Date.now() });
    if (message === "M 0" && this.clip?.kind === "motion") {
      this.endClip();
      this.tellViewers();
    } else if (message.startsWith("S ")) {
      const [rssi, uptime, fps10, sendMs, level] = message.slice(2).split(" ").map(Number);
      this.health = { rssi, uptime, fps: fps10 / 10, sendMs, level, at: Date.now() };
      this.set("health", this.health);
      this.set("lastSeen", Date.now());      // survives a restart, when no close event arrives
      this.tellViewers();
    }
  }

  viewerMessage(ws, message) {
    if (message === "k") {
      this.unread.set(ws, Math.max(0, (this.unread.get(ws) || 0) - 1));
    } else if (message === "state") {      // the app asks now and then, as a camera that loses power never says goodbye
      ws.send(JSON.stringify(this.state()));
    } else if (message === "live 1" || message === "live 0") {
      ws.serializeAttachment({ live: message === "live 1" });
      this.unread.set(ws, 0);
      this.tellCamera();
    }
  }

  webSocketClose(ws) { this.gone(ws); }
  webSocketError(ws) { this.gone(ws); }
  gone(ws) {
    try { ws.close(); } catch {}
    const info = ws.deserializeAttachment() || {};
    if (!info.camera) return this.tellCamera(ws);
    const current = this.camera();
    if (current && current !== ws) return;   // an old connection that was already replaced
    this.set("lastSeen", Date.now());
    this.endClip();
    this.tellViewers({ ...this.state(), online: false });
  }

  // Frame layout: type, flags, age in 10 ms steps (u16), camera clock in ms (u32), JPEG
  frame(buffer) {
    if (buffer.byteLength < 12 || !this.settings.power) return;   // off means off, whatever the camera sends
    const view = new DataView(buffer);
    if (view.getUint8(0) !== 1 || view.getUint16(8) !== 0xffd8) return;
    const flags = view.getUint8(1);
    const age = view.getUint16(2, true) * 10;
    const clock = view.getUint32(4, true);

    if (flags & LIVE) {
      const copy = buffer.slice(4);
      for (const ws of this.ctx.getWebSockets("viewer")) {
        if (!ws.deserializeAttachment()?.live) continue;
        const waiting = this.unread.get(ws) || 0;
        if (waiting >= MAX_UNREAD) continue;   // skip frames rather than fall behind
        this.unread.set(ws, waiting + 1);
        try { ws.send(copy); } catch {}
      }
    }

    const manual = Date.now() < this.manualUntil;
    if (!manual && this.manualUntil) {         // the 5 minute limit ran out
      this.manualUntil = 0;
      if (this.clip?.kind === "manual") this.endClip();
      this.tellCamera();
      this.tellViewers();
    }
    const motion = !!(flags & RECORD) && isArmed(this.settings);
    if (motion || (manual && flags & LIVE)) this.record(new Uint8Array(buffer, 8), clock, age, motion ? "motion" : "manual", flags);
  }

  // ---------- recording ----------
  record(jpeg, clock, age, kind, flags) {
    let clip = this.clip;
    if (clip) {
      const at = (clock - clip.clock) >>> 0;   // >>> 0 survives the camera clock wrapping
      if (at > MAX_CLIP_MS || (kind === "motion" && clip.kind === "manual")) { this.endClip(); clip = null; }
    }
    if (!clip) {
      this.makeSpace();
      if (this.used >= this.cap()) return;      // everything left is starred
      const started = Date.now() - age;
      const { id } = this.sql.exec("INSERT INTO clips (started, kind) VALUES (?, ?) RETURNING id", started, kind).one();
      clip = this.clip = { id, kind, clock, started, seq: 0, parts: [], size: 0, flushedAt: 0, frames: 0, duration: 0, bytes: 0 };
      this.tellViewers();
    }
    const at = (clock - clip.clock) >>> 0;
    const head = new Uint8Array(8);
    const view = new DataView(head.buffer);
    view.setUint32(0, jpeg.byteLength, true);
    view.setUint32(4, at, true);
    clip.parts.push(head, jpeg);
    clip.size += 8 + jpeg.byteLength;
    clip.frames++;
    clip.duration = at;
    if (!clip.thumb && (flags & ALERT || clip.frames >= 25 || kind === "manual")) {
      clip.thumb = true;
      this.sql.exec("UPDATE clips SET thumb = ? WHERE id = ?", jpeg.slice().buffer, clip.id);
    }
    if (flags & ALERT) this.ctx.waitUntil(this.motionAlert(jpeg.slice(), clip.id));
    if (clip.size >= CHUNK_BYTES || at - clip.flushedAt >= CHUNK_MS) this.flush();
  }

  flush() {
    const clip = this.clip;
    if (!clip?.size) return;
    const data = new Uint8Array(clip.size);
    let offset = 0;
    for (const part of clip.parts) { data.set(part, offset); offset += part.byteLength; }
    this.sql.exec("INSERT INTO chunks (clip, seq, data) VALUES (?, ?, ?)", clip.id, clip.seq++, data.buffer);
    clip.bytes += clip.size;
    this.used += clip.size;
    this.sql.exec("UPDATE clips SET duration = ?, frames = ?, bytes = ? WHERE id = ?", clip.duration, clip.frames, clip.bytes, clip.id);
    clip.parts = [];
    clip.size = 0;
    clip.flushedAt = clip.duration;
    this.makeSpace();
  }

  endClip() {
    if (!this.clip) return;
    this.flush();
    const { id } = this.clip;
    this.clip = null;
    this.tellViewers({ type: "clip", id });
  }

  removeClip({ id, bytes }) {
    this.sql.exec("DELETE FROM chunks WHERE clip = ?", id);
    this.sql.exec("DELETE FROM clips WHERE id = ?", id);
    this.used -= bytes;
  }

  makeSpace() {
    while (this.used > this.cap()) {
      // The trash goes first, then the oldest unstarred recording.
      const oldest = this.sql.exec(`SELECT id, bytes FROM clips WHERE (starred = 0 OR deleted > 0) AND id != ?
        ORDER BY deleted = 0, started LIMIT 1`, this.clip?.id ?? -1).toArray()[0];
      if (!oldest) return;
      this.removeClip(oldest);
    }
  }

  cleanUp() {
    const before = Date.now() - this.settings.keepDays * DAY;
    const current = this.clip?.id ?? -1;
    for (const clip of this.sql.exec("SELECT id, bytes FROM clips WHERE deleted = 0 AND starred = 0 AND MAX(started, restored) < ? AND id != ?", before, current).toArray()) this.removeClip(clip);
    for (const clip of this.sql.exec("SELECT id, bytes FROM clips WHERE deleted > 0 AND deleted < ?", Date.now() - TRASH_DAYS * DAY).toArray()) this.removeClip(clip);
    // Clips cut off before their first save have nothing to play.
    for (const clip of this.sql.exec("SELECT id, bytes FROM clips WHERE frames = 0 AND started < ? AND id != ?", Date.now() - MINUTE, current).toArray()) this.removeClip(clip);
    this.sql.exec("DELETE FROM logins WHERE until < ?", Date.now());
  }

  // ---------- timers and alerts ----------
  async scheduleAlarm() {
    await this.ctx.storage.setAlarm(Date.now() + Math.min(5 * MINUTE, msToNextSwitch(this.settings) + 1000));
  }

  async alarm() {
    if (!this.info) return;      // removed
    this.cleanUp();
    const online = this.online();
    if (online) this.set("lastSeen", this.lastSeen()); else this.endClip();
    this.tellCamera();
    this.tellViewers();
    const s = this.settings;
    const seen = this.lastSeen();
    if (!online && seen && s.offlineAlert && isArmed(s) && Date.now() - seen > 3 * MINUTE && !this.get("offlineTold", false)) {
      this.set("offlineTold", true);
      await this.notify(`${s.name}: the camera went offline while it was guarding. Check its power and Wi-Fi.`);
    }
    await this.scheduleAlarm();
  }

  // The "alerts" setting is the Telegram photo. Phones have their own switch in the app.
  async motionAlert(jpeg, clip) {
    const s = this.settings;
    if (Date.now() - this.get("lastAlert", 0) < s.cooldown * MINUTE) return;
    this.set("lastAlert", Date.now());
    const time = new Intl.DateTimeFormat("en-GB", { timeZone: s.tz, hour: "numeric", minute: "2-digit", hour12: true }).format(new Date());
    await this.notify(`Something moved in ${s.name} at ${time}.`, { jpeg, clip, telegram: s.alerts });
  }

  chatId() { return this.get("telegramChat", null) || this.env.TELEGRAM_CHAT_ID; }
  telegramUrl(method) { return `${this.env.TELEGRAM_API || "https://api.telegram.org"}/bot${this.env.TELEGRAM_BOT_TOKEN}/${method}`; }

  // Finds who last wrote to the bot. Runs here because Telegram is blocked on some home networks.
  async findChat() {
    if (!this.env.TELEGRAM_BOT_TOKEN) return json({ error: "Add a bot token first: npx wrangler secret put TELEGRAM_BOT_TOKEN" }, 409);
    let res, data;
    try {
      res = await fetch(this.telegramUrl("getUpdates"));
      data = await res.json();
    } catch { return json({ error: "Couldn't reach Telegram. Try again." }, 502); }
    if (!res.ok) return json({ error: "Telegram refused the bot token. Copy it from @BotFather again." }, 502);
    const chat = (data.result || []).map((u) => u.message?.chat).filter((c) => c?.type === "private").at(-1);
    if (!chat) return json({ error: "No message yet. Send your bot \"hi\" in Telegram, then try again." }, 404);
    return json({ id: String(chat.id), name: [chat.first_name, chat.last_name].filter(Boolean).join(" ") || chat.username || "this chat" });
  }

  // Returns an error message, or nothing if it worked.
  async telegram(text, jpeg) {
    const chat = this.chatId();
    if (!this.env.TELEGRAM_BOT_TOKEN || !chat) return "Telegram isn't connected yet.";
    const form = new FormData();
    form.set("chat_id", chat);
    form.set(jpeg ? "caption" : "text", text);
    if (jpeg) form.set("photo", new Blob([jpeg], { type: "image/jpeg" }), "motion.jpg");
    try {
      const res = await fetch(this.telegramUrl(jpeg ? "sendPhoto" : "sendMessage"), { method: "POST", body: form });
      if (res.ok) return;
      return `Telegram refused the message (${res.status}). Check the bot and press Start in its chat.`;
    } catch {
      return "Couldn't reach Telegram. Try again.";
    }
  }
}
