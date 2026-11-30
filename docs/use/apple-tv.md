# The Apple TV app

Squirmy on Apple TV plays the music on your server through your shared playback session, so it picks up where your phone or browser left off. Everything works with the Siri Remote: the clickpad moves focus and selects, **Back** (or **Menu**) goes back, and holding the click opens a menu. The app needs tvOS 17 or later.

## Install with TestFlight

Open your Squirmy TestFlight invitation on an iPhone or iPad signed into the same Apple Account as your Apple TV. Install **TestFlight** from the App Store on Apple TV, then choose **Squirmy → Install** once a tvOS build is available to your tester group. If the invitation gives you a redemption code, enter it in TestFlight on Apple TV. [Apple's TestFlight instructions](https://testflight.apple.com/)

## Connect and sign in

1. Allow Local Network access if Apple TV asks. Choose your server if it appears nearby. Otherwise enter its **Server address**, such as `music.example.com` or `http://192.168.1.20:4747`, and choose **Continue**. Server administrators can [enable LAN discovery](../server/authentication.md#lan-discovery).
2. Scan the QR code with your phone’s Camera. In the browser, sign in to the indicated Squirmy server if prompted. You can also choose **Open in Squirmy for iOS**, or enter the code under **Account → Sign in a TV…** in the iOS app while signed in to that server.
3. Check the TV name, address, code, and account on your phone, then choose **Approve TV**. The Apple TV signs in on its own. Codes last ten minutes. If one expires, choose **Get a New Code** on the TV.

If password sign-in is allowed, **Use Password** opens the username and password form, including account creation for an invite. When a field opens the keyboard, Apple TV also offers it on your iPhone. Use the web app to [set up the server](../server/quick-start.md) if it is new, and use [HTTPS](../server/reverse-proxy.md) for a server outside your home.

## Getting around

The tabs are in the sidebar at the left, as in Apple's own apps: **Search**, **Home**, **Library**, **Now Playing** and **Settings**. Once you browse into a page the sidebar folds away; press **Back** on a tab's first page to bring it back.

- **Home** has the same rows as the phone, as rows of covers: **Jump back in**, your mixes under **Made for you**, the artists you play and artists like them, your playlists and what is new on the server ([Home](./web.md#home)). Choose a mix for its songs, with **Play** and **Shuffle**. Select a card under **Stations** to start a mood, decade or **Deep cuts** station. A station’s artwork comes from its opening song when available.
- **Library** has your albums, artists, playlists and songs.
- **Search** searches your library and the catalog as you type, with the one-row tvOS keyboard or your iPhone.

Select a cover to open its album, artist or playlist. Album, playlist and mix pages sit on the colors of their cover. Beside the cover an album shows its type when it isn't an album (an EP or a single, say), its genre and year, **Lossless** or **Hi-Res Lossless** when it has a lossless version, and how many songs it has and how long they last. Under the songs are its release date, its label and its description: select the description to read all of it. At the end of an album, **Similar songs** has songs like it from other albums; select one to play the album's [Similar songs](#playing-music) mix from that song, or **See all** for the whole mix.

Songs that can't play right now are dimmed. A small heart beside a song means it is in your library, and the song playing shows moving bars in place of its number. On an artist page you can block or unblock that artist: blocked artists' songs and releases appear dimmed and won't play, and their profile shows a **You’ve blocked this artist** banner with **Unblock artist**.

## Playing music

Select a song to play it, or **Play** or the shuffle button at the top of an album or playlist. The Play/Pause button on the remote plays and pauses from anywhere in the app.

Hold the click on a song or an album for its menu. A song's has **Play next**, **Add to queue**, **Add to playlist**, **Start radio**, **Similar songs**, saving it to your library, **Rating** (one to five stars, when **Show star ratings** is on for your account in the web or phone app's settings), and going to its album or artist; an album's plays, shuffles or queues it, opens **Similar songs**, adds it to a playlist, or goes to its artist. These are the same actions as the long-press menus on the phone. An album page's **⋯** button opens its menu too.

**Similar songs** opens **Similar to** followed by the song or album title, without starting playback. A song’s mix starts with that song. An album’s mix starts with its best-known song, followed by songs from other albums. Each mix holds up to 50 songs and stays the same for the day.

## Now Playing

**Now Playing** shows the cover of the song playing over a backdrop made from its colors, which drift slowly while music plays. It has two views:

- **Focused**, to begin with: the song playing on its own, with a large cover. Select the cover to play or pause, or hold the click on it for the song's menu.
- **Carousel**: the song playing between the songs before and after it. Select one of them to play it.

Switch between them with the view button at the bottom right, or under **Settings → Playback → Now Playing View**. The choice belongs to this Apple TV.

Left alone, the controls fade away and leave the cover; press any direction to bring them back. While the controls are hidden during idle playback, the artwork and labels shift a few pixels about once a minute. With **Reduce Motion** on, they and the backdrop stay in place.

- The bottom row has the playback device button at the left, **Previous**, **Play** or **Pause** and **Next** in the middle, and the view button, **Lyrics** and **Up Next** at the right.
- Focus the progress bar and press left or right to skip back or ahead ten seconds a press, longer while held. Select plays and pauses.
- The buttons above it turn on **Shuffle**, **Repeat** and **Autoplay** (filled while on), heart the song and open its menu. The menu's **Track info** shows the song's file, how it reaches the device playing, and the volume normalization applied. When available, it also shows the song’s tempo in BPM and musical key. Press Menu or **Done** to close it.
- The song's menu ends with **Sleep timer**: stop playing after 5 to 60 minutes, at the end of the song, or at the end of the album, playlist or queue, or **Turn off timer**. While one is set, a moon and the time left show at the start of that row. The timer is your session's, so one set on your phone stops the Apple TV too. See [Sleep timer](../server/playback.md#sleep-timer).
- Under the song, **Lossless** or **Hi-Res Lossless** shows while the device playing gets a lossless file as it is.
- **Lyrics** moves the cover aside and shows the words beside it, the line being sung highlighted. Move focus up or down to read timed lyrics and press Select to jump to the focused line. After a few seconds without input, the lyrics follow the song again. **Up Next** shows the queue: select a song to play it, or hold the click to move it or remove it.

## Your phone and other devices

The Apple TV is one of your devices, like your phone and your browser, and they all play one session.

- **Move the music to the TV.** In Now Playing, choose the playback device button at the bottom left and select this Apple TV in the list. It carries on from where it was. From your phone or the web app you can also choose the Apple TV under **Playback device** or **Devices**.
- **Use your phone as a remote.** While the TV plays, Squirmy on your phone or in a browser controls it: play, pause, skip, change the queue or the volume.
- **Use the TV as a remote.** While another device plays, the TV's Now Playing says where and controls it.
- **AirPlay.** While the Apple TV plays, the playback device panel has **AirPlay**, which opens the system's picker to send the TV's sound to AirPlay speakers, as the system's music app does. Choosing which of your devices plays is the list above it.
- **Play separately.** In the playback device panel, **Play separately on this Apple TV** gives the TV its own queue while your other devices keep theirs, and **Rejoin your other devices** brings it back. [Devices and transferring playback](../server/playback.md#devices-and-transferring-playback)

## Settings

**Settings** shows who is signed in and to which server, with **Sign Out**. Under **Profiles** are the household's other accounts on this Apple TV, on any server: select one to switch to it, still signed in (one that was signed out opens at its sign-in), or hold it and choose **Remove Profile**. **Add Profile** signs in to another server, or as someone else on this one, and keeps the profile in use signed in. Switching stops what the Apple TV was playing; each profile keeps its own streaming cache. Under **Playback** are **Volume Normalization**, **Target Loudness** (while normalization is on) and **Streaming Quality**; the Apple TV streams at your Wi-Fi quality, over Ethernet too, and these settings are your account's, so they change on your phone as well. **Library** has the switch that shows all of this server's music in your library, and **Allow explicit content** (see [Explicit content](./web.md#explicit-content)): off, explicit songs are gray and don't play. When an admin turned it off for your account, it can't be changed here. **Now Playing View** chooses between Focused and Carousel for this Apple TV (see [Now Playing](#now-playing)). TestFlight and development builds also have **Engine**, which switches between the classic engine and Squirmy's own, gapless one for this Apple TV, from the next time the app opens. With Squirmy's own engine, **Playback** also has **Equalizer**, with the iPhone's presets (**Off**, **Bass Boost**, **Bass Reducer**, **Treble Boost**, **Vocal** and **Late Night**); the band editor is on the iPhone only. **Crossfade** blends each song into the next over 2 to 12 seconds (**Off** to begin with), leaving albums played in order gapless and skipping silence between songs the server has [analysed](../server/sonic-analysis.md#how-crossfades-use-it). With it on, **Smart Transitions** (off to begin with) fits each fade to the songs' endings and intros. Both belong to this Apple TV, not your account.

**Scrobbling** shows whether ListenBrainz and Last.fm are connected, and turns a connected service on or off; hold the click on one to disconnect it. Connecting needs a sign-in page or a token, so connect them in Squirmy on your iPhone or in the web app ([scrobbling](../server/scrobbling.md)). **About** has the app's and the server's versions, for bug reports.

Under **Storage**, **Streaming Cache** sets the device-wide limit (**Off**, 1, 2, 5 or 10 GB). **Used by This Profile** shows the space taken by the signed-in profile. **Clear Streaming Cache** asks before emptying that profile’s cache. Apple TV may also reclaim this space when it needs it.

## Build from source

On a Mac with Xcode and its tvOS platform installed, install dependencies and build the shared packages from the repository root, then generate and build the TV project:

```sh
npm ci
npm run build:packages
cd apps/mobile
npm run tv:prebuild
npm run tv
```

`npm run tv:prebuild` runs `expo prebuild` with `EXPO_TV=1`, which makes `apps/mobile/ios` the tvOS project, and `npm run tv` builds it and runs it on an Apple TV or simulator. To install on your own Apple TV, pair it with Xcode (**Window → Devices and Simulators**), open `ios/Squirmy.xcworkspace`, set your team and your own bundle identifier under **Signing & Capabilities**, and run the **Squirmy** scheme in the Release configuration.

The same `ios` folder holds the iPhone project when you build that, so run `npm run ios:prebuild` before building for iPhone again, and `npm run tv:prebuild` to come back.
