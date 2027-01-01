import { $, h, icon, api, ask, attempt, ago, clock, dayStart, length, longDay, saveFile, size, stamp, toast } from "./ui.js";
import { Live } from "./live.js";
import { Player } from "./player.js";

const DAY = 86400000;
let state = null, clips = [], day = dayStart(Date.now()), installEvent = null, wakeLock = null;
const live = new Live(), player = new Player();

for (const el of document.querySelectorAll("[data-icon]")) el.prepend(icon(el.dataset.icon));

// ==================== start and log in ====================

async function start() {
  try { state = await api("/api/state"); } catch (e) {
    if (!$("login").hidden) return;
    return showLogin(e.message === "Log in first" ? "" : e.message);
  }
  $("login").hidden = true;
  $("app").hidden = false;
  live.start();
  route();
  render();
  loadClips();
  // Schedules run on the phone's time zone, so tell the server which one that is.
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (tz && state.settings.tz === "UTC" && tz !== "UTC") change({ tz });
}
function showLogin(message = "") {
  live.stop();
  $("app").hidden = true;
  $("login").hidden = false;
  $("login-error").textContent = message;
}
addEventListener("logged-out", () => showLogin());
$("login").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("login-error").textContent = "";
  try {
    await api("/api/login", "POST", { password: $("password").value });
    $("password").value = "";
    start();
  } catch (err) { $("login-error").textContent = err.message; }
});

// ==================== pages ====================

function route() {
  const page = ["live", "recordings", "settings"].find((p) => `#${p}` === location.hash) || "live";
  for (const p of ["live", "recordings", "settings"]) $(p).hidden = p !== page;
  for (const a of document.querySelectorAll(".tabs a")) {
    if (a.hash === `#${page}`) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  }
  live.show(page === "live");
  if (page === "settings") buildSettings();
  if (page === "recordings") renderRecordings();
  scrollTo(0, 0);
}
addEventListener("hashchange", route);

// ==================== live updates ====================

live.addEventListener("message", ({ detail }) => {
  if (detail.type === "state") { state = detail; render(); }
  if (detail.type === "clip") loadClips();
});
live.addEventListener("down", () => { $("stage-cover").hidden = false; $("stage-note").textContent = "Reconnecting"; });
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
    : fresh ? "" : "Waiting for the camera";
  if ($("stage-note").textContent !== note) $("stage-note").textContent = note;
  $("stage-cover").hidden = !note;
  $("stage-cover").style.background = off ? "#0c1320" : "";
  $("power-on").hidden = !off;
  $("photo").disabled = off || !live.last;
  $("record").disabled = off || (!state.online && !state.manual);
  $("full").disabled = $("power").disabled = off;
}

function signal(rssi) { return rssi > -60 ? "strong" : rssi > -72 ? "good" : "weak"; }
function niceTime(hhmm) { const d = new Date(); d.setHours(+hhmm.slice(0, 2), +hhmm.slice(3), 0, 0); return clock(d); }

function render() {
  const s = state.settings;
  document.documentElement.dataset.guard = state.armed ? "on" : "off";
  document.querySelector('meta[name="theme-color"]').content = state.armed ? "#17233b" : "#dbe6ea";
  $("room-name").textContent = s.name;
  $("status").classList.toggle("ok", state.online);
  $("status").textContent = state.online && !s.power ? "Camera off" : state.online ? (state.health?.rssi ? `Online, ${signal(state.health.rssi)} signal` : "Online") : "Offline";

  for (const b of $("mode").children) { b.setAttribute("aria-checked", String(b.dataset.mode === s.mode)); b.disabled = !s.power; }
  const photo = s.alerts && state.telegram ? " You'll get a photo on Telegram." : "";
  $("guard-title").textContent = state.armed ? "Guarding" : "Not guarding";
  $("guard-text").textContent = !s.power ? (s.mode === "off" ? "The camera is off." : "Guarding starts again when you turn the camera on.")
    : state.armed
    ? `Movement is recorded.${photo}${s.mode === "auto" ? ` Until ${niceTime(s.end)}.` : ""}`
    : s.mode === "auto" ? `Starts at ${niceTime(s.start)}. Nothing is recorded until then.`
    : "Nothing is recorded. You can still watch live.";

  $("rec-badge").hidden = !state.recording;
  $("record").setAttribute("aria-pressed", String(state.manual));
  $("record").lastChild.textContent = state.manual ? "Stop" : "Record";
  renderStage();
  renderToday();
  renderHealth();
  live.canvas.style.visibility = state.online || live.last ? "visible" : "hidden";
}

