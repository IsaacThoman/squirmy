---
description: Play music in your browser with the Squirmy web app. Build playlists and custom mixes, listen offline, and invite friends to control the queue.
---

# Web app

Use the Squirmy web app in any browser to browse your library, play music, build playlists and mixes, listen offline, and control playback across your devices.

## Signing in and installing as an app

Open your server's address (such as `https://music.example.com`) and sign in with your password, a passkey, or single sign-on (**Sign in with …**). Manage two-factor authentication, passkeys, and active sessions under **Settings → Security** (see [Authentication](../server/authentication.md)).

If sign-ups are enabled, choose **Create an account**. When an admin approves accounts manually, stay on **Waiting for approval** and the app opens once you are approved (see [Users and access](../server/users.md)).

To run Squirmy in its own window with an app icon, install it from your browser: **Install** in Chrome or Edge, **Add to Dock** in Safari on Mac, or **Add to Home Screen** on a phone.

## Finding music

- **Home** shows **Jump back in** (what you last started playing from), daily **Made for you** mixes, **Similar to** artists you play, **Your top artists**, **Rediscover**, **Most played** (switch its time range between **Last 7 days**, **Last 30 days**, **Last 90 days**, **Last 365 days**, and **All time** from its header or menu), **Your playlists**, **New releases**, **New on this server**, and your wantlist when enabled (see [Library](../server/library.md)).
- **Search** matches your server and the music catalog as you type—including combined queries (`Radiohead Karma Police`, `Karma Police OK Computer`), typos, non-Latin scripts, and mixes (genre, mood, decade, custom, and artist mixes). Narrow by **All**, **Songs**, **Albums**, **Artists**, **Playlists**, **Mixes**, **Lyrics**, or **Credits**, and filter server tracks by **Audio quality** (**Lossless**, **Hi-res**), **Release decade**, and **Liked only**. Before typing, pick from **Recently viewed** or browse by genre.
- **Command palette**: press `Ctrl+K` (`⌘K` on Mac) or `/` anywhere to search music, jump to pages, or run commands (start with `>`, like `>shuffle`, for commands only).

## Saving music to your library

The heart (**Save to library**) is the only control that adds songs, albums, artists, and live mixes to **Library** (uploading music also hearts its albums; playing or downloading never does). Saving a song or album does not add its artist—heart the artist separately.

**Library** groups **All**, **Playlists**, **Mixes**, **Albums**, **Artists**, and **Songs**. Sort by **Recently played**, **Recently added**, **Title**, **Artist**, or **Year**, or right-click (**⋯ → Pin to top**) to pin up to 50 items across devices.

