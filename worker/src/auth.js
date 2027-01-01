// Password checks and login sessions. These run inside the Room object, next to its storage.
const enc = new TextEncoder();
export const SESSION_DAYS = 30;
export const MIN_PASSWORD = 10;

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

// Hash both sides first so the comparison takes the same time whatever the length.
export async function sameSecret(a, b) {
  const [x, y] = await Promise.all([a, b].map((s) => crypto.subtle.digest("SHA-256", enc.encode(s))));
  return crypto.subtle.timingSafeEqual(x, y);
}

async function hmac(secret, text) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(text)));
}

async function slowHash(password, salt) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: 100000 }, key, 256));
}

// The first password is the VIEW_PASSWORD secret. One changed in the app is stored as a salted hash
// and replaces it. Setting VIEW_PASSWORD to something new later wins again, so a forgotten password
// can always be reset from the computer.
export class Auth {
  constructor(env, load, save) { Object.assign(this, { env, load, save }); }

  async changed() {
    const saved = this.load();
    if (!saved) return null;
    this.print ??= await hmac(this.env.CAMERA_TOKEN, `first:${this.env.VIEW_PASSWORD}`);
    return saved.replaces === this.print ? saved : null;
  }

  async check(password) {
    const saved = await this.changed();
    return saved ? sameSecret(await slowHash(password, saved.salt), saved.hash) : sameSecret(password, this.env.VIEW_PASSWORD);
  }

  async change(password) {
    await this.changed();
    this.print ??= await hmac(this.env.CAMERA_TOKEN, `first:${this.env.VIEW_PASSWORD}`);
    const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
    this.save({ salt, hash: await slowHash(password, salt), replaces: this.print });
  }

  // The key depends on the password, so changing it logs every device out.
  async sign(text) {
    const saved = await this.changed();
    return hmac(`session:${saved ? saved.hash : this.env.VIEW_PASSWORD}:${this.env.CAMERA_TOKEN}`, text);
  }

  async newCookie() {
    const expires = String(Date.now() + SESSION_DAYS * 86400000);
    return cookie(`${expires}.${await this.sign(expires)}`);
  }

  async loggedIn(request) {
    const match = /(?:^|;\s*)session=([^;]+)/.exec(request.headers.get("Cookie") || "");
    if (!match) return false;
    const [expires, mac] = match[1].split(".");
    if (!mac || !(Number(expires) > Date.now())) return false;
    return sameSecret(mac, await this.sign(expires));
  }
}

export const cookie = (value, days = SESSION_DAYS) =>
  `session=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${days * 86400}`;