$("mode").addEventListener("click", async (e) => {
  const mode = e.target.closest("button")?.dataset.mode;
  if (!mode || mode === state.settings.mode) return;
  const was = state.armed;
  await change({ mode });
  if (!was && state.armed) toast("You have 30 seconds to leave the room.");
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
    parts.push(h("span", { class: `hour${hour === 24 ? " last" : ""}`, style: `left:${pct(hour * 60)}%` }, new Intl.DateTimeFormat(undefined, { hour: "numeric" }).format(at)));
  }
  el.replaceChildren(...parts);
  el.setAttribute("role", "img");
  el.setAttribute("aria-label", `${list.length} recordings between midnight and midnight`);
  el.onclick = (e) => {
    const r = el.getBoundingClientRect(), t = from + ((e.clientX - r.left) / r.width) * DAY;
    const nearest = list.reduce((best, c) => (!best || Math.abs(c.started - t) < Math.abs(best.started - t) ? c : best), null);
    if (nearest) openClip(nearest, list);
  };
}

const onDay = (from) => clips.filter((c) => c.started >= from && c.started < from + DAY);
const count = (n) => `${n} recording${n === 1 ? "" : "s"}`;

function renderToday() {
  const from = dayStart(Date.now()), list = onDay(from);
  strip($("today-strip"), from, list);
  $("today-text").textContent = list.length ? `${count(list.length)}. Last one at ${clock(list[0].started)}.` : "No movement recorded today.";
}

// ==================== recordings page ====================

const loadClips = attempt(async () => {
  clips = await api("/api/clips");
  if (state) { renderToday(); renderRecordings(); }
});
function openClip(clip, list) { player.open(clip, [...list].sort((a, b) => a.started - b.started)); }
player.addEventListener("changed", loadClips);

function renderRecordings() {
  if ($("recordings").hidden) return;
  const today = dayStart(Date.now());
  const oldest = clips.length ? dayStart(clips.at(-1).started) : today;
  const first = Math.min(oldest, today - 6 * DAY);
  const days = [];
  for (let t = today; t >= first; t = dayStart(t - DAY / 2)) days.unshift(t);
  const totals = days.map((d) => onDay(d).reduce((n, c) => n + c.duration, 0));
  const most = Math.max(...totals, 1);
  const scroll = $("days").scrollLeft;
  $("days").replaceChildren(...days.map((d, i) => h("button", {
    role: "radio", "aria-checked": String(d === day), "aria-label": `${longDay(d)}, ${count(onDay(d).length)}`,
    onclick: () => { day = d; renderRecordings(); },
  }, h("span", { class: "bar" }, h("i", { style: `height:${totals[i] ? Math.max(8, (totals[i] / most) * 100) : 0}%` })),
    new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(d), h("b", {}, String(new Date(d).getDate())))));
  $("days").scrollLeft = scroll || $("days").scrollWidth;

  const all = onDay(day), starred = $("only-starred").checked;
  const list = starred ? all.filter((c) => c.starred) : all;
  strip($("day-strip"), day, list);
  $("day-title").textContent = day === today ? "Today" : longDay(day);
  $("no-clips").textContent = list.length ? "" : starred ? "No starred recordings on this day." : day === today && !state.armed
    ? "Nothing today. Turn guarding on and movement will be saved here." : "Nothing moved while the camera was guarding.";
  $("clips").replaceChildren(...list.map((c) => h("li", {},
    h("button", { class: "open", onclick: () => openClip(c, list) },
      h("img", { src: `/api/clips/${c.id}/thumb`, alt: "", loading: "lazy", width: 112, height: 84 }),
      h("span", {}, h("b", {}, clock(c.started)), h("span", { class: "quiet" }, `${c.kind === "manual" ? "Recorded by you, " : ""}${length(c.duration)}`))),
    h("button", { class: "star", icon: "star", "aria-label": "Keep this recording", "aria-pressed": String(!!c.starred), onclick: attempt(async () => {
      await api(`/api/clips/${c.id}`, "PATCH", { starred: !c.starred });
      toast(c.starred ? "Star removed" : "Starred. It won't be deleted automatically.");
      loadClips();
    }) }))));
}
$("only-starred").addEventListener("change", renderRecordings);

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
const slider = (key, min, max) => h("input", { type: "range", min, max, step: 1, value: state.settings[key], onchange: (e) => change({ [key]: Number(e.target.value) }) });
const time = (key) => h("input", { type: "time", value: state.settings[key], onchange: (e) => e.target.value && change({ [key]: e.target.value }) });
const group = (title, ...children) => h("div", { class: "group" }, h("h2", {}, title), ...children.filter(Boolean));

