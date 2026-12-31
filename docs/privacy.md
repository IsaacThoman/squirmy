---
description: Privacy policy for Squirmy apps on iPhone, iPad, Android, Apple TV, Apple Watch, desktop, and the web.
---

# Privacy policy

Squirmy does not collect, track, sell, or share your personal information. There are no Squirmy developer accounts, analytics, advertising SDKs, or telemetry servers.

This policy covers the Squirmy apps for iPhone and iPad, Apple TV, Apple Watch, Android, macOS and Windows desktop, the Listen Together App Clip, and the self-hosted web app.

## Data Squirmy does not collect

The Squirmy apps do not send any personal data, account credentials, library contents, listening history, device identifiers, location data, crash reports, or usage analytics to the Squirmy developers or any third-party advertising or analytics provider.

## Direct connection to your server

Squirmy is a client that connects directly to a music server chosen by you—either a self-hosted Squirmy Server or a compatible OpenSubsonic, Subsonic, Jellyfin, Plex, or Emby server.

- **Server traffic:** Your sign-in credentials, playlists, likes, listening history, playback state, artwork, and audio streams travel directly between your device and the server address you enter. Any data stored or logged on that server is controlled by the server's operator, not by Squirmy.
- **Local network access:** If you grant Local Network permission, Squirmy uses it only to connect to servers on your local network and discover nearby Squirmy servers over Bonjour (`_squirmy._tcp`).
- **Optional sign-in and relay services:**
  - If your server operator configures OpenID Connect single sign-on (SSO), signing in redirects through the operator's chosen identity provider.
  - If you choose **Link with Plex**, the app requests a pairing code from `plex.tv` so you can authorize access to your Plex Media Server; Plex's privacy policy applies to that step.
  - If a server operator enables an optional remote access relay ([Remote access](/server/relay)), traffic passes through the relay operated by whoever runs it.

## Data stored on your device

To play music reliably and support offline listening, the Squirmy apps store the following data locally on your device:

- Sign-in tokens or server credentials (kept in the operating system's secure storage / Keychain)
- Offline audio downloads, lyrics, and cached artwork
- Streaming cache and cached library metadata for offline browsing
- Local app preferences (such as equalizer curves, streaming quality, and appearance)

You can clear cached data or remove downloads at any time in **Settings → Storage**, remove an account from the **Account** sheet, delete your Squirmy server account in **Settings → Account → Delete Account** (when enabled by your server operator), or uninstall the app to remove all local data.

## Third-party metadata and integration services

Squirmy client apps do not contact third-party metadata services directly when browsing or playing music from a Squirmy Server.

However, a Squirmy Server operator may opt into or keep enabled third-party metadata, lyrics, scrobbling, or integration services—such as MusicBrainz, Cover Art Archive, Deezer, Wikidata and Wikipedia, LRCLIB, ListenBrainz, AcoustID, fanart.tv, Last.fm, MetaBrainz catalog dumps, or operator-configured webhooks, MQTT brokers, and music providers. Similarly, third-party music servers you connect to (such as Plex, Jellyfin, Emby, or Navidrome) may contact external services according to their own configuration.

When a server operator enables any third-party service, requests are sent by that server and are governed by those third-party services' own privacy policies. Squirmy Server operators can review exactly what leaves the server and turn off all external lookups in [Metadata and privacy](/server/metadata-and-privacy).

If you explicitly open an external link from the app (for example, opening an artist's full biography or connecting a scrobbling account in your browser), that website's privacy policy applies.

## Children's privacy

Because Squirmy does not collect personal data from users, it does not knowingly collect personal information from children under 13 (or the equivalent minimum age in your jurisdiction).

## Changes and contact

Updates to this policy are published on this page and tracked in the public repository. If you have questions or need support, email [help@squirmy.fm](mailto:help@squirmy.fm) or open an issue at [github.com/IsaacThoman/squirmy](https://github.com/IsaacThoman/squirmy/issues).
