---
description: Scan your music folders in Squirmy, fix album matches, edit tags and cover art, and check your library for duplicates and missing files.
---

# Your library

This guide covers adding and scanning music folders, album grouping and identification, missing files, tag editing, duplicates, file health, and the wantlist. Manage folders and identification in **Admin → Library** and **Admin → Review queue**.

## Personal library vs. server collection

A **library folder** is a directory on the server that Squirmy scans. Everyone on the server can browse and play music in these folders—the shared **server collection**.

Each listener also has a **personal library** containing their hearted music, uploads, and playlists. Listeners can opt to include the full server collection in their personal library view ([Using the web app](../use/web.md)).

## Music folders

| Capability | Read-only (default) | Managed |
|---|---|---|
| Read tags and play files | Yes | Yes |
| Rename and move files | Never | On organize batches or imports |
| Write tags into files | Never | On organize batches or **Edit tags** |
| Accept uploads and acquired music | No | Yes |

Folders from `SQUIRMY_LIBRARY_PATHS` (in Docker, `/music`) start **read-only**; folders from `SQUIRMY_MANAGED_LIBRARY_PATHS` start **managed** ([Configuration](./configuration.md), [Add and organize music](./adding-music.md)).

### Adding, editing, and removing folders

1. Open **Admin → Library → Add folder**.
2. Browse to the directory or type its path. In Docker, mount the host directory into `compose.yaml` first (for example `- /srv/more-music:/more-music:ro`) and run `docker compose up -d`.
3. Name the folder, choose **Let Squirmy organize this folder** (managed) and **Watch for changes**, then click **Add and scan**.

Folders cannot nest inside one another. A folder's **⋯** menu offers **Scan now**, **Edit…**, **Disable** (stops scanning/watching while keeping catalog entries), and **Remove folder…** (removes entries from Squirmy without touching files on disk; re-adding restores music, likes, and playlists).

## Scanning and watching

Scans compare file paths, sizes, and modification times to detect new, changed, or vanished files. Scans run when a folder is added, on **Scan now**, nightly at **04:00 UTC**, and two seconds after changes stop while **Watch for changes** is on.

Hidden files, partial downloads, Synology folders (`@eaDir`, `#recycle`, `#snapshot`), `$RECYCLE.BIN`, `System Volume Information`, and `lost+found` are skipped. Symlinks are followed only to files inside the same folder; symlinked folders and external links are ignored. If a folder is inaccessible or empty of audio when the catalog expects files, Squirmy skips the scan and preserves your records.

### When watching does not work

Live watching relies on OS filesystem events; **Scan now** and the nightly scan always work:

- **Network mounts (NFS, SMB/CIFS, 9p, Ceph):** Not watched, since remote changes do not trigger local events.
- **Linux `inotify` limits:** Large libraries may exceed `fs.inotify.max_user_watches`; raise it on the host (for example `sysctl fs.inotify.max_user_watches=524288`).
- **Docker Desktop (macOS/Windows):** Host bind mounts may not deliver events into the container.

## How files become albums

Files are grouped by folder, album tag, and album artist tag:

- Matching album and album artist tags in one folder form one album. Disc subfolders (`CD1`, `Disc 2`, `disk3`, `CD 1 - Bonus`) merge into their parent folder.
- Tracks without an album tag but with the same artist form an album named after the folder; lone files or untagged files become singles.
- `Artist feat. Other` splits into main and featured artists (`&`, `,`, and `/` are never split).
- Squirmy reads composer, lyricist, conductor, arranger, producer, engineer, mixer, remixer, ensemble, instrument performer (`PERFORMER:violin`), classical work/movement, and explicit/clean tags.

Each file is also identified by an audio-stream hash, so moving or retagging preserves its match, likes, and playlists.

### Multiple editions and copies of an album

Multiple copies of an album—such as a vinyl rip and a remaster, or FLAC and MP3—stay grouped under one album while tracking each edition's release details and quality (**Hi-Res Lossless**, **Lossless**, **Dolby Atmos**, or lossy). The first matched edition stays the displayed edition while its files exist. An incomplete album is shown as the standard edition, not a deluxe one, unless its title, release ID, barcode or songs say otherwise. Open **Audio format** in an album's **⋯** menu to compare editions and choose a per-user default (or **Automatic**), or pick a specific song copy in **Track info**. With an [acquisition provider](./acquisition.md), the same picker includes on-demand formats (and admins can enable **Also fetch Dolby Atmos**). [Share links](../use/sharing.md) play the creator's choice, and [Listen together](./playback.md) plays the host's version.

