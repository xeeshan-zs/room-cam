import { $, h, icon, api, ask, attempt, cam, forCam, showCamera, ago, clock, dayStart, length, longDay, saveFile, size, stamp, toast } from "./ui.js";
import { Live } from "./live.js";
import { Player } from "./player.js";
import { buildAbout, buildGuide } from "./pages.js";
import { download, loadFrames, makeVideo } from "./video.js";
import * as push from "./push.js";

const DAY = 86400000, TRASH_DAYS = 7;
let waitingSince = Date.now(), state = null, clips = [], day = dayStart(Date.now()), installEvent = null, wakeLock = null;
const live = new Live(), player = new Player();
let me = null, cameras = [];
let view = "clips", selecting = false, busy = false, shown = [];
const picked = new Set();

for (const el of document.querySelectorAll("[data-icon]")) el.prepend(icon(el.dataset.icon));
document.addEventListener("click", (e) => {        // show or hide a password
  const button = e.target.closest(".reveal");
  if (!button) return;
  const input = $(button.dataset.for), show = input.type === "password";
  input.type = show ? "text" : "password";
  button.replaceChildren(icon(show ? "hide" : "eye"));
  button.setAttribute("aria-label", show ? "Hide password" : "Show password");
});
for (const el of document.querySelectorAll(".reveal")) el.append(icon("eye"));

// ---------- theme ----------
function renderTheme() {
  const dark = theme.now === "dark";
  $("theme").replaceChildren(icon(dark ? "sun" : "moon"));
  $("theme").setAttribute("aria-label", dark ? "Use light theme" : "Use dark theme");
  $("theme").title = dark ? "Light theme" : "Dark theme";
  const pick = document.querySelector("#theme-pick");
  if (pick) choosePart(pick, ["light", "dark", "auto"].indexOf(theme.choice));
  for (const b of document.querySelectorAll("#look-pick button")) b.setAttribute("aria-checked", String(b.dataset.look === theme.look));
}
$("settings").addEventListener("click", (e) => {
  const link = e.target.closest(".links a");
  if (link) visited = link.hash;
});
$("theme").addEventListener("click", () => theme.toggle($("theme")));
addEventListener("theme", renderTheme);

// Moves the light in a three-part control.
function choosePart(segment, index) {
  segment.style.setProperty("--pick", index);
  [...segment.children].forEach((b, i) => b.setAttribute("aria-checked", String(i === index)));
}
renderTheme();

// ==================== start and log in ====================

async function start() {
  try {
    me = await api("/api/me");
    cameras = await api("/api/cameras");
    if (cameras.length && !cameras.some((c) => c.id === cam)) return showCamera(cameras[0].id, location.hash);
    if (cameras.length) state = await api("/api/state");
  } catch (e) {
    if (!$("login").hidden) return;
    return showLogin(e.message === "Log in first" ? "" : e.message);
  }
  $("login").hidden = true;
  $("app").hidden = false;
  if (!cameras.length) {          // no camera yet: only the account
    document.querySelector(".tabs").hidden = true;
    $("room-name").textContent = me.username;
    $("status").textContent = "No cameras yet";
    return route();
  }
  localStorage.setItem("cam", cam);
  renderSwitcher();
  live.start();
  route();
  render();
  loadClips();
  push.refresh().catch(() => {});
  // Schedules run on the phone's time zone, so tell the server which one that is.
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (tz && state.settings.tz === "UTC" && tz !== "UTC") change({ tz });
}
function showForm(id) {
  live.stop();
  $("app").hidden = true;
  $("login").hidden = false;
  for (const form of ["login-form", "forgot-form", "join-form"]) $(form).hidden = form !== id;
}
function showLogin(message = "") {
  showForm("login-form");
  $("login-error").textContent = message;
}
addEventListener("logged-out", () => showLogin());
const entered = () => { localStorage.removeItem("cam"); location.href = "/"; };   // a fresh page, nothing left from before
$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("login-error").textContent = "";
  try {
    await api("/api/login", "POST", { user: $("login-user").value, password: $("password").value });
    entered();
  } catch (err) { $("login-error").textContent = err.message; }
});
$("forgot").addEventListener("click", () => { $("forgot-note").textContent = ""; $("forgot-user").value = $("login-user").value; showForm("forgot-form"); });
for (const b of document.querySelectorAll(".back")) b.addEventListener("click", () => showLogin());
$("forgot-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    await api("/api/forgot", "POST", { user: $("forgot-user").value });
    $("forgot-note").textContent = "If that account exists, the admin has been told.";
  } catch (err) { $("forgot-note").textContent = err.message; }
});

// An invite or reset link. The secret part stays after the #, so it is never sent just by opening it.
let joinToken = "";
async function openLink() {
  const token = location.hash.match(/^#join=([0-9a-f]+)$/)?.[1];
  if (!token) return false;
  history.replaceState(null, "", "/");
  try {
    const { email, username } = await api("/api/link", "POST", { token });
    joinToken = token;
    showForm("join-form");
    $("join-title").textContent = username ? "Set a new password" : "Set up your account";
    $("join-email").textContent = email;
    $("join-user").value = username || "";
    $("join-user").readOnly = !!username;
    $("join-error").textContent = "";
  } catch (err) { showLogin(err.message); }
  return true;
}
$("join-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("join-error").textContent = "";
  try {
    await api("/api/join", "POST", { token: joinToken, username: $("join-user").value, password: $("join-pass").value });
    entered();
  } catch (err) { $("join-error").textContent = err.message; }
});

