// Minutes since midnight in the given time zone.
export function localMinutes(now, tz) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(now);
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  return get("hour") * 60 + get("minute");
}

export const toMinutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

export function isArmed(s, now = Date.now()) {
  if (s.power === false) return false;     // the camera itself is switched off
  if (s.mode === "on") return true;
  if (s.mode !== "auto") return false;
  const t = localMinutes(now, s.tz), a = toMinutes(s.start), b = toMinutes(s.end);
  if (a === b) return true;
  return a < b ? t >= a && t < b : t >= a || t < b; // the second form crosses midnight
}

// How long until the schedule next switches, so the alarm can land on it.
export function msToNextSwitch(s, now = Date.now()) {
  if (s.mode !== "auto") return Infinity;
  const t = localMinutes(now, s.tz);
  const gaps = [s.start, s.end].map((x) => (toMinutes(x) - t + 1440) % 1440 || 1440);
  return Math.min(...gaps) * 60000 - (now % 60000);
}
