# Quotarr

Quotarr is a self-hosted web dashboard that tracks per-user disk usage on your Seerr server by combining live request history from Seerr with actual file sizes from Radarr and Sonarr.

When a Seerr request date is unavailable, Quotarr uses the earliest import recorded in Radarr or Sonarr history. If the original history has been removed or is unavailable, the original import date cannot be recovered.

## Preview

<p><img src="docs/screenshots/preview.png" alt="Quotarr overview with an expanded request history" width="1500"></p>

Screenshots use anonymized demo data and public-domain movie posters.

<small>

Movie posters are from Wikimedia Commons and marked public domain on their file pages:
[Robin Hood](https://wikimedia.org),
[Metropolis](https://wikimedia.org),
[The Phantom of the Opera](https://wikimedia.org),
[The Kid](https://wikimedia.org),
[Safety Last!](https://wikimedia.org),
[Sunrise: A Song of Two Humans](https://wikimedia.org), and
[The Cabinet of Dr. Caligari](https://wikimedia.org),
[The Lost World](https://wikimedia.org),
[The Hunchback of Notre Dame](https://wikimedia.org),
[The Gold Rush](https://wikimedia.org),
[The General](https://wikimedia.org),
[The Cameraman](https://wikimedia.org),
[The Air Circus](https://wikimedia.org),
[The Lodger](https://wikimedia.org),
[The Big Parade](https://wikimedia.org),
[The Black Pirate](https://wikimedia.org),
[Tillie's Punctured Romance](https://wikimedia.org), and
[The Freshman](https://wikimedia.org).
</small>

## Quick Start

### Run with Docker

1. Install Docker with the Compose plugin.
2. Run `docker compose up -d --build` from this folder (`docker compose down` stops the app while preserving your `quotarr-data` volume).
3. Open [http://127.0.0.1:4173](http://127.0.0.1:4173).

> **Docker tip:** Use URLs reachable from inside the container (such as `host.docker.internal`) when connecting Seerr, Radarr, and Sonarr.

### Run Locally

1. Install Node.js 20 or newer.
2. Run `npm start` from this folder (set `PORT` to change from `4173`).
3. Open [http://127.0.0.1:4173](http://127.0.0.1:4173).

## First-Run Setup & Login

1. **Connect Services:** Enter and test the URLs and API keys for Seerr, Radarr, and Sonarr.
2. **Recovery Password:** Create a required recovery password (any non-empty string, stored as a salted scrypt hash). If Seerr goes offline later, use this on the login screen to update Seerr's URL and API key.
3. **Caps & Notifications (Optional):** Configure storage caps and alerts now, or skip and set them up later in **Settings**.
4. **Sign In:** Log in with the Jellyfin account linked to your Seerr profile. Quotarr verifies credentials through Seerr without storing your password, keeping sessions in memory for up to 12 hours or until restart.

<p><img src="docs/screenshots/login.png" alt="Quotarr login screen" width="500"></p>

## Settings & Features

### Screenshots

| Settings tab        | Screenshot                                                                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Connections & caps  | <img src="docs/screenshots/settings.png" alt="Connections and storage caps with action options expanded" width="320">          |
| Recovery & defaults | <img src="docs/screenshots/settings-recovery.png" alt="Seerr recovery password and default category settings" width="320">     |
| Notifications       | <img src="docs/screenshots/settings-notifications.png" alt="Notification settings with provider choices expanded" width="320"> |
| Reassign media      | <img src="docs/screenshots/settings-reassign.png" alt="Reassign media" width="320">                                            |
| Delete media        | <img src="docs/screenshots/settings-delete.png" alt="Delete media" width="320">                                                |
| Updates             | <img src="docs/screenshots/settings-updates.png" alt="Updates" width="320">                                                    |

### Storage Caps

- Set storage limits per profile and choose a global restriction when full: **remove request access**, **disable auto-approval**, or **remove 4K request access** (overridable per profile).
- Permissions automatically restore when usage drops below the cap. Seerr administrators are never restricted.
- Set when profile storage bars turn orange independently of notification alerts (80% by default).

### Notifications

- Alerts trigger at a warning threshold (80% default) and when a profile hits its cap during scheduled polls or manual refreshes.
- **Supported Providers:** Email (SMTP), Web Push, Discord, Gotify, ntfy.sh, Pushbullet, Pushover, Slack, Telegram, and Webhooks.

### Networking & Security

- Quotarr binds to `127.0.0.1` by default.
- For trusted LAN access, set `QUOTARR_BIND_ADDRESS=0.0.0.0` (Docker) or `HOST=0.0.0.0` (local) and list exact hostnames/IPs in `ALLOWED_HOSTS`.
- Use a VPN or HTTPS reverse proxy for remote access rather than exposing the port directly to the internet.

### Updates

Check for newer commits in **Settings → Updates → Check for updates**, then stop the app and update:

- **Docker:** `git pull && docker compose up -d --build` (data and settings are preserved)
- **Local (npm):** `git pull && npm install && npm start`

### Seerr Recovery Password

- Create or change it in **Settings → Recovery & defaults**. It is separate from your Jellyfin password, and any non-empty password is accepted.
- If Seerr is unreachable, an administrator can use **Admin Controls → Repair Seerr** on the sign-in screen to verify the recovery password and update Seerr's URL and API key. The replacement connection is tested before it is saved.
- Quotarr stores a salted scrypt hash; the recovery password cannot be retrieved.

## Tests

Run `npm test` to execute assignment, profile-order, authentication, and request-history tests.
