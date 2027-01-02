import { $, h, icon, VERSION } from "./ui.js";

const REPO = "https://github.com/xeeshan-zs/room-cam";
const link = (href, text, extra = {}) => h("a", { href, ...(href.startsWith("http") ? { target: "_blank", rel: "noopener" } : {}), ...extra }, text);
const steps = (...items) => h("ol", {}, ...items.map((i) => h("li", {}, ...[].concat(i))));
const points = (...items) => h("ul", {}, ...items.map((i) => h("li", {}, ...[].concat(i))));
const p = (...text) => h("p", {}, ...text);
const b = (text) => h("strong", {}, text);
const go = (hash, text) => h("div", {}, link(hash, text, { class: "plain" }));
const code = (text) => h("pre", {}, h("code", {}, text));

const TOPICS = [
  ["install", "phone", "Put the app on your phone", () => [
    steps(["Open this site in Chrome on Android, or Safari on iPhone."],
      ["Open the browser's menu and choose ", b("Install app"), " or ", b("Add to Home screen"), "."],
      ["Open it from your home screen. You stay logged in for 30 days."])]],
  ["place", "live", "Place the camera", () => [
    points("Put it high in a corner, facing the door. Don't point it at a window, because bright light behind people turns them into shadows.",
      "Keep it 2 to 4 metres from the router. Right next to the router is often worse, not better.",
      "Use a good cable and a 5V 2A phone charger.",
      "Cover the red power light with a bit of black tape. It's wired to the power, so the app can't turn it off."),
    p("If other people use the room, tell them the camera is there.")]],
  ["guard", "shield", "Guard your room", () => [
    steps(["On the Live page, choose ", b("On"), " under Guarding."], "Leave within 30 seconds.",
      "If something moves, it's recorded, including about two seconds before the movement. Recording stops 15 seconds after the room is still."),
    p("Choose ", b("Schedule"), " to guard at the same hours every day. Set the hours in Settings."), go("#live", "Go to Live")]],
  ["watch", "film", "Watch and keep recordings", () => [
    points("Pick a day, then tap a recording or an amber mark on the day strip. Slide along the strip to preview.",
      "Tap the speed button to play up to 8 times faster.",
      [b("Star"), " a recording to keep it. Others are deleted after the number of days set in Settings, or sooner if storage fills up."],
      [b("Download"), " saves an MP4 to your phone's Downloads."],
      ["Tap ", b("Select"), " to star, download or delete several at once."],
      ["Deleted recordings wait in ", b("Trash"), " for 7 days. Open it to restore them or delete them forever."]), go("#recordings", "Go to Recordings")]],
  ["tune", "tune", "Stop false alerts", () => [
    points(["Lower ", b("Sensitivity"), " in Settings if it records nothing useful. Raise it if it misses you."],
      ["Use ", b("Areas to ignore"), " to paint over a fan, a curtain or a screen."],
      "Night pictures are grainy. Leave a small light on for better results."), go("#settings", "Go to Settings")]],
  ["notify", "phone", "Get alerts without a VPN", () => [
    steps(["In Settings, under Alerts, turn on ", b("Notifications on this phone"), " and allow them."], ["Tap ", b("Test notification"), "."]),
    p("On iPhone, add the app to your Home Screen first. If Android delivers them late, turn off battery saving for the app or Chrome."), go("#settings", "Go to Settings")]],
  ["telegram", "send", "Get alerts on Telegram", () => [
    steps(["In Telegram, message ", b("@BotFather"), " and send ", h("code", {}, "/newbot"), ". Copy the token it gives you."],
      ["On the computer, in the project's ", h("code", {}, "worker"), " folder, run this and paste the token when it asks:", code("npx wrangler secret put TELEGRAM_BOT_TOKEN"), "Type that line exactly as it is. The token goes in only when it asks for the value."],
      "Send your new bot any message.", ["In Settings here, tap ", b("Connect Telegram"), "."]),
    p("Where Telegram is blocked, you need a VPN on your phone to read alerts. The camera doesn't need one.")]],
  ["accounts", "lock", "Invite other people", () => [
    steps(["As admin, open ", b("Settings"), ", then ", b("Accounts"), "."], ["Type their email and tap ", b("Invite"), "."], "Send them the link. It works once, for 48 hours."),
    p("They see only their own cameras.")]],
  ["cameras", "live", "Add another camera", () => [
    steps(["In Settings, under ", b("Cameras"), ", type a name and tap ", b("Add camera"), "."], "Upload the camera code to the board once, over USB.", "Follow the steps shown: join the RoomCam Wi-Fi and enter your Wi-Fi and the code."),
    p("To move a camera to another Wi-Fi, hold BOOT for 5 seconds while it runs, and leave the code empty."),
    p("One account can have 4 cameras. Each added one keeps up to 300 MB of recordings. Removing it deletes them.")]],
  ["off", "power", "Turn the camera off", () => [
    p("Tap ", b("Turn off"), " on the Live page. The camera sensor stops, and the server refuses any video until you tap ", b("Turn on"), ". Guarding and schedules wait until then.")]],
  ["password", "lock", "Change or reset the password", () => [
    p("In Settings, under Password, type your current password and a new one. Your other devices are logged out."),
    p("Forgot it? Tap ", b("Forgot password?"), " on the login page. The admin is told and sends you a reset link."),
    p(b("Admin forgot it?"), " On the computer, in the ", h("code", {}, "worker"), " folder, run this and type a new one with 10 or more characters:"),
    code("npx wrangler secret put VIEW_PASSWORD"), go("#settings", "Go to Settings")]],
  ["slow", "bolt", "Video is slow or stops", () => [
    points(["Look at ", b("Time to send a frame"), " in Settings, under Camera. Under 150 ms is good. Over 400 ms means the Wi-Fi is struggling."],
      "Move the camera away from the router and from USB 3 devices.",
      "In the router's 2.4 GHz settings, try channel 1, 6 or 11 and a width of 20 MHz.",
      "The camera sends smaller pictures by itself when the Wi-Fi is slow, and sharper ones when it recovers.",
      ["If it stays slow, set ", b("Quality"), " to Light."])]],
  ["offline", "about", "The camera says offline", () => [
    steps("Check that the red light is on. If not, try another cable or charger.", "Unplug it for 5 seconds and plug it back in. It reconnects in about 15 seconds.",
      "Check that the Wi-Fi works and hasn't changed its name or password. The camera needs 2.4 GHz.")]],
];

