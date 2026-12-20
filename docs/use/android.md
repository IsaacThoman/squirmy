# The Android app

Squirmy for Android connects to the same server and playback session as the web app. Enter the address you use to open Squirmy in a browser. On a phone, use the server's name or LAN address, such as `http://192.168.1.20:4747`. Sign in, or choose **Create an account** if the server accepts new accounts.

## Finding and playing music

On the connection screen, **OpenSubsonic**, **Jellyfin**, **Plex** and **Emby** open an existing music library directly. See [Playing from other music servers](../other-music-servers.md).

**Home** shows your mixes and recent listening. To find music outside your library, tap **See all** beside **New on this server** and use **Find on this server**. The **Search** tab also looks through the wider catalog. Tap **Everything** to choose a filter. A song you tap in Search plays on its own.

In **Library**, tap **Playlists**, **Mixes**, **Albums**, **Artists** or **Songs** to narrow the list. Tap the selected filter again to see everything. The app remembers your choice. Tap the magnifying glass for **Find in your library**. It searches the selected category and, inside a playlist folder, just that folder. After the keyboard closes, **Back** closes the search, then the folder.

In **Mixes**, search both **Your mixes** and today’s **Made for you** suggestions. Open a suggestion and tap the heart to save it to Library, where you can pin it. The mix keeps refreshing and appears only once in **Mixes**, under **Made for you**.

Tap a song in **Library → Songs** to start there. Online, with the search field empty, Squirmy loads up to 300 songs starting with your pick, even past the rows you’ve scrolled through. With a search active, playback follows the matching songs.

While online, hold a cover in Home or Library for **Play**, **Shuffle**, **Play next** and **Add to queue**. For an artist these use their top songs. **Play next** puts your selection first in **Next in queue**. **Add to queue** puts it last in that section, ahead of the rest of the album or playlist.

## Now Playing and the queue

Tap the mini-player for the queue, lyrics and playback controls. Swipe the cover left for the next song or right for the previous one. The other cover slides in as you drag. With larger text, the full player makes room for up to two lines each of song title and artist when the screen is tall enough. Turn on **Settings → Now Playing → Show shuffle and repeat** (off by default, kept on this phone) to show shuffle and repeat controls beside previous and next on Now Playing. Tap the device name to open **Playback device** and move playback or adjust the playing device’s volume. In the account menu, **Sign in a device…** lets you approve a code from an Apple TV, Apple Watch or Squirmy speaker.

You can also pause, seek or skip from Android’s media notification or lock screen. After a phone restart, Android can offer the last song in its media controls. Tap **Play** on the card to resume from the saved position.

You can add up to 5,000 songs at once. **Next in queue** and **Next from** hold up to 10,000 songs together. If an addition won’t fit, the player says so and leaves the queue unchanged. **Clear** beside **History** asks for confirmation. Clearing queue history can’t be undone and leaves **Recently Played** intact.

