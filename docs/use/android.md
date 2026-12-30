---
description: Connect Squirmy on Android to your music server, download tracks for offline listening, and control playback across devices.
---

# Android

Use the Squirmy Android app to stream your server's music, download tracks for offline listening, and control your shared playback session across devices.

## Getting started and connecting

Install the app, then enter the same server address you use in a browser—such as `music.example.com`, or your LAN address like `http://192.168.1.20:4747` on a home network. Sign in, or choose **Create an account** if sign-ups are open.

During sign-in, **Back** hides the keyboard first. Press **Back** again to leave the current step. From the sign-in screen, **Back** returns to the server address. If you chose **Add account**, pressing **Back** there reopens your previous account.

## Finding and playing music

- **Home** displays your mixes and recent listening.
- **Library** holds your saved music and playlists, remembering the category you last opened.
- **Search** searches your server and its catalog.

Tap a song to play it, or use **Play** and **Shuffle** on an album, playlist, mix, or artist page to play all of its songs. Tap the mini-player for **Now Playing**, the queue, lyrics, and playback controls. Pause, seek, or skip from Android's media notification or lock screen—and after a phone restart, tap **Play** on Android's media card to resume your last song.

Use **Playback device** to transfer playback or control another active device (see [Playback](../server/playback.md)). In the account menu, **Sign in a device…** approves sign-in codes from an Apple TV, Apple Watch, or Squirmy speaker.

## Background color

In **Settings → General → Appearance**, choose a preset that follows light and dark mode. **Pure** uses white in light mode and black in dark mode. For a fixed color, open **Custom color** and enter six hex digits (for example, `#0D1526`) or adjust the sliders.

Turn on **Use solid backgrounds** to use that color on collection pages and in Now Playing. **Reset to default** restores the device's background color and leaves this switch as you set it.

## Audio format

Set your format priority and **Acquire on demand** switches under **Settings → Audio format** (synced with your account; see [Playback](../server/playback.md)). On an album with multiple copies or formats, choose **⋮ → Audio format** to pick a specific version or **Automatic**.

Because Android phones output stereo, **Dolby Atmos** shows **Not supported on this phone** and is skipped automatically.

## Downloads and multiple accounts

Tap the download button on an album, playlist, or Liked Songs—or **Download** in a song's menu—to listen offline. Open **Account → Downloads** to view saved music, check storage and active downloads, and set **Download quality**, **Wi-Fi only**, and **Storage limit**.

Choose **Add account** in the account menu to sign in to another account or server. Switch accounts from the same menu, or touch and hold another account and choose **Remove account** to remove it and its local data from the phone; each account keeps its own downloads.

## TalkBack accessibility

Activate the mini-player to hear the Now Playing heading and track. In a song's options sheet, keep swiping past the last visible row to expand it, or choose **Expand for more actions** on the song title. To reorder the queue, focus a song and use **Move up** or **Move down** from TalkBack's accessibility actions—at section ends, they move the song into the adjacent list and announce its new position.

## Building from source

With the Android SDK installed and a device or emulator connected, build from the repository root:

```sh
npm ci && npm run build:packages && cd apps/mobile && npm run android
```
