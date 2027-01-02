// Who can log in. "admin" is account 0: its password is the VIEW_PASSWORD secret (or the one changed in
// the app) and it owns the camera. Everyone else is invited with a one-time link.
import { MIN_PASSWORD, SESSION_DAYS, cookie, hex, sameSecret, slowHash } from "./auth.js";

const MINUTE = 60000, LINK_HOURS = 48;
const NAME = /^[a-z0-9._-]{3,30}$/, EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const json = (data, status = 200, headers = {}) => Response.json(data, { status, headers: { "Cache-Control": "no-store", ...headers } });
const clean = (v) => (typeof v === "string" ? v.trim().toLowerCase().slice(0, 200) : "");
const usable = (v) => typeof v === "string" && v.length >= MIN_PASSWORD && v.length <= 200;
const short = `Use at least ${MIN_PASSWORD} characters for the password.`;
const random = () => hex(crypto.getRandomValues(new Uint8Array(24)));
const sha = async (text) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));

// One home gets a whole /64 of IPv6 addresses, so count it as one.
export function address(request) {
  const ip = request.headers.get("CF-Connecting-IP") || "local";
  if (!ip.includes(":")) return ip;
  const [head, tail = ""] = ip.split("::"), a = head ? head.split(":") : [], b = tail ? tail.split(":") : [];
  return [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill("0"), ...b].slice(0, 4).join(":");
}

