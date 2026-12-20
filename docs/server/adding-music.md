---
description: Add music to Squirmy from a folder, web upload, or inbox. Preview file moves, organize albums, and write tags in managed folders.
---

# Add and organize music

This guide covers the three ways to add music—copying into a library folder, web uploads, and the inbox folder—plus organizing files and writing tags in managed folders.

## Three ways to add music

1. **Copy into a library folder.** Drop files into any [library folder](./library.md). Watched folders scan within seconds; others update nightly or on **Scan now**.
2. **Upload in the web app.** Upload folders, tracks, or `.zip` archives on **Add music**.
3. **Drop into the inbox folder.** Copy albums or archives into a dedicated server directory that Squirmy imports automatically.

Uploads and inbox drops are **imports**: Squirmy unpacks archives, removes duplicates, identifies albums, and files them into a managed folder.

## Managed folders

Imports and **Admin → Organize** require at least one **managed** library folder.

::: warning Managed folders modify files on disk
In managed mode, Squirmy renames and moves files using your naming template, files imports into the folder, and writes tags when requested. Keep folders **read-only** if you never want Squirmy to touch files on disk.
:::

To make a folder managed:

1. Ensure the server can write to it. In Docker, the container runs as UID `1000` and the volume must not be read-only (no `read_only: true` or `:ro` in `compose.yaml`).
2. In **Admin → Library**, open the folder's **⋯** menu → **Edit…**, enable **Let Squirmy organize this folder**, click **Save**, and confirm **Make managed** (or enable it when adding the folder).

With one enabled managed folder, imports use it automatically. With several, pick the target in **Admin → Server settings → Imports → Import into** (`importRootId`).

## How imports work

Imports accept audio files, `cover.*`/`folder.*` images, `.lrc`, `.ttml`, `.cue`, `.log` sidecars, and `.zip` archives (up to 8 levels deep; encrypted zips, symlinks, unsafe paths, and nested zips are rejected or skipped).

Files are staged, unpacked, and moved to `<managed folder>/_Incoming/<import id>/`. Squirmy hashes each audio stream and drops exact audio duplicates (including retagged copies) already in the library or active imports. Confidently identified albums are filed using the folder's naming template and empty `_Incoming` folders are cleaned up.

Unidentified albums remain playable in `<managed folder>/_Incoming/<import id>/`; fix them in **Admin → Review queue** or with **Fix match** ([Your library](./library.md)). Imports receiving no files for a day fail and clean up automatically.

### Import limits

| Setting | Default | Notes |
|---|---|---|
| `importMaxFileBytes` | **4 GiB** | Max single file or `.zip` (configurable up to **16 GiB** in **Admin → Server settings → Imports**). Match your reverse proxy's body limit ([Reverse proxies](./reverse-proxy.md)). |
| `importMaxBytes` | **64 GiB** | Max total import size including extracted archive contents (**Admin → Server settings → Imports**). |
| `importMaxActivePerUser` | **3** | Concurrent uploads per member (admins, inbox, and acquisition are exempt). |

Squirmy also enforces a fixed **1 GiB** free-space reserve on the staging disk and refuses unsafe archive extractions.

## Web uploads and managing uploads

Admins can always upload; members need **Can upload music** ([Users and access](./users.md)).

1. Open **Add music** in the sidebar and drop folders, files, or `.zip` archives (or click **Choose a folder** / **Choose files**). Unsupported or oversized files are flagged before upload.
2. Click **Upload**. You can **Pause**, **Resume**, or **Cancel** and browse other pages—keep the tab open until transfer finishes.
3. Follow progress through duplicate checks, identification, and filing, or check **Recent imports** (admins see all uploads and inbox imports).

Uploaded music is immediately available to everyone on the server and hearted in the uploader's personal library.

Manage your uploads in **Your uploads** (from **Add music**, the account menu, or **Settings → Library**), or manage everyone's uploads and inbox imports in **Admin → Uploads** (filtered by **Uploaded by**).

::: warning Deleting an upload removes files for everyone
Deleting an uploaded album or track permanently removes those files from disk for every user on the server and cannot be undone.
:::

Only the uploaded files in managed folders are deleted; files in read-only folders, scanned copies, or another user's uploads remain untouched. Unused sidecars, empty folders, and orphaned catalog entries are cleaned up automatically.

## The inbox folder

The inbox is a dedicated folder on the server that Squirmy automatically imports and empties.

