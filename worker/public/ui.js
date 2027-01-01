export const $ = (id) => document.getElementById(id);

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
    res = await fetch(path, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body && JSON.stringify(body) });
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