// ---------- switching between cameras ----------
function renderSwitcher() {
  $("switch").hidden = cameras.length < 2;
  $("switch").replaceChildren(...cameras.map((c) => h("button", { class: `chip${c.online ? " ok" : ""}`, "aria-pressed": String(c.id === cam),
    "aria-label": `${c.name}, ${c.online ? "online" : "offline"}`, onclick: () => c.id !== cam && showCamera(c.id, location.hash) }, h("i", {}), c.name)));
}
setInterval(attempt(async () => {
  if (cameras.length < 2 || document.hidden || $("app").hidden) return;
  cameras = await api("/api/cameras");
  renderSwitcher();
}), 30000);

// Everything a person needs while their phone is on the board's hotspot, where there is no internet.
async function setUpBoard(id) {
  const { code, minutes } = await api(`/api/cameras/${id}/pair`, "POST", {});
  const box = $("confirm"), status = h("p", { role: "status" }, "Waiting for the board.");
  const timer = setInterval(async () => {
    try {
      if ((await api("/api/cameras")).find((c) => c.id === id)?.online) status.textContent = "The camera is online.";
    } catch { /* no internet while on the hotspot */ }
  }, 5000);
  box.onclose = () => { clearInterval(timer); location.reload(); };
  box.replaceChildren(h("h2", {}, "Set up the board"),
    h("p", { class: "quiet" }, `This code works once, for ${minutes} minutes.`),
    h("p", { class: "code" }, code),
    h("ol", { class: "todo" },
      h("li", {}, "Plug the board in. A used board: hold BOOT for 5 seconds."),
      h("li", {}, "On your phone, turn VPN off and join the Wi-Fi called RoomCam. Its password is shown in Arduino's Serial Monitor."),
      h("li", {}, "Open 192.168.4.1 if no page appears. Enter the home Wi-Fi, its password and this code."),
      h("li", {}, "Go back to your usual Wi-Fi.")),
    h("p", { class: "quiet" }, `Server: ${location.host}`), status,
    h("div", { class: "buttons" }, h("button", { class: "plain", onclick: () => box.close() }, "Done")));
  box.showModal();
}
function camerasGroup() {
  const name = h("input", { type: "text", required: true, maxLength: 40, placeholder: "Front door", "aria-label": "Name of the new camera" });
  const form = h("form", { class: "stack", onsubmit: attempt(async (e) => {
    e.preventDefault();
    const added = await api("/api/cameras", "POST", { name: name.value, tz: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" });
    await setUpBoard(added.id);
  }) }, name, h("div", {}, h("button", { class: "primary" }, "Add camera")));
  return group("Cameras", ...cameras.map((c) => h("div", { class: "row account" },
    h("span", {}, c.name, h("small", {}, `${c.online ? "Online" : "Offline"}${c.id === cam ? ", showing now" : ""}`)),
    h("div", { class: "row-buttons" },
      c.id === cam ? null : h("button", { class: "plain", onclick: () => showCamera(c.id) }, "View"),
      h("button", { class: "plain", onclick: attempt(() => setUpBoard(c.id)) }, "Set up board"),
      c.id === 1 ? null : h("button", { class: "plain", onclick: attempt(async () => {
        if (!(await ask("Remove this camera?", `${c.name} and all its recordings are deleted. This can't be undone.`, "Remove"))) return;
        await api(`/api/cameras/${c.id}`, "DELETE");
        localStorage.removeItem("cam");
        location.href = "/#settings";
        if (c.id !== cam) location.reload();
      }) }, "Remove")))), form);
}

// ==================== pages ====================

const PAGES = ["live", "recordings", "guide", "about", "settings"];
let page = "", settingsAt = 0, visited = "";
history.scrollRestoration = "manual";
// Puts Settings back where it was left, and bounces the option that was opened from it.
function returnToSettings() {
  scrollTo(0, settingsAt);
  const link = visited && $("settings").querySelector(`.links a[href="${visited}"]`);
  visited = "";
  if (!link) return;
  link.classList.add("visited");
  link.addEventListener("animationend", () => link.classList.remove("visited"), { once: true });
}
function route() {
  if (page === "settings") settingsAt = scrollY;
  page = me && !state ? "settings" : PAGES.find((p) => `#${p}` === location.hash) || "live";
  for (const p of PAGES) $(p).hidden = p !== page;
  if (page === "guide") buildGuide();
  if (page === "about") buildAbout();
  for (const a of document.querySelectorAll(".tabs a")) {
    if (a.hash === `#${page}`) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  }
  live.show(page === "live");
  if (page === "settings") buildSettings();
  if (page === "recordings") renderRecordings(); else stopSelecting();
  if (page === "settings") returnToSettings(); else scrollTo(0, 0);
}
addEventListener("hashchange", async () => {
  if (await openLink()) return;
  if ($("app").hidden) return;
  if (document.startViewTransition && !matchMedia("(prefers-reduced-motion: reduce)").matches) document.startViewTransition(route); else route();
});
// On a keyboard: L, R, G and S change page, D changes the theme.
addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || $("app").hidden || e.target.closest("input, select, dialog")) return;
  const page = { l: "live", r: "recordings", g: "guide", s: "settings" }[e.key.toLowerCase()];
  if (page) location.hash = page;
  if (e.key.toLowerCase() === "d") theme.toggle($("theme"));
});

