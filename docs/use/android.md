# The Android app

Squirmy for Android connects to the same server and playback session as the web app. Enter the address you use to open Squirmy in a browser. On a phone, use the server's name or LAN address, such as `http://192.168.1.20:4747`. Sign in, or choose **Create an account** if the server accepts new accounts.

## Finding and playing music

On the connection screen, **Subsonic** and **Jellyfin** open an existing music library directly. See [Playing from other music servers](../other-music-servers.md).

**Home** shows your mixes and recent listening. **Library** holds your saved music and playlists. It remembers the category you selected the next time you open the app. **Search** looks through the server and its catalog. Tap a song to play it. Tap the mini-player to open Now Playing for the queue, lyrics and playback controls. You can also pause, seek or skip from Android’s media notification or lock screen. After a phone restart, Android can offer the last song in its media controls. Tap **Play** on the card to resume from the saved position.

Use **Playback device** to move the session to another device or control the one already playing. In the account menu, **Sign in a device…** lets you approve a code from an Apple TV, Apple Watch or Squirmy speaker.

With TalkBack, activate the mini-player to hear the Now Playing heading and song. In a song’s options, keep swiping forward at the last visible row to expand the sheet, or use **Expand for more actions** on the song title. To reorder the queue, focus a song and choose **Move up** or **Move down** from its accessibility actions; at either end of its list they carry it into the list above or below. TalkBack announces its new position.

## Listening together

Open **Playback device → Listen together**. Show the QR code or choose **Copy link** or **Share link**. Anyone with the link can control playback and edit the queue. Reopen **Listening together** to remove someone, replace the link or end the session.

Guests see your **Library**, including private playlists. **Allow guests to edit library** starts on for each new session. Guests can save or remove music, pin items, create private playlists and edit songs in playlists you own. Changes stay in your Library after the session ends. Turn the switch off before sharing or at any time for view-only access. Everyone can still control playback and edit the queue.

To join, scan the code or open the link in a browser. The remote works without installing Squirmy or signing in. A name is optional. Search for music, control playback or edit the queue. Audio stays on the host's selected device. See [Listening together](../server/playback.md#listening-together).

## Audio format

**Settings → Audio format** lists **Lossy**, **Dolby Atmos**, **Lossless** and **Hi-Res Lossless** in the order Squirmy tries them (by default **Lossy** and **Dolby Atmos** come first with **Acquire on demand** on, followed by **Lossless** and **Hi-Res Lossless** off). Use the arrows beside a format to move it up or down. Squirmy plays the highest format on the list that the phone supports and the album has, and falls back down the list when it doesn't. Android phones play stereo, so Dolby Atmos says **Not supported on this phone** and is skipped. If you can fetch music, **Acquire on demand** has a switch for each format: on, a format the album lacks is fetched as you play instead of falling back. These settings belong to your account and apply on the web and your other devices too.

On an album with several copies or formats on offer, choose **Audio format** in ⋮ to pick the one it plays, or **Automatic** for your order.

## Listening offline

Tap the download button on an album, playlist or Liked Songs, or choose **Download** in a song’s menu. **Account → Downloads** shows what is saved, how much space it uses and any downloads in progress. Set **Download quality**, **Wi-Fi only** and the **Storage limit** there. Open a saved download to play it when the server is out of reach.

Choose **Add account** in the account menu to use another account on this server or a different one. Switch back from the same menu to use that account’s downloads.

## Building from source

With the Android SDK installed and a phone or emulator connected, run these commands from the repository root:

```sh
npm ci
npm run build:packages
cd apps/mobile
npm run android
```

This builds and installs the app with its native audio engine.
