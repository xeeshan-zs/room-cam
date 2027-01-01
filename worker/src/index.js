import { Room } from "./room.js";
import { checkPassword, makeSession, readSession, sameSecret, sessionCookie } from "./auth.js";

export { Room };

const json = (data, status = 200, headers = {}) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store", ...headers } });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const room = env.ROOM.get(env.ROOM.idFromName("room"));

    // Refuse to run half configured: a missing secret must never mean "open to everyone".
    if (!env.VIEW_PASSWORD || env.VIEW_PASSWORD.length < 10 || !env.CAMERA_TOKEN || env.CAMERA_TOKEN.length < 24) {
      return json({ error: "Setup isn't finished. Run npm run setup." }, 503);
    }

    if (url.pathname === "/ws/camera") {
      const token = (request.headers.get("Authorization") || "").replace(/^Bearer /, "");
      if (!(await sameSecret(token, env.CAMERA_TOKEN))) return json({ error: "Wrong camera token" }, 401);
      return room.fetch(request);
    }

    // Everything below comes from the app, so it must come from the app's own origin.
    const origin = request.headers.get("Origin");
    const changesSomething = request.method !== "GET" || url.pathname.startsWith("/ws/");
    if (changesSomething && origin !== url.origin) return json({ error: "Wrong origin" }, 403);

    if (url.pathname === "/api/login" && request.method === "POST") {
      const ip = request.headers.get("CF-Connecting-IP") || "local";
      const wait = await room.loginWait(ip);
      if (wait > 0) return json({ error: `Too many tries. Wait ${Math.ceil(wait / 60000)} min.` }, 429);
      const body = await request.json().catch(() => ({}));
      const ok = await checkPassword(env, String(body.password || ""));
      await room.loginResult(ip, ok);
      if (!ok) return json({ error: "That password isn't right." }, 401);
      return json({ ok: true }, 200, { "Set-Cookie": sessionCookie(await makeSession(env)) });
    }

    if (!(await readSession(env, request))) return json({ error: "Log in first" }, 401);

    if (url.pathname === "/api/logout" && request.method === "POST") {
      return json({ ok: true }, 200, { "Set-Cookie": sessionCookie("", 0) });
    }
    return room.fetch(request);
  },
};