// ==================== live updates ====================

live.addEventListener("message", ({ detail }) => {
  if (detail.type === "state") { state = detail; render(); }
  if (detail.type === "clip") loadClips();
});
live.addEventListener("down", () => {
  // Shows the login page if this device was logged out.
  api("/api/state").catch(() => {});
  $("stage-cover").hidden = false; $("stage-note").textContent = "Reconnecting"; });
live.addEventListener("playing", () => renderStage());
live.addEventListener("tick", () => {
  renderStage();
  $("fps").textContent = live.fps && state?.settings.power ? `${live.fps.toFixed(1)} fps` : "";
});

const change = attempt(async (patch) => { state = await api("/api/settings", "PATCH", patch); render(); });

// ==================== live page ====================

function renderStage() {
  if (!state) return;
  const fresh = live.lastAt && Date.now() - live.lastAt < 6000;
  const off = !state.settings.power;
  const note = off ? "The camera is off. Nothing is seen or recorded."
    : !state.online
    ? (state.lastSeen ? `Camera offline. Last seen ${ago(state.lastSeen)}. Check its power and Wi-Fi.` : "No camera yet. Plug it in and it will show up here.")
    : fresh ? "" : Date.now() - waitingSince < 15000 ? "Waiting for the camera"
    : "The camera is online, but its Wi-Fi is too slow to send video. Try it 2 to 4 metres from the router, or unplug it for 5 seconds.";
  if (fresh || off || !state.online || $("live").hidden) waitingSince = Date.now();
  if ($("stage-note").textContent !== note) $("stage-note").textContent = note;
  $("stage-cover").hidden = !note;
  $("stage-cover").style.background = off ? "#121315" : "";
  $("power-on").hidden = !off;
  $("photo").disabled = off || !live.last;
  $("record").disabled = off || (!state.online && !state.manual);
  $("full").disabled = $("power").disabled = off;
}

function signal(rssi) { return rssi > -60 ? "strong" : rssi > -72 ? "good" : "weak"; }
function niceTime(hhmm) { const d = new Date(); d.setHours(+hhmm.slice(0, 2), +hhmm.slice(3), 0, 0); return clock(d); }

function render() {
  const s = state.settings;
  theme.guard(state.armed, $("mode"));
  $("room-name").textContent = s.name;
  $("status").classList.toggle("ok", state.online);
  $("status").textContent = state.online && !s.power ? "Camera off" : state.online ? (state.health?.rssi ? `Online, ${signal(state.health.rssi)} signal` : "Online") : "Offline";

  choosePart($("mode"), ["off", "auto", "on"].indexOf(s.mode));
  for (const b of $("mode").children) b.disabled = !s.power;
  const photo = s.alerts && state.telegram ? " You'll get a photo on Telegram." : "";
  $("guard-title").textContent = state.armed ? "Guarding" : "Not guarding";
  $("guard-text").textContent = !s.power ? (s.mode === "off" ? "The camera is off." : "Guarding starts again when you turn the camera on.")
    : state.armed
    ? `Movement is recorded.${photo}${s.mode === "auto" ? ` Until ${niceTime(s.end)}.` : ""}`
    : s.mode === "auto" ? `Starts at ${niceTime(s.start)}. Nothing is recorded until then.`
    : "Nothing is recorded. You can still watch live.";

  renderLeaving();
  $("rec-badge").hidden = !state.recording;
  $("record").setAttribute("aria-pressed", String(state.manual));
  $("record").lastChild.textContent = state.manual ? "Stop" : "Record";
  renderStage();
  renderToday();
  renderHealth();
  live.canvas.style.visibility = state.online || live.last ? "visible" : "hidden";
}

let leaveUntil = 0, leaveTimer;
function renderLeaving() {
  const left = Math.ceil((leaveUntil - Date.now()) / 1000);
  const show = left > 0 && state.armed && state.online;
  if (!show) { leaveUntil = 0; clearInterval(leaveTimer); }
  $("leave").hidden = !show;
  if (show) { $("leave-left").textContent = left; $("leave").style.setProperty("--left", left / 30); }
}

$("mode").addEventListener("click", async (e) => {
  const mode = e.target.closest("button")?.dataset.mode;
  if (!mode || mode === state.settings.mode) return;
  const was = state.armed;
  navigator.vibrate?.(12);
  await change({ mode });
  if (!was && state.armed && state.online) {
    leaveUntil = Date.now() + 30000;
    clearInterval(leaveTimer);
    leaveTimer = setInterval(renderLeaving, 1000);
    renderLeaving();
  }
});
$("power").addEventListener("click", async () => {
  if (state.armed && !(await ask("Turn the camera off?", "It's guarding now. Guarding stops until you turn it back on.", "Turn off"))) return;
  await change({ power: false });
  if (!state.settings.power) { live.last = null; toast("Camera off"); }
});
$("power-on").addEventListener("click", async () => {
  await change({ power: true });
  if (state.settings.power) toast(state.armed ? "Camera on. You have 30 seconds to leave the room." : "Camera on");
});
$("photo").addEventListener("click", attempt(async () => {
  if (live.last) await saveFile(live.last, `room_${stamp(live.lastAt)}.jpg`);
}));
$("record").addEventListener("click", attempt(async () => {
  const on = !state.manual;
  state = await api("/api/record", "POST", { on });
  render();
  toast(on ? "Recording for up to 5 minutes" : "Saved in Recordings");
  if (!on) loadClips();
}));
$("full").addEventListener("click", attempt(async () => {
  if (document.fullscreenElement) return document.exitFullscreen();
  if (!$("stage").requestFullscreen) throw new Error("Full screen doesn't work in this browser.");
  await $("stage").requestFullscreen();
  await screen.orientation?.lock?.("landscape").catch(() => {});
}));
async function keepAwake() {
  try { wakeLock = document.hidden ? null : await navigator.wakeLock?.request("screen"); } catch { wakeLock = null; }
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) { keepAwake(); if (state && !$("app").hidden) loadClips(); } });
keepAwake();