## Missing files and the grace period

Vanished files are marked **missing** rather than deleted immediately, protecting your catalog from an unplugged drive or offline NAS. After **Keep missing files for** (default **14 days** in **Admin → Server settings → Library**), a daily cleanup at **05:30 UTC** removes them; returning files are restored automatically.

If a mount path does not exist, Squirmy skips the folder completely. If the mount point exists but is empty, the grace period protects its files. Check **Missing from disk** under **Admin → Library**.

## Identification, Review queue, and Fix match

**Admin → Library** counts your **Collection** (scanned, uploaded, and imported files). Provider-cached files under `_Fetched/` are tracked separately in **Admin → Providers → Cache**.

| State | Meaning |
|---|---|
| **Identified** | Matched to MusicBrainz at or above **Accept matches automatically above** (default **90%**), or approved by an admin. |
| **In review** | Scored between 50% and the threshold; waiting in **Admin → Review queue**. |
| **From tags only** | Scored below 50% or kept from tags by an admin; still browsable and playable. |
| **Waiting** | Queued for identification (retried every 10 minutes). |

Music plays from tags in any state. Turning **MusicBrainz** on starts matching waiting albums immediately; adding an **AcoustID** key ([Metadata and privacy](./metadata-and-privacy.md)) automatically re-queues eligible unmatched files.

### Review queue and Fix match

**Admin → Review queue** compares your file tags against candidate MusicBrainz releases: choose **Use this release** or **Keep as it is** (both lock the decision against future scans), **Dismiss**, or **Search**.

To correct any album later, open **Fix match** (from **Admin → Library → Fix a match**, a review, or **Admin → Organize**). Search by `Artist - Album`, title, MusicBrainz URL, or MBID, choose **Match automatically** to unlock and retry, or choose **Use the tags**. Public MusicBrainz searches space requests 1.1 seconds apart.

## Editing album tags and cover art

From an album's **⋯** menu, admins can open **Edit tags** to edit album fields (title, album artist, date, genre, compilation, disc total) and track fields (title, artist, disc/track numbers, composer, lyricist, arranger, producer). **Capitalize titles** and **Renumber by disc** help clean up batches; separate multiple genres or credits with semicolons (`;`).

Edits write directly to supported files in enabled **managed** folders, verify each file before replacing it, and re-scan afterward. Keep a backup if you may want earlier tags back—organize undo restores paths, not tags.

Under **Cover art**, upload an image or click **Find covers** to search enabled sources, then save as `cover.jpg`, embed in the files, or both (shared folders require embedding).

## Duplicates, quality, and file health

Open **Admin → Duplicates & quality** to compare codec, bitrate, bit depth, sample rate, and path:

- **Recordings:** Same MusicBrainz recording ID, identical audio hash, or matching artist, title, and duration (within 2 seconds). Check paths before deleting—different editions can share recordings.
- **Albums:** Likely duplicate albums across separate groups.
- **Low quality:** Lossy files below 192 kbps.

Squirmy recommends keeping lossless files first, then higher bit depth and bitrate. Deleting permanently removes files for everyone (enabled managed folders only).

Open **Admin → File health** to inspect integrity checks. Squirmy decodes each file with `ffmpeg` and verifies its audio hash, separating decode failures from hash changes. Use **Issues**, **Re-check**, or **Show folder path**. Automatic checks run at low priority weekly by default; adjust **Check file health every** in **Admin → Server settings → Library** (`0` for manual checks only).

## Unavailable music and the wantlist

The wantlist tracks albums and songs you do not yet own. It is **off by default** and is most useful when music is added manually rather than fetched on demand via an [acquisition provider](./acquisition.md).

Admins turn it on in **Admin → Server settings → General → Wantlist** (`wantlistEnabled`). Apps reflect changes immediately; turning it off hides the feature while preserving saved wants.

- **Add or remove:** Use the bookmark icon on unavailable (grayed-out) album cards or **Add to Wantlist** / **Remove from wantlist** in album and song menus on web and mobile.
- **View:** Open **Wantlist** in the web sidebar, or see unfulfilled albums in the **Home** wantlist row.
- **Fulfillment:** Wanted songs fulfill when a matching file arrives (scan, upload, inbox, or provider); wanted albums fulfill once every track of their main edition is available. Use **Fix match** if a scanned album stayed tag-only. Fulfilled items stay on your wantlist and leave Home.

Wanting an item never downloads or fetches music automatically.
