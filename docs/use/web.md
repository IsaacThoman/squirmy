# The web app

The web app is served by your Squirmy server at its own address, such as `https://music.example.com`. Sign in, and it is your library, a player, and (for admins) the server's admin panel. This page is a short tour.

To open it like an app, install it from your browser (**Install** in Chrome or Edge, **Add to Dock** in Safari on a Mac, **Add to Home Screen** on a phone). It opens in a window of its own, with the Squirmy icon.

## Listen offline

Open Squirmy while online and signed in, then choose **Download for offline** from a song, album or playlist menu. The menu shows how many songs have been saved. A download arrow marks saved songs and completed collections. Only music available from the server can be downloaded, and lyrics are saved when available.

Open **Downloads** in the sidebar to play saved music. If you open Home without a connection, Squirmy goes straight to Downloads. Use **Settings → Downloads** to see the audio storage used, remove a song or collection, or clear all downloads. Albums and playlists are saved as snapshots. Removing a collection keeps any of its songs that are still in another download. Removing an individual song also removes its copy from downloaded collections.

Downloads and the offline app require HTTPS or localhost in a browser that supports service workers and local storage for offline files. Each browser profile and Squirmy account has its own downloads. Clearing the site's browser data also clears its downloads.

## Getting around

The sidebar has **Home**, **Search**, **Library**, the **Wantlist** (when your server has the Wantlist turned on) and **Add music** (for admins and people who may upload). Below them are your **Playlists**, with **Liked Songs** first. The **+** next to Playlists makes a **Playlist** or a [**Smart playlist**](#smart-playlists), and the **Playlists** heading opens the page with all of them. A smart playlist has a small sparkle after its name. Right-click a playlist to **Play** it.

The button with your name, at the foot of the sidebar, opens the account menu: **Settings**, **Admin panel** (for admins) and **Log out**.

The sidebar changes shape, and this browser remembers how you left it:

- **Fold it** to a rail of icons with **Close sidebar**, the button at its top. The rail keeps the pages, Liked Songs and your playlists (as their covers, named when you point at them) and the account menu. The logo at the top of the rail opens it again (**Open sidebar**). Ctrl+B (⌘B on a Mac) does both.
- **Resize it** by dragging its right edge. Dragging far enough to the left folds it, and a double click on the edge brings back the default width.
- **On a phone**, or in a window narrower than 768 pixels, the sidebar is a drawer. Open it with the button at the top left of the page. It closes when you pick something, tap outside it or press Escape.

Most pages have a bar across the top with the page's name and, on some, links to its sections and controls such as sorting. The bar stays in place while the page scrolls. **Back** and **Forward** return to where each page was scrolled, and each row that scrolls sideways (such as Home's **Recently played**) to where it was; a link opens its page at the top. Album, artist and playlist pages and Liked Songs start with their artwork instead.

