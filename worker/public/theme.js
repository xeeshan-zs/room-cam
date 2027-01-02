// Loaded before the page draws, so the right theme shows from the first moment.
// "auto" follows the room: light when it isn't guarding, dark when it is.
(() => {
  const root = document.documentElement;
  const read = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
  const write = (key, value) => { try { localStorage.setItem(key, value); } catch {} };
  // Each look has its own light and dark. These colour the phone's status bar.
  const COLORS = {
    glass: { light: "#d5e2e8", dark: "#17181b" }, oneui: { light: "#f1f1f3", dark: "#0f0f11" },
    material: { light: "#fef7ff", dark: "#141218" }, nothing: { light: "#eeeeec", dark: "#0b0b0b" },
  };
  let choice = ["light", "dark", "auto"].includes(read("theme")) ? read("theme") : "auto";
  let guarding = read("guarding") === "1";
  let look = Object.hasOwn(COLORS, read("look")) ? read("look") : "glass";

  const resolved = () => (choice === "auto" ? (guarding ? "dark" : "light") : choice);
  function apply() {
    root.dataset.theme = resolved();
    root.dataset.look = look;
    root.dataset.guard = guarding ? "on" : "off";
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = COLORS[look][resolved()];
  }

  // The new theme spreads out from the button that was pressed.
  function spread(change, from) {
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!document.startViewTransition || calm || document.hidden) return change();
    const r = from?.getBoundingClientRect?.();
    const x = r ? r.left + r.width / 2 : innerWidth / 2, y = r ? r.top + r.height / 2 : 0;
    const size = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    root.classList.add("theme-spread");
    const move = document.startViewTransition(change);
    move.ready.then(() => root.animate(
      { clipPath: [`circle(0 at ${x}px ${y}px)`, `circle(${size}px at ${x}px ${y}px)`] },
      { duration: 520, easing: "cubic-bezier(.3,.7,.2,1)", pseudoElement: "::view-transition-new(root)" })).catch(() => {});
    move.finished.finally(() => root.classList.remove("theme-spread"));
  }

  window.theme = {
    get choice() { return choice; },
    get now() { return resolved(); },
    set(next, from) {
      const before = resolved();
      choice = next;
      write("theme", next);
      resolved() === before ? apply() : spread(apply, from);
      dispatchEvent(new Event("theme"));
    },
    get look() { return look; },
    wear(next, from) {
      if (next === look || !Object.hasOwn(COLORS, next)) return;
      look = next;
      write("look", next);
      spread(apply, from);
      dispatchEvent(new Event("theme"));
    },
    toggle(from) { this.set(resolved() === "dark" ? "light" : "dark", from); },
    guard(on, from) {
      if (on === guarding) return;
      const before = resolved();
      guarding = on;
      write("guarding", on ? "1" : "0");
      resolved() === before ? apply() : spread(apply, from);
      dispatchEvent(new Event("theme"));
    },
  };
  apply();
})();
