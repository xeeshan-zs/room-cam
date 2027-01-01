# Changelog

Every update to the project is listed here, newest first.

## 1.3.0 (1 January 2027)

- GitHub Actions tests each pushed change to the server or app, then deploys it to Cloudflare.

## 1.2.1 (1 January 2027)

- The app notices within about a minute and a half when the camera loses power, instead of still saying "Online".
- The camera gives up on a stalled Wi-Fi link sooner and reconnects.

## 1.2.0 (1 January 2027)

- Turn the camera off and on from the app. Off stops the sensor on the board, and the server refuses any video until it's back on.
- The board's RGB light stays off while it runs.

## 1.1.0 (1 January 2027)

- Connect Telegram from the app's settings. Setup no longer needs Telegram to be reachable from your computer, which fixes "No message found yet" on networks that block it.

## 1.0.0 (1 January 2027)

First version.

- Live video from anywhere, through a free Cloudflare Worker
- Guarding: off, on a schedule, or on
- Motion detection on the camera, with the two seconds before the movement included
- Recordings kept for 7 days by default, oldest deleted first when storage is full
- Telegram photo alerts, and a message if the camera goes offline while guarding
- Installable app: day timeline, player, stars, MP4 export, photos, zoom, areas to ignore
- Login limits, signed sessions, and a separate secret token for the camera
- `npm run setup` for first-time setup, and `npm test` for the server
