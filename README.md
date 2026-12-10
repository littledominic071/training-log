# Training Log Social

Self-hosted, multi-account workout tracker with a Strava-style social layer, built to be exposed to the internet behind HTTPS. **Read SECURITY.md before you do.**
No npm dependencies: Node's built-in `http` and `node:sqlite`, plus one static HTML file.

## Install on Unraid
**1. Get the image onto the server** (pick one):
- **Build on Unraid (no registry needed):** copy this folder to `/mnt/user/appdata/trainlog-social-src/`, open the Unraid terminal and run
  `cd /mnt/user/appdata/trainlog-social-src && docker build -t trainlog-social:latest .`
  Re-run it after updating the files, then restart the container.
- **GitHub + GHCR:** push this folder to your own GitHub repo (the included workflow publishes `ghcr.io/<you>/trainlog-social:latest`), then edit `<Repository>` in the template to that name.

**2. Add the template.** Copy `unraid/trainlog-social.xml` to `/boot/config/plugins/dockerMan/templates-user/` on the flash drive.
Then Docker tab → **Add Container** → choose **trainlog-social** from the Template dropdown. (Replace `YOURUSER` in the URLs if you publish it.)

**3. Apply.** Keep the defaults, but fill in **Admin usernames** with the username you will register (otherwise the first account created becomes admin) and set **Secure cookies** and **Trust proxy headers** to `true` once you are behind HTTPS. Then open the WebUI and create that account right away. The container runs as `nobody:users` (99:100) like most Unraid apps; change `PUID`/`PGID` if your shares use something else.

**Backups:** the whole state is the appdata folder (`trainlog.db` plus `photos/`), so the Appdata Backup plugin covers it.

**HTTPS / remote access:** use SWAG, Nginx Proxy Manager or Cloudflare Tunnel in front of it, then set `COOKIE_SECURE=true` and `TRUST_PROXY=true`. Don't expose plain HTTP to the internet.

## Other Docker hosts
`docker compose up -d --build`, then open http://localhost:3000. Without Docker: `node server.js` (Node 22.13+).

## Configuration
| Variable | Default | Meaning |
|---|---|---|
| `ADMIN_USERS` | empty | Comma-separated usernames with admin rights. If empty, the first account becomes admin. |
| `ALLOW_REGISTRATION` | `true` | Initial sign-up setting (admins can toggle it in Profile > Admin). |
| `INVITE_CODE` | empty | Require this code to create an account. |
| `COOKIE_SECURE` | `false` | `true` behind HTTPS: Secure `__Host-` cookies and HSTS. |
| `TRUST_PROXY`, `TRUST_PROXY_HOPS` | `false`, `1` | Trust `X-Forwarded-For` / `-Host` from this many proxies. |
| `ALLOWED_HOSTS` | empty | Reject requests for any other Host name. |
| `QUOTA_MB` | `200` | Per-user limit for data plus photos. |
| `PUID`, `PGID` | `99`, `100` | User and group the app runs as. |

## Features
- **Accounts and security:** scrypt passwords, hashed session tokens, two-factor (TOTP with recovery codes), change password, per-device sign-out, login lockouts and rate limits, CSP with nonces, strict input validation, audit log. Details in SECURITY.md.
- **Private tracker per user:** categories, exercise library, circuits and templates, GPX/TCX import with charts, personal records, units, search.
- **Social:** public or private accounts with follow requests, a friends feed (tap any post to open it) with load-more, kudos, comments, a notifications bell, a 7-day leaderboard, profiles, blocking, reporting, direct messages and photos.
- **Visibility per workout:** every workout and circuit is Private, Followers or Public (choose when logging or editing; the default is set in Profile > Settings). Followers and Public workouts appear in your friends' feeds; switching back to Private removes the post. Photos attached to a workout show in its view and in the feed. Notes and raw GPS/heart-rate are never shared and route outlines are trimmed at both ends.
- **Admin (Profile > Admin):** reports queue, user list (reset password, disable, delete, reset 2FA), registration switch, security log.
- **Your data:** download everything as JSON, or delete your account, from Settings.
- **Operations:** daily SQLite backups (7 kept) in `/data/backups`, health check at `/healthz`, installable as a home-screen app.

## Upgrading from the earlier version
Everything migrates automatically. Existing sessions are signed out once (tokens are now hashed), and passwords upgrade to the stronger hash the next time each person signs in. New passwords must be 10+ characters.

## Known limits
- Not end-to-end encrypted: whoever runs the server can read the database.
- No email, so no email verification or self-service password reset (admins issue temporary passwords).
- Last write wins if one account is open on two devices at once. No push notifications, group chats, clubs or challenges.
- Single-process SQLite, aimed at friends and clubs rather than huge audiences.
