# Quotarr

Quotarr lets you finally see how much storage space every user on your Seerr server is taking up. It's a self-hosted web dashboard that tracks per-user disk usage by combining live request history from Seerr with actual file sizes from Radarr and Sonarr.

## Preview

<p><img src="docs/screenshots/preview.png" alt="Quotarr overview with an expanded request history" width="1500"></p>

Screenshots use anonymized demo data and public-domain movie posters.

<small>

Movie posters are from Wikimedia Commons and marked public domain on their file pages:
[Robin Hood](https://commons.wikimedia.org/wiki/File:Douglas_Fairbanks_Robin_Hood_1922_film_poster.jpg),
[Metropolis](https://commons.wikimedia.org/wiki/File:Boris_Bilinski_%281900-1948%29_Plakat_f%C3%BCr_den_Film_Metropolis_%281%29.jpg),
[The Phantom of the Opera](https://commons.wikimedia.org/wiki/File:Phantom_of_the_opera_1925_poster.jpg),
[The Kid](https://commons.wikimedia.org/wiki/File:The_Kid_%281921%29_poster.jpg),
[Safety Last!](https://commons.wikimedia.org/wiki/File:Safety_last_poster.jpg),
[Sunrise: A Song of Two Humans](https://commons.wikimedia.org/wiki/File:Sunrise_%28Fox%2C_1927%29_Window_Card.jpg), and
[The Cabinet of Dr. Caligari](https://commons.wikimedia.org/wiki/File:The_Cabinet_of_Doctor_Caligari_Movie_poster.jpg),
[The Lost World](https://commons.wikimedia.org/wiki/File:The_Lost_World_%281925%29_-_film_poster.jpg),
[The Hunchback of Notre Dame](https://commons.wikimedia.org/wiki/File:The_Hunchback_of_Notre_Dame_-_poster_1923.jpg),
[The Gold Rush](https://commons.wikimedia.org/wiki/File:Gold_rush_poster.jpg),
[The General](https://commons.wikimedia.org/wiki/File:Buster_Keaton_in_The_General%3B_poster.jpg),
[The Cameraman](https://commons.wikimedia.org/wiki/File:The_Cameraman_%28Keaton%29_poster.jpg),
[The Air Circus](https://commons.wikimedia.org/wiki/File:Air_Circus_poster.jpg),
[The Lodger](https://commons.wikimedia.org/wiki/File:The_Lodger_%281927_film_poster%29.jpg),
[The Big Parade](https://commons.wikimedia.org/wiki/File:THE_BIG_PARADE_poster.jpg),
[The Black Pirate](https://commons.wikimedia.org/wiki/File:Black_Pirate_Poster.jpg),
[Tillie's Punctured Romance](https://commons.wikimedia.org/wiki/File:Poster_-_Tillie%27s_Punctured_Romance_%281928%29_01.jpg), and
[The Freshman](https://commons.wikimedia.org/wiki/File:Poster_-_Freshman%2C_The_%281925%29_01.jpg).
</small>

## Run with Docker

1. Install Docker with the Compose plugin.
2. From this folder, run `docker compose up -d --build`.
3. Open [http://127.0.0.1:4173](http://127.0.0.1:4173).

Compose keeps settings and API keys in the persistent `quotarr-data` volume. Use `docker compose down` to stop the app; the volume is preserved. The published port binds to `127.0.0.1` by default. On first open, connect Seerr, Radarr, and Sonarr using URLs reachable from inside the container (for example, `host.docker.internal` for services running on the Docker host); Quotarr checks the connections before saving. During first-run setup, configure profile caps and notifications before signing in, or skip them and change them later in Settings. For trusted LAN access, set `QUOTARR_BIND_ADDRESS=0.0.0.0` and `ALLOWED_HOSTS` to the exact hostnames or IP addresses you will use in a `.env` file beside `compose.yaml`. Do not expose the app directly to the internet; use a trusted VPN or HTTPS reverse proxy for remote access.

## Run locally

1. Install Node.js 20 or newer.
2. From this folder, run `npm start`.
3. Open [http://127.0.0.1:4173](http://127.0.0.1:4173).
4. On first open, enter the URLs and API keys for Seerr, Radarr, and Sonarr.
5. Create a Seerr recovery password, then optionally set profile caps and notifications, skipping either optional page as needed.
6. Sign in with your Jellyfin account. You can change the recovery password, caps, and notification settings later in Settings.

The app binds to `127.0.0.1` by default. Set `PORT` to change the port.

## Login

On first open, Quotarr guides you through connecting Seerr, Radarr, and Sonarr, creating a required non-empty recovery password with no strength or length requirements, then offers storage-cap and notification setup before sign-in. The recovery password is separate from Jellyfin and is stored as a salted scrypt hash. If Seerr becomes unreachable, use it from the sign-in screen to update only Seerr's URL and API key; Quotarr tests the replacement connection before saving it. Existing installations can set or replace the recovery password in Settings. Storage caps and notifications can be skipped and changed later in Settings. Then sign in with the Jellyfin username and password associated with your Seerr account. Quotarr verifies your login through Seerr and does not store your password. Your session remains in memory for up to 12 hours, or until Quotarr restarts.

<p><img src="docs/screenshots/login.png" alt="Quotarr login screen" width="500"></p>

## Settings

Seerr administrators can manage app-wide connections, caps, notifications, and media settings. Other signed-in users can open Settings to configure their own notification services and alert threshold, and choose their own entries-per-page preference. Personal preferences are stored separately per Seerr account; personal notification services receive alerts only for that account's profile cap.

| Settings tab       | Screenshot                                                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| Connections & caps | <img src="docs/screenshots/settings.png" alt="Connections and storage caps with action options expanded" width="320">          |
| Notifications      | <img src="docs/screenshots/settings-notifications.png" alt="Notification settings with provider choices expanded" width="320"> |
| Reassign media     | <img src="docs/screenshots/settings-reassign.png" alt="Reassign media" width="320">                                            |
| Delete media       | <img src="docs/screenshots/settings-delete.png" alt="Delete media" width="320">                                                |
| Updates            | <img src="docs/screenshots/settings-updates.png" alt="Updates" width="320">                                                    |

### Storage

Set a storage cap per profile and choose a global action for full-cap users: remove request access, disable auto-approval, or remove 4K request access. Each profile can override the default or choose no action. Quotarr restores the affected Seerr permissions when usage drops below the cap or the action no longer applies; Seerr administrators are never restricted.

### Updates

Check for new versions in Settings → Updates → Check for updates. This checks GitHub for newer commits without changing your files—stop the app before updating:

- npm: git pull && npm install && npm start
- Docker: git pull && docker compose up -d --build (your data and settings are preserved)

### Notifications & Networking

Administrators can configure app-wide storage-cap alerts in Settings → Notifications. Quotarr checks usage automatically on its polling schedule and whenever data refreshes, sending alerts at the warning threshold (80% default) and when a profile hits its cap. Other signed-in users can configure personal notification services and thresholds in Settings → Notifications; those services receive alerts only about the signed-in user's own storage cap.

- Supported Providers: Email (SMTP), Web Push, Discord, Gotify, ntfy.sh, Pushbullet, Pushover, Slack, Telegram, and Webhooks.
- Security & LAN Access: Quotarr binds to localhost by default. For LAN access, set HOST=0.0.0.0 and list your exact hostnames/IPs in ALLOWED_HOSTS. Use a VPN or HTTPS reverse proxy for remote access rather than exposing the port directly.

## Tests

Run `npm test` for assignment, profile-order, authentication, and request-history tests.
