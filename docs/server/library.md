# Your library

This page covers adding music folders, how Squirmy finds changes in them, how files become albums, and what to do with albums it could not identify. Manage folders and identification in **Admin → Library** and **Admin → Review queue**, and use the album menu and admin pages to maintain your files.

## Music folders

A library folder is a directory on the server that Squirmy scans. Everyone can play music in these folders. A listener’s personal library holds their saved music, their uploads and their playlists. They can also [include the server’s collection](../use/web.md#your-library).

Each folder is one of two kinds:

| | Read-only (default) | Managed |
|---|---|---|
| Squirmy reads tags and plays the files | yes | yes |
| Squirmy renames and moves files | never | when you apply a batch or Squirmy files an import |
| Squirmy writes tags into files | never | when you ask in an organize batch or Edit tags |
| Uploads and acquired music can be filed into it | no | yes |

Folders added from `SQUIRMY_LIBRARY_PATHS` (in Docker, `/music`) start read-only; folders added from `SQUIRMY_MANAGED_LIBRARY_PATHS` start managed ([configuration](./configuration.md#environment-variables)). [Organizing files](./organizing.md) explains managed folders.

### Add a folder

1. Open **Admin → Library** and choose **Add folder**.
2. Pick the folder in the browser, or type its path into the path field and press Enter. The folder shown on screen is the one that is added. The browser starts in the server's home folder; in Docker that is inside the container, so the folder must be mounted into the container first (add a line under `volumes:` in `compose.yaml`, for example `- /srv/more-music:/more-music:ro`, and run `docker compose up -d`).
3. Give it a name, and decide on **Let Squirmy organize this folder** (managed) and **Watch for changes**.
4. Choose **Add and scan**.

A folder cannot be inside another library folder or contain one: every file belongs to exactly one folder.

### Change or remove a folder

Each folder's **⋯** menu has **Scan now**, **Edit…** (name, managed, watching, enabled), **Disable** and **Remove folder…**.

- **Disable** stops scanning and watching it. Its music stays in the library.
- **Remove folder…** takes its files out of the library. Nothing on disk is moved, renamed or deleted, and adding the folder again brings the music back. Likes and playlists point at the catalog, not at files, so they come back too.

## Scanning and watching

A scan walks the folder and compares every file's path, size and modification time with what the library knows: new files are read, changed ones are read again, vanished ones are marked missing.

If a library folder is inaccessible or contains no scannable audio while the catalog still expects files there, Squirmy skips the scan and keeps its file records. The admin roots API reports `available: false` until the folder is accessible and its audio returns.

Scans happen:

- when a folder is added, and on **Scan now**;
- every night at 04:00 UTC, for every enabled folder;
- for just the changed paths, two seconds after changes stop, while **Watch for changes** is on.

Hidden files and folders, partial downloads, Synology `@eaDir`, `#recycle` and `#snapshot`, `$RECYCLE.BIN`, `System Volume Information` and `lost+found` are skipped. Symbolic links are followed only to files inside the folder; a linked folder, or a link to a file outside, is never scanned or played.

### When watching does not work

Watching relies on the operating system's change notifications, and fails quietly where they do not exist. The nightly scan and **Scan now** always work.

- **Network mounts (NFS, SMB/CIFS, 9p, Ceph) are not watched.** Notifications do not report changes made by other machines, so Squirmy does not try; the log says "Not watching … it is a network mount". New music on a NAS appears after the nightly scan or when you choose **Scan now**.
- **Linux inotify limits.** Squirmy uses one inotify watch per folder. A very large library can exceed `fs.inotify.max_user_watches`; the log warns once and that folder stops being watched. Raise the limit on the host (for example `sysctl fs.inotify.max_user_watches=524288`).
- **Docker Desktop on macOS and Windows.** Bind mounts from the host may not deliver change events into the container. Use **Scan now**.

## How files become albums

Files are grouped by folder, album tag and album artist tag:

- Files in the same folder with the same album and album artist are one album. Disc subfolders (`CD1`, `Disc 2`, `disk3`, `CD 1 - Bonus`) count as their parent folder, so a two-disc set in `Album/CD1` and `Album/CD2` is one album.
- Files with no album tag but the same artist in one folder become one album named after the folder; a lone file becomes a single named after its title.
- A file with neither album nor artist tags is a single of its own.
- "Artist feat. Other" is split into a main and a featured artist. `&`, `,` and `/` are never split, because they are part of too many names.

The exact rules are written out at the top of `apps/server/src/modules/library/grouping.ts`.

Squirmy also recognizes a file by a hash of its audio stream, computed without decoding. Moving or retagging a file therefore keeps its identity, its match and everything that points at it.

## Several copies of one album

You may have more than one copy of an album: the LP you ripped and the 2011 remaster, or the same edition as FLAC and as MP3. Squirmy keeps them as one album and remembers which edition each folder was matched to. Matching a second edition, or matching a folder again, never changes which edition the album is shown as: the first edition matched stays, as long as files of it are on the server.

Open the format picker on the album page (**Audio format** in the album's **⋯** menu on the web, iPhone, iPad and Android). A version is an edition in one quality: **Hi-Res Lossless** (lossless above 48 kHz or 16-bit), **Lossless**, **Dolby Atmos** (multichannel E-AC-3), or lossy (MP3, AAC and the like). Each version shows its year and media (or MusicBrainz's note, such as "2011 remaster"), label, catalogue number, country, how many of its songs you have, and the quality of its files. Copies whose folder was not matched to a MusicBrainz edition (built from tags, or fetched by a provider) count as the album's own edition and say **Unidentified edition**.

With fetch permission and an active provider, the same picker includes on-demand formats. Choose one to play the album in that format. Squirmy fetches missing songs as you play them. Admins can enable [**Also fetch Dolby Atmos**](./acquisition.md#policy) to fetch an additional copy when stereo and Dolby Atmos are both offered.

Each user picks which version plays by default, on every device: the web, iOS, downloads and [Subsonic apps](./subsonic.md). **Automatic** lists the album's own edition and plays each song from the best copy the device can play. Picking a version lists that edition's songs (when two editions list different recordings, a remaster MusicBrainz lists as new recordings, each edition shows only its own) and plays its files. **Track info** lists the versions of the playing song, so one song can be set to another copy, including a copy on another album such as the single. A pick stays when its files are missing for a while (an unplugged drive) and applies again when they return. A [share link](./sharing.md) plays the versions its creator picked, and in [Listen together](../use/web.md#listening-together) everyone hears the host's version of each song, so the jam stays in step.

## Missing files and the grace period

A file that disappears is marked **missing** rather than deleted from the library, so an unmounted drive or a NAS that is offline for a weekend does not empty your library. After **Keep missing files for** (default 14 days, in **Admin → Server settings → Library**) a daily job at 05:30 UTC removes it. A file that comes back before then simply returns.

A folder the server cannot read at all (the mount is gone and the path does not exist) is skipped during the scan, and its files are not marked missing. If the mount point still exists but is empty, the files are marked missing and the grace period protects them.

The **Missing from disk** count under **Identification** in **Admin → Library** shows how many files are missing right now.

## Credits and classical works

Squirmy reads composer, lyricist, conductor, arrangement, production, engineering, mixing, remixing, ensemble and performer credits, including instrument tags such as `PERFORMER:violin`. It also reads work and movement tags and distinguishes an explicit advisory from a clean advisory. The next scan picks up these fields on files already in the library. MusicBrainz matches can add recording credits and work relationships to the file's metadata.

A POPM, FMPS_Rating or RATING value is kept with the file as an import hint. Ratings set by each listener remain in their own account.

## Identified, in review, from tags only

**Admin → Library** counts the **Collection**: files that were scanned, uploaded or imported. Music a provider fetched for playing is cache, so it is not counted there; the page says how many such files there are, and **Admin → Providers → Cache** has their size ([The cache](./acquisition.md#the-cache)). A folder's own line counts every file in it, and splits them as "12 in the collection · 110 cached" when it holds the cache under `_Fetched/`.

The collection's files are in four states:

| On screen | Meaning |
|---|---|
| **Identified** | Matched to a MusicBrainz release, with a score at or above **Accept matches automatically above** (default 90%), or chosen by an admin. |
| **In review** | The best candidate scored between 50% and the threshold. It waits in the review queue for an admin. |
| **From tags only** | Nothing scored 50% or more, or an admin chose to keep the album as its tags describe it. The album is still browsable and playable, built from its tags, with no MusicBrainz id. |
| **Waiting** | Not tried yet. Albums waiting are retried every 10 minutes. |

The matcher tries these steps in order and stops as soon as a candidate qualifies for automatic acceptance.

1. Look up the MusicBrainz release ID, then the release-group ID from the tags.
2. Look up the release by barcode (UPC or EAN).
3. Search by album artist and title.
4. Look up recordings by ISRC and consider releases with the same number of tracks as the album's files.
5. Use audio fingerprints when an [AcoustID key](./metadata-and-privacy.md#api-keys) is set.

The matcher scores the candidates against the files, including track count, titles, lengths and year. If fingerprints are available, they also help score releases found earlier. The review queue shows up to five of the highest-scoring releases when the best one needs review.

### Turning identification on later

Switching **MusicBrainz** on starts on the albums left **Waiting** while it was off straight away, instead of at the next 10-minute retry.

Adding an **AcoustID** key sets unlocked files that went to **From tags only** back to **Waiting** if they have no known AcoustID. This includes loose tracks and albums whose tags did not lead to a confident match. Existing reviews are still available in the review queue.

Either way, the work uses the same matching queue and MusicBrainz rate limit as a scan. Albums are queued 100 at a time; the rest follow at the next 10-minute retries.

Music plays the whole time, whatever its state.

## The review queue and Fix match

**Admin → Review queue** lists the albums the matcher was not sure about, with a count beside its link at the top of the admin panel. Pick an album to see its files ("The tags say") beside each candidate release, with a track-by-track comparison and a score.

- **Use this release** applies the candidate.
- **Keep as it is** keeps the album as its tags describe it.
- **Dismiss** closes the review and leaves the album unidentified.
- **Search** looks for other candidates.

Whatever you choose with **Use this release** or **Keep as it is** is locked: later scans and automatic matching never change it.

**Fix match** corrects any album, identified or not. Open it with **Fix a match** in **Admin → Library** (then find the album), from a review, or from an album in **Admin → Organize**. In the dialog you can:

- search MusicBrainz by "Artist - Album", a title, a MusicBrainz release or release-group link, or an MBID, and choose **Use this release**;
- **Match automatically**, to unlock the album and let the matcher try again;
- **Use the tags**, to keep it as its tags describe it.

Fix match searches the configured MusicBrainz server. On the public service requests are spaced 1.1 seconds apart, so results can take a few seconds.

## Edit album tags

An admin can open an album’s **⋯** menu and choose **Edit tags**. Edit the album title, album artist, release date, genre, compilation flag and disc total for all editable files. The track grid edits each file’s title, artist, disc and track numbers, and composer, lyricist, arranger and producer credits. **Capitalize titles** updates the titles in the grid. **Renumber by disc** starts at one for each disc of each copy. Enter multiple genres or credits separated by semicolons.

Squirmy updates audio files in enabled managed folders. The editor explains when a file is read-only or its format cannot be written. Each changed file is verified before replacement, then read back into the library for grouping and identification. Locked matches keep their catalog links. MusicBrainz catalog titles can differ from file tags. Organize undo covers moves, so keep a backup if you need to restore earlier tags.

Under **Cover art**, upload an image or choose a candidate. **Find covers** looks for artwork using enabled enrichment sources. Write it to the album folder as `cover.jpg`, embed it in the selected album’s editable files, or do both. To protect other albums in the same folder, Squirmy requires embedding when a folder is shared. The chosen cover also appears on the album page.

## Duplicates and quality

Open **Admin → Duplicates & quality** to compare audio files by codec, bitrate, bit depth, sample rate and path.

- **Recordings** shows copies with the same MusicBrainz recording ID, an identical audio stream hash, or the same artist and title with durations within two seconds. A recording can appear in more than one group. Check the album and path before deleting anything, since different editions may share a recording.
- **Albums** shows likely copies with the same album title and artist in separate library groups. Use **Recordings** to remove individual files.
- **Low quality** lists lossy files with a known bitrate below 192 kbps.

Squirmy suggests keeping lossless audio first, then compares bit depth and bitrate. Choose the copy to keep and confirm each deletion. Deleting a copy permanently removes that file for everyone. Deletion is available for enabled managed folders.

## File health

**Admin → File health** shows the last integrity check for each collection file. Squirmy decodes the audio with ffmpeg and compares the original audio packets with the hash recorded by the scanner. A decode failure and a hash change are reported separately. Choose **Issues** to filter the list, **Re-check** to queue another check, or **Show folder path** to get the server-side path for investigation.

The server checks each file about once a week by default. In **Admin → Server settings → Library**, change **Check file health every** to set the interval in days or enter **0** to turn off automatic checks. Manual checks are available at any interval. The worker checks one file at a time, resumes from the oldest results after a restart, and runs the decoder at reduced priority and a capped read rate. The scrubber reports problems for review.
