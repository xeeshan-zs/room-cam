# Room camera

A security camera for one room, built from an ESP32-S3-CAM board and Cloudflare's free plan. Watch live from anywhere, save movement for a week, and get a photo on Telegram when something moves. No PC left on at home, no port forwarding, no monthly cost.

![The app in light and dark themes, with recordings and the player](docs/app.png)

The glass picks up soft colours from the live picture. Choose a light or dark theme, or Auto, which goes dark while the camera is guarding.

## What it does

- **Live view** from any network, with zoom, photos and manual recording
- **Off switch** in the app that stops the camera sensor itself
- **Guarding** off, on, or on a schedule, with 30 seconds to leave the room
- **Motion recordings** that include the two seconds before the movement
- **Phone notifications** from the app itself, with no Telegram or VPN needed
- **Telegram alerts** with a photo, plus a warning if the camera goes offline while guarding
- **Recordings** on a day timeline, with fast playback, stars, and MP4 downloads
- **Trash** that keeps deleted recordings for 7 days, and select several to act on at once
- **Areas to ignore**, such as a fan or a curtain
- **Guide** built into the app
- **Accounts**: the admin invites people with a one-time link. Each account sees only its own cameras, up to 4
- **Installable** on Android, iPhone and desktop

## How it works

```
ESP32-S3-CAM  --secure WebSocket-->  Cloudflare Worker + Durable Object  -->  app on your phone
 finds movement                       relays live video, stores clips     -->  Telegram photo
```

The camera connects out to the Worker, so it works behind any router. It sends video only while someone is watching or something is moving.

## What you need

- GOOUUU ESP32-S3-CAM (N16R8), or another ESP32-S3 camera board with the same pins
- 2.4 GHz Wi-Fi and a steady 5V 2A supply
- Arduino IDE with the **esp32** boards package 3.x (made with 3.3.12)
- Node.js 22 or newer
- A free Cloudflare account, and Telegram if you want alerts

## Set it up

1. Publish the server. This asks for your passwords, deploys the Worker and writes `room_camera_cloud/secrets.h`:

   ```
   cd worker
   npm install
   npm run setup
   ```

2. Open `room_camera_cloud/room_camera_cloud.ino` in Arduino IDE and choose:

   | Setting | Value |
   | --- | --- |
   | Board | ESP32S3 Dev Module |
   | Flash Size | 16MB |
   | PSRAM | OPI PSRAM |
   | Partition Scheme | 16M Flash (3MB APP/9.9MB FATFS) |

3. Plug in the **TTL** USB-C port and upload.
4. Open the address from step 1 on your phone, log in as `admin` with that password, and install the app.
5. Open Serial Monitor at 115200. It shows a Wi-Fi name starting `RoomCam-` and its password.
6. In the app, under **Settings > Cameras**, tap **Set up board** to get a code.
7. Join the `RoomCam-` Wi-Fi on your phone (VPN off), open `192.168.4.1`, and enter your home Wi-Fi and the code. Serial Monitor should then say `Connected to the cloud`.

To change a camera's Wi-Fi later, hold **BOOT** for 5 seconds while it runs.

## Free plan limits

Recordings use the 5 GB that Cloudflare's free plan gives Durable Objects. The app stops at 4.5 GB and deletes the oldest unstarred recordings first. That is roughly 2 hours of movement a day for a week. If a daily limit is reached, the service pauses until the next day instead of charging you.

## Security

- Secrets live in Cloudflare and in `secrets.h`, which is in `.gitignore`. Never commit that file.
- Change the password in the app under **Settings > Password**. If you forget it, run `npx wrangler secret put VIEW_PASSWORD` in `worker/` and enter a new one.
- Every account needs a password, an address is blocked after 5 wrong tries, and only accepts requests from itself.
- The camera checks the server's certificate and uses its own secret token.
- Video is encrypted on the way, but it isn't end-to-end encrypted: whoever controls your Cloudflare account can see it.
- If other people use the room, tell them the camera is there.

This is a hobby project, not a certified alarm. A power or internet cut stops it.

## Working on it

```
cd worker
npm test          # runs the real Worker with a fake camera and a fake Telegram
npm run deploy    # publishes your changes
```

### Automatic deploys

Each push to `main` that changes `worker/` is tested and then published by GitHub Actions. To switch it on, add two secrets in the repository under **Settings > Secrets and variables > Actions**:

- `CLOUDFLARE_API_TOKEN`: in Cloudflare, go to **My Profile > API Tokens > Create Token** and use the **Edit Cloudflare Workers** template
- `CLOUDFLARE_ACCOUNT_ID`: shown by `npx wrangler whoami`

Passwords set by `npm run setup` stay in Cloudflare and aren't touched. Camera code still needs a USB upload from Arduino IDE.

| Folder | What's in it |
| --- | --- |
| `room_camera_cloud/` | Camera code |
| `worker/src/` | Server: login, live relay, storage, schedule, alerts |
| `worker/public/` | The app |
| `worker/test/` | Tests |

Updates are listed in [CHANGELOG.md](CHANGELOG.md).

## Licence

[MIT](LICENSE). The Schibsted Grotesk font is under the SIL Open Font License, and mp4-muxer is under MIT. Their licences sit next to the files.