export class Accounts {
  // room gives: sql, get, set, auth (admin's password), env, and what to do when admin's sessions end.
  constructor(room) {
    this.room = room;
    this.sql = room.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE, username TEXT UNIQUE,
        salt TEXT, hash TEXT, gen INTEGER NOT NULL DEFAULT 0, asked INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS links (hash TEXT PRIMARY KEY, user INTEGER NOT NULL, expires INTEGER NOT NULL);
    `);
  }

  row(query, ...args) { return this.sql.exec(query, ...args).toArray()[0]; }
  user(id) { return this.row("SELECT * FROM users WHERE id = ?", id); }
  named(name) { return this.row("SELECT * FROM users WHERE username = ?1 OR email = ?1", name); }

  // ---------- sessions ----------
  // The signature covers the password and a counter, so changing either ends the session.
  async sign(id, expires) {
    if (id === 0) return this.room.auth.sign(`0.${expires}.${this.room.get("adminGen", 0)}`);
    const user = this.user(id);
    if (!user?.hash) return null;
    const secret = new TextEncoder().encode(`user:${user.hash}:${this.room.env.CAMERA_TOKEN}`);
    const key = await crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${expires}.${user.gen}`)));
  }
  async newCookie(id) {
    const expires = String(Date.now() + SESSION_DAYS * 86400000);
    return cookie(`${id}.${expires}.${await this.sign(id, expires)}`);
  }
  async who(request) {
    const match = /(?:^|;\s*)session=(\d+)\.(\d+)\.([0-9a-f]+)/.exec(request.headers.get("Cookie") || "");
    if (!match || !(Number(match[2]) > Date.now())) return null;
    const id = Number(match[1]), mac = await this.sign(id, match[2]);
    if (!mac || !(await sameSecret(match[3], mac))) return null;
    if (id === 0) return { id, username: "admin", admin: true };
    const { username, email } = this.user(id);
    return { id, username, email, admin: false };
  }

  // ---------- limits ----------
  // Counts a try before anything is checked, so many at once don't get around it.
  limit(key, most) {
    const now = Date.now();
    this.sql.exec("DELETE FROM logins WHERE until < ?", now);
    const row = this.row("SELECT fails, until FROM logins WHERE ip = ?", key);
    if (row?.fails >= most) return json({ error: `Too many tries. Wait ${Math.ceil((row.until - now) / MINUTE)} min.` }, 429);
    this.sql.exec(`INSERT INTO logins (ip, fails, until) VALUES (?1, 1, ?2)
      ON CONFLICT (ip) DO UPDATE SET fails = fails + 1, until = ?2`, key, now + 15 * MINUTE);
  }

  // Returns an error response, or the account's id if the password is right.
  async check(request, name, password) {
    const user = name === "admin" ? null : this.named(name);
    const ip = address(request), account = `account:${name === "admin" ? "admin" : user?.id ?? name}`;
    const refused = this.limit(ip, 5) || this.limit(account, 30);
    if (refused) return refused;
    let ok = false;
    if (typeof password === "string" && password.length <= 200) {
      if (name === "admin") ok = await this.room.auth.check(password);
      else ok = await sameSecret(await slowHash(password, user?.salt || "nobody"), user?.hash || "");   // same work either way
    }
    if (!ok) return json({ error: "That name or password isn't right." }, 401);
    this.sql.exec("DELETE FROM logins WHERE ip IN (?, ?)", ip, account);
    return user ? user.id : 0;
  }

  async login(request, body) {
    const id = await this.check(request, clean(body.user) || "admin", body.password);
    return id instanceof Response ? id : json({ ok: true }, 200, { "Set-Cookie": await this.newCookie(id) });
  }

  // ---------- invite and reset links ----------
  async makeLink(id) {
    const token = random(), hash = await sha(token);
    this.sql.exec("DELETE FROM links WHERE user = ? OR expires < ?", id, Date.now());
    this.sql.exec("INSERT INTO links (hash, user, expires) VALUES (?, ?, ?)", hash, id, Date.now() + LINK_HOURS * 60 * MINUTE);
    this.sql.exec("UPDATE users SET asked = 0 WHERE id = ?", id);
    return token;
  }
  link(hash) {
    const link = this.row("SELECT user FROM links WHERE hash = ? AND expires > ?", hash, Date.now());
    return link && this.user(link.user);
  }

  // Answers use 400 and 410, never 401: the app takes 401 to mean "you were logged out".
  async public(request, path, body) {
    const gone = () => json({ error: "This link has expired or was already used. Ask the admin for a new one." }, 410);
    if (path === "/api/forgot") {
      const refused = this.limit(`forgot:${address(request)}`, 5);
      if (refused) return refused;
      const user = this.named(clean(body.user));
      if (user?.hash && !user.asked) {
        this.sql.exec("UPDATE users SET asked = 1 WHERE id = ?", user.id);
        this.room.ctx.waitUntil(this.room.notify(`${user.username} asked for a password reset. Open Settings, then Accounts.`));
      }
      return json({ ok: true });   // the same answer whether or not the account exists
    }
    const token = typeof body.token === "string" ? body.token.slice(0, 100) : "";
    const hash = await sha(token), user = this.link(hash);
    if (!user) return gone();
    if (path === "/api/link") return json({ email: user.email, username: user.username });

    const username = user.username || clean(body.username);
    if (!NAME.test(username) || username === "admin") return json({ error: "Pick a username of 3 to 30 letters, numbers, dots or dashes." }, 400);
    if (!usable(body.password)) return json({ error: short }, 400);
    const salt = random(), password = await slowHash(body.password, salt);
    // Nothing is awaited from here, so a link sent twice at once only works once.
    if (!this.link(hash)) return gone();
    if (this.row("SELECT 1 FROM users WHERE username = ? AND id != ?", username, user.id)) return json({ error: "That username is taken." }, 400);
    this.sql.exec("DELETE FROM links WHERE hash = ?", hash);
    this.sql.exec("UPDATE users SET username = ?, salt = ?, hash = ?, asked = 0 WHERE id = ?", username, salt, password, user.id);
    await this.room.sessionsEnded(user.id);
    return json({ ok: true }, 200, { "Set-Cookie": await this.newCookie(user.id) });
  }

  // ---------- a logged in account ----------
  async changePassword(request, me, { current, next }) {
    if (!usable(next)) return json({ error: short }, 400);
    if (next === current) return json({ error: "The new password is the same as the old one." }, 400);
    const checked = await this.check(request, me.username, current);
    if (checked instanceof Response) return checked.status === 401 ? json({ error: "Your current password isn't right." }, 403) : checked;
    if (me.admin) {
      await this.room.auth.change(next);
    } else {
      const salt = random();
      this.sql.exec("UPDATE users SET salt = ?, hash = ? WHERE id = ?", salt, await slowHash(next, salt), me.id);
    }
    await this.room.sessionsEnded(me.id);
    return json({ ok: true }, 200, { "Set-Cookie": await this.newCookie(me.id) });
  }

  async logoutAll(me) {
    if (me.admin) this.room.set("adminGen", this.room.get("adminGen", 0) + 1);
    else this.sql.exec("UPDATE users SET gen = gen + 1 WHERE id = ?", me.id);
    await this.room.sessionsEnded(me.id);
  }

  // ---------- admin ----------
  async manage(method, path, body) {
    if (path === "/api/users" && method === "GET") {
      return json(this.sql.exec("SELECT id, email, username, hash IS NOT NULL AS joined, asked FROM users ORDER BY asked DESC, email").toArray());
    }
    if (path === "/api/users" && method === "POST") {
      const email = clean(body.email);
      if (!EMAIL.test(email)) return json({ error: "That isn't an email address." }, 400);
      if (this.named(email)) return json({ error: "That account is already there. Use its link button instead." }, 400);
      const { id } = this.row("INSERT INTO users (email) VALUES (?) RETURNING id", email);
      return json({ token: await this.makeLink(id) });
    }
    const match = /^\/api\/users\/(\d+)(\/link)?$/.exec(path);
    const user = match && this.user(Number(match[1]));
    if (!user) return json({ error: "That account is gone." }, 404);
    if (method === "POST" && match[2]) return json({ token: await this.makeLink(user.id) });
    if (method === "DELETE" && !match[2]) {
      await this.room.sessionsEnded(user.id);
      for (const id of this.room.owned(user.id)) await this.room.removeCamera(id);
      this.sql.exec("DELETE FROM links WHERE user = ?", user.id);
      this.sql.exec("DELETE FROM users WHERE id = ?", user.id);
      return json({ ok: true });
    }
    return json({ error: "Not found" }, 404);
  }
}
