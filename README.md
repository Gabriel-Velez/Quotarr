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

## Login

Sign in with the Jellyfin username and password associated with your Seerr account. Quotarr verifies your login through Seerr and does not store your password. Your session remains in memory for up to 12 hours, or until Quotarr restarts.

<p><img src="docs/screenshots/login.png" alt="Quotarr login screen" width="500"></p>

## Settings

Only Seerr administrators can access Settings. Other signed-in users can view the Overview and request history.

| Settings tab       | Screenshot                                                                                                |
| ------------------ | --------------------------------------------------------------------------------------------------------- |
| Connections & caps | <img src="docs/screenshots/settings.png" alt="Connections and storage caps" width="320">                  |
| Notifications      | <img src="docs/screenshots/settings-notifications.png" alt="Notification rules and services" width="320"> |
| Reassign media     | <img src="docs/screenshots/settings-reassign.png" alt="Reassign media" width="320">                       |
| Delete media       | <img src="docs/screenshots/settings-delete.png" alt="Delete media" width="320">                           |
| Updates            | <img src="docs/screenshots/settings-updates.png" alt="Updates" width="320">                               |

## Run with Docker

1. Install Docker with the Compose plugin.
2. From this folder, run `docker compose up -d --build`.
3. Open [http://127.0.0.1:4173](http://127.0.0.1:4173).

Compose keeps settings and API keys in the persistent `quotarr-data` volume. Use `docker compose down` to stop the app; the volume is preserved. The published port binds to `127.0.0.1` by default. Configure Seerr, Radarr, and Sonarr with addresses reachable from inside the container (for example, `host.docker.internal` for services running on the Docker host). For trusted LAN access, set `QUOTARR_BIND_ADDRESS=0.0.0.0` and `ALLOWED_HOSTS` to the exact hostnames or IP addresses you will use in a `.env` file beside `compose.yaml`. Do not expose the app directly to the internet; use a trusted VPN or HTTPS reverse proxy for remote access.

## Run locally

1. Install Node.js 20 or newer.
2. From this folder, run `npm start`.
3. Open [http://127.0.0.1:4173](http://127.0.0.1:4173).
4. Open **Settings**, enter each service's base URL and API key, then choose **Save & sync profiles**.

The app binds to `127.0.0.1` by default. Set `PORT` to change the port.

## Updates

Administrators can use **Settings → Updates → Check for updates** to compare the installed app files with GitHub's latest source. If they match, Quotarr reports that it is up to date; otherwise, it shows the latest commit and update command for the installation type. This is a check only; it does not download files or restart the app. Stop Quotarr before updating. For an npm installation, run `git pull`, `npm install`, and `npm start`. For Docker, run `git pull` and `docker compose up -d --build`; the existing data volume and settings are preserved.

## Service setup

Use the base address for each service, including a reverse-proxy subpath if applicable (for example `http://media-box:7878/radarr`). Create API keys in each service's settings. The dashboard reads Seerr users and requests, Radarr movies, and Sonarr series; it does not modify those services.

Titles are matched by TMDB ID for movies and TVDB ID for series. Multiple Seerr requests for the same title appear once in request history; the oldest request represents that title. Each profile can expand its request list, search, sort by date added or size, and page through it; page size is configurable in Settings (25 by default). Profile order can be changed by dragging the handle: Seerr administrators save the order globally, while other users save their order in their browser. The signed-in user's profile stays at the top. Requests not yet in Radarr or Sonarr appear with no disk size. Manually assigned library titles without a matching Seerr request also appear in that profile's list, labeled as manual assignments. Items without a matching Seerr profile go to the configurable default category. Manual assignments are stored locally with both Seerr's original requester and the administrator-selected profile, and the selected profile is applied consistently to library items and request history. Storage amounts come from `sizeOnDisk` in Radarr and Sonarr.

Each profile's sort control orders both its dashboard poster tiles and expanded request list by date added or size. The **Reassign media** section in Settings supports title search, requester/type filters, sorting by date added or size, and bulk assignment of selected or filtered items. Dashboard poster tiles scroll horizontally when needed; hovering a tile shows its poster, title, request date, size, and release date.

Profile caps are entered in GB. A blank or zero cap means unlimited. Connection settings, caps, and overrides are stored in `data/settings.json`; API keys are not returned to the browser. The `profileNames` map records Seerr profile IDs alongside their usernames so numeric IDs in assignments and caps are easier to identify. Quotarr refreshes this map when it syncs dashboard data. Keep that file private and back it up if you want to preserve settings.

## Notifications

Administrators can configure storage-cap alerts in **Settings → Notifications**. Quotarr checks profile usage based on your polling rate, after storage caps change, and whenever dashboard data refreshes. It also checks Seerr for new requests at the configurable interval in **Settings → Connections & caps** (1 minute by default; 1–1,440 minutes). Dashboard refreshes include those after media reassignments, deletions, and restorations. Alerts can be sent at a configurable threshold (80% by default) and when a profile reaches its cap. Alerts are sent once per level and become eligible again after usage drops below that level. Profiles without a storage cap are not monitored.

The global **Enable notifications** switch pauses all notification delivery and disables the provider and rule controls without removing their saved settings.

Supported providers are Email (SMTP), Web Push, Discord, Gotify, ntfy.sh, Pushbullet, Pushover, Slack, Telegram, and generic Webhook. Use **Add a service** to add one or more instances, including multiple configurations of the same provider; save settings and use **Send test** on an instance to check delivery. Removing an instance saves the change immediately. Web Push subscriptions are per browser and service instance, and require a secure origin (HTTPS, or localhost). SMTP and push-provider credentials are stored in the private settings file and are never returned to the browser. The first run generates VAPID keys for Web Push; keep the settings file when backing up the application so existing browser subscriptions continue to work.

By default, the app only accepts the `localhost` and loopback hostnames. For a trusted LAN deployment, set `HOST=0.0.0.0` and `ALLOWED_HOSTS` to the exact host/IP clients will use (comma-separated if needed). Do not expose the app directly to the internet; use a trusted VPN or HTTPS reverse proxy for remote access.

Poster thumbnails use the services' remote poster URLs where available. If a service has no remote poster URL, the item remains a labeled placeholder.

## Tests

Run `npm test` for assignment, profile-order, authentication, and request-history tests.
