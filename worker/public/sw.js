// Keeps the app itself available offline. Video and API calls always go to the network.
const CACHE = "room-v2.1.0";
const SHELL = ["/", "/style.css", "/looks.css", "/app.js", "/player.js", "/live.js", "/ui.js", "/pages.js", "/theme.js", "/video.js", "/push.js", "/fonts/schibsted-grotesk.woff2",
  "/vendor/mp4-muxer.mjs", "/manifest.webmanifest", "/icons/192.png"];

self.addEventListener("install", (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(
  caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || /^\/(api|ws)\//.test(url.pathname)) return;
  e.respondWith(fetch(e.request).then((res) => {
    if (res.ok) { const copy = res.clone(); e.waitUntil(caches.open(CACHE).then((c) => c.put(e.request, copy))); }
    return res;
  }).catch(async () => (await caches.match(e.request)) || (e.request.mode === "navigate" ? caches.match("/") : Response.error())));
});

// A push carries nothing. Ask our own server what happened, and always show something.
self.addEventListener("push", (e) => e.waitUntil((async () => {
  let alert = {};
  try {
    const res = await fetch("/api/push/latest");
    if (res.ok) alert = await res.json();
  } catch {}
  await self.registration.showNotification("Room camera", {
    body: alert.text || "Your camera sent an alert. Open the app to see it.",
    image: alert.image, icon: "/icons/192.png", tag: `room-${alert.camera || 1}`, renotify: true, data: { camera: alert.camera },
  });
})()));
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window" }).then(([open]) => (open ? open.focus() : self.clients.openWindow(e.notification.data?.camera ? `/?cam=${e.notification.data.camera}#recordings` : "/#recordings"))));
});