// ==================== the day strip ====================

function strip(el, from, list) {
  const s = state.settings, parts = [];
  const minutes = (x) => +x.slice(0, 2) * 60 + +x.slice(3);
  const pct = (m) => (m / 1440) * 100;
  if (s.mode === "auto") {
    const a = minutes(s.start), b = minutes(s.end);
    for (const [x, y] of a < b ? [[a, b]] : [[0, b], [a, 1440]]) parts.push(h("div", { class: "window", style: `left:${pct(x)}%;width:${pct(y - x)}%` }));
  }
  for (const c of list) {
    const left = ((c.started - from) / DAY) * 100;
    parts.push(h("div", { class: `mark ${c.kind}`, style: `left:${left}%;width:${Math.min(100 - left, (c.duration / DAY) * 100)}%` }));
  }
  if (from === dayStart(Date.now())) parts.push(h("div", { class: "now", style: `left:${((Date.now() - from) / DAY) * 100}%` }));
  for (const hour of [0, 6, 12, 18, 24]) {
    const at = new Date(from); at.setHours(hour % 24);
    parts.push(h("span", { class: `hour${hour === 24 ? " last" : hour === 0 ? " first" : ""}`, style: `left:${pct(hour * 60)}%` }, new Intl.DateTimeFormat(undefined, { hour: "numeric" }).format(at)));
  }
  el.replaceChildren(...parts);
  el.setAttribute("role", "img");
  el.setAttribute("aria-label", `${list.length} recordings between midnight and midnight`);
  const nearest = (e) => {
    const r = el.getBoundingClientRect(), t = from + ((e.clientX - r.left) / r.width) * DAY;
    return list.reduce((best, c) => (!best || Math.abs(c.started - t) < Math.abs(best.started - t) ? c : best), null);
  };
  const hide = () => { $("peek").hidden = true; el.querySelector(".near")?.classList.remove("near"); };
  el.onclick = (e) => { hide(); const c = nearest(e); if (c) openClip(c, list); };
  el.onpointerleave = el.onpointercancel = hide;
  el.onpointermove = (e) => {                       // preview the nearest recording
    const c = nearest(e);
    if (!c) return;
    const mark = el.querySelectorAll(".mark")[list.indexOf(c)], r = mark.getBoundingClientRect(), peek = $("peek");
    el.querySelector(".near")?.classList.remove("near");
    mark.classList.add("near");
    const src = forCam(`/api/clips/${c.id}/thumb`);
    if (peek.firstElementChild.getAttribute("src") !== src) peek.firstElementChild.src = src;
    peek.lastElementChild.textContent = clock(c.started);
    peek.hidden = false;
    peek.style.left = `${Math.min(innerWidth - 80, Math.max(80, r.left + r.width / 2))}px`;
    peek.style.top = `${el.getBoundingClientRect().top - 10}px`;
  };
}

const kept = () => clips.filter((c) => !c.deleted);
const onDay = (from) => kept().filter((c) => c.started >= from && c.started < from + DAY);
const count = (n) => `${n} recording${n === 1 ? "" : "s"}`;

function renderToday() {
  const from = dayStart(Date.now()), list = onDay(from);
  strip($("today-strip"), from, list);
  $("today-count").textContent = list.length;
  $("today-unit").textContent = list.length === 1 ? "recording" : "recordings";
  $("today-text").textContent = list.length ? `Last one at ${clock(list[0].started)}` : "No movement recorded today";
}

// ==================== recordings page ====================

const loadClips = attempt(async () => {
  clips = await api("/api/clips");
  seedGlow();
  if (state) { renderToday(); renderRecordings(); }
});
function seedGlow() {
  const newest = kept()[0], canvas = $("glow");
  if (!newest || canvas.classList.contains("on")) return;
  const picture = new Image();
  picture.onload = () => {
    if (canvas.classList.contains("on")) return;      // live video got there first
    canvas.getContext("2d").drawImage(picture, 0, 0, 12, 9);
    canvas.classList.add("on");
  };
  picture.src = forCam(`/api/clips/${newest.id}/thumb`);
}
function openClip(clip, list) { player.open(clip, [...list].sort((a, b) => a.started - b.started)); }
player.addEventListener("changed", loadClips);

