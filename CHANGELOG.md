# Changelog

Every update to the project is listed here, newest first.

## 2.2.0 (2 January 2027)

- Set up a board from your phone: it opens its own Wi-Fi, where you enter the home Wi-Fi and a code from the app. The same camera code goes on every board.
- Hold BOOT for 5 seconds to move a camera to another Wi-Fi.
- Sharper video on slow Wi-Fi: lighter compression, and it steps back up sooner.
- Needs one USB upload per board. A board that already works must be paired again after it; until then the old code keeps working.

## 2.1.0 (2 January 2027)

- Several cameras per account, each with its own live view, recordings, settings and alerts. Switch between them at the top of the app.
- Add a camera in Settings: the app gives the two lines its board needs.
- Invited people can add their own cameras. Nobody, including admin, can see another account's cameras in the app.
- Up to 4 cameras per account and 8 on a server. Each added camera keeps up to 300 MB, taken from the first camera's share.

## 2.0.0 (2 January 2027)

- Accounts. The first one is `admin`, with the password you already use. Admin invites people with a one-time link.
- Forgot password: the admin is told and sends a reset link.
- Log out everywhere. Logging out now also clears cached recording pictures.
- Login tries are limited per account as well as per address.
- Everyone has to log in again after this update.

## 1.10.0 (2 January 2027)

- One UI, Material and Nothing each have their own layout and controls: a tall title in One UI, an app bar and navigation bar in Material, and picture tiles and round buttons in Nothing.
- Material is teal instead of purple.
- The name on the login and About pages is Zeeshan Sarfraz, and opens the portfolio website.

## 1.9.0 (2 January 2027)

- Four looks under Settings > Theme: Glass, One UI, Material and Nothing. Each has light, dark and auto.
- Settings keeps your place when you return from Guide or About, and the option you opened bounces.

## 1.8.0 (2 January 2027)

- Live shows the guarding state and today's recording count in large type.
- Turning guarding on counts down the 30 seconds you have to leave.
- Panels glide in with a light sweep, and take the room's colours before live video starts.
- Tidier player and trash on phones.

## 1.7.0 (2 January 2027)

- Alerts can arrive as notifications from the app, without Telegram or a VPN. Turn them on under Settings > Alerts on each phone.

## 1.6.0 (2 January 2027)

- Deleted recordings go to Trash. Restore them from there, or they're deleted for good after 7 days. If storage fills up, the trash is emptied first.
- Select several recordings to star, download, delete or restore them together.
- Download saves the MP4 straight to your phone instead of opening the share menu.
- Heavier frosted glass, and a charcoal grey dark theme instead of navy.

## 1.5.0 (2 January 2027)

- The camera adapts to its Wi-Fi: smaller, lighter pictures when sending is slow, sharper ones when it recovers.
- Transmit power follows the distance to the router, and the camera uses the narrower 20 MHz channel.
- A stuck camera sensor restarts by itself.
- When the camera can't connect, Serial Monitor shows which step failed: router, internet, name lookup or server.
- The app says when the camera's Wi-Fi is too slow, instead of only "Waiting for the camera".

## 1.4.0 (2 January 2027)

- New glass look. The colours behind the panels come from the live picture of the room.
- Light and dark themes with a button in the header, or Auto, which turns dark while guarding.
- Guide page with everyday help and fixes, and an About page.
- Change the password in Settings. Other devices are logged out. A forgotten one can still be reset from the computer.
- Slide along the day strip to preview recordings. On a keyboard, L, R, G and S change page and D changes the theme.
- Login limits now also hold when many guesses are sent at once.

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
