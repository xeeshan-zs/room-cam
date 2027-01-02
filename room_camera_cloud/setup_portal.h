// Setting the board up from a phone. A new board, or one whose BOOT button was held for 5 seconds,
// opens its own Wi-Fi with one page: home Wi-Fi, and the pairing code from the app.
#pragma once
#include <DNSServer.h>
#include <HTTPClient.h>
#include <Preferences.h>
#include <WebServer.h>

const int BOOT_BUTTON = 0;
const uint32_t PORTAL_TIMEOUT = 600000;    // a board that is already set up goes back to work after this

Preferences prefs;
String wifiSsid, wifiPass, cloudHost, cameraToken;

// What this board was told at setup. Kept on the board, so the same code can go on every board.
void loadSettings() {
  prefs.begin("cam", false);
  wifiSsid = prefs.getString("ssid", "");
  wifiPass = prefs.getString("pass", "");
  cloudHost = prefs.getString("host", CLOUD_HOST);
  cameraToken = prefs.getString("token", "");
}
void saveSettings() {
  prefs.putString("ssid", wifiSsid);
  prefs.putString("pass", wifiPass);
  prefs.putString("host", cloudHost);
  prefs.putString("token", cameraToken);
}

String escaped(const String& text) {       // network names come from strangers
  String out;
  for (char c : text) {
    if (c == '<') out += "&lt;";
    else if (c == '>') out += "&gt;";
    else if (c == '&') out += "&amp;";
    else if (c == '"') out += "&quot;";
    else out += c;
  }
  return out;
}
String onlyThese(const String& text, const char* extra) {
  String out;
  for (char c : text) if (isalnum((unsigned char)c) || strchr(extra, c)) out += c;
  return out;
}

// Swaps the one-time code for this camera's token. Returns an empty string if it worked.
String pair(const String& code) {
  NetworkClientSecure secure;
  secure.useBuiltinCACertBundle();
  HTTPClient http;
  if (!http.begin(secure, "https://" + cloudHost + "/api/pair")) return "That server address doesn't work.";
  http.addHeader("Content-Type", "application/json");
  int status = http.POST("{\"code\":\"" + code + "\"}");
  String reply = status > 0 ? http.getString() : "";
  http.end();
  if (status == 410) return "That code is wrong or has expired. Get a new one in the app.";
  if (status == 429) return "Too many tries. Wait 15 minutes.";
  int from = reply.indexOf("\"token\":\"");
  if (status != 200 || from < 0) return "Couldn't reach the server (" + String(status) + "). Check the address and the Wi-Fi's internet.";
  from += 9;
  String token = onlyThese(reply.substring(from, reply.indexOf('"', from)), ".");
  if (token.length() < 24) return "The server sent something unexpected.";
  cameraToken = token;
  return "";
}

// After the restart that follows the page: join the Wi-Fi, then use the code. Returns why not.
String finishSetup(const String& code) {
  WiFi.mode(WIFI_STA);
  WiFi.begin(wifiSsid.c_str(), wifiPass.c_str());
  for (int i = 0; i < 60 && WiFi.status() != WL_CONNECTED; i++) delay(500);
  if (WiFi.status() != WL_CONNECTED) return "Couldn't join that Wi-Fi. Check its name and password. It must be 2.4 GHz.";
  return code.length() ? pair(code) : "";
}

