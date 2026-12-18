# The web app

The web app is served by your Squirmy server at its own address, such as `https://music.example.com`. Sign in, and it is your library, a player, and (for admins) the server's admin panel. This page is a short tour.

To open it like an app, install it from your browser (**Install** in Chrome or Edge, **Add to Dock** in Safari on a Mac, **Add to Home Screen** on a phone). It opens in a window of its own, with the Squirmy icon.

## Signing up

To use an existing Navidrome, OpenSubsonic, Jellyfin, Plex or Emby account, choose **Other music servers** on the sign-in screen. See [Playing from other music servers](../other-music-servers.md#web-app) for browser requirements.

On the sign-in page, **Create an account** makes one with a username and a password, while the server takes new accounts. If its admin approves new accounts, you land on **Waiting for approval**, with the admin's message, **Sign out** and **Delete account**. Keep the page open: it opens the app as soon as you're approved. See [New accounts](../server/users.md#new-accounts).

## Listen offline

Open Squirmy while online and signed in, then choose **Download for offline** from a song, album or playlist menu. The menu shows how many songs have been saved. A download arrow marks saved songs and completed collections. Only music available from the server can be downloaded, and lyrics are saved when available.

Open **Downloads** in the sidebar to play saved music. Home opens Downloads automatically when you're offline. Use **Find in downloads** to search this browser's copies by song, artist, album, playlist or playlist owner. You can leave out accents. Choose a song to play it on its own, or an album or playlist to play the downloaded songs in their original order, including repeats. A partial download shows how many songs are ready.

**Downloads** and **Settings → Downloads** both let you check storage and remove music. Clear the search to see **Clear all downloads**. Albums and playlists are snapshots. Removing one keeps songs still in another download. Removing a song individually also removes it from downloaded collections.

Downloads and the offline app require HTTPS or localhost in a browser that supports service workers and local storage for offline files. Each browser profile and Squirmy account has its own downloads. Clearing the site's browser data also clears its downloads.

## Getting around

The sidebar has **Home**, **Search**, **Library**, **Downloads** (when offline storage is available), the **Wantlist** (when your server has the Wantlist turned on) and **Add music** (for admins and people who may upload). Below them are your **Playlists**: **Liked Songs** first, then your [custom mixes](#custom-mixes), then your playlists. The **+** next to Playlists makes a **Playlist** or a **Mix**, and the **Playlists** heading opens the page with all of them. Right-click a playlist or mix to **Play** it.

The button with your name, at the foot of the sidebar, opens the account menu: **Settings**, **Your uploads** (if you may upload), **Admin panel** (for admins) and **Log out**.

The sidebar changes shape, and this browser remembers how you left it:

- **Fold it** to a rail of icons with **Close sidebar**, the button at its top. The rail keeps the pages, Liked Songs and your playlists (as their covers, named when you point at them) and the account menu. The logo at the top of the rail opens it again (**Open sidebar**). Ctrl+B (⌘B on a Mac) does both.
- **Resize it** by dragging its right edge. Dragging far enough to the left folds it, and a double click on the edge brings back the default width. Between 768 and 1023 pixels wide, the sidebar starts folded. Opening it there keeps your desktop preference intact.
- **On a phone** or in a window narrower than 768 pixels, tap **Home**, **Library** or **Search** below the player. The button at the top left opens the full sidebar as a drawer. Choose a destination, tap outside the drawer or press Escape to close it.

**Back** and **Forward** restore your place on a page, including how far you scrolled sideways in each row. Album, artist, playlist, mix and Liked Songs pages also have a **Back to** button when you open them from a browsing page. For example, **Back to Library** takes you back to the same search and filter. On a phone, look for the page's actions at the top right above the cover and title.

- **Home** is made of your own listening and the server's music; see [Home](#home). **See all** on **New on this server** opens [On this server](#on-this-server). With nothing to show yet it says how to start: **Find music** opens the search page when the server can fetch music for you, and admins get **Add a music folder**, which opens **Admin → Library**.
- **Library** opens [your library](#your-library) on **All**. Choose **Playlists**, **Mixes**, **Albums**, **Artists** or **Songs** to narrow it down. On a phone, swipe the filters sideways below the title. Look beside the title for sorting, **New playlist** or **New mix**, depending on the filter.
- **Albums, playlists, mixes and Liked Songs** have **Play** and **Shuffle** in the page's **Play & more** menu. To start at a particular song, tap its row or double-click it with a mouse.

Artist pages start with top songs and group releases by kind. Albums appear in a grid. Choose **See all** for every release in a group, or **Appears on** for releases by others that feature the artist. **Loading discography…** means the server is still looking up releases. The biography comes last. Choose **More** to read past the first three lines.

An album page shows the artist, year, song count and length beside the cover. Look below the songs for the audio format, release details and genres. Albums, playlists, mixes and Liked Songs use a subtle tint from the artwork. If the server is still looking up an album's songs after a minute, choose **Check again**. **No songs listed** means the server doesn't know them.

Below the songs you'll find the release date, label, album notes, **Other versions** (such as deluxe or remastered editions), **More by** the artist and **Similar songs**. Playing a song in **Similar songs** starts the mix there. **See all** opens the mix.

On a Squirmy artist page, open **Top songs** to switch to **Most listened** (your completed plays, most plays first) or **Liked songs** (your newest likes first). Both include songs the artist features on. Choose **See all** on any of the three lists, then click the heart to save it to **Library → Mixes**. The mix updates automatically as the artist’s ranking, your plays or your likes change. Click the heart again to remove it.

On an album, tracks of the same work appear under its title, with movement numbers and names when available. Select **Credits** in a track's **⋯** menu to see contributors and open their artist pages. An **E** marks explicit tracks. An artist's **Composed / Produced** section lists tracks they worked on without a performance credit.

### Organizing and sharing playlists

Open a playlist you own and use **Play & more** (or **⋯** when no songs are shown) to edit its name, make it public or private, or delete it. Deleting a playlist leaves your library and other playlists intact. You can have up to 1,000 playlists, each with up to 10,000 songs.

- **Find and sort.** Above the songs, **Find in playlist** matches every word you type across song titles, artists and albums, ignoring case and accents. Sort by **Title**, **Artist**, **Album**, **Recently added** or **Length**. Playback follows the list you see. The header still counts every song and the saved order stays the same. To reorder songs by dragging or with **Move up** and **Move down**, clear the search and choose **Custom order**.
- **Adding songs.** If a song is already in the playlist, **Add anyway** adds it again and **Skip** adds only the other songs. If Squirmy can't check for duplicates, try again. If **New playlist** creates a playlist but can't add its songs, choose **Create** again in the same dialog to retry with that playlist.
- **Collaborators.** Open a playlist you own, choose **Play & more → Collaborators**, and pick an account on your server. **Can edit songs** lets that person add, remove and reorder songs. **Add only** lets them add songs. An invitation gives immediate access, including to a private playlist. The playlist shows who added each song. You can change someone’s permission or remove them in the same dialog.
- **Folders.** In the sidebar’s **+** menu, choose **Playlist folder**, or use **New folder** under **Library → Playlists**. Drag a playlist you own onto a folder in either place. You can also choose **⋯ → Move to folder** on the playlist. Folders are personal. Deleting one sends its playlists back to the top level.
- **Covers.** Choose **Play & more → Change cover** as the playlist owner to upload an image or switch back to the automatic album collage.
- **Duplicates.** Choose **Play & more → Remove duplicates** to keep the first copy of each recording. Turn on **Include other editions** to also match songs by artist and title after removing edition labels such as “Remastered”. A live version or remix with its own title stays separate.
- **Import.** Use **Import playlist** in the sidebar’s **+** menu or under **Library → Playlists**. Choose a UTF-8 M3U, M3U8, XSPF, text file with one `Artist - Title` per line, or a Spotify [Exportify CSV](https://github.com/watsonbox/exportify#export-format) with English column headings. Squirmy creates a playlist from the catalog matches in file order and lists the missing or ambiguous entries with their line numbers. Locations are matched to files already indexed on your server. Location URLs are never fetched.
- **Export.** Open **Play & more → Export playlist** to download M3U8, XSPF or JSON. The files carry track metadata and paths relative to the root holding each file. To play an export in a file-based player, its paths need to resolve from the music root on that device. Songs without a library file carry metadata only.

### Custom mixes

A custom mix picks its own songs from sources you choose, and picks new ones on a schedule. Make one from **+** next to Playlists (**Mix**), **New mix** on **Library → Mixes**, the command palette (**New mix**), or **Customize as mix…** in **Play & more** on a Home or Similar songs mix.

- **Start canvas.** Search for artists, albums or songs, pick artists straight from your library, choose a blueprint card (**New to you**, **New releases**, **Trending**, **Your library, daily**, **Old favorites**, **Wind down** or **New on this server**), or start **From scratch**. **Back** returns to the start canvas.
- **Live cover and sources.** As you edit, a live cover, song count and expandable preview tracklist update from matching songs, with **Refresh sample** to try another pull. Seed-based mixes offer a quick **Discovery balance** (**My library**, **Balanced**, **All new**) and **Edit blend** to switch into the full source blend. A mix draws from up to six sources: **Discover** (artists new to you, artists you play, or both), **Library** (your library or everything on this server: all songs, favorites, deep cuts or songs you haven't played), **New releases** (from artists you play, albums only or with singles), **Trending** (global charts or a genre's), **Listening history** (old favorites, most played or recent favorites), **Artists, albums & genres** (songs like the ones you pick, songs that sound like them, or those only) and **New on this server**. With more than one source, drag the dividers in the blend bar to shift share between neighbouring sources.
- **Vibes, songs and refresh.** Toggle quick vibe chips (**Low energy**, **Upbeat**, **Deep cuts**, **Lossless**, **Private**), choose how many songs the mix holds, and pick whether it refreshes **Manually**, **Daily**, **Weekly** (on the days you choose) or **Monthly**, at the hour you choose.
- **More options.** Filters (genres to include or leave out, era decade chips and release years, length, not played lately, liked or unplayed songs only, star rating when [star ratings](#settings) are on, songs you skip, only music on this server, lossless only), sound (tempo, energy and danceability sliders, from the server's sound analysis), order (**Smooth flow**, **Shuffled**, **Newest releases**, **Most played**, **Least played** or **Recently added**), the most songs per artist and per album, how many refreshes back to avoid repeats, **Don’t affect recommendations** (plays from the mix stay out of your taste and Home's mixes), the schedule's time zone, and **Pause refreshes**.

While you edit, the dialog says how many songs the mix finds now and how long they last.

Custom mixes live in **Library → Mixes**, **Library → All**, Home's **Your mixes** row and the sidebar. A mix's page shows what it draws from under its name and, beside its size, when it was updated and when it refreshes. Its **Play & more** menu has **Refresh now**, **Edit mix…**, **Save as playlist** (a playlist of its current songs, which stays as it is), **Past refreshes…** (bring back the songs of an earlier refresh) and **Delete mix…**. If a refresh fails, the page says so above the songs, with **Try again**. On-demand songs load when you play them, as in Home's mixes.

## Home

Home shows the rows the server sends, in its order. A row with nothing in it is left out. New listeners can start with **New on this server**.

- The grid under **Listen now** is called **Jump back in**. It shows up to eight recent albums, artists, playlists, mixes and **Liked Songs** in [Recently played order](#what-counts-as-played), including music outside your library. If there are more, choose **All recents** to expand the grid and **Show fewer** to fold it back. Open a tile and press **Back** to return to the expanded grid. Press and hold or right-click an album, artist, playlist or mix for its menu. Items you can no longer open or play drop out.
- **Made for you**: up to six mixes, each a few artists you play that belong together (by their genres, by similar-artist data, by what you play in the same sittings, and by how alike they sound once the server has [analysed](../server/sonic-analysis.md#how-mixes-use-it) them), with your favourite songs by them and songs like them, ordered so tempo, key and energy flow from one song to the next. They are named after their slot and their leading genre, such as **Mix 1 · Indie Folk** (two genres when another mix already has the first), and made again each morning, so a mix stays the same all day. Open one for its page: heart it (or choose **Save to library** in its **Play & more** menu) to keep that live mix in your library under **All** and **Mixes**, or use **Play & more** to play it, shuffle it, queue it or add today's songs to a playlist (a saved mix refreshes each day; a playlist made from it does not). Mixes need some listening first; until then the row is not there.
- **Similar to** an artist you played a lot this month, followed by their name: similar artists with music on your server.
- **Your top artists**: the artists you played most over the past 30 days.
- **Rediscover**: songs you played a lot six months to two years ago and not in the past 90 days.
- **Most played**: your most played songs of the past 90 days.

**Rediscover** and **Most played** show their first five songs. A song there plays the whole row from that song, and the queue says **Next from: Most played** (or **Rediscover**). **See all** opens the full live mix, where you can heart it (or choose **Save to library** in its **Play & more** menu) to keep it in **Library → Mixes** and **Library → All** alongside your other saved mixes, or use **Play & more** to play, shuffle, queue or copy its songs into a playlist. It can't be edited, and it updates live as your listening changes. The iOS and Apple TV apps do the same.
- **Your playlists**, **New releases** by artists you saved or who are credited on albums in your library, **New on this server** (the albums most recently added to the server, whoever added them) and your [wantlist](./wantlist.md) (when it is turned on).

From **Made for you** to **Most played**, the rows that hold what you usually play at this time of day (morning, afternoon, evening or night, where your device is) come first, and so does that mix within **Made for you**. Nothing on the page says so. Only plays that reached half the song or four minutes count towards mixes, top artists, Rediscover and Most played ([Listening history](../server/playback.md#listening-history)).

## Search

Open **Search** from the sidebar or the bottom of the screen. On a touch screen, tap the field to bring up the keyboard. Enter at least two letters or digits to find music. Search covers music on your server, the wider catalog and playlists you can access. Matches from your server appear first when the catalog takes longer.

- On wide screens, **All** shows the **Top result** beside matching **Songs** when both are available. Other matches appear under the top result. Narrow screens and offline searches keep one ranked list. Matches take account of the name, popularity, your library and what you play and like.
- Choose **All**, **Songs**, **Albums**, **Artists**, **Playlists**, **Lyrics** or **Credits** above the results. On a phone, open **All results** to choose a kind. Scroll down for more matches in that category. If the next page fails, choose **Try again** to pick up where you left off.
- Try a song title with its artist or album, such as “Radiohead Karma Police” or “Karma Police OK Computer”. A misspelling can still find a name, including names written in Japanese, Korean, Cyrillic, Greek and Arabic.
- **Lyrics** looks through the lyrics already stored for music on your server. Matching songs show an excerpt, the closest to the words you typed first: a line typed nearly word for word comes before songs that only share some of its words. On **All** (and **Songs**), songs whose lyrics hold most of a line you typed are listed among the other songs, ranked with them; a title that is what you typed still comes first.
- **Credits** looks for songs with a matching composer or producer in their stored credits. Each match shows the person's role and name.
- Use **Audio quality**, **Release decade** and **Liked only** to limit results to music on your server. On a phone, open **Filters**. Its number counts active filters. **Lossless** requires a lossless file and **Hi-res** requires one above 16 bits or 48 kHz. The decade comes from the album's release year. **Liked only** uses your hearts. These filters don't apply to **Playlists**.
- **Clear filters** keeps your search and the kind you chose. If a filtered search finds nothing, **Search all music** keeps the words and resets both the kind and the filters.
- Click an artist, album or playlist to open it. Click a song to play it on its own. The other matches stay out of the queue. **Autoplay**, if enabled, follows it with similar music. An unavailable song opens its album if known.
- Every row has its menu, from the **⋯** button or a right-click (on a touch screen, tap **⋯**, or hold the row; a swipe that starts on **⋯** scrolls instead): a song's is the one it has everywhere; an album's plays it, queues it, adds it to a playlist, saves it to your library (or removes it) and goes to its artist; an artist's saves the artist to your library (or removes it).
- A dimmed result says why, such as **Song blocked**, **Artist blocked** or **Not available**. If your server has the Wantlist turned on, the menu lets you add unavailable music to your [wantlist](./wantlist.md).
- **Enter** in the field opens or plays the best current match. Use ↓ to reach the results and ↑ to return to the field from the first row. Tab reaches the heart and **⋯**. See [Search and Downloads keys](./keyboard-shortcuts.md#search-and-downloads-pages).
- Faded results belong to your previous search and can't be opened. If the catalog fails, your server's matches stay available with **Try again**. If you go offline, you can return to a filter whose results are still loaded. A song labeled **Not downloaded** needs a connection. Choosing it with a click or **Enter** keeps the current song playing and opens [Downloads](#listen-offline) with your search if this browser supports offline storage. **Search downloads** also carries your words over when the server is unreachable. In Quick Search, pressing **Enter** takes a new offline query straight to Downloads if there are no cached results.
- What you typed and the filters you chose are in the address, so **Back** from an album or artist returns to the same results, scrolled where you left them.

Before you type, **Recently viewed** shows results you opened or played from Search. Use **×** beside a result to remove it, or **Clear all** to clear the list. A browse-by-genre tile opens that genre's page: a **Recommended** row of albums of the genre that are new to you (not in your library and not played), mostly by artists like the ones you play in it whom you haven't heard yet, then your own albums of the genre (**See all** opens them in your library). Only albums you can play are picked, which includes music the server fetches when you play it if you're allowed to request music. With neither, the page says what it is for. Recently viewed results are kept in this browser for your account.

### Search and commands

Ctrl+K (⌘K on a Mac), Ctrl+F (⌘F) or **/** opens a search box over the current page. It lists up to ten music and playlist matches and lets you run commands.

- Use ↑ and ↓ to highlight a result, place or command and press Enter, or click it. A song plays on its own, just as on the search page. An unavailable song opens its album if known.
- For a music search, Enter defaults to the best current match. If no result is ready, Enter opens **See all results**. To run a command, select it or start with `>`.
- **Commands and places** lists a few matches below the music. For example, `shuf` finds **Turn on shuffle**. Start with `>`, as in `>next`, to search commands alone without sending a music search.
- The commands play or pause, go to the next or previous song, turn shuffle, repeat and Autoplay on or off, mute, save the song playing to your library, open a **Similar to** mix for it or its album, [share](./sharing.md) it, go to its album or artists, show or hide the queue and the lyrics, open Now Playing, [pop out the player](#the-pop-out-player), move playback to another of your devices, set or turn off the sleep timer (when your server has one), clear the queue, start a new playlist, fold the sidebar, open Settings (or one of its sections) and list the keyboard shortcuts. Each says what it would do now (**Pause** while music plays), with its key beside it.
- The last row, **See all results for "…"**, opens the search page with what you typed. It stays below the results, in sight however many there are.
- With nothing typed, the box lists destinations including **Liked Songs**, today's [mixes](#home) and your saved mixes, followed by the available commands.
- Escape closes it, and the keyboard is back where it was before you opened it. A second Ctrl+F (⌘F) while it is open is the browser's own Find.

## Playing music

Tap a song, double-click it with a mouse or choose **Play** from a collection’s **Play & more** menu. The player bar along the bottom has playback controls, the seek bar, volume, the heart (**Save to library**), **Lyrics**, **Queue** and **Devices**. In a narrower window, volume and then **Now Playing** move under **More player controls** (**⋯**). On a narrow tablet the playback controls get their own row. If the screen is too short for two rows, look under **More player controls** for **Shuffle**, **Repeat**, **Lyrics** and **Save to library**. A narrow bar can also show the active sleep timer, playback speed or listening group in that menu.

On a phone, the mini-player sits above **Home**, **Library** and **Search**. Use **Next** beside play or pause to skip a song. Tap the cover or song title to open **Now Playing** for the queue, lyrics, heart and **Devices**. On narrow screens some controls move into Now Playing. **Devices** stays handy when another device is active or this tab is playing separately.

On larger screens, **Queue** and **Lyrics** share a panel beside the page. Switch between them at the top of the panel or press **Q** or **Y**. Between 768 and 1279 pixels wide, the panel floats over the page. Click outside it or press Escape to close it.

Click the artwork or up chevron, or scroll down over the player bar, to open **Now Playing**. Click the down chevron or scroll up over the artwork or controls to return to the bar. Now Playing remembers the last pane you chose. Tab reaches the controls before the lyrics or queue. In synced lyrics, use the arrows to move through the lines and Enter to jump to one.

Under the song, the player says what happened to playback: a song that was skipped, why playback stopped, an album or playlist that did not load to play, **Couldn’t load the whole list** when only part of a long list (Liked Songs, your songs) loaded to play (it plays what did), a device you could not move playback to, and **History cleared**. It is read out by screen readers. A note about one song goes away after a few seconds; one about a stop stays until playback carries on.

**Playback speed.** In Now Playing, open **⋯ → Playback speed** and choose 0.5× to 2×. When playback speed differs from 1×, the player bar shows a pill for the current speed; click it to change or reset it.

**Sleep timer**: the moon button in Now Playing, beside **Lyrics** and **Queue**, stops playback after 5 to 60 minutes, at the **End of song**, or at the **End of album** (or playlist, or queue). The one set has a check mark, and **Turn off timer** cancels it. While one is set the moon is highlighted, and the player bar shows a moon with the time left (or what it waits for); click it for the same menu. The music fades out over the last ten seconds. The timer is your session's: it stops whichever device plays. See [Sleep timer](../server/playback.md#sleep-timer).

**Now Playing** and **Full screen** use a dark background drawn from the cover in both light and dark appearance. The colors turn slowly while the music plays and fade into the next song's colors when it changes. They stand still while the music is paused, and under your system's reduced-motion setting. Covers in the player fade from one song to the next.

**Full screen** (the button at the top of **Now Playing**, or **F**) is a lean-back view for watching from across the room or on a TV: the cover large, the lyrics beside it when the song has some, and the controls under them. While the music plays and nothing is touched, the controls and the pointer fade away after a few seconds; any key, pointer move or tap brings them back. A key that only brings them back does nothing else. On the screen itself Enter or Space plays and pauses, ← and → seek, and ↑ and ↓ change the volume; Tab goes to the controls, where ← and → move from button to button. **Exit full screen**, Escape or **F** leaves it, and **Q** or **Y** leaves it for Now Playing's queue or lyrics. A right-click on the cover opens the song's menu, as in Now Playing. A browser that cannot fill the screen (some TV browsers) fills its window instead.

**Gapless playback.** In Chrome, Edge and other browsers built on Chromium, one song runs into the next with nothing between them, so a live album or a DJ mix plays as one piece, in a background tab too. The browser gets each song in a form it can join exactly to the one before (repackaged, or converted when the browser can't play the file; see [Fragmented MP4](../server/playback.md#fragmented-mp4)), so **Track info** says, for example, **FLAC in fragmented MP4**. Firefox and Safari play songs one after another, with a short gap at each change.

On a touch screen, tap an album's or playlist's artwork to open it. With a mouse, you can also play a song from the button that appears over its number or artwork.

When something does not load (a page, a panel of **Settings** or **Admin**, the lyrics), it says so where it would be, with **Try again**; the rest of the screen keeps working.

Nothing pops up over the page to say what happened. What you change shows where you changed it: a filled heart, a playlist in the sidebar, a song gone from a list. Where nothing else would show it, the control says so for a moment: a menu entry reads **Added to queue** or **Added to "Road Trip"** before the menu closes, a playlist in the sidebar reads **Added** after you drop songs on it, and a field that saves as you leave it says **Saved**. When the server refuses something, it says so in the same place: beside the heart (**Couldn't save. Try again.**, and the heart goes back), on the menu entry, under the form or the setting, or in a confirmation. News about playback (a song skipped, playback stopped, a device you could not move to, **History cleared**) is on the line under the song in the player. So are your queue edits: removing a song, adding songs (dropped between two songs of the queue too) and clearing the queue say what they did for a few seconds, with **Undo**, which puts the queue back from any of your devices' edits since. Anything that can't be undone, such as deleting a playlist or clearing the history, asks first.

- **The song playing, in another list.** Start it again from that list to hear the rest of the list next. To keep the song playing without restarting it, choose **Continue from here** in its **⋯** menu. Wider rows also have this button beside the heart.
- **Song menus** (right-click or the **⋯** button): **Play next**, **Add to queue**, **Add to playlist** (or **New playlist…**), **Similar songs**, **Save to library** or **Remove from library** (the same as the song's heart), **Go to album** (not on the album's own page), **Go to** each of its artists, **Block song** (or **Unblock song**), **Block artist**, **Download file** (saves the original audio file to disk when your server enables file downloads for your account, separate from **Download for offline**), and **Add to Wantlist** for music that is not available (when the Wantlist is turned on). A blocked song stays where it is listed, grayed out (**Song blocked**), and is skipped wherever it would play: albums, playlists, the queue, mixes, shuffle and autoplay. You can also drag songs onto a playlist, or onto Liked Songs (which saves them), in the sidebar. Tab reaches the album and artist links in a song's row; a link the row cuts short is left out, and the menu goes to it instead. On a touch screen the menu starts with the song's whole title and artists, which a narrow row cuts short. The song playing has the same menu, from the **⋯** beside its heart in **Now Playing**, and so does every song in the queue; there it also has **Track info**.
- **Format and Track info.** Under the seek bar in **Now Playing** and in full screen, between the times, a small pill names the format the device playing receives: the codec of a lossless stream (**FLAC**, **ALAC**), or a lossy one's codec and bitrate (**AAC 256kbps**, **MP3 320kbps**). A song converted on its way shows what it was converted to. Click it, or choose **Track info** in the song's menu, for the song's file (format, sample rate, bit depth, bitrate, channels and size), how it reaches the device (**Original file**, or **Transcoded to …** and why: your streaming quality setting, or a device that can't play the format), the volume normalization applied, and which device is playing. While you control another device, it shows what that device plays. When the server has more than one copy of the song, **Versions** lists them, marks the one **Playing**, and lets you pick which copy this song plays from (or **Automatic**); the pick plays from the next time the song starts. See [Seeing what plays](../server/playback.md#seeing-what-plays).
- **Audio format and versions of an album.** When an album has multiple copies on the server or on-demand formats available from an active provider, open its **Play & more** menu and choose **Audio format**. Pick **Automatic** (follows your **Settings → Playback → Audio format** priority order) or any stereo, spatial or edition copy to play by default on every device; songs not yet on the server are fetched in your chosen format when played. See [Several copies of one album](../server/library.md#several-copies-of-one-album).
- **Lyrics**: in **Now Playing**, synced lyrics follow the song, the line being sung bright and level with the middle of the cover, and the others dim. A **♪** line marks an instrumental break. Click a line to go there. When the lyrics time each word (from an Enhanced LRC or TTML file), the line lights word by word as it is sung. Use **Translation** and **Romanization** to show or hide the available text beneath each line. The server can read these from TTML, from LRC lines with the same timestamp, and from matching `.trans.lrc` and `.rom.lrc` files. While the server is still finding a song's lyrics, placeholder lines show where they will be; **No lyrics for this song** means it looked and found none.
- **Album menus** (right-click a card or open its **⋯**, or choose **Play & more** on the album page): **Play** and **Shuffle**, **Similar songs**, **Play next**, **Add to queue**, **Add to playlist**, **Save to library** or **Remove from library**, and **Go to** each of its artists. **Add to playlist** waits until the album's songs are known.
- **Similar songs** (from a song's, album's or artist's menu) opens a **Similar to** mix without changing what’s playing. It holds up to 50 songs and refreshes at most once a day (UTC). A song mix starts with that song. An album mix starts with the album’s best-known song, followed by similar songs from other albums. An artist mix starts with their best-known song, followed by similar songs from them and related artists. Heart the mix (or choose **Save to library** in its **Play & more** menu) to keep it in your library; use **Play & more** to play, shuffle, queue or save today's songs to a playlist.
- **Other menus.** Right-click (or hold, on a touch screen) an artist's card to save it to your library or go to it; a playlist's card to play it, queue it, add its songs to another playlist, [share](./sharing.md) it or open it; the song in the player bar, or the artwork or title in **Now Playing**, for that song's menu; and any song in the queue for its menu.
- **Queue** opens at the current song in the side panel. In **Now Playing** the current song stays beside the controls, so the list starts with what’s next. Choose **History** or **Previous songs** at the top to jump back, then **Up next** to return. You can also scroll up for **History** and **Previous from** (up to 30 songs behind you in the current album or playlist). Choose a song in **History** to play just that song now. Choosing one in **Previous from** puts the songs after it back in **Next from** and keeps your manual additions.
  - **Next in queue** holds the songs you add with **Play next** or **Add to queue**. They play before **Next from**, the rest of the album, playlist or other list you started. **Autoplay** follows with similar songs when turned on. Suggestions can include music the server can fetch for you.
  - Click an upcoming song to jump to it. Drag a song between lists or within one, holding first on a touch screen. Drag near either edge to scroll. With a song focused, ↑ and ↓ move it, even across list boundaries. **Undo** on the player moves it back.
  - To remove a song, use **⋯ → Remove from queue**. Wider queues also show an **×** shortcut beside the song.
  - Drop songs from outside the queue onto the line in **Next in queue**. For a song already there, **Play next** and **Move to end** change its position. For a song in **Next from** or **Autoplay**, **Play next** and **Add to queue** move it into **Next in queue**.
  - Add up to 5,000 songs at a time. **Next in queue** and **Next from** hold up to 10,000 songs together. If an addition won't fit, the player says so and leaves the queue unchanged. Select fewer songs or remove some upcoming songs and try again.
  - **Clear** beside **Next in queue** removes your manual additions. **Clear** beside **History** asks for confirmation and can't be undone. Clearing queue history leaves **Recently played** and your listening records intact. See [The queue](../server/playback.md#the-queue).
- **Your settings** in **Settings → Playback**: **Volume normalization**, **Target loudness** (while normalization is on; see [Loudness normalization](../server/playback.md#loudness-normalization)), **Audio format** (order **Lossy**, **Dolby Atmos**, **Lossless** and **Hi-Res Lossless** by preference and toggle **Acquire on demand** per format; by default **Lossy** and **Dolby Atmos** rank first with **Acquire on demand** on, followed by **Lossless** and **Hi-Res Lossless** off; shared with your account, with Dolby Atmos automatic playback applied on devices that decode E-AC-3 at **Original** quality), **Streaming quality**, **Adaptive quality** (on by default), **Cellular quality** (for the iOS app), and **This browser's name**. With adaptive quality on, repeated stalls lower the quality of upcoming streams. After three songs stream without a stall, playback tries the next higher tier up to your chosen quality. Reconnecting restores your chosen quality. See [Playback](../server/playback.md).
- **Sound in this browser**, also in **Settings → Playback**. Your EQ profiles sync with your Squirmy account. Which one you play, the output and the crossfade stay in this browser.
  - **Crossfade**: Off, or 2 to 12 seconds over which each song fades into the next. The songs of an album you play in order still follow each other without a gap, and a song you skip to starts at once. A song shorter than twice the setting fades over half its length. Silence at the end of a song and at the start of the next is skipped, for songs the server has [analysed](../server/sonic-analysis.md#how-crossfades-use-it).
  - **Smart transitions** (with a crossfade on; off by default): each fade lasts as long as the outgoing song's ending or the next song's intro, whichever is longer, within the crossfade's length. A song that fades out is blended over its fade-out, one that ends abruptly is cut close to the next. When both beat grids are known and tempos are close, the fade start can move by up to half a beat to line up the first incoming beat.
  - **Equalizer**. Pick a preset such as **Bass boost** or **Late night**, or choose **Custom** for your own curve. Custom starts flat and remembers the last changes you made on this output. Adjust any of the ten bands from 31 Hz to 16 kHz by up to 12 dB. **Automatic** lowers the preamp by the largest boost to leave room for loud passages. Turn it off to set the preamp yourself. High levels can cause distortion.
  - **EQ profiles, Parametric EQ and AutoEq**. Choose **New profile** while the EQ is off to start flat (as either **10-band graphic** or **Parametric**), or **Save as new profile** to copy the current curve and preamp. Choose **AutoEq** to search over 8,850 headphone and IEM measurements offline, filter by form factor, get automatic suggestions for your selected output device, audition presets live with **Hearing AutoEq** A/B bypass, and save them as synced parametric profiles. Parametric profiles support up to 20 peaking, low-shelf and high-shelf filters with a logarithmic frequency-response graph, per-band bypass, automatic or manual preamp (−24 to +12 dB), **Import EQ** / **Import .txt** (pasting or opening an Equalizer APO, AutoEq or Squiglink `.txt` file) and **Copy .txt**. Select a profile by name to use it. You hear your changes as you make them. Choose **Revert** to undo an edit or **Save changes** to update every device using that profile. Use the pencil to rename it or the trash button to delete it across your account. Profiles on a [different kind of server](../other-music-servers.md) stay in this browser.
  - **Output** (Chrome and Edge): the speakers or headphones to play through, whatever the system's output is. The browser names its devices only to sites that may use the microphone, so **Choose a device** asks once; Squirmy turns the microphone off at once and records nothing. Pick an output, then choose an equalizer setting for it. This browser remembers a separate choice for each output you select, including **System default**. If you unplug an output, playback and EQ revert to the system default until it returns.
  - **A limiter.** With normalization on, quiet songs are turned up to the target loudness, and a true-peak limiter keeps their loudest moments from distorting. It needs a secure connection (HTTPS, or `localhost`): over plain HTTP the browser has no limiter, so songs are only ever turned down.
- **Settings → Library** has **Show all of this server’s music in your library** (see [Your library](#your-library)), **Allow explicit content** (see [Explicit content](#explicit-content)) and, for people who may upload, a link to **Your uploads**.

### Explicit content

**Settings → Library → Allow explicit content** is on unless you turn it off. Off, songs marked explicit show gray with their **E** badge and say **Explicit content is off**, and they don't play on any of your devices: Play, Shuffle and the queue skip them, mixes and Autoplay leave them out, and search, Home's **Most played** and **Rediscover**, and [Subsonic apps](../server/subsonic.md) don't show them. Where the server knows a clean version of an explicit song (the same song by the same artist, marked clean by its file or by Deezer), the album page shows the clean version in its place, and it plays instead. A song is explicit when its file's advisory tag says so, or when Deezer does. Songs with no advisory from either play.

An admin can turn explicit content off for your account (see [Users and access](../server/users.md#explicit-content)). The switch then shows off and can't be changed, and it says that an admin turned it off.

### Working with many songs

In an album, a playlist, a mix, Liked Songs, an artist's top songs, your songs, the songs found by Search (in its Credits matches too) and the queue's songs coming up, you can pick several songs and act on them at once, as in a desktop music app:

- With a mouse, click a song to pick it, Ctrl-click (⌘-click on a Mac) to add one or take it out, and Shift-click to pick every song between. Double-click still plays. On the search page and in the queue a click plays a song, so there you pick with Ctrl-click (⌘-click) and Shift-click. In song lists, ↑ and ↓ move between songs. In the queue, they move the song itself. Hold Shift to select a range. Ctrl+A (⌘A) picks the whole list and Escape lets go. Pressing anywhere else on the page lets go too. A screen reader hears how many songs are picked.
- A bar at the bottom of the list says how many songs are picked and has **Play**, **Play next**, **Add to queue**, **Save to library** (or **Remove from library**, when they are all saved), **Add to playlist**, **Go to album** (for one song) and, in a playlist you can edit, **Remove from playlist**. **⋯** has the same. In a [sorted or filtered playlist](#organizing-and-sharing-playlists), actions apply to the selected rows in their displayed order. Songs hidden by the filter leave the selection. In the queue the bar has **Move to top**, **Move to end**, **Save to library**, **Add to playlist** and **Remove from queue**. Each button says what it did for a moment (**Added to queue**), and the player explains when a queue addition won’t fit. Right-click one of the picked songs for the same menu.
- Drag the picked songs (or one song, or an album's, playlist's or mix's card) onto a playlist in the sidebar to add them, onto **Liked Songs** to save them, into the queue to put them where the line shows, or onto the player bar to play them next. The player bar says **Drop to play next** while you drag over it. A playlist you own is still reordered by dragging one song within it.

### The pop-out player

In Chrome, Edge and other browsers with Document Picture-in-Picture, **Pop out player** (in the player bar, or under **More player controls** in a narrower window, or from the [search box's commands](#search-and-commands)) opens a small window that stays on top of your other windows, with the artwork, the song, how far it has played, the heart, **Previous**, play or pause and **Next**. Space plays and pauses there too. It follows the app's appearance and theme. Close it from its window or with **Close pop-out player**. Browsers without it (Safari, Firefox) do not offer it.

### Keyboard shortcuts

Press **?** for the list of every shortcut. The main ones (Cmd on a Mac where it says Ctrl):

| Key | Action |
|---|---|
| Space | Play or pause |
| ← / → | Back or forward 5 seconds |
| Shift+← / Shift+→ | Previous or next song |
| ↑ / ↓ | Volume |
| M | Mute or unmute |
| S | Shuffle |
| R | Repeat |
| L | Save the song playing to your library |
| Q | Show or hide the queue |
| Y | Show or hide the lyrics |
| / or Ctrl+F | Search and commands |
| Ctrl+K | Search and commands |
| Ctrl+B | Open or close the sidebar |
| Ctrl+, | Settings |
| ? | Every shortcut |

None of the single keys work while you type in a field or a menu is open. All of them, and where each works, are in [keyboard shortcuts](./keyboard-shortcuts.md).

## Your library

**Library → All** brings together Liked Songs, playlists, mixes you created or saved, and albums and artists you saved. Uploading an album saves it for you automatically. Playing music or [downloading it](#listen-offline) leaves your library unchanged.

- **Save music.** Use the heart or **⋯ → Save to library**. A song appears in **Liked Songs** and **Songs**. A saved album appears in **Albums** and its songs appear in **Songs** as their files arrive. To see an artist in **Artists**, heart the artist separately. Click the heart again to remove a save. Your playlists and history keep the music.
- **Include the shared collection.** Turn on **Settings → Library → Show all of this server’s music in your library** to include the server's collection and its album artists. The heart still shows your own saves. If your server can fetch music for you and **Keep saved music in cache** is on, it also fetches missing files for songs and albums you save.
- **Browse and sort.** **All** starts with what you [played or added most recently](#what-counts-as-played), then the rest by date added. **All** and **Albums** also offer **Recently added**, **Title**, **Artist** and **Year**. **Songs** offers the first three. Artists appear by name. Switch between grid and list beside the search field. This browser remembers your layout. Songs always use a list.
- **Pin favorites.** In **All**, open an item's **⋯** menu or right-click it and choose **Pin to top**. Up to 50 pins stay above every sort on all your devices, newest pin first. **Unpin** returns an item to its usual place. A pinned item that leaves your library disappears from the list.
- **Find in your library** keeps your words when you switch filters. The search, filter and sort are in the page's address, so **Back** restores them. One character filters what's loaded. From two characters, Squirmy searches your library for albums, artists and songs and shows the best matches first. Under **All**, matching songs follow the other results. A genre from Search applies to **All**, **Albums** and **Songs**. Use **×** to remove it.
- In **Playlists**, search by playlist name or owner across folders. Open a folder to search just its playlists. Opening or leaving a folder clears the search.
- In **Mixes**, browse **Your mixes** (custom and saved) and today's **Made for you** suggestions. Find a mix in either group by name or description. Heart a daily mix to add it to **All**. It stays under **Made for you** without appearing twice on the Mixes page.

More items load as you scroll. If a list or **Made for you** fails to load, choose **Try again** to reload that section. While a new search runs, faded results can’t be opened or played.

## On this server

Choose **See all** on Home's **New on this server** to browse the shared collection, including scanned folders, uploads, inbox imports and any music a provider holds as part of the collection. Choose **Albums**, **Artists** or **Songs** and use the same sorts and layouts as in Library.

**Find on this server** searches the selected category, including music you haven't saved. It can also match your saves and files cached on the server. Switching categories keeps the search. After opening an album or artist, **Back to On this server** restores it. For the wider catalog, use [Search](#search).

### What counts as played

Library's **Recently played** and Home's **Jump back in** follow what you play or add on any of your devices. **Recently played** lists items in your library. **Jump back in** also includes items outside it.

- Start an album, playlist, mix or Liked Songs from its card, **Play & more** or a song on its page. Playing one of an artist’s top songs counts for the artist.
- Starting a song from Search or History doesn't move its album up. Playing a song in Home's **Most played** or **Rediscover** starts that mix.
- Playback that goes on by itself (the next song, Autoplay), **Next**, **Previous**, and resuming after a pause change nothing.
- Saving an album, artist or mix, creating a playlist or uploading an album moves it to the top. Saving a song moves **Liked Songs** up. **Undo** after removing a save restores its previous place.

Music played before your server had this feature isn't in the order: it fills in as you play.

## Import or export listening history

Open **Settings → Listening history** (`/settings/history`), choose a source under **Import history** and one file of up to 128 MB, then **Import**. You can close Settings while the server works. **Recent imports** shows progress and how many rows matched, stayed unmatched, were duplicates or were ignored.

- **ListenBrainz** accepts listens in a JSON array, in a JSON response containing `listens`, or in a JSON Lines file. If your export is a ZIP, extract it first and choose the files under `listens/` one at a time. [ListenBrainz export format](https://listenbrainz.readthedocs.io/en/latest/users/api/export.html)
- **Last.fm** accepts a CSV with artist, album, track and timestamp, with or without the header. [LastFM to CSV](https://benjaminbenben.com/2014/05/29/lastfm-to-csv/)
- **Spotify** accepts the audio JSON files from **Extended Streaming History**, such as `Streaming_History_Audio_*.json` or `endsong_*.json`. Choose each file separately. Squirmy estimates a play’s start by subtracting the listening duration from the end time. Rows without track metadata, such as podcasts, are ignored. [Spotify export details](https://support.spotify.com/sg-en/article/understanding-your-data/)

Matched listens can link to and play from your server's catalog. Unmatched listens stay in your private history and in your export, with no catalog entry created. If a listen has no duration, Squirmy uses the matched track's length when known and otherwise adds no listening time. Imports never scrobble. Uploading the same listens again from the same source keeps one copy. If an import fails partway through, any batches already processed remain in your history.

**Export history** downloads your recorded plays, including skips and unmatched imports, in JSON or CSV. The JSON preserves the original text of each entry. CSV fields that spreadsheet apps might treat as formulas are prefixed with an apostrophe.

## Music that is not on the server yet

With an [acquisition provider](../server/acquisition.md) connected, the server fetches music when someone who may fetch plays it: admins, and members an admin allowed to. For them it works like any streaming app, and nothing in the app says where a song's file is:

- Play anything. If it takes more than six seconds before you hear it, the play button and its row show the spinner the player uses for buffering, and the artist stays under the title; the same goes for a song that is slow to stream or that can't load while you are offline, and its time stays at the start instead of running. If it takes longer than eight seconds, the player says **Still loading…** instead. A seek made meanwhile is kept: the song starts there.
- The server fetches the playing song and the next five ahead of time. Songs waiting in the queue look like any other.
- A song the source doesn't have turns gray with **Not available** wherever it is listed, without the list moving. When its turn comes playback moves on to the next song it can play, and the player says so (**Skipped “…” — not available**; several in a row share one line that counts them, **Skipped 3 songs — not available**). A song you clicked by name (its row in a list, or in the queue) is different; playing a whole album from its menu's **Play** or **Shuffle** moves past a first song it can't have, as above: playback stays on it, paused, and says **Couldn't play "…"**, **It isn't available.**; press next to go on. When none of the songs left in the queue are available, playback stops and the player says it once, **None of the remaining songs are available**. If five songs in a row aren't available, playback pauses with **Several songs in a row aren't available**; press play to carry on.
- When the server can't fetch music at all right now (its source is down), playback pauses at the first song with one line, **Can't load music right now**, and why, and the songs that failed with it are not told on their own; press play to try again. A song that fails for another reason says **Couldn't play "…"**, **Skipped.**, and if three of those come in a row playback pauses the same way.
- When an admin has turned on **Allow pinning music in cache** in **Admin → Providers**, the song menu or an album or playlist’s **Play & more** menu offers **Keep in server cache** (and **Stop keeping in cache**) so the server keeps its files and never clears them when the cache reaches its limit.

For members who may not fetch, and on servers without a provider, music that is not on the server is gray and says **Not available**; an album that is partly there says how many of its songs are available.

## Adding music

**Add music** uploads album folders, files or zip archives from your computer, with progress for each file, **Pause** and **Cancel**. The server identifies what arrives and files it for everyone, and adds its albums to your library; the page follows each import to its albums and lists your recent imports. See [Adding music](../server/adding-music.md#uploading).

**Your uploads** (from **Add music**, the account menu, or **Settings → Library**) lists the albums you uploaded with their cover, songs, size and when they arrived. Open one to see its songs. **Delete album** (in its **⋯** menu) and the bin beside a song delete the files from the server, for everyone, after asking; it can't be undone. A scanned copy of the same song, or someone else's upload of it, stays. Admins have the same for everyone's uploads, and the inbox's, in **Admin → Uploads**, with **Uploaded by** to show one person's.

## Devices

Open **Devices** in the player or **Now Playing**. When another device or tab holds playback, **Now Playing** names it under the album or playlist title, even while paused. Open **Devices** to see a long name in full. If it says **None selected**, pick where to play under **Choose a device**. **No devices connected** means there are no devices available in the shared session.

**Listening on** or **Paused on** names the active device. Under **Play on another device**, choose **This browser** to move shared playback here or select another device to transfer playback there. Paused music stays paused. While another device plays, **Devices** stays highlighted and the controls, including volume, operate that device.

Other open tabs in this browser share an **Another tab** row. Devices with the same name have a short ID to tell them apart. Rename this browser in **Settings → Playback → This browser's name**. Only open, responsive devices appear. When the active device disconnects, **Reconnecting to …** appears for up to 20 seconds before playback pauses. Choose **Move shared playback here** to take over. See [Devices and transferring playback](../server/playback.md#devices-and-transferring-playback).

### Listening together

Open **Devices → Listen together** and show the QR code or choose **Copy link**. You can also find **Listen together** in the command palette. Anyone with the link can control the music, so share it with people you trust.

Guests see your **Library**, including private playlists. **Allow guests to edit library** starts on for each new session. Guests can save or remove music, pin items, create private playlists and edit songs in playlists you own. Changes stay in your Library after the session ends. Turn the switch off before sharing or at any time for view-only access. Everyone can still control playback and edit the queue.

Scan the code or open the link to join. You can start using the remote immediately. Choose **Set name** to put a name beside your additions to the queue, or keep your guest number. **Now Playing** controls the host's device. **Queue** lets you play, move and remove upcoming songs. In **Search**, find a song, album or artist and play it now, play it next or add it to the queue. Only the host's chosen device plays sound. If you're already signed in to Squirmy, your own queue stays separate.

Open the initials on the player bar to show the code again or see who's joined. **New link** replaces the link and QR code while keeping current guests connected. Removing a guest also replaces the link. **End session** disconnects everyone and keeps your music and queue in place. Guests can select their name and **Leave session** at any time. See [Listening together](../server/playback.md#listening-together) for details.

### Playing separately on one device

To have one tab play its own music while your other devices play something else (two people on one account, or two rooms), open **Devices** and choose **Play separately on this tab**. It happens at once: if this tab was playing it carries on and your other devices pause where they were; otherwise it starts from a paused copy of the queue. While it plays separately, the **Devices** button stays highlighted. Open it again to see:

- **Rejoin your other devices** clears this tab's queue and returns it to the shared session.
- **Bring this queue with me** replaces the shared queue with this tab's queue. It's available whenever this tab has a current or upcoming song, even if you've only added songs to **Next in queue**.

Other devices list a tab like this under **Playing separately**, with the song it plays, and playback can't be moved to it. Playing separately survives a reload; after a week away it plays with your other devices again. See [Devices and transferring playback](../server/playback.md#devices-and-transferring-playback).

If the browser refuses to start audio on its own (after a transfer or a reload), the player shows **Play** and a notice says "Your browser is holding back audio"; press play, or **Enable audio** in the notice. "Reconnecting to the server…" means the live connection dropped; it comes back by itself, and behind a proxy it usually means WebSockets are not passed through.

## Settings

Open **Settings** from the account menu or press Ctrl+, (⌘, on a Mac). Choose a section in the main pane. Use **Close** or Escape to go back to where you were.

- **Downloads** shows offline storage used and lets you remove saved songs and collections.
- **Playback**: the settings listed under [Playing music](#playing-music).
- **Library**: **Show all of this server’s music in your library**, **Show star ratings**, **Allow explicit content**, **Blocked artists** and, for people who may upload, **Your uploads**. Star ratings are off unless you turn them on: the heart is what keeps a song. With them on, a song's menu has **Rating**, from 5 stars down to 1 and **No rating**, and [custom mixes](#custom-mixes) can filter by **Rating**. Ratings are yours; Subsonic apps set and show the same ones. Blocking an artist (from an artist's **⋯** menu or any song or album menu) grays out and skips their songs everywhere—including queues, mixes, autoplay and offline downloads—keeps them out of mix artwork, and shows a **You’ve blocked this artist** banner with **Unblock artist** on their profile. Manage or unblock artists anytime under **Settings → Library → Blocked artists**. A song you blocked on its own (**Block song** in its menu) stays listed, grayed out, and its menu has **Unblock song**.
- **Appearance**: light or dark, and the color theme. See [Appearance and themes](#appearance-and-themes).
- **Account**: **Edit name** (for admins), **Change password**, **Log out** and **Delete account…**, which deletes your account after your password (or your username, for an account made by single sign-on) and, with two-factor authentication on, a code; see [Deleting accounts](../server/users.md#deleting-accounts). **Log out** works even when the server can't be reached: this browser signs out at once, sign-in says the server couldn't be reached, and the session ends on the server the next time the app reaches it. When your session ends some other way (your password was changed, or your account was turned off), sign-in says **Your session ended**.
- **Security**: two-factor authentication (**Turn on**, **New recovery codes**, **Turn off**), **Passkeys** (**Add passkey**, **Rename**, **Remove**; the sign-in page then offers **Sign in with a passkey**), the server's single sign-on (**Connect**, **Disconnect**; the sign-in page shows **Sign in with …** when the server has it), and **Where you're signed in**: every browser and app signed in to your account, with **Sign out** for one and **Sign out everywhere else**. See [Signing in and security](../server/authentication.md).
- **Scrobbling** has [ListenBrainz and Last.fm](../server/scrobbling.md), **Share listening activity** for Squirmy’s **Listening now**, and **Share what I’m listening to with other users on this server** for [Subsonic now playing](../server/subsonic.md#how-it-maps-onto-squirmy). Both sharing switches start off.
- **Listening history**: import listens from ListenBrainz, Last.fm or Spotify, and export every listen. See [Import or export listening history](#import-or-export-listening-history).
- **App passwords** for [Subsonic apps](../server/subsonic.md) and [scoped API tokens](../server/integrations.md#scoped-api-tokens).
- **Share links** lists the public links you made and lets you revoke them. See [Sharing music](./sharing.md).
- **Webhooks** sends personal playback and library events to [configured destinations](../server/integrations.md#webhooks).
- **About**: the server's name, version and address, and the main [keyboard shortcuts](./keyboard-shortcuts.md).

The expanded sidebar shows **Listening now** while other users on this server are sharing and playing music. If you turn on **Share listening activity**, signed-in users on the server can see your name, song, artist, and album while your connected player is playing. **Listening now** follows the viewer’s explicit content setting.

Each section has its own address, such as `/settings/appearance`. Opening a section directly and closing it takes you to Home.

## Appearance and themes

In **Settings → Appearance**, you can adjust the following options.

- **Theme**: **Light**, **Dark** or **System**, which follows your device between light and dark.
- **Density**: **Comfortable** (the default) or **Compact**, with shorter song rows and smaller album cards, so more fits on the screen. On a touch screen rows keep their size, so every song stays easy to tap.
- **Color theme** sets the accent on neutral surfaces. Choose **Squirmy** (purple), **Pulpo** (gray), **Ocean** (blue), **Forest** (green) or **Ember** (orange).
- **Single-key shortcuts** lets you turn off the letter and punctuation shortcuts, including Q, Y and /. Shortcuts with Ctrl or ⌘ still work.

They apply at once. They are kept in this browser, not in your account, so each browser and device has its own.

## Admin

Admins manage the server in the admin panel: choose **Admin panel** in the account menu, or under the sections of **Settings** (not on a phone). The bar at its top, titled **Admin**, links to the sections; when the window is too narrow for all of them, the rest are under **More** at its end. Each section has its own guide. The guides name them like **Admin → Library**.

| Section | Guide |
|---|---|
| **Library** | [Your library](../server/library.md) |
| **Uploads** | [Managing uploads](../server/adding-music.md#managing-uploads) |
| **Duplicates & quality** | [Comparing copies and bitrate](../server/library.md#duplicates-and-quality) |
| **File health** | [Checking audio files](../server/library.md#file-health) |
| **Review queue** | [The review queue and Fix match](../server/library.md#the-review-queue-and-fix-match) |
| **Organize** | [Organizing files](../server/organizing.md) |
| **Search index** | [The local search index](../server/metadata-and-privacy.md#the-local-search-index) |
| **Providers** | [Acquisition providers](../server/acquisition.md) |
| **Users** | [Users and access](../server/users.md) |
| **Server settings** | [Configuration](../server/configuration.md#server-settings) |
| **Sharing** | [Public share links](../server/sharing.md) |
| **Integrations** | [Webhooks, MQTT and API tokens](../server/integrations.md) |
| **Jobs** | [Troubleshooting](../server/troubleshooting.md#logs-and-the-jobs-page) |

The server's version is at the bottom of each admin page, in **Settings → About**, and on the sign-in page.

## Not there yet

- **A history page.** Recent listening is under **History** in the queue panel, and where you started it in Home's **Jump back in**.

See [keyboard shortcuts](./keyboard-shortcuts.md).
