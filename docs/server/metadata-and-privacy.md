---
description: See what Squirmy sends to music metadata services, turn off external lookups, and set up a local MusicBrainz search index.
---

# Metadata and privacy

Squirmy queries public services to identify albums and fetch artwork, biographies, and lyrics. This guide explains what leaves your server, how to run local-only, optional API keys, MusicBrainz rate limits, and the optional local search index.

## How requests leave your server

Client apps contact only your server for browsing and playback. Album covers and artist photos are downloaded server-side—strictly over HTTPS and from public IP addresses, never your local network—so listener devices never contact third parties for artwork. (Some admin screens include outbound links to MusicBrainz, which open only if clicked.)

Outbound requests expose your server's IP address and this User-Agent (identifying only the software):

```
Squirmy/<version> ( https://github.com/IsaacThoman/squirmy )
```

Responses are cached server-side (MusicBrainz lookups for a week, searches for a day). [Sonic analysis](./playback.md) runs entirely on your server; AcoustID fingerprinting sends audio fingerprints only when you configure an AcoustID key.

### Local-only mode

Turning a metadata source off immediately stops new requests to it—including fetching uncached artwork URLs—while keeping downloaded covers, IDs, and lyrics already stored.

To stop all external metadata lookups, disable all five toggles under **Admin → Server settings → Metadata sources** and leave optional **API keys** unset. Music plays normally using file tags, folder or embedded cover art, embedded or sidecar lyrics, and local search (plus any installed local search index). [Scrobbling, webhooks, and MQTT](./integrations.md) and [acquisition providers](./acquisition.md) are controlled separately.

## External services

| Service | Role | Default | Data sent | How to disable |
|---|---|---|---|---|
| **MusicBrainz** (`musicbrainz.org` or mirror) | Album identification, **Fix match**, artist/album pages, fallback search | On | Album artist/title, track counts, barcodes, ISRCs, MBIDs, Deezer links, search queries | **Admin → Server settings → Metadata sources → MusicBrainz** |
| **Cover Art Archive** (`coverartarchive.org` / `archive.org`) | Album covers | On | MusicBrainz release and release-group IDs | **Cover Art Archive** |
| **Deezer** (`api.deezer.com`) | Catalog search (without local index), artist pages, cover fallback, related artists, fallback tempo | On | Search text, artist names, album titles/credits, UPCs, ISRCs, Deezer IDs | **Deezer** |
| **Wikidata, Wikipedia, Wikimedia Commons** | Artist photos, biographies, album descriptions | On | Wikidata IDs from MusicBrainz, Wikipedia titles | **Wikidata and Wikipedia** |
| **LRCLIB** (`lrclib.net`) | Synced lyrics fallback | On | Track title, artist, album, duration | **LRCLIB** |
| **ListenBrainz** (server token) | Artist top songs (fallback), popularity, similar artists | Off | MusicBrainz artist/recording IDs, server token | **API keys → ListenBrainz → Remove key** |
| **ListenBrainz** (per user) | Scrobbling for connected users | Off | Track metadata, start time, MBIDs, user token | User disconnects in settings |
| **AcoustID** (`api.acoustid.org`) | Fingerprint matching when tags/search fall short | Off | Audio fingerprint (`fpcalc`), duration, API key | **API keys → AcoustID → Remove key** |
| **fanart.tv** | Artist imagery | Off | MusicBrainz artist IDs, API key | **API keys → fanart.tv → Remove key** |
| **Last.fm** (`ws.audioscrobbler.com`) | Scrobbling and "now playing" | Off | Track metadata, start time, MBIDs | Remove key in **API keys**, or user disconnects |
| **MetaBrainz data** (`data.metabrainz.org`) | Local search index dumps | Off | Download request only | Only runs when you start an import |
| **Acquisition providers** (configured URLs) | On-demand track lookups/fetches | Off | Track title, artist, album, duration, IDs | See [Acquisition providers](./acquisition.md) |

## Optional API keys

Configure keys in **Admin → Server settings → API keys → Add key**. Keys are encrypted with the server secret and never shown again.

| Key | Source | What it enables |
|---|---|---|
| **ListenBrainz** user token | ListenBrainz profile settings | Artist top songs (fallback), popularity, and similar artists for mixes, autoplay, and Subsonic. Not needed for user scrobbling. |
| **AcoustID** API key | Application key from acoustid.org | Fingerprint identification when tags and search fall short; re-queues eligible unmatched files automatically ([Your library](./library.md)). |
| **fanart.tv** API key | Personal or project key from fanart.tv | Additional artist images. |
| **Last.fm** API key & secret | Last.fm API account | Enables per-user Last.fm scrobbling ([Integrations](./integrations.md)). |

## MusicBrainz rate limit and mirrors

The public MusicBrainz service allows roughly one request per second. Squirmy enforces a **1.1-second** spacing across all processes for `musicbrainz.org` and its subdomains. Interactive requests (opening pages, **Fix match**) take priority over background scans, and pages render cached or local data immediately without blocking.

Large libraries take time to identify against the public service, while staying playable from tags and resuming across restarts. If you run a [MusicBrainz mirror](https://musicbrainz.org/doc/MusicBrainz_Server/Setup), set its full `http://` or `https://` URL (for example `http://musicbrainz-mirror:5000`) in **Admin → Server settings → Metadata sources → MusicBrainz server**. Custom hosts are not rate limited.

## Local search index

Catalog search for unowned music normally queries Deezer as users type. The optional **local search index** imports MusicBrainz's catalog into your PostgreSQL database so catalog search runs on your server—keeping searches private and working with Deezer off. (If an index query fails, search falls back to enabled providers; turn off Deezer and MusicBrainz for strictly local search.) The index answers search only; artwork, biographies, and top songs still use enabled metadata sources.

| Resource | Full catalog estimate |
|---|---|
| Download | ~2.4 GB from `data.metabrainz.org` (CC0, updated ~every two weeks) |
| Disk space after import | ~7 GB in PostgreSQL |
| Additional free space during import | ~20 GB |
| Import time | 7–10 minutes on a fast laptop; 30–60 minutes on a modest server (plus download) |

### Setup

1. Open **Admin → Search index**.
2. Under **Dump**, keep **The newest dump from MetaBrainz** or select **A URL or a file on this server** for a `.tar.zst` dump you downloaded yourself.
3. Under **Size**, keep **Every recording** or choose **Fewer songs for the biggest artists** to save disk space (artists and albums remain complete).
4. Click **Start import**. The import runs at low priority while search keeps using Deezer until ready.

Server restarts and upgrades preserve import progress: the page shows **Waiting to resume**, then **Resumed after a restart** once back online. Only **Cancel** stops an import permanently. Use **Import again** to refresh with zero downtime, or **Remove** to clear the index.
