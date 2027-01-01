import { Room } from "./room.js";
import { sameSecret } from "./auth.js";

export { Room };

const refuse = (error, status) => Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Refuse to run half configured: a missing secret must never mean "open to everyone".
    if (!env.VIEW_PASSWORD || env.VIEW_PASSWORD.length < 10 || !env.CAMERA_TOKEN || env.CAMERA_TOKEN.length < 24) {
      return refuse("Setup isn't finished. Run npm run setup.", 503);
    }

    if (url.pathname === "/ws/camera") {
      const token = (request.headers.get("Authorization") || "").replace(/^Bearer /, "");
      if (!(await sameSecret(token, env.CAMERA_TOKEN))) return refuse("Wrong camera token", 401);
    } else {
      // Everything else comes from the app, so it must come from the app's own origin.
      const changesSomething = request.method !== "GET" || url.pathname.startsWith("/ws/");
      if (changesSomething && request.headers.get("Origin") !== url.origin) return refuse("Wrong origin", 403);
    }
    // The Room checks the login itself before it answers anything.
    return env.ROOM.get(env.ROOM.idFromName("room")).fetch(request);
  },
};