function renderRecordings() {
  if ($("recordings").hidden) return;
  const today = dayStart(Date.now());
  const oldest = kept().length ? dayStart(kept().at(-1).started) : today;
  const first = Math.min(oldest, today - 6 * DAY);
  const days = [];
  for (let t = today; t >= first; t = dayStart(t - DAY / 2)) days.unshift(t);
  const totals = days.map((d) => onDay(d).reduce((n, c) => n + c.duration, 0));
  const most = Math.max(...totals, 1);
  const scroll = $("days").scrollLeft;
  $("days").replaceChildren(...days.map((d, i) => h("button", {
    role: "radio", "aria-checked": String(d === day), "aria-label": `${longDay(d)}, ${count(onDay(d).length)}`,
    onclick: () => { day = d; picked.clear(); renderRecordings(); },
  }, h("span", { class: "bar" }, h("i", { style: `height:${totals[i] ? Math.max(8, (totals[i] / most) * 100) : 0}%` })),
    new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(d), h("b", {}, String(new Date(d).getDate())))));
  $("days").scrollLeft = scroll || $("days").scrollWidth;

  const trash = view === "trash";
  const all = onDay(day), starred = $("only-starred").getAttribute("aria-pressed") === "true";
  const list = trash ? clips.filter((c) => c.deleted).sort((a, b) => b.deleted - a.deleted) : starred ? all.filter((c) => c.starred) : all;
  shown = list;
  for (const id of picked) if (!list.some((c) => c.id === id)) picked.delete(id);
  document.querySelector(".timeline").hidden = trash;
  $("only-starred").hidden = $("select").hidden = trash;
  $("show-trash").setAttribute("aria-pressed", String(trash));
  $("select").setAttribute("aria-pressed", String(selecting));
  if (!trash) strip($("day-strip"), day, list);
  $("day-title").textContent = trash ? "Trash" : day === today ? "Today" : longDay(day);
  $("day-sum").textContent = trash ? `Deleted for good after ${TRASH_DAYS} days, or sooner if storage fills up.`
    : list.length ? `${count(list.length)}, ${length(list.reduce((n, c) => n + c.duration, 0))} in total` : "";
  $("no-clips").textContent = list.length ? "" : trash ? "The trash is empty." : starred ? "No starred recordings on this day." : day === today && !state.armed
    ? "Nothing today. Turn guarding on and movement will be saved here." : "Nothing moved while the camera was guarding.";
  $("clips").replaceChildren(...list.map(clipRow));
  renderActions();
}

const leftInTrash = (c) => Math.max(1, Math.ceil((c.deleted + TRASH_DAYS * DAY - Date.now()) / DAY));

function clipRow(c) {
  const note = view === "trash" ? `${new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" }).format(c.started)} · ${leftInTrash(c)} day${leftInTrash(c) === 1 ? "" : "s"} left`
    : `${c.kind === "manual" ? "Recorded by you, " : ""}${length(c.duration)}`;
  const main = h("button", { class: "open", onclick: () => {
    if (!selecting) return openClip(c, shown);
    if (!picked.delete(c.id)) picked.add(c.id);
    main.setAttribute("aria-pressed", String(picked.has(c.id)));
    renderActions();
  } },
    h("img", { src: forCam(`/api/clips/${c.id}/thumb`), alt: "", loading: "lazy", width: 112, height: 84 }),
    h("span", {}, h("b", {}, clock(c.started)), h("span", { class: "quiet" }, note)));
  if (selecting) main.setAttribute("aria-pressed", String(picked.has(c.id)));
  return h("li", {}, main, selecting ? h("span", { class: "tick", icon: "check" })
    : h("button", { class: "star", icon: "star", "aria-label": "Keep this recording", "aria-pressed": String(!!c.starred), onclick: attempt(async () => {
      await api(`/api/clips/${c.id}`, "PATCH", { starred: !c.starred });
      toast(c.starred ? "Star removed" : "Starred. It won't be deleted automatically.");
      loadClips();
    }) }));
}

// ---------- doing something to several at once ----------
const chosen = () => shown.filter((c) => picked.has(c.id));

function renderActions() {
  const trash = view === "trash", n = picked.size;
  $("actions").hidden = !selecting || !shown.length;
  if (busy) return;
  $("picked").textContent = `${n} selected`;
  $("pick-all").textContent = n && n === shown.length ? "None" : "All";
  $("pick-all").disabled = !shown.length;
  for (const id of ["bulk-star", "bulk-save", "bulk-delete", "bulk-restore"]) $(id).disabled = !n;
  $("bulk-star").hidden = $("bulk-save").hidden = trash;
  $("bulk-restore").hidden = !trash;
  $("bulk-star").lastChild.textContent = n && chosen().every((c) => c.starred) ? "Unstar" : "Star";
  $("bulk-delete").lastChild.textContent = trash ? "Delete forever" : "Delete";
}

function stopSelecting() {
  selecting = view === "trash";          // in the trash, tapping always selects
  picked.clear();
}

async function bulk(action, message) {
  const { done } = await api("/api/clips/bulk", "POST", { action, ids: [...picked] });
  picked.clear();
  selecting = view === "trash";
  await loadClips();
  toast(message(count(done)));
}

