# Training Log Social

Self-hosted, multi-account workout tracker with a Strava-style social layer.
No npm dependencies: Node's built-in `http` and `node:sqlite`, plus one static HTML file.

## Install on Unraid
**1. Get the image onto the server** (pick one):
- **Build on Unraid (no registry needed):** copy this folder to `/mnt/user/appdata/trainlog-social-src/`, open the Unraid terminal and run
  `cd /mnt/user/appdata/trainlog-social-src && docker build -t trainlog-social:latest .`
  Re-run it after updating the files, then restart the container.
- **GitHub + GHCR:** push this folder to your own GitHub repo (the included workflow publishes `ghcr.io/<you>/trainlog-social:latest`), then edit `<Repository>` in the template to that name.

**2. Add the template.** Copy `unraid/trainlog-social.xml` to `/boot/config/plugins/dockerMan/templates-user/` on the flash drive.
Then Docker tab → **Add Container** → choose **trainlog-social** from the Template dropdown. (Replace `YOURUSER` in the URLs if you publish it.)

**3. Apply.** Keep the defaults: port `3000`, appdata `/mnt/user/appdata/trainlog-social`. Open the WebUI and create the first account; it becomes the admin. The container runs as `nobody:users` (99:100) like most Unraid apps; change `PUID`/`PGID` if your shares use something else.

**Backups:** the whole state is the appdata folder (`trainlog.db` plus `photos/`), so the Appdata Backup plugin covers it.

**HTTPS / remote access:** use SWAG, Nginx Proxy Manager or Cloudflare Tunnel in front of it, then set `COOKIE_SECURE=true` and `TRUST_PROXY=true`. Don't expose plain HTTP to the internet.

## Other Docker hosts
`docker compose up -d --build`, then open http://localhost:3000. Without Docker: `node server.js` (Node 22.13+).

## Features
- **Accounts:** scrypt-hashed passwords, 30-day sessions, login rate limiting, CSRF header check, delete-my-account. Registration can be closed or invite-only.
- **Private tracker per user:** categories, exercise library, circuits and templates, GPX/TCX import with charts, personal records, units, search. Nothing is visible to others unless shared.
- **Private accounts + follow requests:** a private account's followers must be approved; its workouts, photos and comments are hidden from everyone else (including Discover). Public accounts are followed instantly. Pending requests show as a badge on the Friends tab.
- **Sharing:** open a workout, View, choose Followers or Public, optionally attach up to 4 photos, Share. Posts show headline numbers, PR badges and a route outline. Notes and full GPS/heart-rate data are never shared.
- **Photos:** resized and re-encoded in the browser (strips EXIF/GPS location), validated on the server by file signature, stored on disk, served only to people allowed to see the post. Profile photos too.
- **Feed, kudos, comments, 7-day leaderboard**, profiles with bio and counts.
- **Direct messages:** between people where at least one follows the other (accepted). Unread badge on the Messages tab, refreshes every few seconds.
- **Blocking:** removes follows both ways and hides each of you from the other (search, profiles, feed, photos, messages).

## Known limits
- Last write wins if one account is open on two devices at once.
- No push or email notifications, no password reset by email (an admin would have to reset it in the database), no message deletion or read receipts, no group chats, clubs or challenges.
- Each user's whole tracker is one JSON blob (about 12 MB request limit), fine for years of normal use.
- There is no admin UI; use `sqlite3 /mnt/user/appdata/trainlog-social/trainlog.db` for housekeeping.
