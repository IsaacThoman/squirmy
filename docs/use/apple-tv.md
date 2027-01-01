---
description: Play music on Apple TV with Squirmy. Sign in from your phone, browse with the Siri Remote, and send audio to AirPlay speakers.
---

# Apple TV

Use the Squirmy Apple TV app to play music through your TV or speakers with the Siri Remote. Connect to Squirmy for shared playback with your phone, or play directly from another music server.

## Getting the app

Requires **tvOS 17 or later**.

Accept your Squirmy TestFlight invite on an iPhone or iPad using the same Apple Account as your Apple TV, install **TestFlight** from the Apple TV App Store, and choose **Squirmy → Install** (or enter a redemption code). See [Apple's TestFlight instructions](https://testflight.apple.com/).

## Signing in

### Squirmy

Leave **Server Type** set to **Squirmy**.

1. Allow **Local Network** access if asked. Pick a nearby server when [LAN discovery](../server/authentication.md) is on, or enter your server address (`music.example.com` or `http://192.168.1.20:4747`) and select **Continue**.
2. Scan the QR code with your phone (browser or **Open in Squirmy for iOS**), or enter the 8-character code under **Account → Sign in a Device…** (iOS/Android).
3. Confirm the details on your phone and tap **Approve TV**. Codes expire after 10 minutes (**Get a New Code** refreshes them).

If password sign-in is enabled, choose **Use Password** instead. Apple TV cannot create accounts—sign up on your phone or in a browser first (see [Quick start](../server/quick-start.md) and [Reverse proxies](../server/reverse-proxy.md)).

### Other music servers

Open **Server Type** on the connection screen. If you’re already signed in, open **Settings → Profiles → Add Profile** first. Enter your server address, including any reverse proxy path. A bare address uses HTTPS. Include `http://` and the port for a local server using HTTP.

- Choose **OpenSubsonic** for Navidrome or another Subsonic server. Enter your username and password or choose **Use an API Key**. You can select one music folder or **All Music Folders**.
- Choose **Jellyfin** and enter your username and password, or select **Use Quick Connect** and approve the displayed code on another device signed in to Jellyfin.
- Choose **Plex** and select **Link with Plex** to skip entering an address. Enter the code at [plex.tv/link](https://plex.tv/link) and choose a reachable server. For a direct connection, enter a server address and its **Plex token**. Never enter your Plex password here.
- Choose **Emby** and sign in with your local Emby Server account.

Choose a music library if prompted. Add a separate profile for each library you want to switch between. The queue and playback controls are local to this Apple TV. The server supplies music, playlists and lyrics. Shared playback, Listen Together, custom mixes and Squirmy account settings require a Squirmy server. See [Playing from other music servers](../other-music-servers.md) for sign-in options and server differences.

## Navigating with the Siri Remote

The left sidebar holds **Search**, **Home**, **Library**, **Now Playing**, and **Settings**. It folds away as you browse; press **Back** (or **Menu**) from a tab's top level to reopen or close it.

- **Play/Pause** works from anywhere in the app.
- **Hold the click** on a song, album, or cover for its menu (queueing, playlists, **Similar songs**, library heart, star rating, credits, blocking, or wantlist).
- **Seek**: in Now Playing, focus the progress bar and press left/right to skip 10 seconds (hold to scrub farther); Select plays or pauses.

Home, Library, mixes, Search, and shared playback follow the [web app](./web.md) and [Playback](../server/playback.md). Custom mixes can be refreshed or saved as playlists here; edit recipes on the web or phone.

## Now Playing on TV

While Squirmy is in the foreground and playing music on Apple TV, the system screen saver stays off, even as you browse. Pause playback or leave the app to let the screen saver start on its usual schedule.

**Now Playing** starts with a large cover and remembers your layout on this Apple TV. Use **Play/Pause** on the remote or press Select on the progress bar. Move up from the bar for playback and song options, or down for track info and display controls.

- Choose the waveform to switch [visualizers](./web.md#visualizers) between **Off**, **Liquid**, and **MilkDrop** (with synced **Liked presets**, **All presets**, like/unlike for the current preset, previous/next/random controls, and **Auto-cycle** over **All** or **Liked** presets in order or with **Randomize**). This also updates **Settings → Now Playing → Visualizer Background**. You can [watch either visualizer while another device plays](../server/playback.md#visualizers-on-other-devices).
- Open **Album artwork** to choose **Centered**, **Compact**, or **Hidden**. Visualizers start with the artwork hidden unless you’ve chosen a layout. Compact keeps a small cover, title, and artist in the lower left.
- Choose **Lyrics** or **Queue** to open a panel beside the large cover. Choosing the other panel replaces the first. Select an active button again to close its panel.
- Choose the two people to start [Listen together](../server/playback.md#listening-together) and see the QR code guests scan to add songs. Turn on **Show QR code on Now Playing** to keep it in the bottom-left corner; it moves up out of the way while the controls are showing, and starts off again with each new session. **End session** is on the same screen. Start a new link or remove a guest from your phone or the web.
- Press Select on the **Lyrics** panel to start scrolling. Select a timed line to jump to it. Press Back to return to the progress bar. Translation and romanization buttons appear above the lyrics when available.
- In **Queue**, move up or down and select a song to play it. Hold Select for actions like reordering or removing a song. Swipe up past the first upcoming song to revisit history. Swipe down to return.
- Open **Playback options** (sliders) to skip to the previous or next song, shuffle, cycle repeat modes, or toggle Autoplay.
- Choose **Info** for track details. **More options** (ellipsis) includes playback speed when available and the sleep timer.
- Press **Back** from the cover or a panel to return to the progress bar. Press **Back** from the controls to hide the buttons. During playback the controls fade after six seconds of inactivity. Press a direction to bring them back. The artwork shifts slightly once a minute unless **Reduce Motion** is on.
- **Return to Now Playing**: under **Settings → Now Playing**, choose how long Apple TV waits during idle playback before returning to Now Playing (30 seconds to 5 minutes, default 2 minutes, or **Never**). Open menus, the sidebar, the search keyboard, and paused playback hold your place.

## Phone remote, AirPlay and volume

With a Squirmy server, Apple TV shares your [playback session](../server/playback.md) with your phone and browsers. AirPlay and Bluetooth are available with any server.

- **Transfer & remote control**: move playback to Apple TV from the playback device picker, and control playback, queue, and volume from your phone or browser. Over HomePod, AirPlay speakers, or Bluetooth headphones, remote volume adjusts system volume in sync with the Siri Remote; over fixed HDMI to a TV or receiver, it adjusts Squirmy's playback volume instead.
- **AirPlay and Bluetooth**: open the playback device panel while Apple TV plays to route audio to AirPlay or Bluetooth outputs.
- **Play separately**: choose **Play separately on this Apple TV** for an independent queue, or **Rejoin your other devices** to resync.

## Profiles and storage cache

- **Profiles**: under **Settings → Profiles**, add or switch household accounts across any server; switching stops playback and each profile keeps its own cache. Hold a profile to **Remove Profile**.
- **Audio & scrobbling**: streams at your Wi-Fi quality (including Ethernet). With a Squirmy server you can also configure **Dolby Atmos** (**Automatic** or **Off**) and scrobbling. **Equalizer** presets (custom editing is iPhone-only), **Crossfade** (2–12 s), and **Smart Transitions** are device-local. Connect [ListenBrainz or Last.fm](../server/integrations.md) on web or iPhone, then toggle or disconnect in **Settings → Scrobbling**.
- **Storage cache**: in **Settings → Storage**, set the device-wide **Streaming Cache** limit (**Off**, 1–10 GB), view **Used by This Profile**, or **Clear Streaming Cache** (tvOS may also reclaim cache automatically).

To build from source with Xcode and tvOS installed, run `npm ci && npm run build:packages`, then `npm run tv:prebuild && npm run tv` in `apps/mobile`.
