// Notifications on this phone, sent by the camera's own server. No Telegram or VPN needed.
import { api } from "./ui.js";

export const supported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

async function worker() {
  const slow = new Promise((_, no) => setTimeout(() => no(new Error("Notifications couldn't start. Reload the app and try again.")), 8000));
  return Promise.race([navigator.serviceWorker.ready, slow]);
}
export async function current() {
  return supported() ? (await worker()).pushManager.getSubscription() : null;
}
export async function turnOn() {
  // Asked first, while the tap still counts.
  if ((await Notification.requestPermission()) !== "granted") throw new Error("Notifications are blocked. Allow them for this site in your browser's settings.");
  const { key } = await api("/api/push/key");
  const bytes = Uint8Array.from(atob(key.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  const manager = (await worker()).pushManager;
  const sub = (await manager.getSubscription()) || (await manager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes }));
  await api("/api/push/on", "POST", { endpoint: sub.endpoint });
}
export async function turnOff() {
  const sub = await current();
  if (!sub) return;
  await api("/api/push/off", "POST", { endpoint: sub.endpoint });
  await sub.unsubscribe();
}
export async function test() {
  const sub = await current();
  if (!sub) throw new Error("Turn notifications on first.");
  await api("/api/push/test", "POST", { endpoint: sub.endpoint });
}
// Tells the server about this phone again, in case it forgot (a password change does that).
export async function refresh() {
  const sub = await current();
  if (sub) await api("/api/push/on", "POST", { endpoint: sub.endpoint });
}
