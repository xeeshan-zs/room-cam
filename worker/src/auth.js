const enc = new TextEncoder();
const SESSION_DAYS = 30;

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

// Hash both sides first so the comparison takes the same time whatever the length.
export async function sameSecret(a, b) {
  const [x, y] = await Promise.all([a, b].map((s) => crypto.subtle.digest("SHA-256", enc.encode(s))));
  return crypto.subtle.timingSafeEqual(x, y);
}

export const checkPassword = (env, given) => sameSecret(given, env.VIEW_PASSWORD);

// The key depends on both secrets, so changing the password logs every device out.
async function sign(env, text) {
  const key = await crypto.subtle.importKey(
    "raw", enc.encode(`session:${env.VIEW_PASSWORD}:${env.CAMERA_TOKEN}`),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(text)));
}

export async function makeSession(env) {
  const expires = String(Date.now() + SESSION_DAYS * 86400000);
  return `${expires}.${await sign(env, expires)}`;
}

export async function readSession(env, request) {
  const match = /(?:^|;\s*)session=([^;]+)/.exec(request.headers.get("Cookie") || "");
  if (!match) return false;
  const [expires, mac] = match[1].split(".");
  if (!mac || !(Number(expires) > Date.now())) return false;
  return sameSecret(mac, await sign(env, expires));
}

export const sessionCookie = (value, days = SESSION_DAYS) =>
  `session=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${days * 86400}`;