$("select").addEventListener("click", () => { selecting = !selecting; picked.clear(); renderRecordings(); });
$("show-trash").addEventListener("click", () => {
  view = view === "trash" ? "clips" : "trash";
  stopSelecting();
  renderRecordings();
});
$("pick-all").addEventListener("click", () => {
  if (picked.size === shown.length) picked.clear(); else for (const c of shown) picked.add(c.id);
  renderRecordings();
});
$("bulk-star").addEventListener("click", attempt(async () => {
  const on = !chosen().every((c) => c.starred);
  await bulk(on ? "star" : "unstar", (n) => `${on ? "Starred" : "Star removed from"} ${n}`);
}));
$("bulk-delete").addEventListener("click", attempt(async () => {
  if (view !== "trash") return bulk("trash", (n) => `Moved ${n} to trash`);
  if (!(await ask("Delete forever?", `${count(picked.size)} will be gone. This can't be undone.`, "Delete forever"))) return;
  await bulk("delete", (n) => `Deleted ${n}`);
}));
$("bulk-restore").addEventListener("click", attempt(() => bulk("restore", (n) => `Restored ${n}`)));
$("bulk-save").addEventListener("click", attempt(async () => {
  const list = chosen(), buttons = $("actions").querySelectorAll("button");
  let saved = 0, problem = "";
  busy = true;
  for (const b of buttons) b.disabled = true;
  // One at a time, so a phone never holds more than one video in memory.
  for (const [i, c] of list.entries()) {
    const step = `${i + 1} of ${list.length}`;
    try {
      const frames = [];
      $("picked").textContent = `Loading ${step}`;
      await loadFrames(c.id, (part) => frames.push(...part));
      download(await makeVideo(frames, (pct) => ($("picked").textContent = `${step}, ${pct}%`)), c.started);
      saved++;
    } catch (e) { problem = e.message; }
  }
  busy = false;
  for (const b of buttons) b.disabled = false;
  stopSelecting();
  renderRecordings();
  toast(problem ? `Downloaded ${saved} of ${list.length}. ${problem}` : `Downloaded ${count(saved)}`);
}));

$("only-starred").addEventListener("click", (e) => {
  const b = e.currentTarget;
  b.setAttribute("aria-pressed", String(b.getAttribute("aria-pressed") !== "true"));
  picked.clear();
  renderRecordings();
});

// ==================== settings page ====================

function row(label, hint, control) {
  return h("label", { class: "row" }, h("span", {}, label, hint ? h("small", {}, hint) : null), control);
}
const toggle = (key) => h("input", { type: "checkbox", class: "switch", role: "switch", checked: state.settings[key], onchange: (e) => change({ [key]: e.target.checked }) });
const choose = (key, options, parse = String) => {
  const el = h("select", { onchange: (e) => change({ [key]: parse(e.target.value) }) }, ...options.map(([v, t]) => h("option", { value: v }, t)));
  el.value = String(state.settings[key]);
  return el;
};
const slider = (key, min, max) => {
  const fill = (el) => el.style.setProperty("--at", `${((el.value - min) / (max - min)) * 100}%`);
  const el = h("input", { type: "range", min, max, step: 1, value: state.settings[key], oninput: (e) => fill(e.target), onchange: (e) => change({ [key]: Number(e.target.value) }) });
  fill(el);
  return el;
};
const time = (key) => h("input", { type: "time", value: state.settings[key], onchange: (e) => e.target.value && change({ [key]: e.target.value }) });
const group = (title, ...children) => h("div", { class: "group glass" }, h("h2", {}, title), ...children.filter(Boolean));

function buildSettings() {
  if (!me) return;
  const look = h("div", { class: "segment", id: "theme-pick", role: "radiogroup", "aria-label": "Theme" },
    ...[["light", "Light"], ["dark", "Dark"], ["auto", "Auto"]].map(([v, t]) => h("button", { role: "radio", onclick: (e) => theme.set(v, e.currentTarget) }, t)));
  const looks = h("div", { class: "looks", id: "look-pick", role: "radiogroup", "aria-label": "Look" },
    ...[["glass", "Glass"], ["oneui", "One UI"], ["material", "Material"], ["nothing", "Nothing"]].map(([v, t]) =>
      h("button", { role: "radio", "data-look": v, onclick: (e) => theme.wear(v, e.currentTarget) }, h("span", { class: "swatch", "aria-hidden": "true" }), t)));
  const theming = group("Theme", looks, look, h("p", { class: "quiet", style: "margin-top:.7rem" }, "Auto is light, and turns dark while the camera is guarding."));
  const leave = (path) => attempt(async () => { await push.turnOff().catch(() => {}); await api(path, "POST", {}); entered(); });
  const account = [group("Password", passwordForm()),
    group("This app",
      installEvent || matchMedia("(display-mode: standalone)").matches || navigator.standalone ? null
        : h("p", { class: "quiet" }, "To install it, open your browser's menu and choose Add to Home screen."),
      h("div", { class: "buttons" },
        installEvent ? h("button", { class: "primary", onclick: install }, "Install app") : null,
        h("button", { class: "plain", onclick: leave("/api/logout") }, "Log out"),
        h("button", { class: "plain", onclick: leave("/api/logout-all") }, "Log out everywhere")))];
  if (!state) {
    $("settings").replaceChildren(camerasGroup(), theming, ...account);
    return renderTheme();
  }
  $("settings").replaceChildren(...[
    theming,
    camerasGroup(),
    me.admin ? accountsGroup() : null,
    group("Schedule",
      row("Start guarding", "Used when guarding is set to Schedule", time("start")),
      row("Stop guarding", null, time("end"))),
    group("Movement",
      row("Sensitivity", "Lower it if you get false alerts", slider("sensitivity", 1, 5)),
      h("div", { class: "row" }, h("span", {}, "Areas to ignore", h("small", {}, "A fan, a curtain, a screen")), h("button", { class: "plain", onclick: editZones }, "Edit"))),
    group("Alerts",
      phoneRow(),
      me.admin && row("Photo on Telegram", state.telegram ? "When something moves" : state.telegramBot ? "Connect your chat below first" : "Add a bot token first", toggle("alerts")),
      row("Wait between alerts", null, choose("cooldown", [[0, "No wait"], [1, "1 min"], [2, "2 min"], [5, "5 min"], [15, "15 min"], [60, "1 hour"]], Number)),
      row("Camera offline", "Tell me if it stops while guarding", toggle("offlineAlert")),
      me.admin && h("div", { class: "buttons" },
        state.telegramBot ? h("button", { class: state.telegram ? "plain" : "primary", onclick: connectTelegram }, state.telegram ? "Change chat" : "Connect Telegram") : null,
        h("button", { class: "plain", disabled: !state.telegram, onclick: attempt(async () => { await api("/api/alert-test", "POST", {}); toast("Test alert sent"); }) }, "Test Telegram"))),
    group("Picture",
      row("Quality", "Lighter is smoother on slow Wi-Fi", choose("quality", [["light", "Light"], ["standard", "Standard"], ["sharp", "Sharp"]])),
      row("Brightness", null, slider("brightness", -2, 2)),
      row("Turn upside down", null, toggle("flip"))),
    group("Storage", h("div", { id: "storage" }),
      row("Keep recordings for", "Starred ones stay until you delete them", choose("keepDays", [[1, "1 day"], [3, "3 days"], [7, "7 days"], [14, "14 days"], [30, "30 days"]], Number))),
    group("Camera", h("dl", { class: "facts", id: "health" }),
      row("Room name", null, h("input", { type: "text", maxLength: 40, value: state.settings.name, onchange: (e) => e.target.value.trim() && change({ name: e.target.value.trim() }) }))),
    h("div", { class: "group glass phone-only" }, h("h2", {}, "Help"), h("div", { class: "links" },
      h("a", { href: "#guide" }, icon("guide"), "Guide", icon("more")),
      h("a", { href: "#about" }, icon("about"), "About", icon("more")))),
    ...account].filter(Boolean));
  renderHealth();
  renderTheme();
}

