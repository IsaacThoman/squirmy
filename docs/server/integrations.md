---
description: Scrobble Squirmy plays to Last.fm or ListenBrainz, connect Home Assistant over MQTT, and automate tasks with webhooks and API tokens.
---

# Scrobbling and integrations

Send listening history to ListenBrainz or Last.fm, connect automations with webhooks and MQTT/Home Assistant, and create scoped API tokens for scripts and external tools.

## Scrobbling

Squirmy can scrobble plays to ListenBrainz (or compatible servers) and Last.fm. Each user connects their own accounts; operators only need to configure an API key for Last.fm.

### What counts as a play

A song counts as a play once you have listened to half of it or four minutes, whichever comes first. Pauses and seeks do not add listening time, plays under five seconds count as skips, and plays reported by [Subsonic apps](./subsonic.md) (`scrobble`) count too.

Plays are sent in the background with title, artist, album, track number, duration, start time, and MusicBrainz IDs when matched. Plays older than 14 days are not sent, and "now playing" updates are sent once when a song starts. Only plays made after connecting are sent; disconnecting drops any plays still waiting.

**Settings → Scrobbling** shows each connected service, pending and failed counts, a switch to pause sending without disconnecting (plays made while paused are never sent), and a **Reconnect** prompt if a service revokes access.

### ListenBrainz and compatible servers

- **Operator**: Nothing to configure. (The ListenBrainz token in **Admin → Server settings → API keys** is for metadata, not user scrobbling.)
- **Each user**:
  1. Copy your user token from [your ListenBrainz settings](https://listenbrainz.org/settings/).
  2. In the web app, open **Settings → Scrobbling**, choose **Connect** next to ListenBrainz, paste the token, and save. On iOS, open the account sheet → **Settings → ListenBrainz**.

To use a self-hosted ListenBrainz server, [Maloja](https://github.com/krateng/maloja/blob/master/API.md#scrobbling), or [Koito](https://koito.io/guides/scrobbler/), choose **Change connection** in web **Settings → Scrobbling** and enter the full versioned **API URL**:

- Self-hosted ListenBrainz: `https://listens.example.com/1/`
- Maloja or Koito: `https://your-server.example/apis/listenbrainz/1/`

Leave the field blank to use ListenBrainz. For a server on a private RFC1918 network, an admin must enable **Allow local HTTP destinations** under **Admin → Integrations**. Use HTTPS on untrusted networks.

### Last.fm

**Operator setup:**

1. Create a Last.fm API account and note its **API key** and **shared secret**.
2. Open **Admin → Server settings → API keys → Last.fm**, choose **Add key**, and enter both.
3. Set [`PUBLIC_URL`](./configuration.md) to the address users visit. Last.fm sends users back to:
   ```text
   <PUBLIC_URL>/api/v1/scrobbling/lastfm/callback
   ```
   Without `PUBLIC_URL`, callbacks can break behind an untrusted reverse proxy or when connecting from a local app address.

**Each user:**

1. Open **Settings → Scrobbling** (web) or the account sheet → **Settings** (iOS) and choose **Connect** next to Last.fm.
2. Approve Squirmy on Last.fm within 10 minutes to finish connecting.

### Two-way heart sync

In web **Settings → Scrobbling**, enable **Sync hearts** for ListenBrainz or Last.fm. While scrobbling is on, sync runs roughly every 15 minutes:

- Imports Last.fm loves and ListenBrainz love/hate feedback, and exports Squirmy track hearts as loves (ListenBrainz exports require a MusicBrainz recording ID; compatible servers need recording feedback endpoints).
- ListenBrainz hates remove a Squirmy heart if the hate is at least as recent as the heart.
- Removing a heart in Squirmy does not change remote feedback, and a previously imported remote love will not override a later local removal.

## Webhooks

Open **Admin → Integrations** to manage server-wide webhooks and view the delivery log (the latest 100 deliveries across server and personal subscriptions, kept for 30 days). Users can create personal webhooks under **Settings → Webhooks** to receive their own playback, scrobble, and import events plus shared library events.

1. Give the subscription a name, an HTTP or HTTPS destination URL, and the events to subscribe to.
2. Copy the signing secret when shown.
3. Choose **Send test** to queue a `test` event.

| Event | Payload data |
| --- | --- |
| `playback.started`, `playback.paused`, `playback.stopped`, `playback.track_changed` | Device ID, track ID, album ID, position in ms, state |
| `scrobble` | Play ID, track ID, album ID, start time, milliseconds played |
| `library.scan_finished` | Library root ID and discovery scan counts |
| `library.album_added` | Album ID, title, and artist when the first copy enters the shared collection |
| `import.finished` | Import ID, outcome, and kind |

Squirmy sends an HTTP `POST` (`Content-Type: application/json`) with `id`, `type`, `at` (ISO 8601), `userId` (`null` for shared events), and `data`. Verify the `X-Squirmy-Signature` header against `sha256=` plus the hex HMAC-SHA256 of the **raw request body** using the signing secret and constant-time comparison. Return a `2xx` status to acknowledge receipt and use `id` to deduplicate retries.

> **Private networks:** Destinations must resolve to public IP addresses by default; redirects are never followed, and loopback and link-local addresses remain blocked. Turning on **Allow local HTTP destinations** permits RFC1918 IPv4 targets for both admin and user webhooks (as well as custom ListenBrainz URLs).

## MQTT and Home Assistant

Configure MQTT under **Admin → Integrations → Connection settings** with a broker URL (use `mqtts://` for TLS), optional credentials, and a topic prefix unique to this server. Set [`PUBLIC_URL`](./configuration.md) to include absolute cover art URLs.

- **State and Home Assistant discovery**: For the active player, Squirmy publishes retained JSON to `<prefix>/<user ID>/<base64url device ID>/state` (track title, artist, album, cover art, position in ms, volume `0`–`1`, and playback state) along with retained Home Assistant MQTT sensor discovery.
- **Commands**: Publish non-retained JSON to `<prefix>/<user ID>/<base64url device ID>/command` using `{"type":"play"}`, `{"type":"pause"}`, `{"type":"next"}`, `{"type":"previous"}`, or `{"type":"volume","value":0.4}`.

> Restrict write access to command topics on your MQTT broker to trusted automations—anyone who can publish to them can control that Squirmy device.

## Scoped API tokens

Create restricted tokens in **Settings → App passwords → Create** by turning on **Scoped API token**, choosing scopes and an optional expiry date, and confirming with your account password (or a sign-in within the last 10 minutes if passwordless). Send the token as `Authorization: Bearer <token>` to `/api/v1` routes.

| Scope | Access |
| --- | --- |
| `library:read` | Read library, catalog, search, likes, history, and playlists |
| `playback:control` | Read session/device state, request playback descriptors, and send commands to `POST /api/v1/me/session/command` |
| `playlists:manage` | Read and manage playlists and their tracks |
| `admin` | Call admin API routes while the account has the Admin role |

`POST /api/v1/me/session/command` accepts the same JSON commands as MQTT and targets the user's active device. Revoke tokens anytime from the list; Subsonic app passwords keep their separate `/rest` access ([Subsonic apps](./subsonic.md)).
