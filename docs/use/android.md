# The Android app

Squirmy for Android connects to the same server and playback session as the web app. Enter the address you use to open Squirmy in a browser. On a phone, use the server's name or LAN address, such as `http://192.168.1.20:4747`. Sign in, or choose **Create an account** if the server accepts new accounts.

## Finding and playing music

**Home** shows your mixes and recent listening. **Library** holds your saved music and playlists. It remembers the category you selected the next time you open the app. **Search** looks through the server and its catalog. Tap a song to play it. Tap the mini-player to open Now Playing for the queue, lyrics and playback controls. You can also pause, seek or skip from Android’s media notification or lock screen. After a phone restart, Android can offer the last song in its media controls. Tap **Play** on the card to resume from the saved position.

Use **Playback device** to move the session to another device or control the one already playing. In the account menu, **Sign in a device…** lets you approve a code from an Apple TV, Apple Watch or Squirmy speaker.

With TalkBack, activate the mini-player to hear the Now Playing heading and song. In a song’s options, keep swiping forward at the last visible row to expand the sheet, or use **Expand for more actions** on the song title. To reorder the queue, focus a song and choose **Move up** or **Move down** from its accessibility actions. TalkBack announces its new position.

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