function phoneRow() {
  if (!push.supported()) return h("p", { class: "quiet" }, "This browser can't show notifications. On iPhone, add the app to your Home Screen first.");
  const box = h("input", { type: "checkbox", class: "switch", role: "switch", disabled: true });
  const test = h("button", { class: "plain", disabled: true, onclick: attempt(async () => { await push.test(); toast("Test notification sent"); }) }, "Test notification");
  const show = (on) => { box.checked = on; box.disabled = false; test.disabled = !on; };
  push.current().then((sub) => show(!!sub && Notification.permission === "granted")).catch(() => show(false));
  box.addEventListener("change", async () => {
    const on = box.checked;
    box.disabled = true;
    try {
      await (on ? push.turnOn() : push.turnOff());
      show(on);
      toast(on ? "Notifications on for this phone" : "Notifications off");
    } catch (e) { show(!on); toast(e.message); }
  });
  return h("div", {}, row("Notifications on this phone", "No Telegram or VPN needed", box), h("div", { class: "buttons" }, test));
}

// ---------- accounts (admin) ----------
function shareLink(token) {
  const url = `${location.origin}/#join=${token}`, box = $("confirm");
  box.onclose = null;
  box.replaceChildren(h("h2", {}, "Send this link"), h("p", { class: "quiet" }, "It works once, for 48 hours. Send it only to the person it's for."),
    h("input", { type: "text", readOnly: true, value: url, "aria-label": "Link", style: "width:100%;margin-top:.8rem", onfocus: (e) => e.target.select() }),
    h("div", { class: "buttons" },
      h("button", { class: "primary", onclick: attempt(async () => { await navigator.clipboard.writeText(url); toast("Link copied"); }) }, "Copy"),
      navigator.share ? h("button", { class: "plain", onclick: () => navigator.share({ url }).catch(() => {}) }, "Share") : null,
      h("button", { class: "plain", onclick: () => box.close() }, "Done")));
  box.showModal();
}
function accountsGroup() {
  const list = h("div", {});
  const load = attempt(async () => {
    const users = await api("/api/users");
    list.replaceChildren(...users.map((u) => h("div", { class: "row account" },
      h("span", {}, u.username || u.email, h("small", {}, u.asked ? "Asked for a password reset" : u.joined ? u.email : "Invited, not joined yet")),
      h("div", { class: "row-buttons" },
        h("button", { class: "plain", onclick: attempt(async () => { shareLink((await api(`/api/users/${u.id}/link`, "POST", {})).token); load(); }) }, u.joined ? "Reset link" : "New link"),
        h("button", { class: "plain", onclick: attempt(async () => {
          if (!(await ask("Remove this account?", `${u.username || u.email} won't be able to log in, and their cameras and recordings are deleted.`, "Remove"))) return;
          await api(`/api/users/${u.id}`, "DELETE");
          load();
        }) }, "Remove")))));
  });
  const email = h("input", { type: "email", required: true, placeholder: "name@example.com", "aria-label": "Email of the new account" });
  const form = h("form", { class: "stack", onsubmit: attempt(async (e) => {
    e.preventDefault();
    const { token } = await api("/api/users", "POST", { email: email.value });
    form.reset();
    shareLink(token);
    load();
  }) }, email, h("div", {}, h("button", { class: "primary" }, "Invite")));
  load();
  return group("Accounts", h("p", { class: "quiet" }, "Invited people see only their own cameras."), list, form);
}