function buildSettings() {
  if (!state) return;
  $("settings").replaceChildren(
    group("Schedule",
      row("Start guarding", "Used when guarding is set to Schedule", time("start")),
      row("Stop guarding", null, time("end"))),
    group("Movement",
      row("Sensitivity", "Lower it if you get false alerts", slider("sensitivity", 1, 5)),
      h("div", { class: "row" }, h("span", {}, "Areas to ignore", h("small", {}, "A fan, a curtain, a screen")), h("button", { class: "plain", onclick: editZones }, "Edit"))),
    group("Alerts",
      row("Photo on Telegram", state.telegram ? "When something moves" : state.telegramBot ? "Connect your chat below first" : "Add a bot token first", toggle("alerts")),
      row("Wait between alerts", null, choose("cooldown", [[0, "No wait"], [1, "1 min"], [2, "2 min"], [5, "5 min"], [15, "15 min"], [60, "1 hour"]], Number)),
      row("Camera offline", "Tell me if it stops while guarding", toggle("offlineAlert")),
      h("div", { class: "buttons" },
        state.telegramBot ? h("button", { class: state.telegram ? "plain" : "primary", onclick: connectTelegram }, state.telegram ? "Change chat" : "Connect Telegram") : null,
        h("button", { class: "plain", disabled: !state.telegram, onclick: attempt(async () => { await api("/api/alert-test", "POST", {}); toast("Test alert sent"); }) }, "Send test alert"))),
    group("Picture",
      row("Quality", "Lighter is smoother on slow Wi-Fi", choose("quality", [["light", "Light"], ["standard", "Standard"], ["sharp", "Sharp"]])),
      row("Brightness", null, slider("brightness", -2, 2)),
      row("Turn upside down", null, toggle("flip"))),
    group("Storage", h("div", { id: "storage" }),
      row("Keep recordings for", "Starred ones stay until you delete them", choose("keepDays", [[1, "1 day"], [3, "3 days"], [7, "7 days"], [14, "14 days"], [30, "30 days"]], Number))),
    group("Camera", h("dl", { class: "facts", id: "health" }),
      row("Room name", null, h("input", { type: "text", maxLength: 40, value: state.settings.name, onchange: (e) => e.target.value.trim() && change({ name: e.target.value.trim() }) }))),
    group("This app",
      installEvent || matchMedia("(display-mode: standalone)").matches || navigator.standalone ? null
        : h("p", { class: "quiet" }, "To install it, open your browser's menu and choose Add to Home screen."),
      h("div", { class: "buttons" },
        installEvent ? h("button", { class: "primary", onclick: install }, "Install app") : null,
        h("button", { class: "plain", onclick: attempt(async () => { await api("/api/logout", "POST", {}); showLogin(); }) }, "Log out"))));
  renderHealth();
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
start();
