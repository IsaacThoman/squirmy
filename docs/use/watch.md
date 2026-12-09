# The Apple Watch app

Squirmy for Apple Watch plays your server's music on the watch's speaker or Bluetooth headphones, controls whatever plays on your other devices, and keeps albums, playlists, mixes and Liked Songs on the watch to play without your iPhone. It talks to your Squirmy server itself, over the iPhone's connection, Wi-Fi or cellular, so it keeps working when the iPhone is out of reach. This page covers installing it, signing in, and what the iPhone app does for it.

## Getting the app

Install an iOS build that includes the watch app. For TestFlight, the release build includes it when the project has enabled `SQUIRMY_IOS_WATCH=1`. It needs watchOS 26 or later.

- If the **Watch** app on your iPhone is set to install apps automatically, Squirmy appears on the watch once the iOS app is installed.
- Otherwise open **Watch** on the iPhone, find Squirmy under **Available Apps**, and choose **Install**.

If you build the iOS app yourself, see [Building it yourself](#building-it-yourself).

## Signing in

Open Squirmy on the watch. It offers three ways in:

- **With your iPhone.** While the iOS app is signed in on the paired iPhone, the watch offers that account: tap it, and the iPhone approves the sign-in for you. The iPhone doesn't have to be unlocked or have Squirmy open. If the iPhone is signed in to several accounts, the watch offers the one in use.
- **With a code.** The watch shows an eight-character code. Approve it on any device signed in to your account: in the iOS app, **Account → Sign in a Device…**; on the web, the **Sign in a device** page at `/pair` on your server. This works without the iOS app.
- **Manually.** Choose **Sign in manually**, pick your server from the list (or enter its address), then enter your username and your password, and a code from your authenticator app if [two-factor authentication](../server/authentication.md#two-factor-authentication) is on.

Each way gives the watch its own sign-in, listed as an Apple Watch in **Settings → Security → Where you're signed in** on the web, where you can end it. A watch signed in with your iPhone signs out of that account when the iPhone does.

The code and manual screens list the servers you can pick instead of typing an address: the one your paired iPhone is signed in to, any Squirmy server found on your local network (a server shows up there when [LAN discovery](../server/authentication.md#lan-discovery) is on and watchOS lets the watch look; if yours isn't listed, enter its address), and the last few you signed in to on the watch. You can change the address before signing in.

## Finding your way around

Once signed in, Squirmy opens straight on what it showed last time, then refreshes it from your server. **Listen now** has the same sections, in the same order, as the iOS app's Home. When your server can't be reached, it keeps showing what it last loaded: what needs a connection is greyed out, and your downloads still play.

The ⋯ menu keeps its first screen short. Less common actions, such as **Similar songs**, **Share**, **Block song**, a **Sleep timer** or Now Playing's **Up next**, are under **More** at the bottom of a long menu. **Up next** is also the page below Now Playing: swipe up to reach it.

**Similar songs** plays songs that sound like a song, an album or an artist: it is in a song's and an album's ⋯ menu, and it is a button next to **Shuffle** on an artist's page. **Save to library** in a mix's ⋯ menu keeps the mix in your Library.

## Watch faces, Smart Stack and Control Center

Squirmy's complications show the song playing, with a play/pause button on the rectangular one. The Smart Stack suggests the now playing card (once) while music plays, when headphones connect and during a workout. **Play/pause** can be added to Control Center or the Action button.

On the watch you can also ask Siri to “Play my liked songs in Squirmy”, “Shuffle my library in Squirmy” or “Heart this song in Squirmy”. The same actions are available in Shortcuts.

## Downloading on the watch

A download starts from an album's, playlist's or mix's ⋯ menu. While it downloads, the page's header shows its progress ("3 of 12", or why it waits: "Wi-Fi needed", "No room"). **Downloads** shows how much the downloads take against the watch's real free space, and warns when less than a gigabyte is left. Before a download starts, the watch checks that it will fit; if not, nothing starts and a notice says how much room it needs ("Needs 14 MB", with the free space under it) and offers **Free up space**, which opens Downloads.

On the watch, **Settings → Downloads** sets the download quality and whether to **Use cellular**. **Storage** opens Downloads. **Clear cached pages** removes saved browsing pages and keeps your downloaded music.

## Continuing from a list

While a song plays from one list (an album, say), the same song in another list (Search, a playlist, Liked Songs) has **Continue from here** at the top of its ⋯ menu. It makes that list play after the song, without interrupting it.

## Downloading from your iPhone

While a watch with Squirmy is paired, the ⋯ menu of an album, a playlist, a mix and Liked Songs in the iOS app has **Download to Apple Watch**. The watch downloads it straight from your server, at its own pace: you don't need to keep either app open, and a request made while the watch is away or signed out waits for it. Once it is on the watch, the same menu says **Remove from Apple Watch**. Downloaded playlists and Liked Songs stay up to date as they change.

The menu is not offered while the watch is signed in to another account: the watch only takes downloads for the account it uses, and requests still waiting when it signs in to another are forgotten.

## Apple Watch in the iOS app's Settings

**Settings** in the iOS app has an **Apple Watch** section while a watch is paired:

- **Squirmy** says whether the watch app is installed and whether it is open now.
- **Signed In As** names the watch's account, or says **Not Signed In**. The watch tells the iPhone when it signs in or out, so this stays right without opening Squirmy on the watch again. If it is another account than the iPhone's, a note says so, and the watch's downloads aren't listed.
- **Connect Name** is the name the watch uses in playback device lists. You can also find it in Settings on the watch.
- **Downloaded** is how much music the watch keeps.

**Watch Delivery** shows whether a download, removal or sign-out request is waiting to reach the watch, waiting for confirmation or received. If a request stays pending or fails, open Squirmy on the watch and tap **Try Again** for that request on the iPhone.

**On Apple Watch** shows the downloads reported by the watch, including their progress and size. Swipe one to the left to remove it from the watch.

## Playing on the iPhone from the watch

Choose a **Squirmy Connect** device in the playback device picker. The cards show what each device is playing or whether it is idle. Your current output keeps playing while the new device gets ready. If the song ends or you skip meanwhile, the new device gets ready for the song that plays now and takes over with it. Tap **Cancel** to stop waiting. If the receiving device drops out or takes too long, playback continues on the current output and you can try again. Devices playing a separate session show their own song and stay separate. Use **Bluetooth** to choose headphones for **This Watch**.

While another device plays, Now Playing names it under the song. On smaller watches and at large text sizes, where there is no room for that, it names the device in the artist's place for a few seconds when it opens or wakes; the button by the clock shows the device's symbol all along.

If the device playing your song disconnects, the watch says **Reconnecting…** for about 20 seconds while your server waits for it to come back. If it doesn't, Now Playing says so under the song ("Living Room TV disconnected"); choose **Play here** to continue on your watch or **Try again** after the device comes back.

The watch can offer your paired iPhone while Squirmy is closed on it. Choosing it wakes the iOS app and connects it to the session.

## Building it yourself

The watch app is in `apps/watch` and is embedded in the iOS app when you build that ([The iOS app](./ios.md#getting-the-app)). Its bundle identifiers follow the iOS app's: `<bundle id>.watchkitapp` for the app and `<bundle id>.watchkitapp.widgets` for its complications, and the two share an App Group on the watch, `group.<bundle id>.watch`, when the [widgets](./ios.md#building-with-widgets) are on. Xcode's automatic signing registers both with your team.

To build the iOS app without the watch app, prebuild with `SQUIRMY_IOS_WATCH=0`:

```sh
SQUIRMY_IOS_WATCH=0 npx expo prebuild --platform ios --clean
```

To work on the watch app on its own, generate its Xcode project with `apps/watch/scripts/generate.sh` and open `apps/watch/SquirmyWatch.xcodeproj`.
