import { Room } from "./room.js";
import { cameraToken, sameSecret } from "./auth.js";

export { Room };

// What belongs to one camera. Everything else (accounts, phones, the camera list) lives in the first Room.
const CAMERA_PATH = /^\/(ws\/view|api\/(state|settings|record|clips)(\/.*)?)$/;

const refuse = (error, status) => Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Refuse to run half configured: a missing secret must never mean "open to everyone".
    if (!env.VIEW_PASSWORD || env.VIEW_PASSWORD.length < 10 || !env.CAMERA_TOKEN || env.CAMERA_TOKEN.length < 24) {
      return refuse("Setup isn't finished. Run npm run setup.", 503);
    }

    const room = (id) => env.ROOM.get(env.ROOM.idFromName(id === 1 ? "room" : `cam-${id}`));
    // Only this Worker may say who owns a request, so whatever arrived with that name is dropped.
    const headers = new Headers(request.headers);
    headers.delete("X-Owner");
    let id = 1;

    if (url.pathname === "/ws/camera") {
      const token = (request.headers.get("Authorization") || "").replace(/^Bearer /, "");
      if (!(await sameSecret(token, env.CAMERA_TOKEN))) {
        id = Number(/^(\d{1,9})\./.exec(token)?.[1]);
        if (!(id > 1) || !(await sameSecret(token, await cameraToken(env, id)))) return refuse("Wrong camera token", 401);
      }
    } else {
      // Everything else comes from the app, so it must come from the app's own origin.
      const changesSomething = request.method !== "GET" || url.pathname.startsWith("/ws/");
      // A board being paired has no origin or login, only its one-time code.
      if (changesSomething && url.pathname !== "/api/pair" && request.headers.get("Origin") !== url.origin) return refuse("Wrong origin", 403);
      const asked = url.searchParams.get("cam");
      if (asked && asked !== "1" && CAMERA_PATH.test(url.pathname)) {
        id = Number(asked);
        const access = await room(1).access(request.headers.get("Cookie") || "", id);
        if (access.error) return refuse(access.error, access.status);
        headers.set("X-Owner", String(access.owner));
      }
    }
    // The first Room checks the login itself before it answers anything.
    return room(id).fetch(new Request(request, { headers }));
  },
};
