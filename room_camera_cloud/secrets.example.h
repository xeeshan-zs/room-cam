// The camera only takes CLOUD_HOST from this file (Wi-Fi and token are entered on its setup page).
// Keep it: "npm run setup" reads the others. Copy this file to secrets.h if you have none. secrets.h is in .gitignore: never commit it.
// "npm run setup" writes CLOUD_HOST and CAMERA_TOKEN for you.
#pragma once

#define WIFI_SSID    "YOUR_WIFI_NAME"       // must be 2.4 GHz
#define WIFI_PASS    "YOUR_WIFI_PASSWORD"
#define CLOUD_HOST   "room-cam.YOUR-NAME.workers.dev"
#define CAMERA_TOKEN "MADE_BY_SETUP"