1. Mount a folder into the container and set `SQUIRMY_INBOX_PATH`:

   ```yaml
   services:
     app:
       environment:
         SQUIRMY_INBOX_PATH: /inbox
       volumes:
         - /srv/inbox:/inbox
   ```

   You can instead set **Admin → Server settings → Imports → Inbox folder** (`inboxPath`), which takes precedence over `SQUIRMY_INBOX_PATH`.
2. Run `docker compose up -d` and copy albums, tracks, or `.zip` files into it.

The inbox must be its own writable directory (never `/`, a home directory, system paths like `/etc`, `/usr`, `/var/log`, or inside a library or data folder). Each top-level item imports once idle for 5 seconds; polling runs every 2 seconds (including on network mounts), skipping hidden files and partial downloads (`.part`). Unsupported or failed items move to `Not imported/<import id>/` inside the inbox; nothing is deleted except duplicates.

## Lyrics files

Lyrics load in order: sidecar `.lrc`, sidecar `.ttml`, embedded tags, then LRCLIB. Synced lyrics beat plain text, and local lyrics are never replaced by fetched ones.

- **LRC (`.lrc`):** Line-timed (`[01:02.50]A line`); duplicate timestamps add translations or romanizations.
- **Enhanced LRC:** Word-level timestamps (`[01:02.50]<01:02.50>A <01:02.90>line<01:03.60>`) highlight word by word.
- **TTML (`.ttml`):** Apple Music–style timed XML supporting word (`<span begin end>`) or line (`<p begin>`) sync, keeping translations and omitting background vocals.

## Organizing files

In a managed folder, **Admin → Organize** renames and moves existing music to a consistent layout and can write identified tags into the files.

### Naming template

Default template per managed folder:

```
{albumartist}/{album}[ ({year})]/[[{disc}-]{track} ]{title}.{ext}
```

Example paths:

```
Radiohead/OK Computer (1997)/01 Airbag.flac
Pink Floyd/The Wall (1979)/2-01 Hey You.flac
Various Artists/Some Compilation/07 Some Song.mp3
```

| Token | Value |
|---|---|
| `{albumartist}` | Album artist credit, or `Various Artists` for compilations. |
| `{artist}` | Track artist credit. |
| `{album}` | Album title. |
| `{year}` | Album year. |
| `{disc}` | Disc number (multi-disc releases only). |
| `{track}` | Track number, zero-padded to at least two digits. |
| `{title}` | Track title. |
| `{ext}` | Lowercase file extension. |

Square brackets `[...]` omit their literal text when a token inside is empty (no `()` without a year, no disc prefix on single-disc albums).

Names are sanitized for Linux, macOS, Windows, and SMB (`< > : " / \ | ? *` become `_`, leading/trailing dots and trailing spaces are stripped, Windows device names like `CON` get `_`, max 200 bytes). Existing folder casing is reused, and filename collisions get ` (2)`, ` (3)`, etc.

Customize a folder's template in **Admin → Library → ⋯ → Edit… → Naming template** (or **Reset to default**). Templates allow up to 500 characters, must include `{title}` and end with `.{ext}` in the filename (`{ext}` nowhere else), cannot put `/` inside `[...]` or use empty/`..` segments, and require a token inside `[...]`. Changing a template does not move files until you run a batch.

### Preview, apply, and undo

Open **Admin → Organize** and pick a managed folder if you have more than one:

1. Select options: **Include unidentified music** (off by default; files tag-only albums too) and **Write tags** (writes title, artists, album, disc/track numbers, year, genres, MusicBrainz IDs for matched albums, and measured ReplayGain relative to `-18 LUFS`).
2. Click **Preview** to inspect planned moves before touching disk.
3. Click **Apply all** or select specific albums and click **Apply N albums**.

Sidecars (covers, booklets, `.cue`, `.log`, `.lrc`, `.ttml`, playlists) move with their album when every track moves together, and empty folders are removed. Moves are atomic or copy-verified and never overwrite existing files. Use **History → Undo** to return moved files to their prior paths and remove empty folders created by the batch.

::: warning Undo does not remove tags
Undo moves files back. Tags written by the batch stay written.
:::

### Supported tag-writing formats

**Write tags** supports **FLAC, MP3, M4A (AAC and ALAC), Ogg Vorbis (`.ogg`), and Opus**; other formats move without tag writes.

Squirmy writes tags into a temporary copy, reads every field back, and verifies that the audio stream hash is identical so not a single audio sample changes before replacing the original. Any failed check deletes the copy and leaves your original file untouched.

For one-off edits without running a batch, use **Edit tags** from an album's **⋯** menu ([Your library](./library.md)).
