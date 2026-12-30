---
description: Move music between devices in Squirmy, share your queue with guests, and adjust streaming quality, volume normalization, and crossfades.
---

# Playback and devices

This guide covers Squirmy's shared playback session, device transfers, listening together, the queue, streaming quality, audio format priority, loudness normalization, gapless and smart crossfades, sleep timers, and local sonic analysis.

## Shared session and devices

Each user has **one playback session** on the server—queue, current track and position, shuffle, repeat, and active player. Every signed-in browser, phone, tablet, TV, or [Squirmy speaker](./speaker.md) connects to it.

- **One player, other devices as remotes.** Open Squirmy on another device while music plays to see live progress and control playback remotely. Pressing Play when idle starts audio on that device.
- **Transferring playback.** Open **Devices** (web) or **Playback device** (mobile) and pick another device to move playback at the same position. Each device keeps its own volume.
- **Browsers and disconnects.** Each browser counts as one device across tabs (rename in **Settings → Playback → This browser's name**; click **Play** or **Enable audio** if autoplay is blocked). Only open, responding devices are listed; if the active player disconnects, other devices pause and show **Reconnecting** so another can take over.

### Visualizers on other devices

Leave music playing on one device and open a visualizer in **Now Playing** on another. For example, you can watch on Apple TV while a [Squirmy speaker](./speaker.md#visualizers) plays through your stereo. Opening a visualizer keeps playback on the selected device.

Instead of streaming live FFT frames over the network, the server computes a compact 50 Hz binary feature timeline (`<data>/visualizers/`, ~120–160 KB compressed per song, streamed progressively on first play and cached on disk) containing 32 frequency bands, onset transients, stereo width, and loudness levels—never raw audio. Watching screens interpolate that timeline locally at native 60 or 120 fps, locked to lightweight playhead sync beacons from the active player (accounting for output latency). This eliminates network transit latency and jitter, works even when the playing phone is locked or a browser tab is backgrounded, and falls back to live 25 Hz frames for older clients.

If you listen through a Bluetooth speaker or HDMI receiver that adds unreported delay, open the visualizer artwork menu to adjust the per-device **Sync offset** (`−250 ms` to `+250 ms`). Sync beacons follow playback transfers and stop when playback pauses or the last viewer closes. A device playing separately stays out of this feed.

### Playing separately

A device can step out of the shared session to play its own queue—handy for two rooms or two people sharing an account. Choose **Play separately on this tab** (web) or **Play Separately on This iPhone** (iOS) in the devices picker:

- If that device was playing, it continues while your other devices pause; otherwise it starts from a paused copy of the queue.
- Other devices list it under **Playing separately** and cannot transfer playback to it.
- To return, pick **Rejoin your other devices** (discards the separate queue and rejoins the shared session) or **Bring this queue with me** (keeps playing and replaces the shared queue with its own).

Playing separately survives reloads and automatically rejoins after a week away.

## Listening together

**Listen together** lets friends use their phones as remotes for one shared queue (up to **256** guests). Music plays only on the host's selected device; guests join from a QR code or link with no account, password, or app required.

1. Open the device picker on web, iOS, or Android and start **Listen together** (rejoin your other devices first if playing separately). On Apple TV, choose the two people in Now Playing.
2. Share the QR code or link. To let people in the room scan it, you can keep the code on screen in [the web player's full screen](../use/web.md#visualizers) or in [Now Playing on Apple TV](../use/apple-tv.md#now-playing-on-tv). Guests can enter a display name or keep the assigned one.
3. Everyone can play, pause, skip, seek, adjust volume and speed, set a sleep timer, change shuffle, repeat or autoplay, and reorder or remove upcoming tracks. The queue shows who added each song. See [Joining Listen Together on iPhone and iPad](../use/ios.md#joining-listen-together).
4. Open the session controls anytime to issue a **New link** (retires the old link while keeping current guests), remove a guest (also replaces the link), or **End session** (closes remotes and keeps playback running).

**Privacy and permissions:** Only share the link with people you trust—guests can browse your Library (including Liked Songs, saved mixes, and private playlists) and search the server catalog. They can also see and replay songs played since the session started. Anything you listened to before it, your ratings, other devices, and account settings stay private. Guests can’t change your Library unless you turn on **Allow guests to edit library** in the session controls on web, iOS, or Android; it starts off for each session. While it is on, guests can save and remove music, change pins, create playlists, and edit the songs in yours, and what they change stays after the session ends. Turning it off does not hide your Library or private playlists. The host's playback rules (explicit content, blocked music, editions, and [music providers](./acquisition.md)) apply, and only the host records listening history and scrobbles.

For guests on another network, set `PUBLIC_URL` to your public HTTPS address, forward `/jam/*` and `/api/v1/jam/*` through your [reverse proxy](./reverse-proxy.md), and exclude `/jam/` paths and the `X-Jam-Token` header from proxy logs.

Guests can open **Show visualizer** in the browser remote. Guests receive the current song's feature timeline (`/api/v1/jam/visualizer/envelope`) and precision playhead updates (`/api/v1/jam/visualizer/sync`) without ever receiving raw audio or internal file IDs. Removing a guest or ending the session closes their stream immediately. If updates arrive in bursts behind a reverse proxy, disable response buffering for `/api/v1/jam/visualizer/sync` (and `/api/v1/jam/visualizer` for older clients). These routes use the same guest credential as the other remote controls.

### iOS App Clip

The App Clip and the installed iOS guest window use the same controls. Guests can see the playing track’s format when the output reports it. The server keeps file paths, device identifiers and playback credentials private.

Guests can browse genres and generate **Similar Songs** from a song, album or artist. Suggestions use music already available on the server and respect the host’s playback restrictions. Generating a mix leaves the host’s saved mixes and personal recommendations alone. When Library edits are enabled, **Save as Playlist** creates a private playlist in the host’s library.

The browser remote works with zero Apple setup. To open guest links in the native iOS App Clip instead:

- **Shared launch bridge:** Set `PUBLIC_URL` to your HTTPS address and `SQUIRMY_IOS_APP_CLIP_BRIDGE_URL` (for example `https://jam.squirmy.fm`), then restart. Audio and playback commands still talk directly to your server.
- **Own domain:** Build iOS with `SQUIRMY_IOS_APP_CLIP_DOMAINS=music.example.com`, then set `SQUIRMY_IOS_APP_CLIP_PARENT_ID` (and optionally `SQUIRMY_IOS_APP_STORE_ID`) on the server so `/.well-known/apple-app-site-association` is served over HTTPS.

## The queue and listening history

After the current track, playback follows **Next in queue** (tracks you queued manually), then **Next from** (your current album, playlist, or list), then **Autoplay**.

- **Add to queue** appends to **Next in queue**; **Play next** puts a track at its front. Starting a new list preserves **Next in queue**, and queued tracks leave once played (**Clear** empties only **Next in queue**).
- **Previous** restarts after 3 seconds or steps back within the current list. **Shuffle** randomizes upcoming **Next from** tracks while leaving **Next in queue** ordered.
- Scroll up for **Previous from** (up to 30 tracks back—click to rewind cleanly) and **History** (click to play without disturbing the queue). Use **Continue from here** on the playing track in another list to switch context without restarting.

Plays under **5 seconds** are early skips excluded from history, Home rows, Subsonic recent/frequent lists, and scrobbles. Home stats, daily mixes, and scrobbles count plays reaching half the track or 4 minutes, whichever comes first.

## Streaming quality and audio format priority

Choose streaming quality per user in **Settings → Playback** (web) or **Settings → Streaming Quality** (iOS): Wi-Fi/browser defaults to **Original**, and cellular defaults to **High**.

| Quality | What the server sends |
|---|---|
| **Original** | Original file unmodified when supported by the device; otherwise Opus at 192 kbps (or AAC at 256 kbps without Opus). |
| **High** | Opus at 192 kbps where supported, else AAC at 256 kbps. Compatible lossy files at or below that bitrate stream unmodified. |
| **Data saver** | Opus at 96 kbps where supported, else MP3 at 192 kbps. |

**Adaptive quality** (on by default on web and mobile) steps down one tier after two stalls within 45 seconds and steps back up after three uninterrupted tracks.

### Audio format priority

In **Settings → Playback → Audio format** on web, iPhone, iPad, and Android (**Dolby Atmos** on Apple TV), rank **Lossy**, **Dolby Atmos**, **Lossless**, and **Hi-Res Lossless** and toggle **Acquire on demand** per tier:

- **Default:** **Lossy** and **Dolby Atmos** rank first with **Acquire on demand** on; **Lossless** and **Hi-Res Lossless** follow with it off.
- **Selection and fallback:** Squirmy walks down your order—playing an owned file or fetching a missing format from an active [acquisition provider](./acquisition.md) when **Acquire on demand** is on—and falls back to the next available tier.
- **Dolby Atmos:** Selected automatically only on devices decoding E-AC-3 natively (such as iOS and Apple TV) at **Original** quality; non-Atmos devices skip it for stereo (or the server downmixes surround files to stereo; mono stays mono).
- **Overrides:** Edition/copy choices made on an album's **Audio format** picker or a song's **Track info** always override your global order ([Your library](./library.md)).

Now Playing shows a format pill (such as **FLAC** or **AAC 256kbps**); click it or open **Track info** for source details, transcode reason, normalization gain, and active device. For on-demand tracks, the server prefetches up to five upcoming tracks and skips unavailable ones.

### Transcode cache

Completed transcodes cache in `<data>/transcodes/` for instant repeat playback and seeking, capped by **Admin → Server settings → Transcoding → Transcode cache** (default **10 GiB**). Hourly LRU cleanup removes oldest entries beyond the cap (preserving tracks played in the last 30 minutes), and the folder is safe to delete anytime. Subsonic clients can also request MP3 at 320 or 192 kbps ([Subsonic clients](./subsonic.md)).

## Loudness normalization

Squirmy measures EBU R128 loudness and true peak in the background relative to **-18 LUFS** (using ReplayGain tags or the library median until measured). Set your mode in **Settings → Playback → Volume normalization** (web) or **Volume Normalization** (iOS/Apple TV):

| Mode | Gain applied |
|---|---|
| **Automatic** (default) | Album gain when playing an album in order; track gain otherwise. |
| **Per song** | Always uses track gain. |
| **Per album** | Uses album gain, falling back to track gain. |
| **Off** | No adjustment. |

Set **Target loudness** beside the mode while normalization is on:

| Target | Loudness | Offset vs. standard |
|---|---|---|
| **Loud** | -14 LUFS (typical streaming level) | +4 dB |
| **Medium** | -16 LUFS | +2 dB |
| **Standard** (default) | -18 LUFS (ReplayGain reference) | 0 dB |
| **Quiet** | -23 LUFS (EBU R 128 broadcast) | -5 dB |

Gain is applied on the device. iOS, Apple TV, Android, and the web app over **HTTPS** (or `localhost`) run a true-peak limiter keeping peaks under **-1 dBTP** so quiet tracks boost cleanly without clipping. Over plain **HTTP**, browsers disable AudioWorklets, so the web app has no limiter and caps gain strictly to avoid clipping (skipping boost on unmeasured/untagged tracks).

## Gapless playback, crossfades, and Smart transitions

- **Gapless playback:** iOS, Apple TV, Android, Squirmy speaker, and Chromium browsers join consecutive tracks seamlessly; Firefox and Safari hand off between audio elements, which may leave a slight seam on continuous albums.
- **Crossfades:** Skip leading/trailing silence using sonic analysis timing so transitions stay tight. Albums played in order always remain gapless.
- **Smart transitions** (beside **Crossfade**, off by default): Fits each fade to the outgoing outro and incoming intro (1 second up to your crossfade length) and beat-matches transitions when tempos are within 6% (including half/double time) without changing playback speed.

## Sleep timer

Set the sleep timer from Now Playing (moon button on web, **⋯** menu on mobile) for **5, 10, 15, 30, 45, or 60 minutes**, **end of song** (even after skipping or Repeat one), or **end of album/playlist/queue** (before Repeat or Autoplay).

The timer runs on the server and belongs to the session—it fires even if the phone locks, transfers with playback, fades out over the last 10 seconds, and follows the playing device if you step out to play separately.

## Sonic analysis

Squirmy analyzes audio locally using `ffmpeg`—nothing is sent externally, and it works on x86 and ARM (including Raspberry Pi and NAS hardware).

- **What it measures:**
  - **Tempo and beat grid:** BPM, beat steadiness, and downbeat timing.
  - **Key:** Musical key, mode, confidence, and Camelot code (`8A`).
  - **Energy & danceability:** 0–1 scores for intensity and rhythmic steadiness.
  - **Start/end & intro/outro timing:** Exact audio boundaries for silence skipping and Smart transitions.
  - **Sound signature:** Timbre and rhythm summary for acoustic similarity.
- **Tags take precedence:** File tags are always read and override analyzed tempo/key: `BPM`/`TBPM`/`tmpo` (tempo), `INITIALKEY`/`KEY`/`TKEY` (key names, Camelot, Open Key), and `MOOD`/`TMOO` (mood). If neither tag nor analysis provides a tempo and Deezer is on, Deezer's tempo is used as fallback.
- **Resource use:** Runs in the background after loudness measurement, one song at a time at lowest CPU priority (at most one core). A 4-minute track takes ~0.6s on Apple Silicon; a 20,000-track library completes in a few hours on a desktop or about a day on a Raspberry Pi 5 (tracks over 30 minutes analyze their first 30 minutes). Check progress in **Admin → Library**.
- **How features use it:** Autoplay, **Made for you** daily mixes, and **Similar songs** mixes group similar-sounding tracks/artists (even without genre tags) and sequence songs smoothly by tempo, key, and energy; crossfades and Smart transitions use its timing and beat grid.
- **Turning it off:** Toggle **Admin → Server settings → Library → Sonic analysis** (`sonicAnalysisEnabled`, on by default). Off stops new analysis while preserving existing results and tag reading; turning it back on queues remaining files immediately.
