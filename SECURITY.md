# Security notes

No software can honestly promise "zero" vulnerabilities, and this app has not had an independent audit.
What follows is what it does, what it deliberately does not do, and what **you** must do to host it publicly.

## Deployment checklist (do all of these)
1. **HTTPS only.** Put it behind Caddy, nginx, Traefik, SWAG or a Cloudflare Tunnel. Never expose port 3000 directly. Set `COOKIE_SECURE=true` (enables Secure `__Host-` cookies and HSTS).
2. **Set `ADMIN_USERS`** to your username. Otherwise the first person to register becomes admin. Register your own account immediately after first start.
3. **Tell it about the proxy:** `TRUST_PROXY=true` and `TRUST_PROXY_HOPS` = number of proxies in front. Your proxy must *overwrite* `X-Forwarded-For` (not blindly append what clients send), or rate limiting can be bypassed.
4. Set `ALLOWED_HOSTS=your.domain`, and consider `INVITE_CODE` or closing registration once your group has joined (Profile > Admin).
5. Turn on two-factor for your admin account (Profile > Settings > Security).
6. Keep the image updated (rebuild on new Node releases) and back up the `/data` volume.

Caddy: `trainlog.example.com { reverse_proxy 127.0.0.1:3000 }`

nginx location: `proxy_pass http://127.0.0.1:3000; proxy_set_header Host $host; proxy_set_header X-Forwarded-Host $host; proxy_set_header X-Forwarded-For $remote_addr; client_max_body_size 8m;`

## What is implemented
- **Passwords:** scrypt (N=32768) with per-user salt, async with a concurrency cap; constant-time comparison; dummy hash for unknown users so timing does not reveal accounts; 10+ characters, common-password and contains-username checks; old hashes upgrade on login.
- **Sessions:** 256-bit random tokens, stored only as SHA-256 hashes; HttpOnly, SameSite=Lax, Secure and `__Host-` prefixed over HTTPS; 30-day absolute expiry; new token on every login; password change signs out other devices; per-device list and remote sign-out; disabled accounts are cut off immediately.
- **Two-factor:** TOTP (RFC 6238) with replay protection and one-time recovery codes; secrets encrypted at rest with AES-256-GCM using a key in `/data/.secret` (mode 600).
- **Brute force and abuse:** per-IP and per-username login lockouts, registration limits, global per-IP request cap, and per-user limits on posts, comments, messages, uploads, follows, searches and reports. Counters are in memory and reset on restart.
- **CSRF:** custom header required on every state-changing request, plus Sec-Fetch-Site and Origin checks and SameSite cookies. No state changes on GET.
- **XSS:** every dynamic value is HTML-escaped in the client; the server rebuilds each shared post from a strict whitelist (types, lengths, colour format, number ranges); a **Content-Security-Policy with a per-request nonce** blocks inline or injected scripts (`script-src 'nonce-…'`, `default-src 'none'`, `connect-src 'self'`, `frame-ancestors 'none'`).
- **Other headers:** X-Content-Type-Options, X-Frame-Options, Referrer-Policy no-referrer, Permissions-Policy, COOP/CORP, HSTS (HTTPS mode). API responses are `no-store`.
- **Uploads:** images only (JPEG/PNG/WebP, checked by signature), dimension and pixel limits (decompression-bomb guard), 6 MB cap, random file names outside the web root, served with fixed content type and nosniff, only to people allowed to see the post. Unattached uploads are purged after 24 hours. Per-user storage quota.
- **Privacy controls:** private accounts with follow approval, block lists, optional search hiding, shared route outlines always trimmed at both ends, notes and raw GPS/heart-rate never shared, full data export and self-service account deletion.
- **Input handling:** all SQL is parameterised; request bodies have per-route size limits; HTTP timeouts and header limits against slow-client attacks; static file serving is limited to an allowlist.
- **Operations:** audit log of security events (90 days, viewable by admins), admin tools (reset password, disable, delete, reset 2FA, remove reported content, close registration), daily SQLite backups (7 kept) in `/data/backups`, graceful shutdown, container drops all capabilities except those needed to fix ownership, read-only root filesystem, no-new-privileges.

## Known limits (be aware)
- **Not end-to-end encrypted.** The server owner can read messages, workouts and photos in the database and backups. Tell your users that.
- No email, so there is no email verification or self-service password reset; admins reset passwords and give out a temporary one.
- Usernames can be probed (sign-up says if a name is taken); search can be switched off per user.
- Rate limiting is per process and in memory. It resets on restart and is not shared across multiple instances.
- Backups and the uploads folder are not encrypted at rest; use full-disk encryption on the host if that matters.
- EXIF stripping happens in the user's browser; the server validates but does not re-encode images.
- Single-process SQLite: designed for a community of friends and clubs, not tens of thousands of users.

Report vulnerabilities privately to the owner of your deployment.