function passwordForm() {
  const box = (id, label, hint) => [h("label", { htmlFor: id }, label),
    h("div", { class: "field" }, h("input", { id, type: "password", required: true, autocomplete: id === "old-pass" ? "current-password" : "new-password", ...hint }),
      h("button", { type: "button", class: "reveal", "data-for": id, "aria-label": "Show password", icon: "eye" }))];
  const error = h("p", { class: "error", role: "alert" });
  const form = h("form", { class: "stack", onsubmit: async (e) => {
    e.preventDefault();
    error.textContent = "";
    const button = form.querySelector(".primary");
    button.disabled = true;
    try {
      await api("/api/password", "POST", { current: $("old-pass").value, next: $("new-pass").value });
      push.refresh().catch(() => {});
      form.reset();
      toast("Password changed. Other devices are logged out.");
    } catch (err) { error.textContent = err.message; }
    button.disabled = false;
  } }, h("input", { type: "text", name: "username", autocomplete: "username", value: me.username, hidden: true }),
  ...box("old-pass", "Current password", {}), ...box("new-pass", "New password", { minLength: 10, placeholder: "10 or more characters" }),
  error, h("div", {}, h("button", { class: "primary" }, "Change password")));
  return form;
}

const connectTelegram = attempt(async () => {
  const chat = await api("/api/telegram/find", "POST", {});
  if (!(await ask("Is this you?", `Alerts and photos will go to ${chat.name} on Telegram.`, "Yes, connect", "primary"))) return;
  state = await api("/api/telegram/connect", "POST", { id: chat.id });
  render();
  buildSettings();
  await api("/api/alert-test", "POST", {});
  toast("Connected. Check Telegram for a test alert.");
});

function renderHealth() {
  if (!$("storage")) return;
  const { used, cap } = state.storage, hp = state.health;
  $("storage").replaceChildren(
    h("p", {}, `${size(used)} of ${size(cap)} used`),
    h("div", { class: "meter" }, h("i", { style: `width:${Math.min(100, (used / cap) * 100)}%` })),
    h("p", { class: "quiet" }, "When it's full, the oldest recordings are deleted first."));
  const facts = [["Status", state.online ? (state.settings.power ? "Online" : "Online, camera off") : "Offline"]];
  if (state.lastSeen && !state.online) facts.push(["Last seen", ago(state.lastSeen)]);
  if (hp) {
    facts.push(["Wi-Fi signal", `${signal(hp.rssi)} (${hp.rssi} dBm)`]);
    if (hp.sendMs) facts.push(["Time to send a frame", `${hp.sendMs} ms`]);
    if (hp.level >= 0) facts.push(["Picture", ["640 × 480", "640 × 480, lighter", "320 × 240", "320 × 240, lighter"][hp.level]]);
    if (state.online) facts.push(["Running for", length(hp.uptime * 1000 + Date.now() - hp.at).replace(/^(\d{2,}) min.*/, (_, m) => (m >= 1440 ? `${Math.floor(m / 1440)} days` : m >= 60 ? `${Math.floor(m / 60)} hr ${m % 60} min` : `${m} min`))]);
  }
  $("health").replaceChildren(...facts.flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v)]));
}

addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installEvent = e; if (!$("settings").hidden) buildSettings(); });
async function install() {
  installEvent.prompt();
  await installEvent.userChoice;
  installEvent = null;
  buildSettings();
}

// ---------- areas to ignore: 16 by 12 squares over the picture ----------
function editZones() {
  const box = $("zones");
  const cells = [...state.settings.mask].flatMap((c) => [8, 4, 2, 1].map((bit) => !!(parseInt(c, 16) & bit)));
  const board = h("div", { class: "zone-board" }, ...cells.map((off) => h("i", { class: off ? "off" : "" })));
  const url = live.last && URL.createObjectURL(live.last);
  if (url) board.style.backgroundImage = `url(${url})`;
  let paint = null;
  const touch = (e) => {
    const i = [...board.children].indexOf(document.elementFromPoint(e.clientX, e.clientY));
    if (i < 0) return;
    if (paint === null) paint = !cells[i];
    cells[i] = paint;
    board.children[i].classList.toggle("off", paint);
  };
  board.addEventListener("pointerdown", (e) => { paint = null; board.onpointermove = touch; touch(e); });
  for (const t of ["pointerup", "pointercancel", "pointerleave"]) board.addEventListener(t, () => { board.onpointermove = null; });
  const save = async () => {
    let mask = "";
    for (let i = 0; i < 192; i += 4) mask += ((cells[i] << 3) | (cells[i + 1] << 2) | (cells[i + 2] << 1) | cells[i + 3]).toString(16);
    if (!mask.includes("0") && /^f+$/.test(mask)) return toast("Leave at least one square clear.");
    await change({ mask });
    box.close();
    toast("Ignored areas saved");
  };
  box.replaceChildren(h("h2", {}, "Areas to ignore"),
    h("p", { class: "quiet" }, url ? "Tap or drag over anything that moves on its own. Movement in red squares is ignored." : "Open Live first to see your room behind the squares. Movement in red squares is ignored."),
    board,
    h("div", { class: "buttons" }, h("button", { class: "primary", onclick: save }, "Save areas"),
      h("button", { class: "plain", onclick: () => { cells.fill(false); for (const c of board.children) c.className = ""; } }, "Clear all"),
      h("button", { class: "plain", onclick: () => box.close() }, "Cancel")));
  box.onclose = () => url && URL.revokeObjectURL(url);
  box.showModal();
}

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js");
openLink().then((linked) => linked || start());
