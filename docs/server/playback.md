# Playback

This page explains how Squirmy streams audio, when it converts it, how volume normalization works, and how one playback session moves between your devices.

## Streaming

A client asks the server how to play a track and gets back a signed URL, valid for 12 hours, that works without any other credentials. Browsers, iOS's player and download managers can all use it directly, with HTTP Range requests for seeking.

When the server has several files of a song, it plays, in order: the version the user picked for that song in **Track info**, the copy on the album being played, the version the user picked for its album ([Several copies of one album](./library.md#several-copies-of-one-album)), the user's **Audio format** priority order (skipping Dolby Atmos unless the device decodes E-AC-3 at **Original** quality), then the copy that reaches the device best: lossless delivered first (a device that cannot play FLAC gets an Apple Lossless copy as it is rather than a transcode of the FLAC), then the finer one, then a file sent as it is over a transcode. Ties go to lossless, then the higher bitrate, then the newest file. Subsonic apps get the same choice, without the step that depends on what the device plays.

When the server has measured the original file, its playback descriptor includes the exact decoded frame count, sample rate and source priming. Clients that use those values can identify the track's exact boundary.

### Quality and transcoding

Each user picks a streaming quality in **Settings → Playback** (web) or **Settings → Streaming Quality** (iOS): one for Wi-Fi and the browser (default **Original**), one for cellular on iOS (default **High**).

| Quality | What is sent |
|---|---|
| **Original** | The file as it is, when the device can play its format. Otherwise Opus at 192 kbps (or AAC at 256 kbps when the device cannot play Opus). |
| **High** | Opus at 192 kbps where the device plays Opus (current browsers), otherwise AAC at 256 kbps. A lossy file already at or below that bitrate, in a format the device plays, is sent as it is. |
| **Data saver** | Opus at 96 kbps where the device plays Opus (current browsers), otherwise MP3 at 192 kbps. |

**Adaptive quality** is on by default on the web and mobile apps. Two playback stalls within 45 seconds lower the quality one step for subsequent streams on that device. Three uninterrupted tracks raise it one step toward your selected quality. Turn it off to keep the quality you picked.

Each client reports which formats it can decode. On iOS and Apple TV, the native engine can play the original Dolby Atmos stream (Dolby Digital Plus, or E-AC-3) when the device supports it and streaming quality is **Original**.

Under **Settings → Playback → Audio format** on the web, iPhone, iPad and Android (**Dolby Atmos** on the Apple TV), you can order **Lossy**, **Dolby Atmos**, **Lossless** and **Hi-Res Lossless** by preference and choose whether each format is acquired on demand when missing from the server. By default **Lossy** and **Dolby Atmos** rank first with **Acquire on demand** on, followed by **Lossless** and **Hi-Res Lossless** with **Acquire on demand** off. When you rank a format higher and enable **Acquire on demand**, playback fetches that format when an active provider offers it and automatically falls back down your list—to the next owned or acquirable format—if it is unavailable. **Dolby Atmos** is only used automatically on devices that can decode E-AC-3 natively at **Original** quality; non-Atmos devices skip it and use the highest-ranked stereo format instead. You can still pick any edition or format on a specific album from its format picker. This preference belongs to your account and applies when the server chooses or prepares a stream; iOS and Apple TV apps can still play copies already stored on the device.

When a client cannot decode E-AC-3 and the server plays from a Dolby Atmos file, it mixes the surround channels down to stereo. Other surround transcodes are also stereo. Mono files stay mono. Track info still shows the source file’s channel count.

Conversions are done with ffmpeg and sent as they are encoded, so playback can start while the rest of the file is being converted. The server reserves at most half the CPU cores (at least two) for encoders, with up to four concurrent conversions started by each user. New playback gets priority over preloading, cache fills and downloads. If a download or cache fill is interrupted to make room for playback, its conversion starts over when requested again. Subsonic apps can also ask for MP3 at 320 or 192 kbps. See [Subsonic clients](./subsonic.md#streaming-and-transcoding).

#### Fragmented MP4

Playback engines that can decode fragmented MP4 can add `containers=fmp4` to the playback descriptor request. The `codecs` list still describes which codecs the engine accepts. Opus signals native playback by default. Engines can specify `engine=native` or `engine=mse` when they need to override that default.

| Quality | Native | Web Media Source Extensions (MSE) |
|---|---|---|
| **Original** | The original if supported, with a lossless FLAC conversion available for unsupported lossless formats | Compatible FLAC and AAC packets repackaged as fragmented MP4, with a FLAC conversion available for formats such as ALAC |
| **High** | Opus at 192 kbps or AAC at 256 kbps | AAC at 256 kbps |
| **Data saver** | Opus at 96 kbps or AAC at 160 kbps | AAC at 160 kbps |

MSE clients advertise `mp3` for an MPEG byte stream and `mp3_mp4` for MP3 packets in MP4. The server can deliver either form or convert to AAC. A compatible lossy source within the requested bitrate can be delivered directly or repackaged. Lossless FLAC conversions preserve the source sample rate up to 192 kHz and up to 24 bits. DSD converts to 88.2 or 176.4 kHz PCM.

After the source has been measured, the descriptor's `gapless` object gives the delivered sample rate, the priming frames to account for at the start and the exact playable frame count. Clients can use those values to trim at track boundaries. Originals and completed conversions support HTTP Range. FLAC conversions use fixed blocks of 4,096 samples, which Apple's parser needs. To seek before a fragmented conversion completes, the client can append `start` in milliseconds to the signed stream URL. The response's `X-Squirmy-Start-Frame` says where its audio begins. A repackaged stream starts ahead of the requested position so the decoder can warm up, and the client discards those earlier frames. Offset streams do not fill the cache.

### Seeing what plays

Now Playing names the format the device playing receives in a small pill: the codec of a lossless stream (**FLAC**, **ALAC**), or a lossy one's codec and bitrate rounded to the usual steps (**AAC 256kbps**, **MP3 320kbps**). A file converted on its way (by **High**, **Data saver**, or a device that can't play its format) shows what it was converted to. The pill and **Track info** in the song's menu open the song's details: its file (format, sample rate, bit depth, bitrate, channels, size), what the device receives (the file as it is, or a conversion and why), the volume normalization applied, and the device playing. Each device says this itself, so a phone controlling a TV shows what the TV plays. A device running an older version of Squirmy doesn't say, and its listeners see no pill.

### The transcode cache

Completed conversions are kept in `<data>/transcodes/`, so the second play of a track starts at once and seeks like the original. If everyone leaves a stream early, the server gives readers up to 10 seconds to reconnect before stopping the conversion. Cache fills, downloads and conversions already at least halfway through the track keep running after a disconnect. The cache is capped by **Admin → Server settings → Transcoding → Transcode cache** (default 10 GiB). Once an hour, the least recently used conversions beyond the cap are deleted, except those played in the last half hour. The folder is safe to delete at any time and refills as people listen.

## Loudness normalization

Albums are mastered at very different levels. Normalization evens them out so you do not reach for the volume between songs.

**What is measured.** Each file's integrated loudness and true peak are measured with ffmpeg's EBU R128 filter, in the background at low priority. The same decode records the exact number of audio frames and the source's encoder delay and trailing padding as reported by ffmpeg. The server decodes the tracks of an album one at a time into a continuous measurement. The album true peak is the highest of the track true peaks. The gains the server sends bring each song to -18 LUFS, the ReplayGain reference; your target loudness (below) moves them from there.

**While a file awaits measurement.** The server uses its ReplayGain tags when present. Without tagged gains, the track gain is estimated from the median track gain of the library, when available. Streaming the track moves its measurement ahead of the background queue. Playback descriptors requested after measurement carry the track's own gain.

**Decode failures.** After retries, the server records the error for the file and clears its measured gains and exact length, along with its release's album measurement. The next scan that detects a change to the file retries measurement. Check the failed `loudness.measure` job when investigating an unreadable file.

**The modes**, per user in **Settings → Playback → Volume normalization** (web) or **Volume Normalization** (iOS and Apple TV):

| Mode | Gain used |
|---|---|
| **Automatic** (default) | The album's gain when you play an album in order; each song's own gain otherwise (playlists, mixes, shuffle). |
| **Per song** | Each song's own gain. |
| **Per album** | The album's gain, falling back to the song's. |
| **Off** | None. |

**Target loudness**, per user beside the mode (**Target loudness** on the web, **Target Loudness** on iOS and Apple TV, shown while normalization is on), is how loud normalized songs play:

| Target | Loudness | Gain against the server's |
|---|---|---|
| **Loud** | -14 LUFS, about as loud as most streaming services | +4 dB |
| **Medium** | -16 LUFS | +2 dB |
| **Standard** (default) | -18 LUFS, the ReplayGain reference | none |
| **Quiet** | -23 LUFS, broadcast level (EBU R 128) | -5 dB |

A louder target turns more songs up, and a quiet song turned up can have peaks above full scale.

**How clients apply it.** The gain is applied on the device. If the chosen gain is unavailable, clients try the other gain. When neither is available, playback uses the current volume with no normalization adjustment. What happens to a song that needs turning up depends on the device:

- **iOS, Apple TV and Android** turn songs up as far as the target asks. A true-peak limiter at the end of the engine keeps every peak, between samples too, under -1 dBTP: it turns down over 1.5 ms ahead of a peak and comes back over 50 to 150 ms. While nothing goes over it does nothing, and the sound passes untouched. With normalization off the engine plays the file as it is. **Track info** says how far the limiter turns the song's loudest peak down, or that it isn't needed.
- **The web app** turns songs up as far as the target asks, with the same true-peak limiter at the end of its audio (an AudioWorklet), and **Track info** says what the limiter does. Browsers run AudioWorklets only over HTTPS (or on `localhost`): over plain HTTP the web app has no limiter, so it turns songs up only as far as the peak of the gain in use allows without clipping, and a song whose gain the server estimated (not yet measured, no tags) not at all, as its peak is unknown.

## Listening history

Squirmy records app plays with less than five seconds of listening as early skips when the play closes. They stay out of listening history, Home's rows, Subsonic's recently and frequently played albums, and scrobbles. Autoplay and mixes slightly lower a track's ranking if you skipped it early at least twice in the past 30 days.

Home's **Most played** counts the past 90 days of plays that reached half the song or four minutes, whichever came first; so do mixes, **Your top artists** (30 days) and **Rediscover**, and Subsonic's `frequent` album list (all time). Scrobbles use the same listening threshold. Subsonic's `recent` list counts every play but early skips. **Jump back in** follows where playback was started from, as the Library's **Recently played** does, not each play.

Mixes, **Similar to** (an artist you play a lot), **Your top artists**, **Rediscover** and the time-of-day order are worked out once a day per listener, in the background: at 05:00 UTC for everyone who played something in the past 90 days, and when someone opens Home after listening since theirs were made on an earlier day (or over an hour ago, when that run made no mixes). Similar artists come from Deezer, and ListenBrainz with a token (see [Metadata and privacy](./metadata-and-privacy.md)); with both off, mixes use genres, listening and the sound of analysed files and **Similar to** is not shown.

## The queue

The queue works as in other streaming apps. After the song playing come two lists: **Next in queue**, the songs you added yourself, then **Next from:** the list you are playing from (an album, a playlist, Liked Songs…), then the **Autoplay** suggestions.

- **Playing a song from a list** (an album, a playlist, an artist's top songs, search results, liked songs) plays that song, then whatever is in **Next in queue**, then the rest of the list. Starting something new keeps **Next in queue**: what you queued always plays first. **Previous** restarts the current song after three seconds of playback. Press it near the beginning to go back through the list, and **Repeat** comes round to the first song after the last. Previous never goes back past the start of the list into what played before it: on the first song it starts the song again.
- **Add to queue** puts a song at the end of **Next in queue**, and **Play next** at its front. Either way it plays before the rest of the list. Once a song you queued has played it is gone: **Repeat** doesn't play it again, and **Previous** goes back to the list's songs. **Clear** empties **Next in queue** only.
- **Shuffle** shuffles what is still to come of the list, including songs before the one you started from. Turning it off goes back to the list's order after the song that is playing. **Next in queue** keeps its order.
- **Clicking a song further down** jumps there: songs of the list above it are skipped, and Previous goes back through them. The songs in **Next in queue** stay there.
- **Scrolling up** shows **Previous from:** the list you are playing from (up to 30 songs behind the current one, matching what **Previous** steps back to) under **History** (earlier listens not already shown there). Clicking a song in **Previous from** rewinds to it, returning the songs after it to the front of **Next from** while keeping **Next in queue** intact. Clicking a song in **History** plays just that song now without disturbing the queue.
- **The song playing, in another list.** Click it there (an album, after starting it from Liked Songs) and it starts again, with that list as what plays after it. Its row also has **Continue from here**, which moves playback onto that list without stopping the song: the list's songs after it come next (shuffled, when Shuffle is on), and **Next in queue** stays.

## Sleep timer

The sleep timer stops playback after a length of time (5, 10, 15, 30 or 45 minutes, or an hour), at the end of the song that is playing, or at the end of the album, playlist or queue (before Repeat starts it over or Autoplay suggestions begin).

- **It belongs to the session, not to a device.** Set it on your phone while the Apple TV plays, and the Apple TV stops. It stays through a transfer to another device, and every device shows it.
- **The server keeps it.** The timer runs on the server, so it stops playback on time even if the phone that set it is locked, asleep or gone.
- **The music fades out** over the last ten seconds on the device that plays, then pauses. Its volume is back where it was for when you play again. A device on an older version of the app does not fade: it just pauses.
- **"End of song" stops at the end of whatever song plays**, even after you skip. Playback moves on to the next song and pauses there, so play continues from it. It also stops a song on **Repeat one**.
- **Playing separately.** When the device that plays [steps out of the session](#devices-and-transferring-playback), the timer goes with it; a device that was not playing starts its own session without one.

Set it from Now Playing: the moon button on the web, the **⋯** menu on iOS ([web](../use/web.md#playing-music), [iOS](../use/ios.md#using-it), [Apple TV](../use/apple-tv.md#now-playing)). Servers older than this feature do not offer it.

## Listening together

**Listen together** lets friends use their phones as remotes for one shared queue. The music plays only on the host's selected device. Guests can join without an account, a password or an app.

1. Open the device picker on [web](../use/web.md#listening-together), [iOS](../use/ios.md#listening-together) or [Android](../use/android.md#listening-together) and start **Listen together**. If this device plays separately, rejoin your other devices first.
2. Show the QR code or share the link. Both open the same remote. A guest can enter a name at any time or keep the name Squirmy assigns.
3. Everyone can play, pause, skip, seek, set the volume and playback speed, and change shuffle, repeat, Autoplay or the sleep timer. Guests can play music immediately, queue it next or last, and move or remove anyone's upcoming songs. The queue shows who added a song.
4. Open the session again to manage it. **New link** retires the current code and link. Removing a guest also replaces the link so they cannot simply reopen it. Other guests stay connected. **End session** closes all remotes and keeps the host's queue and playback in place.

**Share the link with people you trust.** Everyone who joins can browse your Library, including Liked Songs, saved mixes and private playlists. They can also see your display name (or username), the output name, who's in the session and the shared queue. They can search the collection and wider catalog, browse artists and albums and read lyrics. Your listening history, ratings, other devices and account settings stay private.

**Allow guests to edit library** starts on for each new session. Guests can save and remove music, pin and unpin items, create private playlists and add, remove or reorder songs in playlists you own. These changes stay in your Library after the session ends. A guest who is already signed in to Squirmy keeps their own Library and queue separate.

For view-only access, turn off **Allow guests to edit library** before sharing the code or at any time during the session. The change applies to everyone right away. Guests can still browse your Library, play music and edit the queue. Replacing the link keeps your choice.

The host's playback settings and permissions apply, including explicit content, blocked music, versions and [on-demand acquisition](./acquisition.md). A guest selecting a song can cause a fetch for the host. Only the host's playback contributes listening history and scrobbles. The link never gives a guest an audio stream.

A session can hold up to 256 guests. Refreshing the page keeps the same guest. Closing a tab or locking a phone leaves that guest on the list so they can reconnect. Choose **Leave session** in the remote to leave immediately.

If the host's output disconnects, return to Squirmy on that device or pick another one. The remote reconnects after a network interruption. A session closes when the host ends it, after 12 hours without changes, on server restart or when the host account is disabled or deleted. Starting another session gives you a fresh link.

### Making the link reachable

Guests must be able to reach the server at the address shown. Set [`PUBLIC_URL`](./configuration.md#environment-variables) to the address your guests use, especially behind a [reverse proxy](./reverse-proxy.md). Otherwise Squirmy uses the address of the request. If you open a server listening on all interfaces via localhost, Squirmy tries a LAN address for the code. On a private network, connect the phones to the same Wi-Fi and check the address on a phone first.

Use HTTPS when sharing across networks. Keep invitation paths under `/jam/` and the `X-Jam-Token` header out of proxy logs. Forward `/jam/*` to the web app and `/api/v1/jam/*` to Squirmy. A remote can keep a request open for 15 seconds waiting for playback changes. If you put a separate sign-in service in front of Squirmy, guests also need access to the web assets and artwork.

### iOS App Clip

The web remote works without Apple configuration. Because Apple requires every App Clip build to name exact HTTPS hostnames at build time, there are two ways to enable the native App Clip:

#### Using a shared static launch bridge (any public HTTPS server)

If your server is reachable over public HTTPS (`PUBLIC_URL=https://music.example.com`), you can point it at a static launch bridge associated with a signed iOS build (such as `https://jam.squirmy.fm`) without registering your own Apple Developer account or building iOS:

```sh
PUBLIC_URL=https://music.example.com
SQUIRMY_IOS_APP_CLIP_BRIDGE_URL=https://jam.squirmy.fm
```

Restart Squirmy. Guest links then take the form `https://jam.squirmy.fm/s/music.example.com/<token>`. On iPhone, iOS opens the App Clip (or the installed Squirmy app), asks once to confirm your server’s hostname, and talks directly to `https://music.example.com` — no music, playback commands or metadata pass through the bridge. On Android and desktop browsers, the static bridge page displays your hostname and a button to open the web remote on your server. Plain HTTP, IP addresses and `.local` hosts always keep direct links for the browser remote.

To host the static bridge yourself (for example on Cloudflare Pages, Netlify or any static HTTPS host):

```sh
SQUIRMY_IOS_APP_CLIP_PARENT_ID=ABCDE12345.com.isaacthoman.squirmy \
SQUIRMY_IOS_APP_STORE_ID=1234567890 \
node apps/clip/bridge/build.mjs
```

Deploy `apps/clip/bridge/dist`. The generated `_headers` and `_redirects` files configure `application/json` on `/.well-known/apple-app-site-association` and rewrite `/s/*` to `index.html` with `no-store`, `no-referrer` and a strict Content Security Policy. Build the iOS app with `SQUIRMY_IOS_APP_CLIP_DOMAINS=jam.squirmy.fm` and configure an App Clip experience in App Store Connect for `https://jam.squirmy.fm/s/`.

#### Direct association on your own server domain

To serve App Clip links directly from your server’s own HTTPS domain without a bridge, build and sign Squirmy for that domain. A single iOS build can include several exact hostnames. A link on an unrelated host still opens the web remote.

1. Register the parent app and its App Clip with Apple. The Clip uses the parent's bundle ID plus `.Clip`. Enable Associated Domains and use matching signing profiles. Follow the [iOS build setup](../use/ios.md#getting-the-app), then run this from `apps/mobile` before building the iOS app. Use comma-separated DNS names without a scheme, port, path or wildcard.

   ```sh
   export SQUIRMY_IOS_APP_CLIP_DOMAINS=music.example.com
   npx expo prebuild --platform ios --clean
   ```

   Keep the variable set when you build. Prebuild generates the `SquirmyClip` target, embeds it in the phone app and adds the associated domains to both targets. Leave the variable unset for an ordinary build. Prebuild with `--clean` regenerates the native project.

2. Set the server's `PUBLIC_URL` to `https://music.example.com` and `SQUIRMY_IOS_APP_CLIP_PARENT_ID` to the signed parent **application identifier**, for example `ABCDE12345.com.example.music`. To also offer [a Safari banner and App Clip card](https://developer.apple.com/documentation/appclip/supporting-invocations-from-your-website-and-the-messages-app) on guest links, set `SQUIRMY_IOS_APP_STORE_ID` to the full app’s numeric App Store ID. Restart Squirmy. Check that `https://music.example.com/.well-known/apple-app-site-association` returns JSON over HTTPS without a redirect.

   If your proxy already serves an association file for [passkeys](./authentication.md#ios-associated-domains), merge the entries below into it and keep your existing `webcredentials` section. Substitute the identifiers from your build.

   ```json
   {
     "appclips": { "apps": ["ABCDE12345.com.example.music.Clip"] },
     "applinks": {
       "details": [
         { "appIDs": ["ABCDE12345.com.example.music"], "components": [{ "/": "/jam/*" }] }
       ]
     }
   }
   ```

3. Upload the signed build and [configure an App Clip experience](https://developer.apple.com/documentation/appclip/configuring-the-launch-experience-of-your-app-clip) in App Store Connect for your invocation URL prefix, such as `https://music.example.com/jam/`. Verify [the domain association](https://developer.apple.com/documentation/appclip/associating-your-app-clip-with-your-website) and test a live code. The full iOS app handles the same link when installed. Without an available experience, guests can continue in the browser.

## Devices and transferring playback

Each user has **one** playback session, held by the server: the queue, the current track and position, shuffle and repeat, and which device is playing. Every signed-in browser tab and phone is a device in that session.

- **One device plays; every other one is a remote.** Open the web app while your phone plays and you see the same track at the same position, with the controls driving the phone. The player highlights the device button, which opens the list of outputs and transfer controls.
- **Pressing play when nothing is playing** makes the device you pressed it on the player.
- **Transferring.** Open the devices list (the **Devices** button in the player bar on the web; on iOS, the playback device button in the mini-player or Now Playing, which opens the **Playback device** sheet) and pick a device. Playback continues there from the same position. Each device keeps its own volume.
- **Speakers.** A Raspberry Pi or another Linux computer running [Squirmy speaker](./speaker.md) is a device like any other: it plays what is transferred to it, gaplessly, and does nothing on its own.
- **A browser is one device; its tabs are players of it.** Each tab of a browser can play, one at a time, so a second tab joins the session on its own, but lists show the browser once, under its name (the playing tab, else the first one). Inside the browser, its other tabs appear as one **Another tab** row, and "Playing in another tab" says where the sound is. No list shows a tab number. Rename the browser in **Settings → Playback → This browser's name**.
- **When the playing device disappears**, the other devices' clocks stop where it was and their device pickers show **Reconnecting to …**. You can select a different device or take over from the current device. If it comes back within 20 seconds (a dropped connection) it carries on from where its player is: further on if it kept playing, where it stopped if it didn't; otherwise the server pauses the session at that position. Any device can resume it.
- **Playing separately.** One device can step out of the session and play its own queue while the others play something else, and rejoin later: in the web app, **Devices → Play separately on this tab** ([how it looks](../use/web.md#playing-separately-on-one-device)), and on iOS, **Playback device → Play separately on this iPhone** ([iOS](../use/ios.md#playing-separately-on-one-device)).
- **Telling devices apart.** The device you are using is **This browser** (or **This iPhone**, **This iPad** or **This Apple TV**). Others are named after their browser and system ("Chrome on macOS", "Safari on iPad") until you rename them. Two browsers can still have the same name: then each shows the start of its id, such as "ID 4f2a". Renaming one is the lasting fix.
- **A device is listed only while it is open and responding.** The server checks every device every five seconds; one that stops answering (a laptop asleep, a phone out of signal) drops off the list within 15 seconds, and a tab you close, or a page the browser freezes, at once. A tab that is only in the background stays listed: it still answers and can play. The iPhone app leaves the list as soon as it goes to the background with nothing playing, since iOS is about to suspend it, and is back when you open it; while it plays in the background it stays listed. Because every listed device is responding, none is shown as "Active … ago".

Browsers may refuse to start audio until you have clicked on the page. When that happens after a transfer or a reload, the web app's player shows **Play**, and a notice says "Your browser is holding back audio" with **Enable audio**; either starts it.

### Gapless playback

The playing device loads the next track before the current one ends. iOS, Apple TV, Android, Squirmy speaker and Chromium browsers join consecutive tracks seamlessly on one timeline; Firefox and Safari hand over between two elements, which can leave a tiny seam on continuous albums.

## What "preparing" means

A track playable on demand through an [acquisition provider](./acquisition.md) whose file is still being fetched shows the player's buffering spinner (the web app says **Still loading…** after eight seconds). The session waits at the start of the track and begins as soon as the file arrives. The server starts fetching the next five tracks in the queue ahead of time. If the provider doesn't have the track, it is skipped with a light notice ("not available"), stays gray for a day, and playback goes on; the track you started yourself is not skipped: playback stays on it, paused, and says it could not play. An upcoming track that fails is skipped, and told, when reached, and when nothing left in the queue is available playback stops and says so. After five different tracks in a row are unavailable with nothing delivered in between, playback pauses instead of skipping on. If fetching is down (the provider is failing or can't be reached), playback pauses at the first track that fails, with a notice that says why. Other failures are skipped too, but after three in a row playback pauses instead of skipping through the queue.

On a server without acquisition providers, nothing is ever preparing.
