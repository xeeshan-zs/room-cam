export const VERSION = "2.1.0";

export const $ = (id) => document.getElementById(id);

// The camera this page is showing. Switching loads the page again, so nothing from the last one is left.
export const cam = Number(new URLSearchParams(location.search).get("cam") || localStorage.getItem("cam")) || 1;
export const forCam = (path) => (cam === 1 || !/^\/(ws\/view|api\/(state|settings|record|clips))/.test(path) ? path : `${path}${path.includes("?") ? "&" : "?"}cam=${cam}`);
export function showCamera(id, hash = "#live") {
  localStorage.setItem("cam", id);
  location.href = `/?cam=${id}${hash}`;
}

// Small element builder. Text is always set as text, never as HTML.
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k === "icon") el.append(icon(v));
    else if (k in el && k !== "list") el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...children.filter((c) => c !== null && c !== undefined));
  return el;
}

const PATHS = {
  sun: "M12 16.2a4.2 4.2 0 1 0 0-8.4 4.2 4.2 0 0 0 0 8.4zM12 2.8v2M12 19.2v2M2.8 12h2M19.2 12h2M5.5 5.5l1.4 1.4M17.1 17.1l1.4 1.4M18.5 5.5l-1.4 1.4M6.9 17.1l-1.4 1.4",
  moon: "M20 14.2A8.3 8.3 0 0 1 9.8 4 8.3 8.3 0 1 0 20 14.2z",
  guide: "M12 6.5C10 5 7 4.6 3.8 5v13.5c3.2-.4 6.200 0 8.200 1.500 2-1.500 5-1.900 8.200-1.500V5C17 4.600 14 5 12 6.500zM12 6.500V20",
  about: "M12 20.500a8.500 8.500 0 1 0 0-17 8.500 8.500 0 0 0 0 17zM12 11v5.200M12 7.800v.1",
  phone: "M8 3h8a1.500 1.500 0 0 1 1.500 1.500v15A1.500 1.500 0 0 1 16 21H8a1.500 1.500 0 0 1-1.500-1.500v-15A1.500 1.500 0 0 1 8 3zM11 18h2",
  shield: "M12 3.500l7 2.500v5.500c0 4.300-2.800 7.500-7 9-4.200-1.500-7-4.700-7-9V6z",
  lock: "M6 11h12v9H6zM8.500 11V8a3.500 3.500 0 0 1 7 0v3", send: "M20.500 4L3.500 11l6 2.300L12 20l3-5M20.500 4l-11 9.300",
  bolt: "M13 3L5.500 13.500H12L11 21l7.500-10.500H12z", more: "M9 5.500l6.500 6.500L9 18.500",
  cloud: "M7 18.500a4 4 0 0 1-.4-8 5.500 5.500 0 0 1 10.600-1A4.500 4.500 0 0 1 17 18.500z",
  code: "M8.500 7L3.500 12l5 5M15.500 7l5 5-5 5", eye: "M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12zM12 14.800a2.800 2.800 0 1 0 0-5.600 2.800 2.800 0 0 0 0 5.600z",
  hide: "M4 4l16 16M9.500 5.800A9 9 0 0 1 12 5.500c6 0 9.500 6.500 9.500 6.500a16 16 0 0 1-2.800 3.500M6.300 7.500A15.500 15.500 0 0 0 2.500 12S6 18.500 12 18.500a9 9 0 0 0 4.200-1M10 10a2.800 2.800 0 0 0 4 4",
  github: "M9.500 20v-3c-4 1-5-1.700-6-2.300M15 20.500v-3.600c0-1-.1-1.400-.5-1.900 3-.4 5.500-1.500 5.500-6a4.700 4.700 0 0 0-1.200-3.200c.2-.7.300-1.700-.2-3 0 0-1-.3-3.300 1.200a11.500 11.500 0 0 0-6 0C7 2.500 6 2.800 6 2.800c-.5 1.300-.4 2.300-.2 3A4.700 4.700 0 0 0 4.500 9c0 4.500 2.500 5.600 5.500 6-.4.500-.6 1.100-.5 1.900V20.500",
  photo: "M4 8h3l1.6-2.5h6.8L17 8h3v11H4zM12 16.5a3.3 3.3 0 1 0 0-6.6 3.3 3.3 0 0 0 0 6.6z",
  record: "M12 20a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  full: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5",
  live: "M3 7h12v10H3zM15 11l6-3.5v9L15 13",
  film: "M4 5h16v14H4zM8 5v14M16 5v14M4 9.7h4M4 14.3h4M16 9.7h4M16 14.3h4",
  tune: "M4 7h9M17 7h3M4 17h3M11 17h9M15 9.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM9 19.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z",
  power: "M12 3.5v8M7 6.6a7.5 7.5 0 1 0 10 0",
  star: "M12 4l2.4 5 5.6.7-4.1 3.8 1.1 5.5-5-2.8-5 2.8 1.1-5.5L4 9.7 9.6 9z",
  close: "M6 6l12 12M18 6L6 18", play: "M8 5l11 7-11 7z", pause: "M8 5h2.5v14H8zM13.5 5H16v14h-2.5z",
  prev: "M18 6l-8 6 8 6zM6 6v12", next: "M6 6l8 6-8 6zM18 6v12",
  check: "M5 12.5l4.5 4.5L19 7.5", restore: "M4 5v5h5M4.6 10a7.8 7.8 0 1 1-.2 4",
  save: "M12 4v11M7.5 11L12 15.5 16.5 11M5 20h14", trash: "M5 7h14M9 7V4.5h6V7M7 7l1 13h8l1-13",
};
export function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "i");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", PATHS[name]);
  svg.append(path);
  return svg;
}

