// Room camera, cloud version, for the GOOUUU ESP32-S3-CAM (N16R8).
// Arduino IDE: ESP32S3 Dev Module, Flash 16MB, PSRAM "OPI PSRAM",
// Partition Scheme "16M Flash (3MB APP/9.9MB FATFS)". Upload through the TTL USB-C port.
//
// The camera opens one secure WebSocket to your Worker. It sends video only while
// someone is watching, or while it is guarding and something moves.

#include <WiFi.h>
#include <NetworkClientSecure.h>
#include "esp_camera.h"
#include "esp_wifi.h"
#include "jpeg_decoder.h"
#if __has_include("secrets.h")
#include "secrets.h"          // only CLOUD_HOST is used, as the setup page's starting value
#endif
#ifndef CLOUD_HOST
#define CLOUD_HOST ""
#endif

// ---------- timing ----------
const uint32_t FRAME_GAP_MS    = 180;      // about 5 frames a second
const uint32_t KEEP_RECORDING  = 15000;    // keep going this long after the last movement
const uint32_t LEAVE_DELAY_MS  = 30000;    // time to leave the room after you turn guarding on
const uint32_t PING_EVERY_MS   = 20000;
const uint32_t SILENCE_LIMIT   = 65000;    // no answer for this long means the link is dead
const uint32_t OFFLINE_RESTART = 600000;

// ---------- lights ----------
// Kept off while running. The red PWR light is wired to the board's power, so no code can
// turn it off: cover it with a bit of black tape.
const int RGB_LED_PIN = 48;
#include "setup_portal.h"

// ---------- motion picture: each frame shrunk to 80x60 ----------
const int MW = 80, MH = 60, CELLS_X = 16, CELLS_Y = 12;

const uint8_t FLAG_RECORD = 1, FLAG_LIVE = 2, FLAG_ALERT = 4;

// ---------- the seconds before the movement ----------
const int PRE_SLOTS = 10;
const size_t SLOT_BYTES = 60 * 1024;
struct Slot { uint8_t* data; size_t len; uint32_t at; };
Slot pre[PRE_SLOTS];
int preNext = 0;

struct Config {
  int live = 0, armed = 0, sensitivity = 3, flip = 0, brightness = 0, quality = 14, power = 1;
  char mask[49] = "000000000000000000000000000000000000000000000000";
} cfg;

NetworkClientSecure net;
bool online = false, gotConfig = false, cameraRunning = false;
uint32_t lastPing = 0, lastHeard = 0, lastStatus = 0, lastOnline = 0, nextTry = 0, retryGap = 2000;

uint8_t* rgb = nullptr;      // shrunken frame
float* background = nullptr; // what the room normally looks like
uint8_t* packet = nullptr;   // outgoing WebSocket message
const size_t PACKET_BYTES = 200 * 1024;

int settle = 0, movingFrames = 0;
uint32_t armedAt = 0, lastMotion = 0, lastFrame = 0;
bool recording = false;
uint32_t statFrames = 0, statSendMs = 0, statStart = 0;
int captureFails = 0;

// ---------- picture size follows the Wi-Fi ----------
// 0 is the sharpest. A slow link gets smaller pictures instead of a frozen one.
struct Level { framesize_t size; int extraQuality; };
const Level LEVELS[] = { { FRAMESIZE_VGA, 0 }, { FRAMESIZE_VGA, 6 }, { FRAMESIZE_QVGA, 0 }, { FRAMESIZE_QVGA, 6 } };
const int LAST_LEVEL = 3, START_LEVEL = 2;
int level = START_LEVEL, levelFrames = 0;
float levelMs = 0;
uint32_t noUpgradeUntil = 0;

// ==================== camera ====================

bool startCamera() {
  camera_config_t c = {};
  c.ledc_channel = LEDC_CHANNEL_0;
  c.ledc_timer   = LEDC_TIMER_0;
  c.pin_pwdn  = -1;
  c.pin_reset = -1;
  c.pin_xclk  = 15;
  c.pin_sccb_sda = 4;
  c.pin_sccb_scl = 5;
  c.pin_d0 = 11;
  c.pin_d1 = 9;
  c.pin_d2 = 8;
  c.pin_d3 = 10;
  c.pin_d4 = 12;
  c.pin_d5 = 18;
  c.pin_d6 = 17;
  c.pin_d7 = 16;
  c.pin_vsync = 6;
  c.pin_href  = 7;
  c.pin_pclk  = 13;
  c.xclk_freq_hz = 20000000;
  c.pixel_format = PIXFORMAT_JPEG;
  c.frame_size   = FRAMESIZE_XGA;          // sizes the buffers; the video itself is VGA
  c.jpeg_quality = 14;
  c.fb_count     = 2;
  c.fb_location  = CAMERA_FB_IN_PSRAM;
  c.grab_mode    = CAMERA_GRAB_LATEST;
  esp_err_t err = esp_camera_init(&c);
  if (err != ESP_OK) {
    Serial.printf("Camera failed: 0x%x\n", err);
    return false;
  }
  sensor_t* s = esp_camera_sensor_get();
  s->set_framesize(s, LEVELS[level].size);
  captureFails = 0;
  cameraRunning = true;
  return true;
}

