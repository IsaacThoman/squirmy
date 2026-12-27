---
description: Download music to Apple Watch with Squirmy and listen offline without your iPhone. Pair your watch and control playback on other devices.
---

# Apple Watch

Use Squirmy on Apple Watch to play music over Bluetooth headphones or the watch speaker, control playback on other devices, and listen to downloaded music without your iPhone.

## Requirements and installing

Requires **watchOS 26 or later** and an iOS build that includes the watch app (included in TestFlight builds when enabled).

- If automatic app installs are enabled in the iPhone **Watch** app, Squirmy appears on your watch after installing the iOS app.
- Otherwise, open **Watch** on your iPhone, find Squirmy under **Available Apps**, and tap **Install**.

## Signing in

The watch talks directly to your server over your iPhone's connection, Wi-Fi, or cellular, so it keeps working when your iPhone is away. Open Squirmy on the watch and sign in one of three ways:

1. **With your iPhone**: tap the account offered from your paired iPhone; your iPhone approves it automatically, even while locked or with Squirmy closed. Signing out on your iPhone also signs out the watch.
2. **With a code**: approve the 8-character code on another signed-in device—under **Account → Sign in a Device…** (iOS/Android) or `/pair` on the web. Works without the iOS app.
3. **Manually**: tap **Sign in manually**, pick a listed server (your iPhone's server, a LAN-discovered server, or a recent server) or enter an address, then enter your username, password, and authenticator code if [two-factor authentication](../server/authentication.md) is on.

Manage or revoke watch sessions in the web app under **Settings → Security → Where you're signed in**.

## Playing on the watch or controlling another device

Squirmy opens on your last screen and mirrors the iPhone's **Listen now** rows. Offline, unavailable items dim while downloads remain playable.

- Swipe up from Now Playing for **Up next**. Less common actions (**Similar songs**, **Share**, **Block song**, **Sleep timer**, **Up next**) sit under **More** in **⋯** menus.
- When the playing song appears in another list, tap **Continue from here** at the top of its **⋯** menu to play that list next without stopping playback.
- Open the playback device picker to connect **Bluetooth** headphones for **This Watch** or switch to any **Squirmy Connect** device—including your paired iPhone, waking Squirmy even when closed. Audio keeps playing while the target prepares (tap **Cancel** to stay put).
- If the active device disconnects, the watch shows **Reconnecting…** for about 20 seconds, then offers **Play here** or **Try again**.

## Downloading music for offline listening

Start downloads directly on the watch or send them from your iPhone:

- **From the watch**: open an album, playlist, or mix's **⋯** menu. The header shows progress (`3 of 12`) or wait reasons (`Wi-Fi needed`, `No room`). The watch checks free space beforehand and warns below 1 GB free (**Free up space** opens **Downloads**). Set quality and **Use cellular** in **Settings → Downloads**; **Clear cached pages** clears browsing cache while keeping music.
- **From your iPhone**: tap **⋯ → Download to Apple Watch** (or **Remove from Apple Watch**) on an album, playlist, mix, or Liked Songs. The watch downloads straight from your server in the background—neither app needs to stay open—and keeps playlists and Liked Songs updated automatically.
- **Account match**: iPhone-to-watch downloads only appear when both devices use the same account; switching accounts on the watch cancels pending requests.
- **Managing on iPhone**: **Settings → Apple Watch** shows install status, **Signed In As**, **Connect Name**, **Downloaded** size, **Watch Delivery** (open Squirmy on the watch and tap **Try Again** if a request stalls), and **On Apple Watch** (swipe left to remove).

If Squirmy cannot read the download list, it keeps the saved files and retries automatically. You can still stream while connected. Offline playback and download changes have to wait until Squirmy can read the list again.

## Watch faces, Smart Stack and Siri

- **Complications**: show the playing song on your watch face (the rectangular complication adds play/pause).
- **Smart Stack and controls**: Smart Stack suggests Now Playing during playback, when headphones connect, and during workouts. Add **Play/pause** to Control Center or the Action button.
- **Siri and Shortcuts**: say "Play my liked songs in Squirmy", "Shuffle my library in Squirmy", or "Heart this song in Squirmy", or run those actions in Shortcuts.

Building from source? The watch app lives in `apps/watch` and embeds in the [iOS build](./ios.md) (see the [Squirmy repository](https://github.com/IsaacThoman/squirmy) for standalone Xcode setup).
