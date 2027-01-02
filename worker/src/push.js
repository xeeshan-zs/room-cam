// Web Push with no payload, so nothing needs encrypting and the push company never sees the alert.
// The service worker fetches the words from the Room when it wakes.
const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const text = (value) => b64(new TextEncoder().encode(JSON.stringify(value)));
const ALGORITHM = { name: "ECDSA", namedCurve: "P-256" };
// Only real push services, so a subscription can't point the server anywhere else.
const SERVICES = /(^|\.)(fcm\.googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)$/;

export function isPushAddress(endpoint, testOrigin) {
  if (typeof endpoint !== "string" || endpoint.length > 1000) return false;
  try {
    const url = new URL(endpoint);
    return url.origin === testOrigin || (url.protocol === "https:" && SERVICES.test(url.hostname));
  } catch { return false; }
}

export async function newKeys() {
  const pair = await crypto.subtle.generateKey(ALGORITHM, true, ["sign", "verify"]);
  return {
    publicKey: b64(await crypto.subtle.exportKey("raw", pair.publicKey)),
    privateKey: await crypto.subtle.exportKey("jwk", pair.privateKey),
  };
}

// Returns the push service's status, or 0 if it couldn't be reached.
export async function sendPush(endpoint, keys) {
  const head = `${text({ typ: "JWT", alg: "ES256" })}.${text({
    aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: "https://github.com/xeeshan-zs/room-cam",
  })}`;
  const key = await crypto.subtle.importKey("jwk", keys.privateKey, ALGORITHM, false, ["sign"]);
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(head));
  try {
    const res = await fetch(endpoint, { method: "POST", headers: {
      Authorization: `vapid t=${head}.${b64(signature)}, k=${keys.publicKey}`, TTL: "3600", Urgency: "high" } });
    return res.status;
  } catch { return 0; }
}
