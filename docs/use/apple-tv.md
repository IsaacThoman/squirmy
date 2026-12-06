# The Apple TV app

Squirmy on Apple TV plays the music on your server through your shared playback session, so it picks up where your phone or browser left off. Everything works with the Siri Remote: the clickpad moves focus and selects, **Back** (or **Menu**) goes back, and holding the click opens a menu. The app needs tvOS 17 or later.

## Install with TestFlight

Open your Squirmy TestFlight invitation on an iPhone or iPad signed into the same Apple Account as your Apple TV. Install **TestFlight** from the App Store on Apple TV, then choose **Squirmy → Install** once a tvOS build is available to your tester group. If the invitation gives you a redemption code, enter it in TestFlight on Apple TV. [Apple's TestFlight instructions](https://testflight.apple.com/)

## Connect and sign in

1. Allow Local Network access if Apple TV asks. Choose your server if it appears nearby. Otherwise enter its **Server address**, such as `music.example.com` or `http://192.168.1.20:4747`, and choose **Continue**. Server administrators can [enable LAN discovery](../server/authentication.md#lan-discovery).
2. Scan the QR code with your phone’s Camera. In the browser, sign in to the indicated Squirmy server if prompted. You can also choose **Open in Squirmy for iOS**, or enter the code under **Account → Sign in a TV…** in the iOS app while signed in to that server.
3. Check the TV name, address, code, and account on your phone, then choose **Approve TV**. The Apple TV signs in on its own. Codes last ten minutes. If one expires, choose **Get a New Code** on the TV.

If password sign-in is allowed, **Use Password** opens the username and password form. Apple TV doesn’t make accounts: sign up on your iPhone or in a browser first. When a field opens the keyboard, Apple TV also offers it on your iPhone. Use the web app to [set up the server](../server/quick-start.md) if it is new, and use [HTTPS](../server/reverse-proxy.md) for a server outside your home.

## Getting around

The tabs are in the sidebar at the left, as in Apple's own apps: **Search**, **Home**, **Library**, **Now Playing** and **Settings**. Once you browse into a page the sidebar folds away; press **Back** on a tab's first page to bring it back. With the sidebar open, **Back** closes it and returns you to where you were on the page.

- **Home** has the same rows as the phone, as rows of covers: **Jump back in** first, without a title, then your mixes under **Made for you**, the artists you play and artists like them, your playlists and what is new on the server ([Home](./web.md#home)). Choose a mix (or **See all** on **Most played** or **Rediscover**) for its songs, with **Play**, **Shuffle** and the heart to save it to your library. **Recently played** ends with **See all**, which opens your history. With nothing to show yet, Home says how to start, with **Find music** (Search) when the server can fetch music for you.
- **Library** has **All**, **Playlists**, **Mixes**, **Albums**, **Artists** and **Songs**, in the phone's order. **Playlists** lists the pinned ones first, then Liked Songs, Recently Played and your playlists; your playlist folders are buttons above them, and **All folders** goes back. **Mixes** lists the mixes you hearted, pins first.
- **Search** searches your library and the catalog as you type, with the one-row tvOS keyboard or your iPhone. Before you type it shows **Recently viewed**, with **Clear all**, then **Browse by genre**. A genre opens with a **Recommended** row of albums of it that are new to you, as on the phone, above your albums of the genre.

While the server can't be reached, an **Offline** mark shows at the top right of the page.

Select a cover to open its album, artist or playlist. Album, playlist and mix pages, **Liked Songs** and **Recently Played** sit on the colors of their cover. Songs that can't play right now are dimmed, and VoiceOver says why (**Not available**, **Explicit content is off**, or that you blocked the song or its artist); explicit songs are marked **E**. Bars that dance to the music mark the song playing, still while it is paused, with a spinner while it loads, and after a few seconds of loading its row says **Still loading…**. Songs found in Search by their lyrics or credits say what matched under the artist. A page that couldn't load says **Couldn’t load** and what, and why, with **Try again** when trying again can help. An empty mix, Top Songs or Home list says so, and an empty smart playlist says **No songs match yet**. On an artist page you can block or unblock that artist: blocked artists' songs and releases appear dimmed and won't play, and their profile shows a **You’ve blocked this artist** banner with **Unblock artist**.

## Playing music

Select a song to play it, or **Play** or the shuffle button at the top of an album or playlist. The Play/Pause button on the remote plays and pauses from anywhere in the app.

Hold the click on a song or an album for its menu. A song's has **Play next**, **Add to queue**, **Add to playlist**, **Similar songs**, saving it to your library, **Rating** (one to five stars, when **Show star ratings** is on for your account), going to its album or artist, **Block song** (or **Unblock song**: a blocked song stays listed, dimmed, and is skipped), **Block artist**, and **Credits** for a song that has them: who wrote, produced and played on it, each opening their artist page. On an artist's own page their songs' menus leave out going to and blocking that artist; an album's plays, shuffles or queues it, opens **Similar songs**, adds it to a playlist, or goes to its artist. These are the same actions as the long-press menus on the phone. An album page's **⋯** button opens its menu too, with **Add to wantlist** for an album you can't play when your server has the [wantlist](./wantlist.md) on. If you have permission to fetch music and a provider is active, open **Get another format…** from the album page’s menu or **Versions**, then select an offered format. Press Back on the remote to close the picker.

An album page says what kind of release it is when it isn't an album (**Single**, **EP**), and how many songs it has and how long it runs. Beside **Play** and **Shuffle** are the heart, **Versions** when the server holds more than one copy of the album (pick the one that plays by default, or **Automatic**), and the wantlist star for an album you can't play. Under the songs come the release date and label, the album's description (select it for all of it), **Other versions**, **More by** its artist and **Similar songs**, whose songs play the album's mix from there; **See all** opens the mix. While the server is still looking up an album's songs the page says so, and after a minute **Still looking for the songs** with **Check again**.

**Liked Songs**, **Recently Played**, mixes, **Top Songs** and Home's song pages have a **⋯** button with **Play next** and **Add to queue** for the whole list, as a playlist's does; the player says **Playing next** or **Added to queue**. A collaborative playlist says **Collaborative Playlist** and who added each song, and a collaborator with edit rights can remove songs from their menus.

**Similar songs** (from a song's, album's or artist's menu, or the waveform button on an artist page) opens **Similar to** followed by the song, album or artist name, without starting playback. A song’s mix starts with that song. An album’s mix starts with its best-known song, followed by songs from other albums. An artist’s mix starts with their best-known song, followed by similar songs from them and related artists. Each mix holds up to 50 songs and stays the same for the day, and can be hearted into **Library → Mixes**.

## Now Playing

**Now Playing** shows the song playing over a backdrop made from its colors, which drift slowly while music plays and hold still while it is paused. The **Lyrics** and **Queue** buttons at the bottom right choose what it shows: the lyrics beside the cover, the queue as covers from left to right, or, with neither chosen, the cover alone in the middle. Press the chosen one again to go back to the cover alone. The Apple TV opens Now Playing the way you left it, with the queue at first. Left alone, the controls fade away and leave the covers; press any direction to bring them back. While the controls are hidden during idle playback, the artwork and labels shift a few pixels about once a minute. With **Reduce Motion** on, they and the backdrop stay in place.

- Focus the progress bar and press left or right to skip back or ahead ten seconds a press, longer while held. Select plays and pauses.
- The buttons above it turn on **Shuffle**, **Repeat** and **Autoplay** (lighter while on), heart the song and open its menu. The menu's **Track info** shows the song's file, how it reaches the device playing, and the volume normalization applied. When the server holds the song in two versions or more (another edition, or another quality), **Versions** picks which one plays by default for you, on every device, from the next time the song starts. When available, it also shows the song’s tempo in BPM and musical key. Press Menu or **Done** to close it.
- The song's menu ends with **Sleep timer**: stop playing after 5 to 60 minutes, at the end of the song, or at the end of the album, playlist or queue, or **Turn off timer**. While one is set, a moon and the time left show at the start of that row. The timer is your session's, so one set on your phone stops the Apple TV too. See [Sleep timer](../server/playback.md#sleep-timer).
- Under the progress bar, a small pill names the format the device playing receives: the codec of a lossless stream (**FLAC**, **ALAC**), or a lossy one's codec and bitrate (**AAC 256kbps**). A song converted on its way shows what it was converted to.
- In a listening session someone else hosts, only the host plays, pauses, skips and changes the modes; the Apple TV says so if you try.
- **Queue** puts the songs played before this one to its left and what plays next to its right, autoplay suggestions included while **Autoplay** is on. Move left or right to go through them all, as far back or ahead as they go. Select a cover to play it, or hold the click for its menu: for a song ahead, **Play next**, **Move to end**, **Move left**, **Move right** and **Remove from queue** move it within its list. The songs you queued yourself come first, then the rest of what you're playing; **Play next** and **Add to queue** on one of the rest move it among the songs you queued. After removing a song or clearing the queue, **Undo** beside the line under the cover puts it back. A few seconds after you stop, or once you move down to the controls, the covers go back to the song playing.
- **Lyrics** shows the words beside the cover as the phone does: the line being sung bright, level with the middle of the cover, lit word by word when the lyrics time their words, and the other lines dimmed and blurred more the farther they are. A **♪** line marks an instrumental break. They follow the song, after a seek or into the next song too, and use the whole height of the screen once the controls fade away. Move focus up or down to read timed lyrics (every line is clear while you do) and press Select to jump to the focused line. After a few seconds without input, the lyrics follow the song again. Lyrics without timing are a page you scroll with the clickpad. **Written By** after the last line names the writers when the lyrics do. While the server is still finding a song's lyrics a spinner shows; **No lyrics available** means it looked and found none.

## Your phone and other devices

The Apple TV is one of your devices, like your phone and your browser, and they all play one session.

- **Move the music to the TV.** In Now Playing, choose the playback device button at the bottom left and select this Apple TV in the list. It carries on from where it was. From your phone or the web app you can also choose the Apple TV under **Playback device** or **Devices**.
- **Use your phone as a remote.** While the TV plays, Squirmy on your phone or in a browser controls it: play, pause, skip, change the queue or the volume. When the Apple TV plays to speakers or headphones with system volume control (HomePod, AirPlay speakers, Bluetooth headphones), remote volume adjusts that output volume and stays in step with the Siri Remote; over a fixed HDMI connection to a TV or receiver, it adjusts Squirmy’s own playback volume instead.
- **Use the TV as a remote.** While another device plays, the TV's Now Playing says where and controls it.
- **AirPlay and Bluetooth.** While the Apple TV plays, the playback device panel has **AirPlay and Bluetooth**, which opens the system's picker to send the TV's sound to AirPlay speakers or Bluetooth headphones, as the system's music app does. While the sound goes somewhere other than the television, the row says where (**Playing through** and its name). Choosing which of your devices plays is the list above it.
- **Play separately.** In the playback device panel, **Play separately on this Apple TV** gives the TV its own queue while your other devices keep theirs, and **Rejoin your other devices** brings it back. [Devices and transferring playback](../server/playback.md#devices-and-transferring-playback)

## Settings

**Settings** shows who is signed in and to which server, with **Sign Out**. Under **Profiles** are the household's other accounts on this Apple TV, on any server: select one to switch to it, still signed in (one that was signed out opens at its sign-in), or hold it and choose **Remove Profile**. **Add Profile** signs in to another server, or as someone else on this one, and keeps the profile in use signed in. Switching stops what the Apple TV was playing; each profile keeps its own streaming cache. Under **Playback** are **Volume Normalization**, **Target Loudness** (while normalization is on) and **Streaming Quality**, and **Dolby Atmos** (**Automatic** or **Off**). The Apple TV streams at your Wi-Fi quality, over Ethernet too, and these settings are your account's, so they change on your phone as well. **Library** has the switch that shows all of this server's music in your library, **Allow explicit content** (see [Explicit content](./web.md#explicit-content)): off, explicit songs are gray and don't play; when an admin turned it off for your account, it can't be changed here. **Show star ratings** puts **Rating** in song menus. **Privacy** has **Share Listening Activity** and **Share what I’m listening to with other users on this server**, as on the phone. These are your account's settings, the same on every device. **Playback** also has **Equalizer**, with the iPhone's presets (**Off**, **Bass Boost**, **Bass Reducer**, **Treble Boost**, **Vocal** and **Late Night**); the band editor is on the iPhone only. **Crossfade** blends each song into the next over 2 to 12 seconds (**Off** to begin with), leaving albums played in order gapless and skipping silence between songs the server has [analysed](../server/sonic-analysis.md#how-crossfades-use-it). With it on, **Smart Transitions** (off to begin with) fits each fade to the songs' endings and intros. Both belong to this Apple TV, not your account.

**Scrobbling** shows whether ListenBrainz and Last.fm are connected, and turns a connected service on or off; hold the click on one to disconnect it. Connecting needs a sign-in page or a token, so connect them in Squirmy on your iPhone or in the web app ([scrobbling](../server/scrobbling.md)). **About** has the app's version and the server's (**Development build** for one run from source), for bug reports.

Under **Now Playing**, **Return to Now Playing** sets how long the Apple TV waits without the remote before it goes back to Now Playing while music plays: 30 or 45 seconds, 1, 2 (to begin with) or 5 minutes, or **Never**. Paused music, the search keyboard, the sidebar, a menu or a panel that is open keep it where it is. Now Playing opens as you left it, and the page you were on is still there in its tab. This setting belongs to this Apple TV.

Under **Storage**, **Streaming Cache** sets the device-wide limit (**Off**, 1, 2, 5 or 10 GB). **Used by This Profile** shows the space taken by the signed-in profile. **Clear Streaming Cache** says how many songs it holds and asks before emptying that profile’s cache. Apple TV may also reclaim this space when it needs it.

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