// Really stops the sensor: no clock, no pictures in memory.
void stopCamera() {
  esp_camera_deinit();
  cameraRunning = false;
  recording = false;
  movingFrames = 0;
  for (Slot& slot : pre) slot.len = 0;
  Serial.println("Camera off");
}

void applyPicture() {
  sensor_t* s = esp_camera_sensor_get();
  s->set_vflip(s, cfg.flip);
  s->set_hmirror(s, cfg.flip);
  s->set_brightness(s, cfg.brightness);
  applyLevel();
  settle = 0;                              // the picture changed, so learn the room again
}

void applyLevel() {
  sensor_t* s = esp_camera_sensor_get();
  if (s->status.framesize != LEVELS[level].size) s->set_framesize(s, LEVELS[level].size);
  s->set_quality(s, min(cfg.quality + LEVELS[level].extraQuality, 40));
  levelFrames = 0;
  levelMs = 0;
}

// Called after each frame with the time it took to send.
void adapt(uint32_t ms) {
  levelMs += ms;
  levelFrames++;
  bool verySlow = ms > 2500;
  if (level < LAST_LEVEL && (verySlow || (levelFrames >= 5 && levelMs / levelFrames > 350))) {
    level = verySlow ? LAST_LEVEL : level + 1;
    noUpgradeUntil = millis() + 30000;     // don't bounce between two sizes
  } else if (level > 0 && levelFrames >= 25 && levelMs / levelFrames < 200 && (int32_t)(millis() - noUpgradeUntil) >= 0) {
    level--;
  } else {
    if (levelFrames >= 25) levelFrames = levelMs = 0;
    return;
  }
  Serial.printf("Picture level %d (0 is sharpest)\n", level);
  applyLevel();
}

// Full power when the router is far, less when it is so close that the signal would distort.
void tuneWifi() {
  int rssi = WiFi.RSSI();
  WiFi.setTxPower(rssi > -40 ? WIFI_POWER_11dBm : rssi > -55 ? WIFI_POWER_15dBm : WIFI_POWER_19_5dBm);
}

// ==================== motion ====================

bool ignored(int x, int y) {
  int cell = (y * CELLS_Y / MH) * CELLS_X + (x * CELLS_X / MW);
  char h = cfg.mask[cell / 4];
  int value = h <= '9' ? h - '0' : h - 'a' + 10;
  return value & (8 >> (cell % 4));
}

bool sawMotion(camera_fb_t* fb) {
  esp_jpeg_image_cfg_t jc = {};
  jc.indata = fb->buf;
  jc.indata_size = fb->len;
  jc.outbuf = rgb;
  jc.outbuf_size = MW * MH * 3;
  jc.out_format = JPEG_IMAGE_FORMAT_RGB888;
  jc.out_scale = fb->width <= 320 ? JPEG_IMAGE_SCALE_1_4 : JPEG_IMAGE_SCALE_1_8;   // 80x60 either way
  esp_jpeg_image_output_t out = {};
  if (esp_jpeg_decode(&jc, &out) != ESP_OK || out.width != MW || out.height != MH) return false;

  auto light = [](int i) { return (rgb[i * 3] + 2 * rgb[i * 3 + 1] + rgb[i * 3 + 2]) / 4.0f; };

  if (settle < 15) {                       // about 3 seconds to learn the room
    for (int i = 0; i < MW * MH; i++) {
      background[i] = settle == 0 ? light(i) : background[i] * 0.7f + light(i) * 0.3f;
    }
    settle++;
    movingFrames = 0;
    return false;
  }

  // Remove the overall brightness change first, so clouds and auto exposure don't count.
  float shift = 0;
  for (int i = 0; i < MW * MH; i++) shift += light(i) - background[i];
  shift /= MW * MH;

  static const float THRESHOLD[] = { 34, 28, 22, 17, 13 };   // sensitivity 1 to 5
  static const float SHARE[]     = { 0.040f, 0.025f, 0.015f, 0.008f, 0.004f };
  float threshold = THRESHOLD[cfg.sensitivity - 1];
  int changed = 0, watched = 0;
  for (int y = 0; y < MH; y++) {
    for (int x = 0; x < MW; x++) {
      int i = y * MW + x;
      float diff = light(i) - background[i] - shift;
      background[i] += (light(i) - background[i]) * 0.06f;
      if (ignored(x, y)) continue;
      watched++;
      if (fabsf(diff) > threshold) changed++;
    }
  }
  if (watched == 0) return false;
  float share = (float)changed / watched;
  if (share > 0.75f) {                     // the whole picture changed: a light was switched
    settle = 0;
    return false;
  }
  movingFrames = share > SHARE[cfg.sensitivity - 1] ? movingFrames + 1 : 0;
  return movingFrames >= 2;                // two frames in a row, so one noisy frame is ignored
}