export function buildGuide() {
  if ($("guide").firstChild) return;
  $("guide").append(
    h("header", {}, h("h2", {}, "How to use your room camera"), h("p", { class: "quiet" }, "Short answers for everyday use, and for when something isn't working.")),
    h("div", { class: "topics" }, ...TOPICS.map(([id, symbol, title, body]) => h("details", { class: "glass", id: `guide-${id}` },
      h("summary", {}, icon(symbol), title, icon("more")), h("div", { class: "body" }, ...body())))));
}

const spot = (symbol, title, text) => h("li", {}, h("span", { class: "spot" }, icon(symbol)), h("div", {}, h("b", {}, title), h("span", { class: "quiet" }, text)));

export function buildAbout() {
  if ($("about").firstChild) return;
  $("about").append(
    h("header", {}, h("h2", {}, "A security camera you own"),
      h("p", { class: "quiet" }, "A small ESP32 board watches one room and sends it here. There's no monthly fee, no camera company and no computer left running at home.")),
    h("div", { class: "cards" },
      h("div", { class: "glass maker" }, h("div", { class: "monogram", "aria-hidden": "true" }, "ZS"),
        h("h3", {}, link("https://zeeshan-sarfraz.web.app", "Zeeshan Sarfraz")), h("p", { class: "quiet" }, "Software developer, and the maker of this camera."),
        h("div", { class: "buttons" },
          h("a", { class: "primary", href: "https://github.com/xeeshan-zs", target: "_blank", rel: "noopener" }, icon("github"), "xeeshan-zs on GitHub"),
          h("a", { class: "plain", href: REPO, target: "_blank", rel: "noopener" }, icon("code"), "Source code"))),
      h("div", { class: "glass card" }, h("h3", {}, "How it works"),
        h("ul", { class: "path" },
          spot("live", "Camera", "An ESP32-S3 board with a small camera looks for movement by itself."),
          spot("lock", "Encrypted link", "It connects out to the server, so nothing at home is open to the internet."),
          spot("cloud", "Cloudflare", "A Worker passes on live video and stores recordings on the free plan."),
          spot("phone", "Your phone", "This app shows it. Alerts arrive as notifications or on Telegram."))),
      h("div", { class: "glass card" }, h("h3", {}, "Privacy"),
        h("p", {}, "Video goes only to the Cloudflare account of whoever runs this server. It's sent only while you watch or while something moves, and this app has no ads or tracking."),
        h("p", { class: "quiet" }, "It isn't end-to-end encrypted, so whoever controls the Cloudflare account can see it. This is a hobby project, not a certified alarm.")),
      h("div", { class: "glass card" }, h("h3", {}, "Version"),
        h("dl", { class: "facts" }, h("dt", {}, "App"), h("dd", {}, VERSION), h("dt", {}, "Licence"), h("dd", {}, "MIT"),
          h("dt", {}, "Also uses"), h("dd", {}, "Schibsted Grotesk, mp4-muxer")),
        h("p", {}, link(`${REPO}/blob/main/CHANGELOG.md`, "See what changed")))));
}