let toastTimer;
export function toast(text) {
  $("toast").textContent = text;
  $("toast").classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("toast").classList.remove("show"), 3200);
}

export async function api(path, method = "GET", body) {
  let res;
  try {
    res = await fetch(forCam(path), { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body && JSON.stringify(body) });
  } catch { throw new Error("No internet connection."); }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== "/api/login") dispatchEvent(new Event("logged-out"));
  if (!res.ok) throw new Error(data.error || `That didn't work (${res.status}).`);
  return data;
}

// Run an action, and show the reason if it fails.
export const attempt = (fn) => async (...args) => { try { return await fn(...args); } catch (e) { toast(e.message); } };

export function ask(title, text, action, kind = "danger") {
  return new Promise((done) => {
    const box = $("confirm");
    let answer = false;
    box.replaceChildren(h("h2", {}, title), h("p", { class: "quiet" }, text),
      h("div", { class: "buttons" },
        h("button", { class: kind, onclick: () => { answer = true; box.close(); } }, action),
        h("button", { class: "plain", onclick: () => box.close() }, "Cancel")));
    box.onclose = () => done(answer);
    box.showModal();
  });
}

export async function saveFile(blob, name) {
  const file = new File([blob], name, { type: blob.type });
  const phone = matchMedia("(pointer: coarse)").matches;
  if (phone && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; }
    catch (e) { if (e.name === "AbortError") return; }
  }
  const url = URL.createObjectURL(blob);
  h("a", { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

const fmt = (options) => new Intl.DateTimeFormat(undefined, options);
export const clock = (t) => fmt({ hour: "numeric", minute: "2-digit" }).format(t);
export const longDay = (t) => fmt({ weekday: "long", day: "numeric", month: "long" }).format(t);
export const length = (ms) => {
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 60 ? `${s} sec` : `${Math.floor(s / 60)} min ${s % 60 ? `${s % 60} sec` : ""}`.trim();
};
export const position = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;
export const size = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.ceil(b / 1e3)} KB`);
export const stamp = (t) => {
  const d = new Date(t), p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
};
export const dayStart = (t) => new Date(t).setHours(0, 0, 0, 0);
export function ago(t) {
  const min = Math.round((Date.now() - t) / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  if (min < 1440) return `${Math.round(min / 60)} hr ago`;
  return fmt({ day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(t);
}