// ==================== WebSocket ====================

void dropLink(const char* why) {
  Serial.printf("Cloud link closed: %s\n", why);
  net.stop();
  online = false;
  recording = false;
  level = max(level, START_LEVEL);
  if (cameraRunning) applyLevel();
  nextTry = millis() + retryGap;
  retryGap = min<uint32_t>(retryGap * 2, 30000);
}

// The protocol needs clients to send a mask. TLS already protects the data, so the mask is zero.
bool sendMessage(uint8_t opcode, const uint8_t* head, size_t headLen, const uint8_t* body, size_t bodyLen) {
  size_t len = headLen + bodyLen;
  if (len + 14 > PACKET_BYTES) return true;
  size_t n = 0;
  packet[n++] = 0x80 | opcode;
  if (len < 126) {
    packet[n++] = 0x80 | len;
  } else if (len < 65536) {
    packet[n++] = 0x80 | 126;
    packet[n++] = len >> 8;
    packet[n++] = len;
  } else {
    packet[n++] = 0x80 | 127;
    for (int shift = 56; shift >= 0; shift -= 8) packet[n++] = (uint64_t)len >> shift;
  }
  memset(packet + n, 0, 4);
  n += 4;
  if (headLen) memcpy(packet + n, head, headLen);
  if (bodyLen) memcpy(packet + n + headLen, body, bodyLen);
  n += len;

  size_t sent = 0;
  while (sent < n) {
    size_t wrote = net.write(packet + sent, min<size_t>(n - sent, 8192));
    if (wrote == 0) {
      dropLink("couldn't send");
      return false;
    }
    sent += wrote;
  }
  return true;
}

bool sendText(const char* text) {
  return sendMessage(0x1, nullptr, 0, (const uint8_t*)text, strlen(text));
}

bool sendFrame(const uint8_t* jpeg, size_t len, uint32_t at, uint8_t flags) {
  uint16_t age = min<uint32_t>((millis() - at) / 10, 65535);
  uint8_t head[8] = { 1, flags, (uint8_t)age, (uint8_t)(age >> 8),
                      (uint8_t)at, (uint8_t)(at >> 8), (uint8_t)(at >> 16), (uint8_t)(at >> 24) };
  uint32_t t = millis();
  bool ok = sendMessage(0x2, head, sizeof(head), jpeg, len);
  uint32_t took = millis() - t;
  statSendMs += took;
  statFrames++;
  if (ok) adapt(took);
  return ok;
}

void handleText(const char* text) {
  lastHeard = millis();
  if (text[0] != 'C') return;              // "pong"
  Config next;
  if (sscanf(text, "C %d %d %d %d %d %d %48s %d", &next.live, &next.armed, &next.sensitivity,
             &next.flip, &next.brightness, &next.quality, next.mask, &next.power) < 7) return;
  next.sensitivity = constrain(next.sensitivity, 1, 5);
  next.quality = constrain(next.quality, 8, 40);
  if (strlen(next.mask) != 48) return;

  bool pictureChanged = !gotConfig || next.flip != cfg.flip || next.brightness != cfg.brightness || next.quality != cfg.quality;
  // You only need time to leave if you turned it on just now, not after a power cut.
  if (next.armed && !cfg.armed) {
    armedAt = millis() + (gotConfig ? LEAVE_DELAY_MS : 0);
    settle = 0;
  }
  if (!next.armed) recording = false;
  cfg = next;
  gotConfig = true;
  if (!cfg.power && cameraRunning) stopCamera();
  if (cfg.power && !cameraRunning) {
    if (!startCamera()) {
      delay(1000);
      ESP.restart();
    }
    pictureChanged = true;
    Serial.println("Camera on");
  }
  if (pictureChanged && cameraRunning) applyPicture();
  Serial.printf("Settings: live %d, guarding %d, sensitivity %d\n", cfg.live, cfg.armed, cfg.sensitivity);
}