- **Home** is made of your own listening and the server's music; see [Home](#home). **See all** on **New on this server** opens [On this server](#on-this-server). With nothing to show yet it says how to start: **Find music** opens the search page when the server can fetch music for you, and admins get **Add a music folder**, which opens **Admin → Library**.
- **Library** is one page holding [your library](#your-library). Chips across the top choose what it shows (the iOS app chooses them from its **Library** title instead): **All** (Liked Songs, your playlists, albums and artists together in one grid), **Playlists**, **Albums**, **Artists** or **Songs**. On a phone they wrap under the page's title. **All** opens in **Recently played**: what you last [started playing from or added](#what-counts-as-played) comes first, then everything else, most recently added first. It can also be sorted by **Recently added**, **Title**, **Artist** (an artist leads its own albums, a playlist goes by its owner) or **Year** (albums by year, then the rest by title). On **All**, right-click an album, artist, playlist or Liked Songs, or open its **⋯** menu, and choose **Pin to top**: it stays at the top whatever the sort, most recently pinned first, with a pin before its subtitle, on all your devices. **Unpin** puts it back in its place. You can pin up to 50, and a pinned album or artist you remove from your library stops showing. Sort albums by **Recently added**, **Title**, **Artist** or **Year** and songs by the first three; artists are listed by name. A sort other than the chip's own is kept in the page's address, not remembered. Switch between a grid and a list, and use **Find in your library** to search it. A genre chosen in Search stays on **All** (which then lists only the albums of that genre), **Albums** and **Songs** (songs from albums of that genre) until you remove it. If the library, albums, artists or songs fail to load, the page says so where they would be, with **Try again**, and keeps the chips and whatever else loaded. An album none of whose songs would play for you says **Not available** under its title. **Library** in the sidebar always opens on **All**; the page remembers the layout you chose in this browser, and loads more as you scroll. If the next part does not load, the list stops there with **Try again** rather than asking over and over; Liked Songs and an artist's releases do the same. Old links to the Albums, Artists, Songs and Playlists pages open Library on that chip.
- **Album, artist and playlist pages** let you play a song from its row. To play a whole album, playlist or Liked Songs, use **Play** or **Shuffle** in its **⋯** menu. Artist pages start with the artist's top songs, then list each release once, a row per kind (Albums, Mixtapes, EPs, Singles, Live albums, Compilations, Soundtracks), with releases by other artists that feature them under **Appears on**; **See all** opens every release of a row. Under the artist's name is what tells them apart from others of that name ("1960s British band"). A big artist opened for the first time shows its releases at once and says **Loading discography…** while the rest comes in. The biography comes last, three lines of it until **More** shows the rest. They can start a radio when something by the artist plays for you (for someone who may fetch music, that includes what the server can fetch). An album page shows its cover, title and artist at once. The whole page, songs and all, sits on the cover's colors, made more colorful and kept dark (light in light appearance) so its words read; they stay put while the page scrolls, and its words, hearts and buttons turn white (black in light appearance) in place of your color theme's, as on the iPhone. Playlists, mixes (**Made for you** and **Similar songs**) and Liked Songs look the same: a playlist or a mix takes its first cover's colors, or its tile's when it has none, and Liked Songs takes its tile's, your color theme's. Going from one of these pages to another, their colors fade from one to the next, and to your theme's when you leave; under your system's reduced-motion setting they change at once. Beside the cover are the genre and year, then the format of the version that plays (**FLAC**, or a lossy album's codec and bitrate, such as **MP3 320kbps**), then the number of songs and how long they last. When the server is still looking up its songs, the list fills in a moment later. If the songs take more than a minute, the page says so and offers **Check again**; an album whose songs the server doesn't know says **No songs listed**. Below the songs come the release date (shown as precisely as it is known: a year, a month or a day) and the label, then what is written about the album, then **Other versions** of the album (deluxe, remastered or live editions), **More by** its artist, and **Similar songs**: the first songs of the album's Similar songs mix, in columns you scroll sideways. A song there plays the whole mix from that song, and **See all** opens the mix. The artist page lists an album once, as its standard edition; its deluxe and other editions are under **Other versions** on the album page, and the deluxe's page lists the standard edition there.
- **Playlists** you own can be renamed, made public or private, reordered by dragging or with **Move up** and **Move down**, and deleted. Deleting a playlist removes no songs from your library or your other playlists. Adding songs that are already in a playlist asks first: **Add anyway** adds them again, **Skip** adds only the others. If the playlist can't be checked for them, nothing is added and the menu entry says so, to try again. When **New playlist** makes the playlist but its songs don't go in, the dialog says so and stays open: **Create** again adds them to the playlist it made, not to a second one. A playlist holds up to 10,000 songs, and you can have up to 1,000 playlists. Over a playlist's songs, **Find in playlist** lists only those whose title, artist or album has every word you type, and **Sort** lists them by **Title**, **Artist**, **Album**, **Recently added** or **Length** instead of their **Custom order**. Neither changes the playlist: playing a song plays the songs as they are listed, and songs are dragged into place only in **Custom order** with nothing typed. The header still counts every song.

On an album, tracks of the same work appear under its title, with movement numbers and names when available. Select **Credits** in a track's **⋯** menu to see contributors and open their artist pages. An **E** marks explicit tracks. An artist's **Composed / Produced** section lists tracks they worked on without a performance credit.

### Organizing and sharing playlists

- **Collaborators.** Open a playlist you own, choose **⋯ → Collaborators**, and pick an account on your server. **Can edit songs** lets that person add, remove and reorder songs. **Add only** lets them add songs. An invitation gives immediate access, including to a private playlist. The playlist shows who added each song. You can change someone’s permission or remove them in the same dialog.
- **Folders.** In the sidebar’s **+** menu, choose **Playlist folder**, or use **New folder** under **Library → Playlists**. Drag a playlist you own onto a folder in either place. You can also choose **⋯ → Move to folder** on the playlist. Folders are personal. Deleting one sends its playlists back to the top level.
- **Covers.** Choose **⋯ → Change cover** as the playlist owner to upload an image or switch back to the automatic album collage.
- **Duplicates.** Choose **⋯ → Remove duplicates** to keep the first copy of each recording. Turn on **Include other editions** to also match songs by artist and title after removing edition labels such as “Remastered”. A live version or remix with its own title stays separate.
- **Import.** Use **Import playlist** in the sidebar’s **+** menu or under **Library → Playlists**. Choose a UTF-8 M3U, M3U8, XSPF, text file with one `Artist - Title` per line, or a Spotify [Exportify CSV](https://github.com/watsonbox/exportify#export-format) with English column headings. Squirmy creates a playlist from the catalog matches in file order and lists the missing or ambiguous entries with their line numbers. Locations are matched to files already indexed on your server. Location URLs are never fetched.
- **Export.** Open **⋯ → Export playlist** to download M3U8, XSPF or JSON. The files carry track metadata and paths relative to the root holding each file. To play an export in a file-based player, its paths need to resolve from the music root on that device. Songs without a library file carry metadata only.

### Smart playlists

A smart playlist is a playlist made of rules instead of songs you add: "jazz from the 70s", "songs I liked but haven't played in three months", "the 50 most played". Its songs are found again every time it opens, so it keeps up as music arrives, as you heart songs and as you play them. Make one with the **+** next to Playlists (**Smart playlist**) or **New smart playlist** on the Library's **Playlists** chip.

- **Songs from** is **Your library** or **All music on this server**. Only songs with a file on the server are listed, so everything in a smart playlist plays.
- Each rule tests one thing: **Title**, **Artist**, **Album artist**, **Album**, **Genre** or **Format** (contains, doesn't contain, is, is not; capitals and accents don't matter, so "beyonce" finds Beyoncé), **Year**, **Length** (in minutes), **Plays**, **Bitrate** or **Sample rate** (is, is not, more or less than, between), **Decade**, **Date added** or **Last played** (in or not in the last so many days, weeks, months or years, before a day, or on or after it), **Liked** and **Lossless** (yes or no). **Rating** is there too when you [show star ratings](#settings). Plays, last played, likes and ratings are yours.
- **Match all** or **any** of the rules. **Add group** adds a box of rules with its own all or any, for "jazz, and from the 60s or the 70s".
- **Order** is **Random**, **Most played**, **Least played**, **Recently added**, **Recently played**, **Title**, **Artist** or **Year**, and **Limit** keeps the first so many songs (up to 10,000). Random is shuffled once a day, so a limited random playlist is a fresh pick each day.
- While you edit, the dialog counts the songs the rules find. A rule left unfinished is marked when you press **Create** or **Save**.

A smart playlist plays and shuffles from its **⋯** menu like any playlist. Its songs can't be dragged, moved or removed by hand, and songs can't be added to it, so it isn't offered in **Add to playlist**. **Edit rules** in its **⋯** menu changes its name, rules and whether it's public. A public smart playlist shows everyone the songs your rules find in *your* library and plays. In Subsonic apps it is a read-only playlist, and in the iOS and Apple TV apps it opens and plays like the others (its rules are edited on the web).

## Home

Home shows the rows the server sends, in its order. A row with nothing in it is left out. New listeners can start with **Stations** and **New on this server**.

- **Jump back in**: the albums, playlists, artists, **Liked Songs**, mixes and radios you last played from, newest first, each once. A song played from Search, Home or your history counts for its album; songs a radio or a mix played count for the radio or the mix. Playing a radio's card starts that radio again.
- **Stations** plays radio by mood, decade, or **Deep cuts**, which favors less-played songs and overlooked tracks from saved artists. Select a station to start it. Its card shows the opening song’s album cover when available. Home only shows stations with music you can play.
- **Made for you**: up to six mixes, each a few artists you play that belong together (by their genres, by similar-artist data, by what you play in the same sittings, and by how alike they sound once the server has [analysed](../server/sonic-analysis.md#how-mixes-use-it) them), with your favourite songs by them and songs like them, ordered so tempo, key and energy flow from one song to the next. They are named after their slot and their leading genres, such as **Mix 1 · Indie Folk, Folk**, and made again each morning, so a mix stays the same all day. Open one for its page: **⋯** plays it, shuffles it, queues it or adds it to a playlist (a mix changes every day; a playlist made from it does not). Mixes need some listening first; until then the row is not there.
- **Because you listened to** an artist you played a lot this month: similar artists with music on your server.
- **Your top artists**: the artists you played most over the past 30 days.
- **Rediscover**: songs you played a lot six months to two years ago and not in the past 90 days.
- **Most played**: your most played songs of the past 90 days.
- **Your playlists**, **New releases** by artists you saved or who are credited on albums in your library, **New on this server** (the albums most recently added to the server, whoever added them) and your [wantlist](./wantlist.md) (when it is turned on).

From **Made for you** to **Most played**, the rows that hold what you usually play at this time of day (morning, afternoon, evening or night, where your device is) come first, and so does that mix within **Made for you**. Nothing on the page says so. Only plays that reached half the song or four minutes count towards mixes, top artists, Rediscover and Most played ([Listening history](../server/playback.md#listening-history)).

## Search

**Search** in the sidebar opens the search page, with the search field in the bar at its top. Results come as you type, as one list with every kind mixed: artists (with round pictures), albums, songs, your playlists and public playlists from other listeners, each row saying what it is and who made it ("Song · MGMT"). The music catalog includes titles beyond the files on your server. When it is slow, matches from your server appear first and catalog matches join them when ready.

- The list is ordered by how well each name matches what you typed and how well known it is: for "tate", Tate McRae comes before an artist named exactly TATE whom few people listen to, but an artist named exactly as you typed still comes before another artist's songs that only share part of a name. Music in your library, and what you play and like, rank higher.
- **All**, **Songs**, **Albums**, **Artists**, **Playlists**, **Lyrics** and **Credits** above the list narrow it to one kind. A narrowed list goes on as you scroll (or with **Show more**). If the next part does not load, the list ends with **More results didn’t load** and **Try again**, keeping what it already shows.
- Try a song title with its artist or album, such as “Radiohead Karma Police” or “Karma Police OK Computer”. A misspelling can still find a name, including names written in Japanese, Korean, Cyrillic, Greek and Arabic.
- **Lyrics** looks through the lyrics already stored for music on your server. Matching songs show an excerpt, the closest to the words you typed first: a line typed nearly word for word comes before songs that only share some of its words. On **All** (and **Songs**), songs whose lyrics hold most of a line you typed are listed among the other songs, ranked with them; a title that is what you typed still comes first.
- **Credits** looks for songs with a matching composer or producer in their stored credits. Each match shows the person's role and name.
- Narrow the music on your server with **Audio quality**, **Release decade** and **Liked only**. **Lossless** requires a present lossless file. **Hi-res** requires a lossless file above 16 bits or 48 kHz. Albums and artists qualify when they have a matching file. The decade comes from the album's release year, and **Liked only** uses your own hearts.
- Click an artist, album or playlist to open it. Click a song to play it on its own: the other songs found are not queued, so when it ends **Autoplay** goes on with similar music (when it is on; otherwise playback stops). A song that cannot be played opens its album instead. The search box (Ctrl+K or ⌘K) plays a song the same way.
- Every row has its menu, from the **⋯** button or a right-click (on a touch screen, tap **⋯**, or hold the row; a swipe that starts on **⋯** scrolls instead): a song's is the one it has everywhere; an album's plays it, queues it, adds it to a playlist, saves it to your library (or removes it) and goes to its artist; an artist's starts a radio and saves the artist to your library (or removes it).
- Music that plays looks the same whether its file is on your server or not. What you cannot play is gray, sits lower in the list and says **Not available**; when your server has the Wantlist turned on, you can add it to your [wantlist](./wantlist.md) from its menu.
- **Enter** in the search field opens or plays the best match. ↓ moves from the field into the results, and ↓ and ↑ move from row to row (↑ from the first row goes back to the field); **Enter** opens or plays the row you are on, and Tab reaches its heart and **⋯** button.
- While you type on, the last results stay up, faded, until the new ones arrive; faded results cannot be opened. Results for a different search, or for another filter, never stand in. Your server's own music answers at once; the catalog search (Deezer by default, or the [local search index](../server/metadata-and-privacy.md#the-local-search-index)) takes a moment longer, so the list waits briefly for it, then shows what it has with a spinner at its end. If the catalog cannot be searched, the page says **Couldn’t search the catalog**, with **Try again**, above your server's music (or says that nothing on your server matches) rather than "No results"; the search box says so too. If neither can be searched, the page and the search box say so, with **Try again**.
- What you typed and the filters you chose are in the address, so **Back** from an album or artist returns to the same results, scrolled where you left them.

Before you type, **Recently viewed** shows results you opened or played from Search. Use **×** beside a result to remove it, or **Clear all** to clear the list. A browse-by-genre tile opens that genre's page: a **Recommended** row of albums of the genre that are new to you (not in your library and not played), mostly by artists like the ones you play in it whom you haven't heard yet, then your own albums of the genre (**See all** opens them in your library). Only albums you can play are picked, which includes music the server fetches when you play it if you're allowed to request music. With neither, the page says what it is for. Recently viewed results are kept in this browser for your account.

Album, artist, playlist (Liked Songs too) and mix pages show a **Back to** breadcrumb when opened from another browsing page. **Back to Search** restores the same query, filters, and scroll position.

### Search and commands

Ctrl+K (⌘K on a Mac), Ctrl+F (⌘F) or **/** opens a search box over whatever page you are on. It searches as you type and lists the first ten results of the search page, in the same order and drawn the same way. It also runs commands, so most of the app is a few keys away.

- Move through the results with ↑ and ↓ and press Enter, or click one. An artist, album or playlist opens; a song plays, followed by the other songs found. A song that cannot be played opens its album instead.
- After the music it finds, it lists the best few **Commands and places** that match what you typed, by a few of their letters in order: `shuf` finds **Turn on shuffle**, `lyr` **Show lyrics**. Start with **>** (`>next`) to list commands alone.
- The commands play or pause, go to the next or previous song, turn shuffle, repeat and Autoplay on or off, mute, save the song playing to your library, start a radio from it, open a **Similar to** mix for it or its album, [share](./sharing.md) it, go to its album or artists, show or hide the queue and the lyrics, open Now Playing, [pop out the player](#the-pop-out-player), move playback to another of your devices, set or turn off the sleep timer (when your server has one), clear the queue, start a new playlist, fold the sidebar, open Settings (or one of its sections) and list the keyboard shortcuts. Each says what it would do now (**Pause** while music plays), with its key beside it.
- The last row, **See all results for "…"**, opens the search page with what you typed. It stays below the results, in sight however many there are.
- With nothing typed, the box lists places to go (the pages of the sidebar, **Playlists**, **Liked Songs**, today's [mixes](#home) and, for admins, **Admin panel**), then every command.
- Escape closes it, and the keyboard is back where it was before you opened it. A second Ctrl+F (⌘F) while it is open is the browser's own Find.

## Playing music

Click a song, use **Play** in an album’s menu, or press **Play** on a playlist or Liked Songs. The player bar along the bottom has the transport, the seek bar, volume, the heart (**Save to library**), **Lyrics**, **Queue** and **Devices**. In a narrower window the volume, and then **Now Playing**, move behind **More player controls** (**⋯**); on a tablet the transport gets a row of its own under the song, so the title and credit keep their room. A credit cut short shows whole when you point at it. **Queue** opens the queue in a panel beside the page; in a window narrower than 1280 pixels the panel floats over the page's right side, dims the rest of the app and keeps the keyboard inside it; click outside it or press Escape to close it. Closing the queue puts focus back on **Queue**. Scroll down over the player bar, click its artwork or click the up chevron to slide **Now Playing** into full screen. Scroll up over the artwork or controls, or click the down chevron, to return to the bar. Lyrics and the queue fade in and out within Now Playing and scroll within their own panes. Now Playing reopens on the pane you last selected. Switching between them keeps the artwork in place on a wide screen. The transitions follow your reduced-motion preference. Synced lyrics follow the song, and clicking a line jumps to it. From the keyboard, Tab reaches the player's controls before the lyrics or the queue; the synced lyrics are one stop, where the arrow keys move through the lines and Enter jumps to one.

Under the song, the player says what happened to playback: a song that was skipped, why playback stopped, a radio starting (**Starting radio…**) or one that could not start, an album or playlist that did not load to play, **Couldn’t load the whole list** when only part of a long list (Liked Songs, your songs) loaded to play (it plays what did), a device you could not move playback to, and **History cleared**. It is read out by screen readers. A note about one song goes away after a few seconds; one about a stop stays until playback carries on.

**Playback speed.** In Now Playing, open **⋯ → Playback speed** and choose 0.5× to 2×. When playback speed differs from 1×, the player bar shows a pill for the current speed; click it to change or reset it.

**Sleep timer**: the moon button in Now Playing, beside **Lyrics** and **Queue**, stops playback after 5 to 60 minutes, at the **End of song**, or at the **End of album** (or playlist, or queue). The one set has a check mark, and **Turn off timer** cancels it. While one is set the moon is highlighted, and the player bar shows a moon with the time left (or what it waits for); click it for the same menu. The music fades out over the last ten seconds. The timer is your session's: it stops whichever device plays. See [Sleep timer](../server/playback.md#sleep-timer).

**Now Playing**, and **Full screen**, sit on the cover's colors across the whole screen, kept dark (light in light appearance) as on an album page, with everything on them in white (or black): the queue, the lyrics, the controls and the switches, where your color theme's color would be. The colors turn slowly while the music plays and fade into the next song's colors when it changes. They stand still while the music is paused, and under your system's reduced-motion setting. Covers in the player fade from one song to the next.

**Full screen** (the button at the top of **Now Playing**, or **F**) is a lean-back view for watching from across the room or on a TV: the cover large, the lyrics beside it when the song has some, and the controls under them. While the music plays and nothing is touched, the controls and the pointer fade away after a few seconds; any key, pointer move or tap brings them back. A key that only brings them back does nothing else. On the screen itself Enter or Space plays and pauses, ← and → seek, and ↑ and ↓ change the volume; Tab goes to the controls, where ← and → move from button to button. **Exit full screen**, Escape or **F** leaves it, and **Q** or **Y** leaves it for Now Playing's queue or lyrics. A right-click on the cover opens the song's menu, as in Now Playing. A browser that cannot fill the screen (some TV browsers) fills its window instead.

**Gapless playback.** In Chrome, Edge and other browsers built on Chromium, one song runs into the next with nothing between them, so a live album or a DJ mix plays as one piece, in a background tab too. The browser gets each song in a form it can join exactly to the one before (repackaged, or converted when the browser can't play the file; see [Fragmented MP4](../server/playback.md#fragmented-mp4)), so **Track info** says, for example, **FLAC in fragmented MP4**. Firefox and Safari play songs one after another, with a short gap at each change.

On a phone the player is a small bar at the bottom with the song, **Devices** and play or pause. Tap it for **Now Playing**, which is where the queue and the lyrics are. Before anything plays the bar says **Nothing playing** and still has **Devices**, so you can choose where the first song plays.

On a touch screen every button and link has at least 44 pixels each way to press, about a fingertip. Tap a song to play it, and tap an album's or playlist's artwork to open it; its page has **Play**. With a mouse, double-click a song, or use the play button that appears over its number or artwork.

When something does not load (a page, a panel of **Settings** or **Admin**, the lyrics), it says so where it would be, with **Try again**; the rest of the screen keeps working.

Nothing pops up over the page to say what happened. What you change shows where you changed it: a filled heart, a playlist in the sidebar, a song gone from a list. Where nothing else would show it, the control says so for a moment: a menu entry reads **Added to queue** or **Added to "Road Trip"** before the menu closes, a playlist in the sidebar reads **Added** after you drop songs on it, and a field that saves as you leave it says **Saved**. When the server refuses something, it says so in the same place: beside the heart (**Couldn't save. Try again.**, and the heart goes back), on the menu entry, under the form or the setting, or in a confirmation. News about playback (a song skipped, playback stopped, a device you could not move to, **History cleared**) is on the line under the song in the player. So are your queue edits: removing a song, adding songs (dropped between two songs of the queue too) and clearing the queue say what they did for a few seconds, with **Undo**, which puts the queue back from any of your devices' edits since. Anything that can't be undone, such as deleting a playlist or clearing the history, asks first.

- **The song playing, in another list**: click it (or its play button) to start it again from that list, which then plays after it. **Continue from here**, left of its heart and first in its menu, makes that list what plays next without stopping the song.
- **Song menus** (right-click or the **⋯** button): **Play next**, **Add to queue**, **Add to playlist** (or **New playlist…**), **Start radio**, **Similar songs**, **Save to library** or **Remove from library** (the same as the song's heart), **Go to album** (not on the album's own page), **Go to** each of its artists, **Block song** (or **Unblock song**), **Block artist**, and **Add to Wantlist** for music that is not available (when the Wantlist is turned on). A blocked song stays where it is listed, grayed out (**Song blocked**), and is skipped wherever it would play: albums, playlists, the queue, radio, shuffle and autoplay. You can also drag songs onto a playlist, or onto Liked Songs (which saves them), in the sidebar. Tab reaches the album and artist links in a song's row; a link the row cuts short is left out, and the menu goes to it instead. On a touch screen the menu starts with the song's whole title and artists, which a narrow row cuts short. The song playing has the same menu, from the **⋯** beside its heart in **Now Playing**, and so does every song in the queue; there it also has **Track info**.
- **Format and Track info.** Under the seek bar in **Now Playing** and in full screen, between the times, a small pill names the format the device playing receives: the codec of a lossless stream (**FLAC**, **ALAC**), or a lossy one's codec and bitrate (**AAC 256kbps**, **MP3 320kbps**). A song converted on its way shows what it was converted to. Click it, or choose **Track info** in the song's menu, for the song's file (format, sample rate, bit depth, bitrate, channels and size), how it reaches the device (**Original file**, or **Transcoded to …** and why: your streaming quality setting, or a device that can't play the format), the volume normalization applied, and which device is playing. While you control another device, it shows what that device plays. When the server has more than one copy of the song, **Versions** lists them, marks the one **Playing**, and lets you pick which copy this song plays from (or **Automatic**); the pick plays from the next time the song starts. See [Seeing what plays](../server/playback.md#seeing-what-plays).
- **Versions of an album.** When the server has more than one copy of an album (an LP rip and a remaster, or a FLAC and an MP3 copy), its page has **N versions** beside the **⋯**. The menu lists each edition with its quality, songs, label and catalogue number; pick the one that plays by default for you, on every device, or **Automatic** for the best copy of each song. See [Several copies of one album](../server/library.md#several-copies-of-one-album).
- **Lyrics**: in **Now Playing**, synced lyrics follow the song, the line being sung bright and the others dim. Click a line to go there. When the lyrics time each word (from an Enhanced LRC or TTML file), the line lights word by word as it is sung. Use **Translation** and **Romanization** to show or hide the available text beneath each line. The server can read these from TTML, from LRC lines with the same timestamp, and from matching `.trans.lrc` and `.rom.lrc` files.
- **Album menus** (right-click a card or open its **⋯**, or the **⋯** in an album's header): **Play** and **Shuffle**, **Similar songs**, **Play next**, **Add to queue**, **Add to playlist**, **Save to library** or **Remove from library**, and **Go to** each of its artists. **Add to playlist** waits until the album's songs are known.
- **Similar songs** opens a **Similar to** mix without changing what’s playing. It holds up to 50 songs and refreshes at most once a day (UTC). A song mix starts with that song. An album mix starts with the album’s best-known song, followed by similar songs from other albums. Use the mix’s **⋯** menu to play, shuffle, queue or save its songs to a playlist.
- **Other menus.** Right-click (or hold, on a touch screen) an artist's card to start a radio from it, save it to your library or go to it; a playlist's card to play it, queue it, add its songs to another playlist, [share](./sharing.md) it or open it; a radio's card in **Jump back in** to start it again or go to its artist or album (a radio's songs are picked as it starts, so its card is not dragged); the song in the player bar, or the artwork or title in **Now Playing**, for that song's menu; and any song in the queue for its menu.
- **Queue**: laid out as in the iOS app. It opens on the song playing, with the **History** above it (scroll up to see it, oldest first), the **Shuffle**, **Repeat** and **Autoplay** toggles under it, then **Next in queue** (the songs you added with **Play next** or **Add to queue**, while there are any), **Next from:** the album or playlist playing, and the Autoplay suggestions. Each list's heading stays at the top while you scroll through it. Click a song coming up to jump to it (the songs above it are skipped, except those you added yourself); drag the song row to reorder it within its list (press and hold on a touchscreen), or focus the song and use the arrow keys. Songs dragged onto the queue join **Next in queue** where the line shows. A song's **⋯** opens its menu; for a song in **Next in queue**, **Play next** and **Move to end** move it rather than adding it again, and for a song of **Next from** or an Autoplay suggestion, **Play next** and **Add to queue** move it into **Next in queue**. Drag near the top or bottom to scroll the list; remove songs; **Clear** **Next in queue**, or the history (it asks first: a cleared history can't be brought back). How Previous, Shuffle and Repeat treat the list a song was played from is in [The queue](../server/playback.md#the-queue). The queue holds up to 10,000 songs; adding more than fit does nothing. **Autoplay** keeps music going with similar songs when the queue runs out: the same artist, artists like it, and the same genre and era, favoring what you like. If you may fetch music, that includes songs the server doesn't have yet.
- **Your settings** in **Settings → Playback**: **Volume normalization**, **Target loudness** (while normalization is on; see [Loudness normalization](../server/playback.md#loudness-normalization)), **Streaming quality**, **Adaptive quality** (on by default), **Cellular quality** (for the iOS app), and **This browser's name**. With adaptive quality on, repeated stalls lower the quality of upcoming streams. After three songs stream without a stall, playback tries the next higher tier up to your chosen quality. Reconnecting restores your chosen quality. See [Playback](../server/playback.md).
- **Sound in this browser**, also in **Settings → Playback**, kept in this browser rather than your account, since it belongs to the speakers or headphones in front of it:
  - **Crossfade**: Off, or 2 to 12 seconds over which each song fades into the next. The songs of an album you play in order still follow each other without a gap, and a song you skip to starts at once. A song shorter than twice the setting fades over half its length. Silence at the end of a song and at the start of the next is skipped, for songs the server has [analysed](../server/sonic-analysis.md#how-crossfades-use-it).
  - **Smart transitions** (with a crossfade on; off by default): each fade lasts as long as the outgoing song's ending or the next song's intro, whichever is longer, within the crossfade's length. A song that fades out is blended over its fade-out, one that ends abruptly is cut close to the next. When both beat grids are known and tempos are close, the fade start can move by up to half a beat to line up the first incoming beat.
  - **Equalizer**: **Off**, **Bass boost**, **Bass reducer**, **Treble boost**, **Vocal**, **Late night** (fuller lows and highs for listening quietly) or **Custom**, the same presets and curves as the iOS app's. Any choice other than Off shows its ten bands, 31 Hz to 16 kHz, ±12 dB; moving one makes the setting Custom. Boosts come with an equal cut in level, so loud songs don't distort.
  - **Output** (Chrome and Edge): the speakers or headphones to play through, whatever the system's output is. The browser names its devices only to sites that may use the microphone, so **Choose a device** asks once; Squirmy turns the microphone off at once and records nothing. If the device is unplugged, music plays through the system's output until it is back.
  - **A limiter.** With normalization on, quiet songs are turned up to the target loudness, and a true-peak limiter keeps their loudest moments from distorting. It needs a secure connection (HTTPS, or `localhost`): over plain HTTP the browser has no limiter, so songs are only ever turned down.
- **Settings → Library** has **Show all of this server’s music in your library** (see [Your library](#your-library)), **Allow explicit content** (see [Explicit content](#explicit-content)) and, for people who may upload, a link to **Your uploads**.

### Explicit content

**Settings → Library → Allow explicit content** is on unless you turn it off. Off, songs marked explicit show gray with their **E** badge and say **Explicit content is off**, and they don't play on any of your devices: Play, Shuffle and the queue skip them, radio and Autoplay leave them out, and search, Home's **Most played** and **Rediscover**, your mixes and [Subsonic apps](../server/subsonic.md) don't show them. Where the server knows a clean version of an explicit song (the same song by the same artist, marked clean by its file or by Deezer), the album page shows the clean version in its place, and it plays instead. A song is explicit when its file's advisory tag says so, or when Deezer does. Songs with no advisory from either play.

An admin can turn explicit content off for your account (see [Users and access](../server/users.md#explicit-content)). The switch then shows off and can't be changed, and it says that an admin turned it off.

### Working with many songs

In an album, a playlist, a mix, Liked Songs, an artist's top songs, your songs, the songs found by Search (in its Credits matches too) and the queue's songs coming up, you can pick several songs and act on them at once, as in a desktop music app:

- With a mouse, click a song to pick it, Ctrl-click (⌘-click on a Mac) to add one or take it out, and Shift-click to pick every song between. Double-click still plays. On the search page and in the queue a click plays a song, so there you pick with Ctrl-click (⌘-click) and Shift-click. From the keyboard, ↑ and ↓ move between songs, Shift with them picks, Ctrl+A (⌘A) picks the whole list and Escape lets go. Pressing anywhere else on the page lets go too. A screen reader hears how many songs are picked.
- A bar at the bottom of the list says how many songs are picked and has **Play**, **Play next**, **Add to queue**, **Save to library** (or **Remove from library**, when they are all saved), **Add to playlist**, **Go to album** (for one song) and, in a playlist you own (not a [smart one](#smart-playlists)), **Remove from playlist**; **⋯** has the same. Picking also works while a playlist is [sorted or searched](#getting-around); a song that **Find in playlist** no longer lists is no longer picked. In the queue the bar has **Move to top**, **Move to end**, **Save to library**, **Add to playlist** and **Remove from queue**. Each button says what it did for a moment (**Added to queue**), and a refusal is said in the bar. Right-click one of the picked songs for the same menu.
- Drag the picked songs (or one song, or an album's, playlist's or mix's card) onto a playlist in the sidebar to add them, onto **Liked Songs** to save them, into the queue to put them where the line shows, or onto the player bar to play them next. The player bar says **Drop to play next** while they are over it, and **Playing next** once they are in. A playlist you own is still reordered by dragging one song within it.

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
| Ctrl+B | Fold the sidebar |
| Ctrl+, | Settings |
| ? | Every shortcut |

None of the single keys work while you type in a field or a menu is open. All of them, and where each works, are in [keyboard shortcuts](./keyboard-shortcuts.md).

## Your library

Your library is what you saved with the heart, the music you uploaded, and your playlists. Only you add to it, and only with the heart (an upload hearts its albums for you when it finishes): playing or downloading music never does. The rest of the music on your server is shared by everyone: it is on Home and in [On this server](#on-this-server), search finds it, and it plays, but it is not in your library until you heart it.

To have all of the server's music in your library as well, turn on **Settings → Library → Show all of this server’s music in your library**. It is off unless you turn it on; libraries used to hold all of it, so after this change a library holds only what its owner hearted and uploaded until they turn it on.

- **The heart** is on every song (in lists, search results, the queue and its history, at any window size; a narrow row cuts the title short and drops the album, date added and length before it), in an album's and an artist's header, in the player bar and in **Now Playing**. It saves the song, album or artist to your library at once; if the server refuses, the heart goes back and says **Couldn't save. Try again.** beside itself for a few seconds. A song you save is in **Liked Songs** and under **Songs**; an album under **Albums**, with its songs; an artist under **Artists**. When the server can fetch music for you, it fetches anything an album or song is missing behind it. Click the heart again to remove it; your playlists and history keep it.
- Menus have **Save to library** or **Remove from library**, which does the same as the heart.
- With **Show all of this server’s music in your library** on, music on your server is in your library whether or not you heart it, and its heart shows only your own save.

Until you save something, **All** shows Liked Songs alone.

## On this server

**On this server** lists all of the server's music, whatever is in your library: what was scanned from its folders, uploaded or dropped in its inbox (not music fetched only because someone played it). Open it from **See all** on Home's **New on this server**, or from an empty library's **Browse this server**. It is the Library's view with **Albums**, **Artists** and **Songs** chips, the same sorts, grid or list, genre and **Find on this server**, and no pins or playlists.

### What counts as played

Library's **Recently played** follows what you start playing from and what you add, on any of your devices, and moves on your other open devices as you play:

- A collection is played when you play a song on its page, or use **Play** or **Shuffle** in an album’s, a playlist’s or Liked Songs’ **⋯** menu. Playing an album or playlist from its card counts too, as does playing one of an artist’s Top songs.
- A song started from Search, Home, a radio or your history counts for none of them, not even its album, because you didn't start it from there.
- Playback that goes on by itself (the next song, Autoplay), **Next**, **Previous**, and resuming after a pause change nothing.
- Adding something counts too: an album or artist you heart, Liked Songs when you heart a song, a playlist you create, and an album you upload go to the top. Taking a heart back with Undo puts it back where it was, and hearting something already in your library doesn't move it.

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

- Play anything. Until you hear it, the play button and its row show the spinner the player uses for buffering, and the artist stays under the title; the same goes for a song that is slow to stream or that can't load while you are offline, and its time stays at the start instead of running. If it takes longer than eight seconds, the player says **Still loading…** instead. A seek made meanwhile is kept: the song starts there.
- The server fetches the playing song and the next five ahead of time. Songs waiting in the queue look like any other.
- A song the source doesn't have turns gray with **Not available** wherever it is listed, without the list moving. When its turn comes playback moves on to the next song it can play, and the player says so (**Skipped “…” — not available**; several in a row share one line that counts them, **Skipped 3 songs — not available**). A song you clicked by name (its row in a list, or in the queue) is different; playing a whole album from its menu's **Play** or **Shuffle** moves past a first song it can't have, as above: playback stays on it, paused, and says **Couldn't play "…"**, **It isn't available.**; press next to go on. When none of the songs left in the queue are available, playback stops and the player says it once, **None of the remaining songs are available**. If five songs in a row aren't available, playback pauses with **Several songs in a row aren't available**; press play to carry on.
- When the server can't fetch music at all right now (its source is down), playback pauses at the first song with one line, **Can't load music right now**, and why, and the songs that failed with it are not told on their own; press play to try again. A song that fails for another reason says **Couldn't play "…"**, **Skipped.**, and if three of those come in a row playback pauses the same way.

For members who may not fetch, and on servers without a provider, music that is not on the server is gray and says **Not available**; an album that is partly there says how many of its songs are available.

## Adding music

**Add music** uploads album folders, files or zip archives from your computer, with progress for each file, **Pause** and **Cancel**. The server identifies what arrives and files it for everyone, and adds its albums to your library; the page follows each import to its albums and lists your recent imports. See [Adding music](../server/adding-music.md#uploading).

**Your uploads** (from **Add music**, the account menu, or **Settings → Library**) lists the albums you uploaded with their cover, songs, size and when they arrived. Open one to see its songs. **Delete album** (in its **⋯** menu) and the bin beside a song delete the files from the server, for everyone, after asking; it can't be undone. A scanned copy of the same song, or someone else's upload of it, stays. Admins have the same for everyone's uploads, and the inbox's, in **Admin → Uploads**, with **Uploaded by** to show one person's.

## Devices

Every open tab can play in your one playback session, one at a time. When playback is on another tab or device, the **Devices** button is highlighted and the controls drive that output. **Devices** lists where you can play, under "Listening on …" (or "Paused on …"): **This browser** with **Play in this tab**, which moves the music here and keeps it paused if it was, one **Another tab** row for the browser's other open tabs, and each of your other devices once. Only devices that are open and responding are listed: a closed tab, or a laptop that went to sleep, drops off within seconds. Two devices of the same name are told apart by a short id; renaming one in **Settings → Playback → This browser's name** is clearer. If the device that plays drops off, the **Devices** menu shows **Reconnecting to …** for up to 20 seconds, then playback pauses. Choose **Play in this tab** in the menu to take over. See [Devices and transferring playback](../server/playback.md#devices-and-transferring-playback).

### Listening together

To listen with someone else on your server, open **Devices** and choose **Listen together**, then **Start listening together**. The dialog has the invite link to copy and send, and a list of the server's other people with **Invite** beside each; they get an invite wherever they are signed in and choose **Join**. A link opens a page that says whose session it is, with **Join**. While a session is on, the player bar shows the listeners' initials; click them for the dialog, which lists who is listening (the host can remove people), **Who can add songs** (the host chooses **Everyone** or **Only me**), and **End for everyone** or **Leave**.

As a member, the host controls playback, so the play, skip and seek controls are dimmed, and so are shuffle, repeat and Autoplay, in the player, the pop-out player and the queue. The keys for them (Space, ←, →, S and R) do nothing, and the command palette leaves those commands out; the volume keys, mute and the keys that show the queue, lyrics and full screen still work, since the volume is your own. Playing a song, **Play next**, **Add to queue**, or dropping songs on the queue or the player adds them to the queue for everyone, when the host lets everyone add; they go at the end or next, since only the host moves songs. The queue shows who added each song, and you can remove the songs you added (one at a time, or several selected) but not anyone else's. Starting a radio is the host's too. Queue edits have no **Undo** for members; the host's **Undo** changes the queue for everyone. See [Listening together](../server/playback.md#listening-together). A song your tab can't play, such as an explicit one while [explicit content](#explicit-content) is off for you, isn't skipped for everyone: your tab stays quiet, the player says **“…” isn’t playing for you**, and you hear the next song with everyone. See [Listening together](../server/playback.md#listening-together).

### Playing separately on one device

To have one tab play its own music while your other devices play something else (two people on one account, or two rooms), open **Devices** and choose **Play separately on this tab**. It happens at once: if this tab was playing it carries on and your other devices pause where they were; otherwise it starts from a paused copy of the queue. While it plays separately, the **Devices** button stays highlighted. Open it again to see:

- **Rejoin your other devices**: this tab stops, drops its own queue and shows what the others play.
- **Bring this queue with me**: this tab keeps playing, and your other devices switch to its queue.

Other devices list a tab like this under **Playing separately**, with the song it plays, and playback can't be moved to it. Playing separately survives a reload; after a week away it plays with your other devices again. See [Devices and transferring playback](../server/playback.md#devices-and-transferring-playback).

If the browser refuses to start audio on its own (after a transfer or a reload), the player shows **Play** and a notice says "Your browser is holding back audio"; press play, or **Enable audio** in the notice. "Reconnecting to the server…" means the live connection dropped; it comes back by itself, and behind a proxy it usually means WebSockets are not passed through.

## Settings

**Settings** opens as a dialog over the page you are on. Choose it in the account menu, or press Ctrl+, (⌘, on a Mac). Its sections:

- **Downloads** shows offline storage used and lets you remove saved songs and collections.
- **Playback**: the settings listed under [Playing music](#playing-music).
- **Library**: **Show all of this server’s music in your library**, **Show star ratings**, **Allow explicit content**, **Blocked artists** and, for people who may upload, **Your uploads**. Star ratings are off unless you turn them on: the heart is what keeps a song. With them on, a song's menu has **Rating**, from 5 stars down to 1 and **No rating**, and smart playlists can use **Rating**. Ratings are yours; Subsonic apps set and show the same ones. Blocking an artist (from an artist's **⋯** menu or any song or album menu) grays out and skips their songs everywhere—including queues, mixes, stations, autoplay and offline downloads—keeps them out of station and mix artwork, and shows a **You’ve blocked this artist** banner with **Unblock artist** on their profile. Manage or unblock artists anytime under **Settings → Library → Blocked artists**. A song you blocked on its own (**Block song** in its menu) stays listed, grayed out, and its menu has **Unblock song**.
- **Appearance**: light or dark, and the color theme. See [Appearance and themes](#appearance-and-themes).
- **Account**: **Edit name** (for admins), **Change password** and **Log out**. **Log out** works even when the server can't be reached: this browser signs out at once, sign-in says the server couldn't be reached, and the session ends on the server the next time the app reaches it. When your session ends some other way (your password was changed, or your account was turned off), sign-in says **Your session ended**.
- **Security**: two-factor authentication (**Turn on**, **New recovery codes**, **Turn off**), **Passkeys** (**Add passkey**, **Rename**, **Remove**; the sign-in page then offers **Sign in with a passkey**), the server's single sign-on (**Connect**, **Disconnect**; the sign-in page shows **Sign in with …** when the server has it), and **Where you're signed in**: every browser and app signed in to your account, with **Sign out** for one and **Sign out everywhere else**. See [Signing in and security](../server/authentication.md).
- **Scrobbling** has [ListenBrainz and Last.fm](../server/scrobbling.md), **Share listening activity** for Squirmy’s **Listening now**, and **Share what I’m listening to with other users on this server** for [Subsonic now playing](../server/subsonic.md#how-it-maps-onto-squirmy). Both sharing switches start off.
- **Listening history**: import listens from ListenBrainz, Last.fm or Spotify, and export every listen. See [Import or export listening history](#import-or-export-listening-history).
- **App passwords** for [Subsonic apps](../server/subsonic.md) and [scoped API tokens](../server/integrations.md#scoped-api-tokens).
- **Webhooks** sends personal playback and library events to [configured destinations](../server/integrations.md#webhooks).
- **About**: the server's name, version and address, and the main [keyboard shortcuts](./keyboard-shortcuts.md).

The expanded sidebar shows **Listening now** while other users on this server are sharing and playing music. If you turn on **Share listening activity**, signed-in users on the server can see your name, song, artist, and album while your connected player is playing. **Listening now** follows the viewer’s explicit content setting.

Each section has an address that opens the dialog on it, such as `/settings/appearance`.

## Appearance and themes

**Settings → Appearance** has three choices:

- **Theme**: **Light**, **Dark** or **System**, which follows your device between light and dark.
- **Density**: **Comfortable** (the default) or **Compact**, with shorter song rows and smaller album cards, so more fits on the screen. On a touch screen rows keep their size, so every song stays easy to tap.
- **Color theme**: **Squirmy** (the default: soft violet with a berry accent), **Pulpo** (neutral grays), **Ocean** (blue), **Forest** (green) or **Ember** (orange). Each has light and dark colors, and its preview shows the ones in use now.

They apply at once. They are kept in this browser, not in your account, so each browser and device has its own.

## Admin

Admins manage the server in the admin panel: choose **Admin panel** in the account menu, or under the sections of **Settings** (not on a phone). The bar at its top, titled **Admin**, links to the sections; when the window is too narrow for all of them, the rest are under **More** at its end. Each section has its own guide. The guides name them like **Admin → Library**.

| Section | Guide |
|---|---|
| **Library** | [Your library](../server/library.md) |
| **Review queue** | [The review queue and Fix match](../server/library.md#the-review-queue-and-fix-match) |
| **Organize** | [Organizing files](../server/organizing.md) |
| **Search index** | [The local search index](../server/metadata-and-privacy.md#the-local-search-index) |
| **Providers** | [Acquisition providers](../server/acquisition.md) |
| **Users & invites** | [Users and access](../server/users.md) |
| **Server settings** | [Configuration](../server/configuration.md#server-settings) |
| **Jobs** | [Troubleshooting](../server/troubleshooting.md#logs-and-the-jobs-page) |

The server's version is at the bottom of each admin page, in **Settings → About**, and on the sign-in page.

## Not there yet

- **A history page.** Recent listening is under **History** in the queue panel and in Home's **Jump back in**.

See [keyboard shortcuts](./keyboard-shortcuts.md).