// Serves the setup page until it is filled in, then restarts. `problem` says why the last try failed.
void runPortal(bool wasSetUp, const String& problem) {
  String apPass = prefs.getString("ap", "");
  if (apPass.length() != 8) {
    apPass = String(10000000 + esp_random() % 90000000);
    prefs.putString("ap", apPass);
  }
  String name = "RoomCam-" + String((uint16_t)(ESP.getEfuseMac() >> 32), HEX);

  WiFi.mode(WIFI_AP_STA);
  int found = WiFi.scanNetworks();
  String networks;
  for (int i = 0; i < found && i < 20; i++) networks += "<option value=\"" + escaped(WiFi.SSID(i)) + "\">";
  WiFi.softAP(name.c_str(), apPass.c_str());
  Serial.printf("\nSetup: join the Wi-Fi \"%s\" (password %s), then open 192.168.4.1\n", name.c_str(), apPass.c_str());
  rgbLedWrite(RGB_LED_PIN, 0, 0, 12);        // dim blue: waiting for setup

  static DNSServer dns;
  static WebServer web(80);
  dns.start(53, "*", WiFi.softAPIP());       // any address opens the page
  auto page = [](const String& body) {
    web.send(200, "text/html; charset=utf-8",
      "<!doctype html><meta charset=utf-8><meta name=viewport content=\"width=device-width,initial-scale=1\"><title>Room camera setup</title>"
      "<style>body{font:16px/1.5 system-ui,sans-serif;max-width:24rem;margin:auto;padding:1.5rem;background:#17181b;color:#f1f2f4}"
      "label{display:block;margin-top:1rem;font-weight:600}input,button{box-sizing:border-box;width:100%;min-height:46px;margin-top:.3rem;padding:.6rem;border-radius:12px;border:1px solid #555;font:inherit;background:#26282d;color:inherit}"
      "button{margin-top:1.4rem;background:#ffc45c;color:#1d1e21;border:0;font-weight:700}.bad{color:#ff8b99}</style><h1>Room camera</h1>" + body);
  };
  auto form = [&, page](const String& note) {
    page((note.length() ? "<p class=bad role=alert>" + escaped(note) + "</p>" : String()) +
      "<form method=post action=/save>"
      "<label for=s>Wi-Fi name (2.4 GHz)</label><input id=s name=ssid list=n required maxlength=32 value=\"" + escaped(wifiSsid) + "\"><datalist id=n>" + networks + "</datalist>"
      "<label for=p>Wi-Fi password</label><input id=p name=pass type=password maxlength=63>"
      "<label for=c>Pairing code from the app" + String(wasSetUp ? " (leave empty to keep this camera)" : "") + "</label><input id=c name=code autocapitalize=characters maxlength=9" + String(wasSetUp ? "" : " required") + ">"
      "<label for=h>Server</label><input id=h name=host required value=\"" + escaped(cloudHost) + "\">"
      "<button>Connect</button></form>");
  };

  bool submitted = false;
  web.on("/", HTTP_GET, [&]() { form(problem); });
  web.on("/save", HTTP_POST, [&]() {
    String ssid = web.arg("ssid"), pass = web.arg("pass"), host = web.arg("host");
    String code = onlyThese(web.arg("code"), "-");
    host.trim();
    host.replace("https://", "");
    host = onlyThese(host, ".-:");
    if (!ssid.length() || !host.length()) return form("Fill in the Wi-Fi name and the server.");
    if (!code.length() && (!wasSetUp || host != cloudHost)) return form("Enter the pairing code from the app.");
    // The same network with the password left empty keeps the saved one.
    if (ssid != wifiSsid || pass.length()) wifiPass = pass;
    wifiSsid = ssid;
    cloudHost = host;
    saveSettings();
    prefs.putString("code", code);
    prefs.putBool("pending", true);
    prefs.putBool("setup", false);
    submitted = true;
    page("<p>Saved. The camera is restarting.</p><p>Go back to your usual Wi-Fi and check the app. If this setup Wi-Fi appears again, join it to see what went wrong.</p>");
  });
  web.onNotFound([]() {
    web.sendHeader("Location", "http://192.168.4.1/");
    web.send(302, "text/plain", "");
  });
  web.begin();

  uint32_t opened = millis();
  while (!submitted) {
    dns.processNextRequest();
    web.handleClient();
    if (wasSetUp && WiFi.softAPgetStationNum() == 0 && millis() - opened > PORTAL_TIMEOUT) {
      prefs.putBool("setup", false);
      break;
    }
    delay(5);
  }
  for (int i = 0; i < 400; i++) { web.handleClient(); delay(5); }   // let the last page arrive
  ESP.restart();
}

// Runs at start-up. Returns only when the board has everything it needs to work.
void setupBoard() {
  pinMode(BOOT_BUTTON, INPUT_PULLUP);
  loadSettings();
  bool ready = wifiSsid.length() && cloudHost.length() && cameraToken.length();
  if (prefs.getBool("pending", false)) {
    prefs.putBool("pending", false);
    String code = prefs.getString("code", "");
    prefs.remove("code");
    String problem = finishSetup(code);
    if (problem.length()) {
      Serial.println(problem);
      runPortal(cameraToken.length() > 0, problem);
    }
    saveSettings();
    WiFi.disconnect();
    return;
  }
  if (prefs.getBool("setup", false) || !ready) runPortal(ready, "");
}

// Holding BOOT for 5 seconds while running opens setup. Wi-Fi trouble alone never does.
void checkSetupButton() {
  static uint32_t since = 0;
  if (digitalRead(BOOT_BUTTON) != LOW) { since = 0; return; }
  if (!since) since = millis();
  else if (millis() - since > 5000) {
    prefs.putBool("setup", true);
    ESP.restart();
  }
}