bool readExact(uint8_t* to, size_t len) {
  uint32_t t = millis();
  while (len) {
    int got = net.read(to, len);
    if (got > 0) {
      to += got;
      len -= got;
    } else if (millis() - t > 5000 || !net.connected()) {
      return false;
    } else {
      delay(2);
    }
  }
  return true;
}

void readMessages() {
  while (online && net.available() >= 2) {
    uint8_t h[2];
    if (!readExact(h, 2)) return dropLink("bad message");
    size_t len = h[1] & 0x7f;
    if (len == 126) {
      uint8_t x[2];
      if (!readExact(x, 2)) return dropLink("bad message");
      len = (x[0] << 8) | x[1];
    }
    static uint8_t text[512];
    if (len >= sizeof(text)) return dropLink("message too long");
    if (!readExact(text, len)) return dropLink("bad message");
    text[len] = 0;
    uint8_t opcode = h[0] & 0x0f;
    if (opcode == 0x1) handleText((const char*)text);
    else if (opcode == 0x8) return dropLink("closed by the server");
    else if (opcode == 0x9) sendMessage(0xA, nullptr, 0, text, len);
  }
}

// Says which step fails: the router, the internet, the name lookup or the server itself.
void explainFailure() {
  char why[80] = "";
  int code = net.lastError(why, sizeof(why));
  auto reach = [](IPAddress ip, uint16_t port) {
    NetworkClient test;
    uint32_t t = millis();
    bool ok = test.connect(ip, port, 4000);
    t = millis() - t;
    test.stop();
    return ok ? (int)t : -(int)t;          // negative means it failed after that long
  };
  Serial.printf("Check: signal %d dBm, channel %d, error %d %s\n", (int)WiFi.RSSI(), (int)WiFi.channel(), code, why);
  Serial.printf("  router %d ms", reach(WiFi.gatewayIP(), 80));
  Serial.printf(", internet %d ms", reach(IPAddress(1, 1, 1, 1), 443));
  IPAddress ip;
  uint32_t t = millis();
  bool found = WiFi.hostByName(cloudHost.c_str(), ip) == 1;
  Serial.printf(", name lookup %s in %lu ms", found ? ip.toString().c_str() : "failed", (unsigned long)(millis() - t));
  if (found) Serial.printf(", server %d ms", reach(ip, 443));
  Serial.println();
}

