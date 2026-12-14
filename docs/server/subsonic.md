# Subsonic clients

Squirmy speaks the [OpenSubsonic](https://opensubsonic.netlify.app/) API, so apps written for Subsonic, Navidrome and similar servers can play your library. Android listeners can also use the [Squirmy app](../use/android.md). The API lives under `/rest` on the same address as the web app.

The API was tested against py-opensonic, py-sonic, subsonic-api (Node) and the Airsonic Refix web client. Other apps (Symfonium, Amperfy, play:Sub, Substreamer, DSub, Feishin, Supersonic and so on) speak the same API but have not been tried; reports are welcome.

By default, Subsonic apps sync **your library**, and only the parts of it with a file on the server, because these apps sync their lists and expect to play anything in them at once. Your library is what you hearted (starred) and uploaded, plus the server's collection if you turn on **Show all of this server’s music in your library** in the web app's **Settings → Library**:

- **Albums**: the albums you added to your library in Squirmy (your uploads included), once at least one of their songs has a file, and with the setting on the server's collection (music scanned from your folders, uploaded or imported). An album you added shows only the songs that have arrived so far.
- **Songs**: the songs you added and the songs of albums you added, when they have a file, and with the setting on the collection's.
- **Artists**: those credited on the albums or songs above, since Subsonic apps reach albums through their artists. (In Squirmy's own apps an artist is in your library only when you heart it.)

Music the server fetched only because someone played it is not in anyone's library, so it stays out of albums, artists, search, random songs and genres. Once your server streams through a provider, Subsonic apps therefore show fewer albums than they used to: your library, not everything that was ever played. Add an album to your library in Squirmy's web or phone app to see it in Subsonic apps too. Each person sees their own additions; the collection is shared, and searching with a query finds all of it.

Starred songs and playlists are your own picks, so they show every song with a file on the server, whether or not it is in your library; starred albums and artists show only when they are in it. A song that has a file can always be streamed by its id.

## On-demand search and playback

In **Admin → Providers → Policy**, turn on **On-demand music in Subsonic clients**. It requires an enabled provider and an account allowed to fetch music. An administrator can also use it.

Search the server from your client to find provider music alongside local matches. Open an artist or album to browse, add a song to a playlist, or play it immediately. Folder searches and empty searches used for library sync still list local music. Choose the client’s server-wide search to include the catalog. Clients that search their offline index can discover a song there after you save it and its file arrives. Search checks previously unseen song matches with providers that require a resolve. Slow or busy providers can finish that check in the background, and the songs can appear on a later search.

On first play, download or transcode negotiation, the request waits for delivery. The default wait is 30 seconds, adjustable from 5 to 120. Set your reverse proxy’s response timeout above that wait. A player may give up sooner. Retrying joins the same fetch, and a delivered file supports seeking and byte-range probes. Format and size shown before delivery are estimates. During album playback Squirmy can fetch the following two tracks ahead. Playing a song leaves it in the provider cache. Starring it saves it to your library.

Music a provider holds as part of the collection ([Music a provider holds](./acquisition.md#music-a-provider-holds)) counts like the server's own files while this is on, for every account, including ones not allowed to fetch: it appears wherever the server's music does (albums, songs, artists, folder browsing, library sync, random songs and search), but under no music folder of its own. A song is described from what the provider listed (its format, size and length), and the first play waits for the fetch as above. With this off, that music is left out of Subsonic apps, since they could not start it.

## Connect an app

1. In Squirmy's web app, open **Settings → App passwords** and choose **Create** (the iOS app doesn't make app passwords). Name it after the app ("Symfonium on my phone"), confirm with your account password and choose **Create**. Passwordless accounts need a sign-in from the last ten minutes.
2. Copy the password. It is shown once.
3. In the app, add a Subsonic (or OpenSubsonic, or Navidrome) server:
   - **Server address**: the address you open Squirmy at, such as `https://music.example.com`. Do not add `/rest`.
   - **Username**: your Squirmy username.
   - **Password**: the app password. Your account password does not work here, on purpose.
4. Apps that support **API keys** can use the app password as the key, with no username.

Give each app its own app password. Settings shows when each was last used; revoke one to sign that app out without touching the others or your account. Changing your account password, or an admin resetting or disabling it, deletes your app passwords: create new ones for your apps afterwards.

Use HTTPS when the server is reachable from the internet. Older Subsonic apps send the password, or a hash of it, in the URL of every request.

### Check the connection yourself

If an app cannot connect, try the same credentials with `curl`:

```sh
curl "https://music.example.com/rest/ping?u=YOUR_USERNAME&p=YOUR_APP_PASSWORD&v=1.16.1&c=test&f=json"
```

A working server and password answer `"status":"ok"`. A wrong password answers `"status":"failed"` with an error code; repeated failures from one address are rate limited for a minute.

## What works

| Area | Methods |
| --- | --- |
| System | `ping`, `getLicense`, `getOpenSubsonicExtensions`, `tokenInfo`, `getUser`, `getScanStatus`, `startScan` (admins) |
| Browsing by tags | `getMusicFolders`, `getArtists`, `getArtist`, `getAlbum`, `getSong`, `getGenres`, `getArtistInfo`, `getArtistInfo2`, `getAlbumInfo`, `getAlbumInfo2`, `getTopSongs`, `getSimilarSongs`, `getSimilarSongs2` |
| Browsing by folders | `getIndexes`, `getMusicDirectory`: artist, then album, then songs |
| Lists | `getAlbumList` and `getAlbumList2` (every type), `getRandomSongs`, `getSongsByGenre`, `getStarred`, `getStarred2`, `getNowPlaying` |
| Search | `search2`, `search3`, ranked like the search in Squirmy's apps and tolerant of typos; an empty query returns everything, for apps that sync the library |
| Media | `stream`, `download`, `getCoverArt`, `getLyrics`, `getLyricsBySongId`, `getTranscodeDecision`, `getTranscodeStream` |
| Stars, ratings, plays | `star`, `unstar`, `setRating`, `scrobble`, `reportPlayback` |
| Audio similarity | `getSonicSimilarTracks`, `findSonicPath` |
| Playlists | `getPlaylists`, `getPlaylist`, `createPlaylist`, `updatePlaylist`, `deletePlaylist` |
| Play queue | `getPlayQueue`, `savePlayQueue`, `getPlayQueueByIndex`, `savePlayQueueByIndex` |

`getOpenSubsonicExtensions` advertises version 1 of `apiKeyAuthentication`, `formPost`, `indexBasedQueue`, `playbackReport`, `sonicSimilarity`, `topSongsByArtistId`, `transcodeOffset` and `transcoding`. It advertises versions 1 and 2 of `songLyrics`.

Requests can be GET or form POST, with or without `.view`, and answers come as XML (the default), JSON or JSONP. `getTranscodeDecision` requires a JSON POST with authentication and media parameters in the URL.

### How it maps onto Squirmy

- **Stars are the heart.** Starring a song, album or artist in an app saves it to your Squirmy library, and the other way round: a song you heart in Squirmy is starred in the app.
- **Ratings** (1 to 5 stars) are the same as the web app's, which shows and sets them for people who turn on **Show star ratings** (off by default, since the heart is what saves). Custom mixes can filter by them.
- **Scrobbles are plays.** A scrobble adds the play to your history at the time the app reports, and from there to ListenBrainz or Last.fm when you have connected them. A "now playing" notice shows in `getNowPlaying` until the song would have ended.
- **Playback timelines** sent with `reportPlayback` give `getNowPlaying` a live position, state and playback rate. On stop, Squirmy records listened time using the same completion and skip thresholds as its own player. Buffering, pauses and jumps in position add no time. Use `ignoreScrobble=true` for display only. Duplicate submissions from the same app are suppressed while the timeline is active and shortly after it stops. After the expected end plus 30 minutes without an update, use `scrobble` to submit an offline play.
- **Now playing is private by default.** You can always see your own current playback in `getNowPlaying`. To let other users on the server see it, turn on **Share what I’m listening to with other users on this server** under **Settings → Scrobbling** on the web or **Settings → Privacy** on iOS.
- **The play queue is your Squirmy queue.** Save the queue in one app and Squirmy's web and phone apps pick it up paused at the same point, and the other way round. Tracks a Subsonic app saved before its current song are remembered until the queue changes in Squirmy. Of a very long queue, 5,000 tracks from the current song on, and 5,000 before it, are kept.
- **Collaborative playlists** appear in an invited user’s playlist list, including when private. Add-only collaborators can add songs with `updatePlaylist`, and editors can also remove songs. Owners control metadata, visibility, full overwrite and deletion. Playlist covers are returned through `coverArt` as usual. Manage invitations, folders, import/export and duplicate removal in Squirmy’s web app.
- **Music folders are library roots.** Apps that filter by folder see one folder per root.
- **Your library is Squirmy's library**, what you saved (plus the music on the server with the setting on), limited to songs whose files are on the server: an album you starred shows once its files have arrived. A search with a query, and opening an album or artist by id, also reach the server's collection, so search finds everything the server has.
- **Versions you picked apply.** When the server has several copies of an album or a song, an album lists the edition you picked in Squirmy and songs stream from the copy you picked ([Several copies of one album](./library.md#several-copies-of-one-album)); otherwise from the album's own copy, lossless first.
- **Similar songs and artists** use Squirmy's sonic analysis and autoplay ranking, limited to your library. `getSonicSimilarTracks` ranks by audio similarity. `findSonicPath` orders intermediate songs between the requested endpoints. When a seed has no analysis, Squirmy can suggest related songs with a similarity score of `-1` to indicate that no audio score is available.
- **Lyrics** are line-synced by default. Send `enhanced=true` to `getLyricsBySongId` for word cues and translations when the source provided them.
- **ReplayGain** values on songs are Squirmy's loudness measurements (or the file's own tags until a file is measured), relative to -18 LUFS.
- **Song metadata** includes integer BPM and tagged moods, MusicBrainz IDs, role-based `contributors` and `displayComposer`, plus `works` and `movements` when available. `explicitStatus` is `explicit`, `clean` or an empty string when unknown. For a user with [explicit content](./users.md#explicit-content) off, explicit songs are left out of every answer, and `stream` and `download` refuse them with error 50; songs the user has blocked, and songs by artists they have blocked, are omitted and refused the same way. File comments are available as `comment`.

### Streaming and transcoding

By default an app gets the original file, with byte ranges, so seeking works.

- `maxBitRate` caps the bitrate. A file above it is transcoded to MP3 at 320 or 192 kbps; lower caps are encoded live at that bitrate.
- `format=mp3`, `opus` (or `ogg`) and `aac` (or `m4a`) pick the codec. `format=raw` always sends the original.
- Transcodes at the standard bitrates are cached, so the second play seeks like an original. Live encodes (below 192 kbps, or from a `timeOffset`) are not cached.
- Live encodes share the server's encoders with the other transcodes (at most half the CPU cores, at least two). When all are busy, `stream` immediately answers a Subsonic error (code 0) asking to try again shortly. Each user's live encodes have a limit of three and count toward the combined limit of four concurrent encodes.
- `timeOffset` starts a transcode that many seconds in, for apps that seek while transcoding.
- `estimateContentLength=true` sends a Content-Length for transcodes, estimated from the duration and bitrate.
- Every transcode, live or cached, is mono or stereo: a surround file (a 5.1 Dolby Atmos download) is mixed down to stereo, and `getTranscodeDecision` reports two channels for it.

Apps that negotiate streaming send their client profiles to `getTranscodeDecision`. Squirmy checks the advertised containers, codecs, limits and the account’s Wi-Fi streaming quality, since the request carries no network type. It can select HTTP streaming profiles including AAC, Opus and FLAC in fragmented MP4. If the decision requires a transcode, pass its `transcodeParams` to `getTranscodeStream` with the same media ID. The `offset` is in seconds. Negotiated streams use the shared encoder queue at playback priority by default.

Cover art is served as the original when `size` is omitted or zero. A sized request gets a square rendition at the nearest of 96, 160, 300, 600 and 1200 pixels at or above the request, capped at 1200. It gets JPEG by default and WebP when its `Accept` header explicitly allows `image/webp`. JPEG renditions are generated on first request and cached.

A cover that cannot be served right now (its download failed within the last hour, or its file is gone and cannot be rebuilt) is left out of `coverArt` and the image URLs rather than handed out to fail. A song then shows its file's embedded picture if it has one.

## What does not

- **Podcasts, internet radio, bookmarks, shares, jukebox, chat and video.** The Subsonic API does not expose these features. Squirmy’s own apps can create [public share links](./sharing.md). `getPodcasts`, `getNewestPodcasts`, `getInternetRadioStations`, `getBookmarks` and `getShares` answer with empty lists so apps that ask at startup are content; the rest answer with an error.
- **User management** (`getUsers`, `createUser`, `updateUser`, `deleteUser`, `changePassword`). Manage accounts and passwords in Squirmy's admin settings.
- **Downloading a whole album or artist** with `download`. Download songs one by one, or let the app do it.
- **Negotiated HLS and podcast episode metadata.** Transcode negotiation supports audio over HTTP.
- **Musical key** has no field in the OpenSubsonic song schema.
- **Playlist limits** are the web app's: names up to 120 characters, comments up to 2,000, 10,000 songs per playlist and 1,000 playlists per person. An app that goes past one gets an error, and the songs stay as they were.
- **Clearing the play queue** from an app keeps the current song: a Squirmy session always has something it is on.

## For developers

The module is `apps/server/src/modules/subsonic`. `handlers/` has one file per area of the API, named in the table above; `songs.ts`, `albums.ts` and `artists.ts` build the response objects in batches. Ids carry their kind: `ar-` artist, `al-` album, `tr-` track, `pl-` playlist, `ca-` cover art. Tests run every method in XML and JSON and compare the two; `SQUIRMY_PERF=1 npx vitest run src/modules/subsonic/performance.test.ts` times the paging methods on 150,000 tracks, and `stubs-performance.test.ts` on a catalog of 200,000 search stubs around a small library.
