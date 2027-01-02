// One-time setup:  npm run setup     (safe to run again to change a password or the Telegram bot)
// Secrets go straight to Cloudflare and to secrets.h on this computer. Nothing is printed or committed.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL("..", import.meta.url));
const secretsFile = fileURLToPath(new URL("../../room_camera_cloud/secrets.h", import.meta.url));
const rl = createInterface({ input: process.stdin, output: process.stdout });
const say = (text) => console.log(`\n${text}`);

function wrangler(args, options = {}) {
  const r = spawnSync(`npx wrangler ${args}`, { cwd: here, shell: true, stdio: "inherit", ...options });
  if (r.status !== 0) { console.error("\nThat step failed. Read the message above, fix it, and run npm run setup again."); process.exit(1); }
  return r;
}
async function askFor(question, check, problem) {
  for (;;) {
    const answer = (await rl.question(question)).trim();
    if (check(answer)) return answer;
    console.log(problem);
  }
}
const quoted = (s) => `"${s.replace(/[\\"]/g, "\\$&")}"`;
const existing = existsSync(secretsFile) ? readFileSync(secretsFile, "utf8") : "";
const old = (name) => {
  const m = new RegExp(`#define ${name}\\s+"((?:\\\\.|[^"\\\\])*)"`).exec(existing);
  const value = m ? m[1].replace(/\\(.)/g, "$1") : "";
  return /^(YOUR_|MADE_BY_SETUP)/.test(value) ? "" : value;
};

say("Step 1 of 4: log in to Cloudflare. A browser window opens. A free account is enough.");
if (spawnSync("npx wrangler whoami", { cwd: here, shell: true, encoding: "utf8" }).stdout?.includes("not authenticated")) wrangler("login");

say("Step 2 of 4: passwords.");
const wifiName = old("WIFI_SSID") || await askFor("Wi-Fi name (2.4 GHz): ", (s) => s.length > 0, "Type the Wi-Fi name.");
const wifiPass = old("WIFI_PASS") || await askFor("Wi-Fi password: ", (s) => s.length >= 8, "Wi-Fi passwords have at least 8 characters.");
// A camera added in the app has its own token ("2.abc..."). Publishing it as the first one would break both.
if (old("CAMERA_TOKEN").includes(".")) { console.error("secrets.h holds an added camera's token. Run setup with the first camera's secrets.h."); process.exit(1); }
const viewPassword = await askFor("New password for the camera app (10 or more characters, not one you use elsewhere): ",
  (s) => s.length >= 10 && s !== wifiPass, "Use at least 10 characters, and not your Wi-Fi password.");
const cameraToken = old("CAMERA_TOKEN") || randomBytes(24).toString("hex");

say("Step 3 of 4: Telegram alerts (press Enter to skip).\nIn Telegram, open @BotFather, send /newbot, and copy the token it gives you.");
const secrets = { VIEW_PASSWORD: viewPassword, CAMERA_TOKEN: cameraToken };
const botToken = await askFor("Bot token: ", (s) => !s || /^\d+:[\w-]{30,}$/.test(s), "That doesn't look like a bot token. Try again, or press Enter to skip.");
if (botToken) {
  secrets.TELEGRAM_BOT_TOKEN = botToken;
  await rl.question("Now open your new bot in Telegram, press Start, send it any message, then press Enter here. ");
  for (;;) {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/getUpdates`, { signal: AbortSignal.timeout(10000) }).then((r) => r.json()).catch(() => null);
    if (!res) {
      console.log("This computer can't reach Telegram, which is fine. Finish in the app: Settings, then Connect Telegram.");
      break;
    }
    if (!res.ok) { console.log("Telegram refused that token. Alerts are skipped for now; run setup again with the right one."); delete secrets.TELEGRAM_BOT_TOKEN; break; }
    const chat = res?.result?.map((u) => u.message?.chat).filter((c) => c?.type === "private").at(-1);
    if (chat) {
      const yes = await rl.question(`Send alerts to ${chat.first_name || chat.username}? (Y/n) `);
      if (!/^n/i.test(yes)) secrets.TELEGRAM_CHAT_ID = String(chat.id);
      break;
    }
    const again = await rl.question("No message found yet. Send the bot a message and press Enter, or type skip: ");
    if (/^s/i.test(again)) break;
  }
}

say("Step 4 of 4: publish. If this is a new account, Cloudflare asks you to choose a workers.dev name first.");
rl.pause();
const temp = mkdtempSync(join(tmpdir(), "room-cam-"));
const report = join(temp, "deploy.ndjson");
wrangler("deploy", { env: { ...process.env, WRANGLER_OUTPUT_FILE_PATH: report } });
wrangler("secret bulk", { input: JSON.stringify(secrets), stdio: ["pipe", "inherit", "inherit"] });
let host = existsSync(report) ? /[\w-]+\.[\w-]+\.workers\.dev/.exec(readFileSync(report, "utf8"))?.[0] : "";
rmSync(temp, { recursive: true, force: true });
if (!host) {
  rl.resume();
  host = (await askFor("Paste the workers.dev address shown above: ", (s) => /[\w-]+\.[\w-]+\.workers\.dev/.test(s), "It ends in .workers.dev"))
    .match(/[\w-]+\.[\w-]+\.workers\.dev/)[0];
}
writeFileSync(secretsFile, `// Written by npm run setup. Never commit this file.
#pragma once

#define WIFI_SSID    ${quoted(wifiName)}
#define WIFI_PASS    ${quoted(wifiPass)}
#define CLOUD_HOST   ${quoted(host)}
#define CAMERA_TOKEN ${quoted(cameraToken)}
`);
rl.close();
say(`Done. Your app: https://${host}  (log in as admin)\n
Next: open room_camera_cloud/room_camera_cloud.ino in Arduino IDE and upload it.
On your phone, open the address above, log in, and choose Install app or Add to Home screen.`);