void connectCloud() {
  Serial.printf("Connecting to %s\n", cloudHost.c_str());
  net.useBuiltinCACertBundle();            // checks that this really is your server
  net.setHandshakeTimeout(15);
  tuneWifi();
  net.setTimeout(8000);                    // give up on a stalled link quickly and reconnect
  if (!net.connect(cloudHost.c_str(), 443)) {
    explainFailure();
    return dropLink("couldn't connect");
  }

  uint8_t raw[16];
  esp_fill_random(raw, sizeof(raw));
  char key[25];
  static const char B64[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  int k = 0;
  for (int i = 0; i < 15; i += 3) {
    uint32_t v = (raw[i] << 16) | (raw[i + 1] << 8) | raw[i + 2];
    for (int shift = 18; shift >= 0; shift -= 6) key[k++] = B64[(v >> shift) & 63];
  }
  key[k++] = B64[raw[15] >> 2];
  key[k++] = B64[(raw[15] & 3) << 4];
  key[k++] = '=';
  key[k++] = '=';
  key[k] = 0;

  net.printf("GET /ws/camera HTTP/1.1\r\nHost: %s\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
             "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: %s\r\nAuthorization: Bearer %s\r\n\r\n",
             cloudHost.c_str(), key, cameraToken.c_str());

  String status = net.readStringUntil('\n');
  if (status.indexOf(" 101") < 0) {
    status.trim();
    Serial.printf("Server said: %s\n", status.c_str());
    return dropLink(status.indexOf(" 401") > 0 ? "this camera was removed: hold BOOT for 5 seconds to set it up again" : "not accepted");
  }
  while (true) {                           // skip the remaining headers
    String line = net.readStringUntil('\n');
    if (line.length() <= 1) break;
  }
  online = true;
  lastHeard = lastPing = lastOnline = millis();
  lastStatus = 0;
  retryGap = 2000;
  Serial.println("Connected to the cloud");
}

// ==================== main ====================

void sendStatus() {
  uint32_t span = max<uint32_t>(millis() - statStart, 1);
  tuneWifi();
  char text[64];
  snprintf(text, sizeof(text), "S %d %lu %lu %lu %d", (int)WiFi.RSSI(), (unsigned long)(millis() / 1000),
           (unsigned long)(statFrames * 10000ULL / span), (unsigned long)(statFrames ? statSendMs / statFrames : 0), level);
  Serial.println(text);
  sendText(text);
  statFrames = statSendMs = 0;
  statStart = millis();
}

void setup() {
  Serial.begin(115200);
  delay(300);
  rgbLedWrite(RGB_LED_PIN, 0, 0, 0);
  setupBoard();                             // opens the setup Wi-Fi first if the board needs it
  if (!psramFound()) {
    Serial.println("PSRAM not found. Set Tools > PSRAM to OPI PSRAM and upload again.");
    while (true) delay(1000);
  }
  rgb = (uint8_t*)malloc(MW * MH * 3);
  background = (float*)ps_malloc(MW * MH * sizeof(float));
  packet = (uint8_t*)ps_malloc(PACKET_BYTES);
  bool memoryOk = rgb && background && packet;
  for (Slot& slot : pre) {
    slot = { (uint8_t*)ps_malloc(SLOT_BYTES), 0, 0 };
    memoryOk = memoryOk && slot.data;
  }
  if (!memoryOk || !startCamera()) {
    Serial.println("Start-up failed. Check the camera ribbon. Restarting in 10 s...");
    delay(10000);
    ESP.restart();
  }
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(wifiSsid.c_str(), wifiPass.c_str());
  WiFi.setSleep(false);
  esp_wifi_set_bandwidth(WIFI_IF_STA, WIFI_BW_HT20);   // the narrow channel copes better with neighbours
  lastOnline = millis();
}

void loop() {
  checkSetupButton();
  uint32_t now = millis();

  if (!online) {
    if (now - lastOnline > OFFLINE_RESTART) ESP.restart();
    if (WiFi.status() == WL_CONNECTED && (int32_t)(now - nextTry) >= 0) connectCloud();
    else delay(50);
    return;
  }

  lastOnline = now;
  if (!net.connected()) return dropLink("lost");
  readMessages();
  if (!online) return;
  if (millis() - lastHeard > SILENCE_LIMIT) return dropLink("no answer");
  if (millis() - lastPing > PING_EVERY_MS) {
    lastPing = millis();
    if (!sendText("ping")) return;
  }
  bool busy = cfg.live || recording;
  if (lastStatus == 0 || millis() - lastStatus > (busy ? 10000 : 300000)) {
    lastStatus = millis();
    sendStatus();
    if (!online) return;
  }

  bool guarding = cfg.armed && (int32_t)(millis() - armedAt) >= 0;
  if (!cameraRunning || (!cfg.live && !guarding)) {
    delay(20);
    return;
  }
  if (millis() - lastFrame < FRAME_GAP_MS) {
    delay(2);
    return;
  }
  lastFrame = millis();

  camera_fb_t* fb = esp_camera_fb_get();
  if (!fb) {
    Serial.println("Frame capture failed");
    if (++captureFails >= 5) {             // the sensor is stuck, and a fresh start fixes it
      Serial.println("Restarting the camera board");
      delay(200);
      ESP.restart();
    }
    delay(100);
    return;
  }
  captureFails = 0;
  uint32_t at = millis();
  uint8_t flags = cfg.live ? FLAG_LIVE : 0;

  if (guarding && sawMotion(fb)) {
    lastMotion = at;
    if (!recording) {
      Serial.println("Movement: recording");
      recording = true;
      flags |= FLAG_ALERT;
      for (int i = 0; i < PRE_SLOTS && online; i++) {     // oldest first
        Slot& slot = pre[(preNext + i) % PRE_SLOTS];
        if (slot.len && at - slot.at < 4000) sendFrame(slot.data, slot.len, slot.at, FLAG_RECORD);
        slot.len = 0;
      }
    }
  }
  if (recording && at - lastMotion > KEEP_RECORDING) {
    Serial.println("Quiet again: recording saved");
    recording = false;
    if (online) sendText("M 0");
  }
  if (recording) flags |= FLAG_RECORD;

  if (online && flags) sendFrame(fb->buf, fb->len, at, flags);
  if (guarding && !recording && fb->len <= SLOT_BYTES) {
    Slot& slot = pre[preNext];
    memcpy(slot.data, fb->buf, fb->len);
    slot.len = fb->len;
    slot.at = at;
    preNext = (preNext + 1) % PRE_SLOTS;
  }
  esp_camera_fb_return(fb);
}
