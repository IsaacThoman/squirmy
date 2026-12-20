---
description: Stream your Squirmy library in Subsonic and OpenSubsonic apps. Create an app password or API key and connect your favorite player.
---

# Subsonic apps

Connect Subsonic, OpenSubsonic, and Navidrome-compatible clients to stream your Squirmy library over the `/rest` API. Android listeners can also use the native [Squirmy Android app](../use/android.md).

## Connect an app

> Use HTTPS whenever your server is reachable from the internet. Older Subsonic apps send passwords or password hashes in request URLs.

1. In Squirmy's web app, open **Settings → App passwords** and choose **Create**.
2. Name the password after the app (for example, `Symfonium on my phone`), confirm with your account password (or a sign-in from the last 10 minutes if your account has no password), and copy it—it is shown only once.
3. In your Subsonic app, add a Subsonic, OpenSubsonic, or Navidrome server:
   - **Server address**: The root URL where you open Squirmy, such as `https://music.example.com`. Do **not** add `/rest`.
   - **Username**: Your Squirmy username.
   - **Password**: The app password (your account password does not work here).
4. Apps that support **API keys** can use the app password as the API key with no username.

Create a separate app password for each app so you can revoke one without affecting others. Changing your account password—or an admin resetting or disabling your account—deletes all of your app passwords.

### Test the connection

If an app cannot connect, verify your credentials with `curl`:

```sh
curl "https://music.example.com/rest/ping?u=YOUR_USERNAME&p=YOUR_APP_PASSWORD&v=1.16.1&c=test&f=json"
```

A working server and app password return `"status":"ok"`.

## What appears in your library

By default, Subsonic apps sync **your library**, limited to songs whose files are on the server:

- **Albums and songs**: Music you hearted (starred) or uploaded.
- **Artists**: Artists credited on those albums or songs.
- **Entire server collection (optional)**: Turn on **Settings → Library → Show all of this server's music in your library** in the web app to include all music scanned, uploaded, or imported on the server.

Music fetched into a provider's cache only because someone played it does not appear in synced lists until you save it to your library. Searching with a query still searches the whole server collection. Starred songs and playlists include any matching song that has a file on the server.

## On-demand search and playback

To search and stream unowned catalog music from a [music provider](./acquisition.md) inside Subsonic apps, turn on **Admin → Providers → Policy → On-demand music in Subsonic clients**. This requires an enabled provider and an account with **Can fetch missing music** (or admin) permission.

- Server-wide searches include provider results alongside local matches (empty library-sync and folder searches remain local). Opening an artist or album, adding tracks to a playlist, or playing fetches missing files automatically and can prefetch the next two album tracks.
- Playing an on-demand track leaves it in the provider cache; starring it saves it to your library.
- **Reverse proxy timeout**: On first play, download, or transcode negotiation, the request waits for the provider to deliver the file (30 seconds by default, configurable from 5 to 120 seconds). Set your reverse proxy's response timeout above that wait. If a player times out, retrying joins the same fetch.

## How Squirmy maps to Subsonic

Squirmy implements standard Subsonic and OpenSubsonic endpoints for browsing, lists, search, lyrics, playlists, queues, playback reporting, audio similarity, and transcoding (supporting GET or form POST, with or without `.view`, in XML, JSON, or JSONP).

- **Stars are hearts**: Starring a song, album, or artist saves it to your Squirmy library, and hearting in Squirmy stars it in Subsonic apps.
- **Ratings**: 1–5 star ratings match Squirmy's optional **Show star ratings** feature and work with custom mix filters.
- **Scrobbles and now playing**: `scrobble` records plays to your Squirmy history (and forwards to connected ListenBrainz or Last.fm accounts). `reportPlayback` tracks live playback position, pauses, and completion thresholds. Now playing is private by default; enable **Share what I'm listening to with other users on this server** under **Settings → Scrobbling** (web) or **Settings → Privacy** (iOS) to share it with other users on the server.
- **Queue sync**: Saving or loading the play queue syncs with Squirmy's web and mobile apps (preserving up to 5,000 tracks before and 5,000 from the current song).
- **Collaborative playlists**: Invited users see shared playlists (including private ones). Add-only collaborators can add tracks, editors can also remove tracks, and owners control metadata and deletion.
- **Library versions and metadata**: Music folders map to library roots. Album and song edition preferences set in Squirmy apply ([Library](./library.md)). Responses include ReplayGain (relative to -18 LUFS), line-synced and enhanced lyrics, BPM, moods, MusicBrainz IDs, contributors/composers, works/movements, file comments, cover art, and sonic similarity (`getSonicSimilarTracks`, `findSonicPath`).
- **Transcoding**: Original files stream by default with byte-range seeking. Clients can set `maxBitRate`, `format` (`mp3`, `opus`/`ogg`, `aac`/`m4a`, or `raw`), `timeOffset`, `estimateContentLength`, or negotiate HTTP profiles with `getTranscodeDecision` and `getTranscodeStream` (respecting your account's Wi-Fi streaming quality). Surround/Dolby Atmos files are mixed down to stereo when transcoded.
- **Explicit content and blocked music**: For accounts with [explicit content](./users.md) turned off, explicit songs are omitted from every response and refused on stream or download. Blocked songs and blocked artists are filtered the same way.

## Not supported

- **Podcasts, internet radio, bookmarks, shares, jukebox, chat, and video**: Read endpoints for podcasts, radio, bookmarks, and shares return empty lists for client compatibility; create public share links from Squirmy's own apps ([Sharing](../use/sharing.md)).
- **User management**: Manage users and passwords in Squirmy rather than through Subsonic (`getUsers`, `createUser`, `updateUser`, `deleteUser`, `changePassword`).
- **Whole-album or artist downloads**: `download` works per song.
- **Negotiated HLS**: Transcode negotiation serves audio over HTTP.
- **Musical key**: Not part of the OpenSubsonic song schema.
- **Fully clearing the play queue**: Keeps the current song, matching Squirmy's playback session.
- **Playlist limits**: Follow Squirmy's limits (names up to 120 characters, comments up to 2,000, 10,000 songs per playlist, and 1,000 playlists per user).