Choose **Playback device → Listen together** to [listen with others](../server/playback.md#listening-together). Only the host controls playback, reorders the queue and changes **Autoplay**. If the host sets **Who can add songs** to **Everyone**, tapping a song adds it to the shared queue. You can remove your own additions from **Next in queue**.

TalkBack reads the song, artist and any playback message when you focus the mini-player. In a song’s options, keep swiping forward at the last visible row to expand the sheet, or use **Expand for more actions** on the song title. To reorder the queue, focus a song and choose **Move up** or **Move down** from its accessibility actions. At either end of its list they carry it into the list above or below. TalkBack announces its new position.

## Listening together

Open **Playback device → Listen together**. Show the QR code or choose **Copy link** or **Share link**. Anyone with the link can control playback and edit the queue. Reopen **Listening together** to remove someone, replace the link or end the session.

Guests see your **Library**, including private playlists. **Allow guests to edit library** starts on for each new session. Guests can save or remove music, pin items, create private playlists and edit songs in playlists you own. Changes stay in your Library after the session ends. Turn the switch off before sharing or at any time for view-only access. Everyone can still control playback and edit the queue.

To join, scan the code or open the link in a browser. The remote works without installing Squirmy or signing in. A name is optional. Search for music, control playback or edit the queue. Audio stays on the host's selected device. See [Listening together](../server/playback.md#listening-together).

## Audio format

**Settings → Audio format** lists **Lossy**, **Dolby Atmos**, **Lossless** and **Hi-Res Lossless** in the order Squirmy tries them (by default **Lossy** and **Dolby Atmos** come first with **Acquire on demand** on, followed by **Lossless** and **Hi-Res Lossless** off). Use the arrows beside a format to move it up or down. Squirmy plays the highest format on the list that the phone supports and the album has, and falls back down the list when it doesn't. Android phones play stereo, so Dolby Atmos says **Not supported on this phone** and is skipped. If you can fetch music, **Acquire on demand** has a switch for each format: on, a format the album lacks is fetched as you play instead of falling back. These settings belong to your account and apply on the web and your other devices too.

On an album with several copies or formats on offer, choose **Audio format** in ⋮ to pick the one it plays, or **Automatic** for your order.

Under **Settings → Equalizer**, choose a preset, **Custom** for a local curve, or a graphic or parametric profile synced with your account. Tap **AutoEq headphone presets** to search over 8,850 headphone and IEM measurements offline, paste an Equalizer APO text preset, audition it with **Live preview** and **Bypass EQ**, and save it as a profile. Profiles follow your Squirmy account (or stay on this phone for external servers); your active selection stays on this phone.

## Listening offline

Tap the download button on an album, playlist or Liked Songs, or choose **Download** in a song’s menu. **Account → Downloads** shows what is saved, how much space it uses and any downloads in progress. Set **Download quality**, **Wi-Fi only** and the **Storage limit** there. Library and Search show download status beside the subtitle. An exclamation mark means songs are missing. Open the album or playlist for details.

Even after you reopen the app offline, **Library → Songs** lists songs from the library stored on your phone and completed downloads. **Available offline first** puts playable songs at the top. **Title** and **Artist** sort within those groups. When you reconnect, the server’s ordering returns.

Offline, Library puts playable collections first. Even one downloaded or cached song can keep a playlist or mix playable. Collections that need a connection say **Unavailable**. Open an album or playlist with a complete song list to see how many can play now. The **playable now** count includes both downloads and temporary copies. If only some songs can play, tap **Show** beside the count to see just those songs. Tap **Show all** to restore the original view. Filtering leaves your queue alone. For music you want to keep, use **Download**. The streaming cache makes room for new songs automatically.

Tap **Offline** in the app bar to check what the song labels mean or go straight to **Downloads**. If you pause offline, Squirmy can save your place when you reconnect. A newer seek, song change or transfer to another device takes priority. With an older server, playback may resume from the last position the server knew.

Tapping the current song in Search restarts it, keeps the queue, and closes the keyboard. The query stays in the field.

**Offline search** finds names in your downloads, cached songs, synced library and pages already loaded in the app. In Search and Library, **Downloaded** means you saved the song for offline use. **Cached** means it plays now, but the phone may reclaim that space. **Not downloaded** means the song needs a connection. For a playlist, a count such as **1 of 24 playable** tells you how much is ready. **Songs on device** means at least one song can play. Open the playlist for the full count. A playlist marked **Can’t play offline** can still open if the phone has its song list. Searching **Lyrics** or **Credits** needs the server. Tap **Search everything** to try the same words as a name.

Choose **Add account** in the account menu to use another account on this server or a different one. Switch back from the same menu to use that account’s downloads, or touch and hold another account and choose **Remove account** to remove it and its local data from the phone.

## Building from source

With the Android SDK installed and a phone or emulator connected, run these commands from the repository root:

```sh
npm ci
npm run build:packages
cd apps/mobile
npm run android
```

This builds and installs the app with its native audio engine.
