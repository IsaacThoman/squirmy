---
description: Stream and download music on iPhone and iPad with Squirmy. Listen in the car with CarPlay and start playback with Siri or widgets.
---

# iPhone and iPad

Use the Squirmy iOS app to stream and download music from your server, stay in sync across devices, and listen with CarPlay, Apple Watch, Widgets, and Siri.

## Getting the app

The app is available by invitation through Apple's TestFlight. It isn't on the App Store, and there is no public link to join. Having an account on a Squirmy server doesn't include an invitation.

- **With an invitation**: open it on your iPhone or iPad, install **TestFlight** if asked, then install **Squirmy**.
- **Without one**: open your server's address in Safari and choose **Add to Home Screen** to use the [web app](./web.md), or build the app from source.

- Requires **iOS 26** or **iPadOS 26** or later.
- On iPad, the app uses top tabs, shows side-by-side Lyrics and Queue panes in Now Playing, and identifies itself as **This iPad** across devices.
- An unfolded iPhone shows Lyrics and Queue beside the player too.

To build from source on a Mac with Xcode and Node.js 22.13+, clone the repo, run `npm ci`, and build from `apps/mobile` (`npm run ios` or `npx expo run:ios --device --configuration Release`). See the [mobile app README](https://github.com/IsaacThoman/squirmy#mobile-app) for signing and extension flags.

## Connecting to your server

1. Enter your server address as in a browser—such as `music.example.com`, or `http://192.168.1.20:4747` on your home network (without a scheme, Squirmy tries HTTPS then HTTP).
2. Tap **Continue** and allow **Local Network** access if iOS prompts for a local server.
3. Sign in with your username and password, **Create an account** (when open), **Sign In with …** (single sign-on), or **Sign in with Passkey** (on builds associated with your server's domain; manage under **Account → Settings → Passkeys**). Enter your two-factor code if enabled (see [Authentication](../server/authentication.md)).

When an admin approves new accounts manually, you wait on **Waiting for approval** and enter automatically once approved. Public plain-HTTP connections show a security warning—use HTTPS outside your home network (see [Reverse proxies](../server/reverse-proxy.md)).

## Everyday listening

Home, Library, Search, pinning, saving with the heart, blocking, star ratings, playlists, and custom mixes work like the [web app](./web.md). Shared playback, queue rules, audio format priority, loudness normalization, adaptive quality, and on-demand fetching are documented in [Playback](../server/playback.md) and [Acquisition](../server/acquisition.md).

Key iOS gestures and device-local controls:

- **Mini-player**: swipe left or right to skip. Tap the output button (showing the active playback device's icon) for **Playback Device** and touch and hold it for **AirPlay and Bluetooth** (reconfigure or disable either gesture in **Settings → Interface → Output Button**). Enable the shrinking tab bar in **Settings → Interface → Tab Bar → Minimize When Scrolling** (iPhone only, off by default).
- **Now Playing**: tap or pull up the mini-player to expand, drag down to collapse, swipe left/right to skip, tap title/artist to jump to the album or artist, and drag along the progress bar to seek (tapping does not jump). Tap the bottom-center output button for **Playback Device** and touch and hold it for **AirPlay and Bluetooth** (reconfigure or disable either gesture in **Settings → Interface → Output Button**). Tap the format pill or **⋯ → Track Info** for stream details, BPM/key, and **Versions**; open **⋯** for **Playback Speed** (`0.5×`–`2×`, resets to `1×` on AirPlay) and **Sleep Timer**.
- When the queue is empty, tap **Not Playing** in the expanded player or **Search Music** in Lyrics to start a search.
- **Lyrics and Queue**: tap timed lyrics to jump and use the translate button for translations or romanizations. Swipe right on a song, including in a **Similar Songs** mix, for **Add to queue** (**Move to end** in **Next in queue**) and left for **Play next** or **Remove**. Drag queue handles to reorder across sections (**Undo** restores removals/clears). Tap a playing song in another list to restart it, or pick **Continue from here**.
- To **go back** from a mix, swipe right on its header or pull down at the top of the list. Tap album, playlist, or artist artwork to view and pinch-zoom.
- **Volume and local settings**: the volume slider adjusts iOS system volume directly (remote volume changes adjust your phone too). **Equalizer** (presets plus 10-band **Custom Equalizer** with **Automatic Preamp**), **Crossfade** (2–12 s), **Smart Transitions**, and the appearance options in **Settings → Interface** are stored per device. Reorder editable playlists via **⋯ → Reorder Songs** (use the web app for collaborators, folders, and covers), manage uploads in **Account → Your Uploads**, and open **Playback Device** for **Listen Together** or **Play Separately on This iPhone**.

## Background color

Open **Settings → Interface → Background Color**. Presets follow light and dark mode. Choose **Custom Color** for a fixed color, or **Reset to Default** to restore the original background.

Turn on **Use Solid Backgrounds** to use the same background on collection pages and in Now Playing. Turn it off to see **Background Blur** and **Vibrant** again. Resetting the color leaves the switch as you set it.

## Joining Listen Together

Scan the host’s QR code with Camera or open their invitation link. If the server has [App Clip support](../server/playback.md#ios-app-clip), you can use the remote without installing Squirmy. If Squirmy is already installed, it opens the same guest controls. A shared launch link asks you to confirm the server the first time you join. You can also use the [browser remote](../server/playback.md#listening-together).

- Sound stays on the host’s playback device. Tap or pull up the mini-player to open Now Playing. Swipe the cover to skip, drag the time slider to seek or tap a timed lyric to jump to that line. The translate button offers **Translation** and **Romanization** when available. On iPad, lyrics and the queue can sit beside the player.
- Open the song menu for **Track Info**, **Playback Speed** and **Sleep Timer**. When the host reports the playback format, tap the format badge to see details.
- Tap the song title to open its album or artist. On the cover and in Lyrics, the links follow the song playing. In Queue, the menu keeps the links for the song you tapped, even if the host skips ahead.
- Hold a song to play it next or add it to the queue. Drag the handles to reorder songs, including between sections. Tap **Undo** beside a move or removal, or choose **Undo Queue Edit** in the player menu to reverse your last edit. Scroll up in the queue to replay songs from this session. **Most Listened** on artist pages also uses only this session.
- Browse **Recently Added** on Home, use **Find in the library**, or open **Search** to browse genres and search by song, artist, album, lyrics or credits. Tap **Similar Songs** in a song, artist or album menu to build a temporary mix. On an album, swipe through the suggestions or tap **See All**. **Continue from Here** keeps the current song playing and switches what follows it.
- Tap an album’s artist credit to open the artist or choose between collaborators. If the biography has a **Read more** link, open it in the app and tap **Done** to return to the artist.
- On **Home** or in **Library**, tap an album’s cover or title to open it. Tap **Back**, swipe right on the header or pull down at the top to return to your place in the list. Swiping on a song reveals its queue actions.
- On an album, playlist or artist page, tap the artwork to enlarge it. Pinch or double-tap to zoom, then drag to pan. At the original size, swipe down to close the artwork.
- Check the name under **Library** before making changes. With **Can Edit**, hearts, pins and playlist changes affect the host’s library. **Save as Playlist** copies the mix to the host’s playlists right away. **View Only** still lets you control playback and the queue.
- Choose **Add to Playlist** from an album or song menu, select one or more playlists and tap the checkmark. If another listener has already added a song, **Add Anyway** adds a second copy. **Don’t Add** leaves that playlist alone and continues to the next one you selected.
- On an editable playlist, choose **⋯ → Reorder Songs**. Other listeners see each move as you make it. Tap **Done** to keep the order or **✕** to undo your moves. If the server detects another edit to the same song during undo, both the app and the Clip stop undoing and reload the playlist.
- Tap the playback device to see who’s listening, edit your display name or **Leave Session**. Leaving keeps the host’s music playing.

## Downloading for offline listening

Tap the download button on an album, playlist, or Liked Songs—or **Download** in a song's menu—to save music offline (download artists by album or song). Downloads include lyrics and fetch missing on-demand tracks first if your account has permission.

Squirmy keeps two separate local caches:

- **Downloads**: saved permanently until you remove them. Set **Download quality**, **Wi-Fi only**, and storage limits under **Downloads** (in the Library header or account sheet).
- **Streaming cache**: automatically keeps recently played songs and prefetches the next two queue tracks so playback starts instantly and survives drops. Configure its limit (**Off**, 1–10 GB; 2 GB default) under **Settings → Storage → Streaming Cache**. On cellular, **Data Saver** disables prefetching. iOS may clear the cache when storage is tight.

Your library stays cached for offline browsing, and **Search** works offline across downloads and your cached library (including combined queries like `radiohead karma`). Tap the crossed-out Wi-Fi badge to see what plays offline or open **Downloads**.

## Switching accounts and storage

Tap your profile picture in Library to open the account sheet, **Add Account** (on the same or another server), switch accounts immediately (stops current playback), or touch and hold another account and choose **Remove Account** to remove it and its local data from the phone. Each account keeps its own downloads, streaming cache, cached library, pending hearts, and queue.

- **Signing out keeps downloads**: **Sign Out** preserves that account's downloads and cache on the phone so signing back in restores them (other accounts cannot see them).
- **Removing local data**: open **Settings → Storage** to view per-account usage, **Remove Downloads for This Server**, or **Remove Account** on an inactive account. Download and cache limits apply across all accounts combined.
- **Deleting your server account**: use **Account → Settings → Account → Delete Account…** to delete your account and its local data permanently (see [Users and access](../server/users.md)).

## CarPlay

Sign in on your iPhone, then open **Squirmy** in CarPlay for **Home** (**Jump back in**), **Library**, **Downloads**, **Now Playing** (shuffle, repeat, heart, **Up Next**), and Siri requests. Picking music moves your shared session to the phone; an automatic Play command on connect leaves other devices playing. Requires a CarPlay-entitled build (such as TestFlight).

## Apple Watch

The [Apple Watch app](./watch.md) installs alongside the iOS app. Once paired, the watch supports one-tap iPhone sign-in, direct downloads via **⋯ → Download to Apple Watch**, waking your iPhone for playback, and management under **Settings → Apple Watch**.

## Widgets, Siri and Shortcuts

Controls act on your shared playback session and wake Squirmy in the background.

- **Widgets**: add **Now Playing** (Home Screen small/medium; Lock Screen circular/rectangular/inline) or **Jump Back In** (medium/large) from the Home Screen widget gallery.
- **Siri**: say "Play music in Squirmy", "Play *name* in Squirmy", "Play my liked songs in Squirmy", "Shuffle my library in Squirmy", "Pause Squirmy", "Resume Squirmy", or "Skip this song in Squirmy".
- **Shortcuts and Spotlight**: run **Play Music**, **Play Liked Songs**, **Shuffle Library**, **Play or Pause**, **Pause**, **Resume**, **Next Song**, and **Previous Song**.
- **Lock Screen media suggestions**: turn on **Settings → Lock Screen → Media Suggestions** (off by default) for iOS headphone-connect suggestions.
- **Live Activity**: downloading 3+ tracks shows progress on the Lock Screen and Dynamic Island (if iOS suspends the app, downloads continue and the activity prompts you to open Squirmy for updated counts).

## Common issues

- **Can't connect on home Wi-Fi**: check that Local Network access is enabled for Squirmy in iOS Settings and use your LAN address (see [Troubleshooting](../server/troubleshooting.md)).
- **Paused phone disappears from other devices**: iOS suspends background apps; reopen Squirmy to restore it.
- **Now Playing widget stops updating for another device**: background phones do not receive remote track updates (Live Activities also do not follow remote devices); open Squirmy to refresh.
- **Streaming cache ignores iOS Low Data Mode**: set **Cellular** quality to **Data Saver** or **Streaming Cache** to **Off** to avoid cellular caching.
- **Offline albums appear gray even with cached songs**: albums and artists stay gray unless at least one track is downloaded, though individual cached tracks remain playable.
- **Gapless and loudness**: gapless playback works across FLAC, ALAC, AAC, MP3, Opus, and transcoded streams; loudness normalization uses a `-1 dBTP` true-peak limiter.