By default, **Library** holds only what you saved and uploaded. Browse everything stored on the server via **On this server** (from **See all** on Home's **New on this server**), or turn on **Settings → Library → Show all of this server's music in your library**.

In **Settings → Library**, you can also enable **Show star ratings**, toggle **Allow explicit content** (unless locked off by an admin), and manage **Blocked artists** (block songs or artists from **⋯**). If permitted, upload folders, files, or zip archives via **Add music** (see [Adding music](../server/adding-music.md)) and manage them in **Your uploads**.

## Playing music and the queue

With a mouse, **double-click** a song (or click its play button) to play it; a single click selects rows in albums, playlists, and library lists so you can act on several songs at once. On Search and in the queue, a single click plays immediately. On touchscreens, tap any song to play it.

From the player bar, open **Now Playing**, **Lyrics** (click synced lines to seek; toggle **Translation** and **Romanization** when available), **Queue**, **Sleep timer** (moon icon), **Playback speed** (`0.5×`–`2×` in **⋯**), or **Full screen** (`F`). Click the format badge or **⋯ → Track info** for stream details and to switch **Versions**; use **⋯ → Audio format** on an album to pick a preferred edition or format.

See [Playback](../server/playback.md) and [Acquisition](../server/acquisition.md) for queue rules, format priority, loudness normalization, adaptive quality, and on-demand fetching. Web-specific details:

- **Gapless playback** works in Chromium browsers (Chrome, Edge); Firefox and Safari have a short gap between tracks.
- **Browser-local sound** in **Settings → Playback** includes **Crossfade** (2–12 s), **Smart transitions**, a 10-band **Equalizer**, and an **Output** picker (Chrome/Edge). The loudness true-peak limiter requires **HTTPS** or `localhost`.
- **Continue from here**: when the playing song appears in another list, choose **Continue from here** to play that list next without interrupting playback.
- **Pop-out player**: in Chrome and Edge, click **Pop out player** in the player bar for an always-on-top mini window (unavailable in Safari and Firefox).
- **Multi-select and drag-and-drop**: select tracks with `Click`, `Ctrl/⌘-click`, `Shift-click`, or `Ctrl/⌘+A` to use the bottom action bar. Drag songs, albums, playlists, or mixes onto a sidebar playlist, **Liked Songs**, the queue, or the player bar (**Drop to play next**).
- **Queue and lyrics beside the page**: in a window at least 1280 px wide, **Queue** and **Lyrics** open in a panel that stays while you browse. Press the same button to close it, or **Open in Now Playing** for the large view. The browser remembers whether it is open. In a narrower window and on a phone they open Now Playing.
- **Undo**: queue removals, clears, and reordering show **Undo** under the player.

### Visualizers

In **Now Playing**, click the waveform or press **V** to toggle the visualizer (**Liquid** by default). Open the adjacent visualizer button to switch between **Liquid** and **MilkDrop**:

- **Liquid** uses colors from the album artwork and moves with the bass and percussion.
- **MilkDrop** runs 100 classic MilkDrop presets (powered by Butterchurn in WebGL 2) with smooth crossfades, synced **Liked** presets alongside a searchable **All** preset browser, previous/next/random controls, and configurable **Auto-cycle** (15 s – 2 min) over either **All** or **Liked** presets in order or with **Randomize** turned on. While MilkDrop is active, press **`[` / `,`** or **`]` / `.`** to step through presets and **`R`** for a random preset.

Use the separate image button to choose **Centered**, **Compact** beside the song title, or **Hidden** with either background. Artwork starts centered on the standard background and hidden on a visualizer. Once you choose a layout, it stays in place when you switch backgrounds.

On a phone, **Visualizer**, **Album artwork** and **Full screen** are in the song’s ⋯ menu.

Press **F** for a larger version of the same layout. On wide screens, the title and artist sit directly below centered artwork and the queue scales up for TV viewing. In **Compact** mode, the small cover stays beside the song title and artist above the seek bar when the controls fade. Move the pointer or tap to bring them back.

Press **Q** for the queue and **L** or **Y** for lyrics in full screen. With centered artwork, either pane appears beside the cover on wide screens. Choosing the other pane replaces the first. Select the active pane again to close it.

To let people in the room add songs, start [Listen together](../server/playback.md#listening-together) and turn on **Show QR code in full screen**. The guests' code sits in the bottom-left corner and moves up out of the way while the controls are showing. It stays off until you turn it on, and starts off again with each new session. Full screen needs a landscape window of at least 1024 × 640 to show it.

Visualizers use WebGL 2 and hold still (with auto-cycle paused) when reduced motion is enabled. You can also [watch while another device plays](../server/playback.md#visualizers-on-other-devices) or open the waveform in a Listen Together remote — MilkDrop synthesizes a phase-coherent stereo waveform from the synced spectrum envelope — and use **Sync offset** in the artwork menu if a Bluetooth speaker or receiver adds extra audio delay.

## Playlists and custom mixes

Create playlists from **+** in the sidebar (up to 10,000 songs per playlist and 1,000 playlists per account). Add up to 1,000 songs at a time. If you select more, split the selection into smaller groups. Use **Find in playlist**, **Sort**, **⋯ → Remove duplicates** (optionally **Include other editions**), and **⋯ → Change cover**.

- **Collaborators**: **⋯ → Collaborators** invites server accounts as **Can edit songs** or **Add only** (including on private playlists); songs show who added them.
- **Folders**: create personal folders via **+ → Playlist folder** or **Library → Playlists → New folder**; deleting a folder returns its playlists to the top level.
- **Import and export**: **Import playlist** accepts UTF-8 M3U, M3U8, XSPF, plain text (`Artist - Title` per line), and Spotify [Exportify CSV](https://github.com/watsonbox/exportify#export-format) (matches indexed server files; never fetches external URLs). A title such as `Song - Remastered 2009` matches the edition you have; live, remix, acoustic and demo versions are never swapped for one another. **⋯ → Export playlist** downloads M3U8, XSPF, or JSON.
- **Explore mixes**: open **Library → Mixes** (or **See all** on Home's **Made for you**) to browse your daily **Made for you** picks plus 120+ mixes across **Moods & vibes**, **Activities & moments**, **Genres** (including every genre on your server), **Decades & eras**, and **Discovery & library**. Hearting any mix saves that exact mix to your library with a stable identity while its songs refresh daily, or choose **⋯ → Customize as mix…** to fork its recipe.
- **Custom mixes**: start from **+ → Mix**, **Library → Mixes → New mix**, or **⋯ → Customize as mix…** on a Home, preset, or Similar songs mix. Build from seeds, a blueprint (**New to you**, **New releases**, **Trending**, **Your library, daily**, **Old favorites**, **Wind down**, **New on this server**), or **From scratch**. Blend up to six sources, tune vibe chips, filters (genres, decades, ratings, lossless, unplayed), sound sliders (tempo, energy, danceability), order, **Don't affect recommendations**, and a **Manual**, **Daily**, **Weekly**, or **Monthly** schedule. Use **⋯** on a mix to **Refresh now**, **Save as playlist**, or restore **Past refreshes…**.

## Listening offline

Choose **Download for offline** in a song, album, or playlist menu (separate from **Download file**, which saves raw audio to disk). Lyrics save with tracks. Play saved music from **Downloads** in the sidebar (Home opens straight there offline) and manage storage in **Settings → Downloads**. Collections save as snapshots. Only songs that are on the server can be saved. If an album or playlist has others, its menu says how many were saved, such as **5 of 17 songs saved**, and **Download for offline** there adds songs the server has gained since.

Offline, Downloads, Library, albums, artists, playlists, Search and Now Playing open even if you never opened them before. Pages show what was loaded earlier. One that needs the server says so and opens when the connection returns.

A download interrupted by closing the tab, reloading or losing the connection continues the next time Squirmy is open and can reach the server, in the quality it started with. Remove it from **Downloads** to stop it. If the browser runs out of storage, remove something and choose **Download for offline** again.

> **Requirements:** Offline downloads require **HTTPS** or `localhost` in a browser supporting service workers and offline storage. Downloads are stored per browser profile and account; clearing the site's browser data removes them.

## Devices and listening together

Click **Devices** in the player bar to move playback to **This browser** (**Play in this tab**), control another device remotely, or choose **Play separately on this tab** for an independent queue (rejoins automatically after a week away, or pick **Rejoin your other devices** / **Bring this queue with me**). Rename this browser in **Settings → Playback → This browser's name**.

Open **Devices → Listen together → Start listening together** to invite others on your server by link or direct invite. The host controls playback and sets **Who can add songs** (**Everyone** or **Only me**). See [Playback](../server/playback.md).

**Settings** also holds browser-local **Appearance** options (theme mode, display density, color theme, and **Use solid backgrounds**), [scrobbling](../server/integrations.md) and **Share listening activity** (for the sidebar's **Listening now**), [Share links](./sharing.md), [Subsonic app passwords](../server/subsonic.md), [webhooks and API tokens](../server/integrations.md), and the **Admin panel**.

Turn on **Settings → Appearance → Use solid backgrounds** to use your theme's background on collection pages and in Now Playing when the visualizer is off.

## Importing and exporting listening history

Open **Settings → Listening history**, choose a source under **Import history**, upload a file up to 128 MB, and click **Import**:

- **ListenBrainz**: JSON array, `listens` JSON, or JSON Lines (extract ZIP exports first and upload files under `listens/` one at a time).
- **Last.fm**: CSV with artist, album, track, and timestamp.
- **Spotify**: Extended Streaming History audio JSON files (`Streaming_History_Audio_*.json` or `endsong_*.json`), one at a time.

Matched listens link to your server's catalog; unmatched listens stay in your private history. Imports never scrobble and deduplicate on re-upload. **Export history** downloads all recorded plays as JSON or CSV.

## Keyboard shortcuts

Press **`?`** outside any text field or menu for the full list. On Mac, use `⌘` in place of `Ctrl`:

| Key | Action |
|---|---|
| `Space` | Play or pause |
| `←` / `→` | Seek back / forward 5 seconds |
| `Shift+←` / `Shift+→` | Previous / next song |
| `↑` / `↓` | Volume up / down (5%) on playing device. In a song list, or after you select a song, previous / next row |
| `Shift+↑` / `Shift+↓` | Select a range of songs |
| `M` | Mute or unmute |
| `S` / `R` | Toggle shuffle / cycle repeat |
| `L` | Toggle lyrics in full screen, or save or remove the current song outside full screen |
| `V` | Toggle the visualizer background in Now Playing or full screen |
| `Q` / `Y` | Show or hide queue / lyrics |
| `F` | Toggle full screen (in Now Playing) |
| `Escape` | Exit full screen, close Now Playing, clear selection, or close the queue or lyrics panel while focus is in it |
| `Ctrl+K`, `/` or `Ctrl+F` | Search and commands (`Ctrl+F` again for browser Find) |
| `Ctrl+B` | Fold or expand sidebar |
| `Ctrl+,` | Open **Settings** |
| `?` | Show every shortcut |

Single-key shortcuts pause in text fields, menus, and dialogs. System media keys also work while the tab is playing.
