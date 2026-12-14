# Acquisition provider protocol

Version 1.

An acquisition provider is a small HTTP service you run next to Squirmy that can supply audio files for music the server does not have yet. When one is connected, tracks it can supply stop being gray: playing one fetches the file in the background, files it into the library like any other import, and starts playback when it arrives.

Squirmy ships no providers that fetch from third parties and names none. The protocol is generic; what you connect is your decision and your responsibility. The repository includes two reference adapters: one that serves files from a cold-storage folder you already own ([adapters/cold-storage](https://github.com/IsaacThoman/squirmy/blob/dev/adapters/cold-storage/README.md)), and a mock used in tests and demos ([adapters/mock](https://github.com/IsaacThoman/squirmy/blob/dev/adapters/mock/README.md)). Both are built on `@squirmy/provider-kit` (`adapters/kit`), which implements everything below except "what do you have" and "fetch it", so a new provider is mostly those two functions. The kit is a workspace package of this repository and is not published to npm, so a provider built on it lives in a clone of the repository, as the two adapters do.

The schemas for every message are in `packages/contracts/src/acquisition.ts` (names start with `Provider`).

## Connecting a provider

An admin adds a provider with its base URL and shared secret in **Admin → Providers** (`POST /api/v1/admin/acquisition/providers`); the server calls `GET /capabilities` right away and again whenever the provider is tested (`POST /api/v1/admin/acquisition/providers/:id/test`). The [operator guide](./server/acquisition.md) walks through the screen. A provider counts only while it is enabled and has answered `capabilities` once (and, when it takes [settings](#settings), is configured). With several, they are tried in descending priority.

A provider connected this way is a custom provider. Under the desktop app the server can also start the adapters that ship with it, which are called managed providers: see [Adapters the desktop app runs](#adapters-the-desktop-app-runs). They speak this same protocol.

The server tells a provider where to deliver with absolute URLs. Their origin is, in order: the policy's `deliveryBaseUrl` (`PATCH /api/v1/admin/acquisition/policy`), `PUBLIC_URL`, or `http://localhost:<PORT>`. A managed provider is always given `http://127.0.0.1:<PORT>`. A provider in another container needs one of the first two, for example `deliveryBaseUrl: "http://app:4747"` on a shared Docker network (`app` is the service name of Squirmy's container in the shipped `compose.yaml`).

## Overview

```
server                                   provider
  │  GET  /capabilities                    │   once, and again on each test call
  │  PUT  /settings    { values }          │   only for a provider that declares settings
  │  POST /holdings    { cursor, since }   │   only for a provider that lists what it holds
  │  POST /resolve     { items }           │   what can you supply?
  │ ◄──── { items: [{ ref, offers }] }     │
  │  POST /acquire     { jobId, offerId,   │   fetch this one
  │                      delivery }        │
  │ ◄──── { accepted, providerJobId }      │
  │                                        │
  │ ◄──── POST delivery.uploadUrl (files)  │   provider calls back
  │ ◄──── POST delivery.completeUrl        │
  │  GET  /jobs/{providerJobId}            │   only if the provider goes quiet
```

All bodies are JSON except the file upload. All paths are relative to the provider's base URL.

## Authentication

- **Server to provider.** Every request carries `Authorization: Bearer <secret>`, the shared secret you entered when adding the provider. Reject anything else with 401.
- **Provider to server.** The `delivery` object in an acquire request contains a token that is valid only for that job's upload and completion URLs. Send it as `Authorization: Bearer <token>`.

## `GET /capabilities`

Describes the provider.

```json
{
  "protocol": 1,
  "name": "Cold storage",
  "version": "1.4.0",
  "coverage": "must_resolve",
  "kinds": ["recording", "album"],
  "formats": ["flac", "mp3"],
  "maxConcurrent": 2
}
```

`version` is optional: your provider's own version. The server asks for capabilities every five minutes, and when the version changes it stops counting the tracks the provider could not supply before (see below), since a new version may supply them. Without a version, any other change to the answer counts as a new version. Report one, and bump it with every release, so a fix is noticed but nothing else is.

`coverage` decides how tracks appear before anyone asks for them:

- `must_resolve`: a track is playable on demand only after a `resolve` call returned an offer for it. Use this when the provider knows exactly what it has. The server asks about tracks as lists show them, in batches of up to 100, and remembers the answers: offers for 30 days, "nothing" for a day.
- `assume_available`: unowned tracks initially show as playable on demand. The server checks when an album page opens and as it prepares the next five queue entries, batching up to 100 recordings per call. It reuses available offers for up to an hour or until they expire. An empty answer or a failed delivery hides the track for a day if no other provider covers it. Open pages update as answers arrive, and playback skips known misses in the queue.

`holdings` is optional: see [Holdings](#holdings).

Either "nothing" (a miss) lasts a day, or until the provider changes: another `version` or capabilities, the operator turning it back on, giving it a new address or secret or saving its settings, or the operator choosing **Retry unavailable tracks**. Then everything it could not supply is asked for again.

## Settings

Optional. A provider that wants to be set up from the admin page, instead of with environment variables where it runs, declares its settings in `capabilities`:

```json
{
  "protocol": 1,
  "name": "Music folder",
  "coverage": "must_resolve",
  "kinds": ["recording", "album"],
  "settings": {
    "configured": false,
    "fields": [
      { "key": "folder", "label": "Folder", "type": "folder", "required": true },
      { "key": "rescanMinutes", "label": "Look for new files every", "type": "number", "default": 60, "min": 0, "max": 10080, "unit": "minutes" }
    ]
  }
}
```

The server draws a form from `fields` (`ProviderSettingField`), at most 24 of them:

| Field | |
|---|---|
| `key` | Starts with a lowercase letter, then letters and digits, up to 40 characters. Unique within the list. |
| `label` | 1 to 60 characters, shown as the form label. |
| `type` | `text`, `secret`, `folder` (a path on the provider's machine), `number`, `boolean` or `select`. |
| `required` | Boolean, default false. |
| `help` | Optional, up to 200 characters. |
| `placeholder` | Optional, up to 80 characters. |
| `default` | Optional string, number or boolean: what the provider uses when the value is unset. |
| `options` | For `select`: `[{ "value": "...", "label": "..." }]`, 1 to 50. |
| `min`, `max` | For `number`. |
| `unit` | For `number`: a short word shown after the input. |

`settings.configured` is false until the provider has been given values it accepts.

### `PUT /settings`

Authenticated like every other call.

```json
{ "values": { "folder": "/Volumes/archive/music", "rescanMinutes": 60 } }
```

Values are strings, numbers, booleans or null. Null, or a key left out, means unset. The call replaces every value; it is not a merge. Answer `200 { "configured": true }`, or 422 when the values cannot be used, with a summary and, where you know it, a message per field:

```json
{ "error": "The folder does not exist", "fields": { "folder": "This folder does not exist" } }
```

A rejected call leaves the provider with what it had. Keep the values in memory only: **the server owns them.** It stores them with the provider, `secret` fields encrypted, and sends them:

- when the admin saves them;
- when a `capabilities` answer says `configured: false` and the server holds values;
- when any call is answered 503 `not_configured` (below): it sends them, then repeats that call once.

So a provider that restarts is configured again the next time it is used, without waiting for the five-minute `capabilities` check.

While not configured, answer `/resolve` and `/acquire` with:

```
HTTP/1.1 503 Service Unavailable

{ "error": "not_configured" }
```

That answer never counts as a miss and never counts toward the provider being marked as failing (see [On the server](#on-the-server)). When sending the settings does not help, because none are stored or the provider now rejects them, the call is treated as busy: jobs wait and are sent again, and the provider's card shows why.

The server never returns a `secret` value to an admin client. It reports only whether one is set, and saving with that key left out keeps the stored value.

With `@squirmy/provider-kit`, pass `settings: { fields, apply }` to `createProviderServer`. The kit answers `PUT /settings`, checks the values against the fields (required, type, bounds, choices; defaults filled in) and calls `apply` with them; throw `ProviderSettingsError` from it to reject them. A provider without `settings` declares none and is unchanged.

## Holdings

Optional. A provider that keeps files the operator owns (a folder, an archive disk) can list them, so the operator can count them as part of the server's collection: its albums then show in everyone's library lists, Home and search like music on the server's own disk, with nothing copied until someone plays a song. Whether they count is the operator's choice, per provider, on the server; the provider only says it can list them, in `capabilities`:

```json
{ "protocol": 1, "name": "Music folder", "coverage": "must_resolve", "kinds": ["recording"], "holdings": { "revision": "3f1a9c:17" } }
```

`revision` is opaque text, up to 200 characters, that changes whenever the list would. The server compares it at every five-minute `capabilities` check and lists again when it changed. It is not part of the provider's identity: a new revision does not count as a new version, so it never clears misses.

### `POST /holdings`

One page of what the provider holds.

```json
{ "cursor": null, "since": "3f1a9c:12", "limit": 500 }
```

`cursor` is null for the first page of a listing and the previous page's `next` after that. `since` is the `checkpoint` of the last listing the server read to its end, or null when it wants everything. `limit` is at most 500.

```json
{
  "items": [
    {
      "id": "a91c…",
      "version": "1:41200000:1733312000000",
      "offerId": "file:a91c…",
      "path": "Lune Park/Low Tide/01 Foam.flac",
      "bytes": 41200000,
      "modifiedAt": "2024-12-04T11:33:20.000Z",
      "durationMs": 187000,
      "format": "flac", "lossless": true, "sampleRate": 44100, "bitDepth": 16, "channels": 2,
      "tags": { "title": "Foam", "artist": "Lune Park", "album": "Low Tide", "albumArtist": "Lune Park", "date": "2019", "track": 1, "disc": 1 },
      "contentId": "5be0…",
      "artwork": { "id": "folder:77d2…" }
    }
  ],
  "removed": ["0c4e…"],
  "next": null,
  "checkpoint": "3f1a9c:17",
  "full": false
}
```

An item (`ProviderHolding`):

| Field | |
|---|---|
| `id` | The provider's id for it, up to 200 characters, stable while it is the same item. |
| `version` | Opaque, up to 200 characters. Changes whenever anything else of the item would: the file was replaced or retagged. An item listed again with the same version is not written again. |
| `offerId` | Sent back unchanged in `/acquire` to have the file delivered, for as long as the item is listed. |
| `path` | Where it is at the provider, relative, with forward slashes, unique among its holdings. The server groups items into albums by folder and tags, as it groups files on disk, and orders tracks without a number by it. |
| `durationMs`, `format`, `lossless` | Required. `bytes`, `modifiedAt`, `bitrate`, `sampleRate`, `bitDepth` and `channels` are optional. |
| `tags` | What the file's own tags say (`ProviderHoldingTags`): titles, artists, album, date, track and disc numbers, genres, ISRCs, barcode, label and MusicBrainz ids. All optional. The server matches a holding from these as it matches a file from the tags it reads. |
| `contentId` | Optional. Identifies the content whatever its path (a checksum, an ETag). An item that appears under a new `id` while one with the same `contentId` goes away is the same file moved: its match and plays stay. In a full listing this is settled when the listing ends, so a copy listed before the file it was copied from is not taken for it. Without it, a move is a removal and an addition. |
| `artwork` | Optional `{ "id" }`, shared by the items of one album: a cover the provider serves at `GET /holdings/artwork/{id}`. |

`full` says what kind of listing this is, and every page of one listing says the same:

- `full: true`: everything the provider holds, page by page. When the last page arrives (`next` null), the server removes the holdings it was not given.
- `full: false`: only what changed since `since`: `items` added or changed, and the `removed` ids. Nothing else is touched. A provider that cannot tell what changed since `since`, or was given none, answers `full: true`.

`checkpoint` counts on the last page: it is what the server sends as `since` next time. With `since` current and nothing changed, the answer is one empty page.

A cursor the provider can no longer continue (it restarted, or its list changed too much since) is answered `409 { "error": "listing_expired" }`, and the server starts the listing again from the first page. While the list cannot be read (its disk is not attached, it is still being read for the first time), answer busy, as for `/resolve` (429, with `Retry-After` if you know): the server keeps what it has and asks again later. A provider that takes [settings](#settings) answers 503 `not_configured` until it has them.

The server guards against a provider that loses its files without saying so: a listing that would remove every holding the provider has is not believed. Nothing is removed, the reason is shown on the provider's card, and the next listing asks for everything. The operator removes them all by turning the option off.

### `GET /holdings/artwork/{id}`

The image behind an item's `artwork.id`, with its `Content-Type`; 404 when there is none. The server fetches it once per album that has no cover yet, and enrichment may later find a better one once the album is matched.

### Fetching a holding

Playing a holding is an ordinary `/acquire` of its `offerId`, delivered and checked as any other job, with three differences:

- **Anyone who can play the collection may start it,** not only users allowed to fetch: the operator already owns the file.
- **Only this provider is asked,** with the offer it listed. Its failures record no misses: the server leaves the item alone for ten minutes and then tries again. A provider that cannot be reached pauses playback, as any outage does.
- **The delivery is trusted by where it came from.** One audio file from the holding's own provider for the one song asked, with a length within 5 seconds of the listing's, is that song, whatever its tags spell. A file of another length is held to the ordinary rules; when they refuse it, or the provider declines or sends nothing usable, the listing may be out of date: the job fails without a miss and the server asks what changed in it. An item listed again at the same `version` keeps its ten-minute wait; one at another `version` is written again and tried at once.

The delivered file is cache, like any delivery: the cache may delete it, and the song stays in the collection, fetched again when played.

With `@squirmy/provider-kit`, pass `holdings: { revision, list, artwork }` to `createProviderServer`. `HoldingsLedger` does the paging and the "what changed since" bookkeeping for a provider that can say everything it holds: call `ledger.replace(items)` with the whole list whenever it may have changed, and pass the ledger's `revision` and `list`. Throw `ListingExpiredError` for a cursor that cannot be continued and `ProviderBusyError` while the list is not ready.

## `POST /resolve`

Asks what the provider can supply. Up to 100 items per call. Each item has a `ref` that the response echoes.

```json
{
  "items": [
    {
      "ref": "1",
      "kind": "recording",
      "recording": {
        "mbid": "9f9cf187-d6f9-437f-9d98-d59cdbd52757",
        "isrcs": ["GBAYE9700107"],
        "title": "Paranoid Android",
        "artist": "Radiohead",
        "durationMs": 387000,
        "album": { "title": "OK Computer", "mbid": "b1392450-e666-3926-a536-22c65f834433", "year": 1997, "disc": 1, "position": 2 }
      }
    }
  ]
}
```

Any identifying field may be null or empty; match on what is present, most specific first (MusicBrainz id, ISRC, then artist, title and duration).

```json
{
  "items": [
    {
      "ref": "1",
      "offers": [
        { "offerId": "flac:9f9cf187", "format": "flac", "lossless": true, "sampleRate": 44100, "bitDepth": 16, "bytes": 41200000, "etaSeconds": 5 }
      ]
    }
  ]
}
```

An item with an empty `offers` array cannot be supplied. An omitted item is left unanswered by background checks. `offerId` is opaque to the server. Respond within 15 seconds.

An `album` item asks for a whole release group (`ProviderAlbumQuery`: title, artist, MusicBrainz id, barcode and the track list). The track list is always the whole edition, so the provider can tell editions apart; a track marked `"wanted": false` is one the server already has (or does not need from this job) and must not be delivered, and a track without the field is wanted. The server sends album items only to providers whose `kinds` include `album`; otherwise an album request becomes one recording request per missing track. An album that no provider offers whole, that the provider declines, or that fails before any file arrives is also fetched as one recording request per missing track.

`ProviderOffer` can include `channels` (an integer from 1 to 16) and `spatial` (`"dolby_atmos"` for a Dolby Atmos mix). Both fields are optional and accept `null`. Leave `spatial` unset or `null` for mono and stereo offers. Return separate offers for each format the provider can deliver. An optional `label` of up to 80 characters (such as `"CD-quality FLAC"`) is shown in the client's format picker. Omit it or send `null` to let the client format the quality details.

For a request that leaves the tier to policy, the server takes lossless offers first (or lossy first when the operator turns `preferLossless` off). Within a tier, higher sample rate × bit depth ranks lossless offers and higher bitrate ranks lossy offers. Expired offers (`expiresAt` in the past) are skipped.

Under `/api/v1`, Squirmy clients can list offered tiers with `GET /albums/:id/acquire/formats` and request one with `POST /albums/:id/acquire?tier=...`. Supported tiers are `hi_res_lossless`, `lossless`, `dolby_atmos`, and `lossy`. The server returns `202` with the acquisition jobs, `409 already_available` if it already has the complete tier, or `404 not_available` if no provider can supply it. Legacy clients can still use `spatial=dolby_atmos`. The operator can also enable `fetchDolbyAtmos` to queue a spatial copy alongside an ordinary stereo fetch when both are offered.

The `price` field on an offer is reserved for purchasing. This version of the server ignores any offer that has one: it is never chosen, and a track with only priced offers stays gray.

## `POST /acquire`

Starts fetching one offer.

```json
{
  "jobId": "0193a5c2-7b1e-7c3a-9d2f-5e8a4b6c1d20",
  "offerId": "flac:9f9cf187",
  "delivery": {
    "uploadUrl": "https://music.example.com/api/v1/acquisition/deliveries/0193a5c2-…/files",
    "completeUrl": "https://music.example.com/api/v1/acquisition/deliveries/0193a5c2-…/complete",
    "token": "…"
  }
}
```

Respond quickly with `{ "accepted": true, "providerJobId": "…" }` and do the work in the background, or `{ "accepted": false, "error": "…" }` (the job then ends as `rejected`, and the tracks count as ones this provider cannot supply for a day). A provider that cannot take another job right now answers `{ "accepted": false, "reason": "busy", "error": "…" }`: the server asks again later (after 5 seconds, doubling up to a minute) and does not count it against the tracks. For providers older than the field, an `error` starting with "Provider is busy", or one saying it is rate limited or got too many requests, is read the same way. An HTTP 429 to `/resolve` or `/acquire` (or a 503 with `Retry-After`) is busy too, and the server waits at least as long as `Retry-After` says, up to five minutes. A bare 503 counts as the provider being down. The server may send the same `jobId` twice, after a restart; treat it as an idempotency key and do not fetch twice, but use the `delivery` from the latest request: it carries a new token, and the old one no longer works.

The server sends at most `maxConcurrent` jobs to a provider at once, counting jobs it has handed over and not yet seen delivered; others wait their turn, the track being played first, then tracks coming up in a queue, downloads, and library saves.

The operator can set a provider's coverage on the server; that choice wins over the `coverage` in later `capabilities` answers.

## Delivering files

1. `POST delivery.uploadUrl` as `multipart/form-data` with one or more `file` parts. Keep the original filename and extension. A text field `relativePath` sent just before a file part names its path inside the delivery (`Album/01 Song.flac`), which keeps an album's files together. An album may be sent in one request or several. The answer is `ProviderUploadResponse`: each file `accepted`, or `rejected` with a reason (not audio, an unsafe name, `empty_file` for audio of zero bytes). A file larger than the operator's per-file limit (`maxFileBytes`) ends the request with 413 and fails the job, and so does going past what the job may receive in all: 1.25 × `maxFileBytes` per requested track, and four files per requested track plus two (`import_too_large`, `import_too_many_files`).
2. `POST delivery.completeUrl` with `{ "status": "completed" }`, or `{ "status": "failed", "error": "…" }`. A job you took but cannot do right now (your source rate limited you) fails with `"reason": "busy"`: before any file was uploaded, the server sends the same `jobId` again later, with a new `delivery`, and does not count it against the tracks or the provider. Run it again then. After files were uploaded it ends the job, still without counting it against the tracks.

Both URLs answer 401 `invalid_delivery_token` for a missing or wrong token (including another job's), 409 `job_not_active` once the job has ended, and 429 past 120 requests a minute per job and address.

The server then runs its normal import: read tags, identify, file into the library. Then it checks the delivery against the request. A requested track is delivered when, after the import:

- the pipeline linked a delivered file to it (for example by the MusicBrainz id in its tags); or
- a delivered file is plainly the same recording: it shares an ISRC with it, or has the same title and artist ("Artist feat. Other" counts as "Artist") with a length within 5 seconds. With an AcoustID key configured and a MusicBrainz id requested, AcoustID must not name only other recordings for the file. Two different MusicBrainz ids are never the same recording.
- When the pipeline linked the file to a recording the server already has other files for, ISRCs in the file's tags and matching titles do not count: the requested recording must share an ISRC with that recording in the server's catalog, or AcoustID must name it for the file.

In the second case the two catalog rows are merged, so the id that queues and playlists hold plays: a row with a MusicBrainz id wins over one without, otherwise the requested row wins. A file that does not match is deleted and the job fails; so are delivered files the request did not ask for, unless one is already the only copy of a track in use. Delivered files are a cache on the server: they are filed apart from the operator's own music and may be deleted later to keep under the operator's limit, then fetched again when played.

## `GET /jobs/{providerJobId}`

Polled only when a job has had no upload or completion for a while.

```json
{ "status": "running", "progress": 0.4 }
```

A `failed` job may carry `"reason": "busy"`, read as for `complete`.

`status` is `queued`, `running`, `completed` or `failed`. The server polls a job that has had no upload or completion for a minute. `failed` fails the job; `completed` is treated as a completion. A job that has not delivered within the operator's timeout (`timeoutSeconds`, 15 minutes by default) is marked failed on the server, and later uploads for it are refused.

## Adapters the desktop app runs

When the server runs under the [desktop app](./server/desktop.md), the adapters in this repository that have a manifest are offered in **Admin → Providers**, and the desktop app runs the ones the admin adds as child processes on loopback. The server still only speaks this protocol to them; it never loads adapter code. There is no remote index: the catalog is the adapters that ship with the desktop app.

The manifest is `adapter.json` in the adapter's package folder (`AdapterManifest`):

```json
{
  "id": "cold-storage",
  "name": "Music folder",
  "summary": "Plays music from a folder outside the library. A file is copied in when someone plays it.",
  "entry": "dist/main.js",
  "settings": [
    { "key": "folder", "label": "Folder", "type": "folder", "required": true }
  ]
}
```

`id` is lowercase letters, digits and dashes, up to 40 characters. `entry` is the script Node runs, relative to the adapter folder. `settings` is the same list the adapter answers in `capabilities.settings.fields`; the cold-storage adapter reads the file for both, so they cannot differ.

The desktop app starts the entry with `PORT`, `HOST=127.0.0.1`, `SQUIRMY_ADAPTER_SECRET` (the shared secret, which it generates), `SQUIRMY_ADAPTER_MANAGED=1` and `NODE_ENV=production`, and nothing specific to the adapter. A managed adapter therefore:

- takes its secret from `SQUIRMY_ADAPTER_SECRET` and its settings only from `PUT /settings`, so it starts not configured;
- stops cleanly when its stdin closes or a line `shutdown` arrives on it;
- is ready when `GET /capabilities` with the secret answers 200.

The kit has both conventions: `adapterEnvironment()` reads the variables, and `stopOnShutdown(close, { managed })` stops on SIGTERM, SIGINT and, when managed, stdin.

## On the server

A job goes `resolving → queued → downloading → importing → completed`, or ends `failed` or `rejected`. Each change is published to the requesting user as `acquisition.updated`. A playback session waiting on the track (`preparing`) becomes `ready` as soon as a delivered file has been read, linked and checked against the request, while identification and filing carry on, and `failed` when the job fails: a track the provider has no offer for, declines or delivers wrongly is skipped and playback goes on, while a provider that cannot be reached, or is failing (below), pauses playback with a reason. If identification later finds the file is a different recording, the job fails then and the file is deleted, so a device playing it stops at its next read and later plays of it fail. A failed job records a miss, so the track is gray for a day. Failures that are the provider's (a call to it fails, it reports the job failed, or it never delivers) also count against the provider: once three different tracks have failed with nothing delivered in between, the server treats it as failing, records no misses for its failures and clears those of the streak, shows the outage on its admin card with the last error, and pauses waiting playback with a reason. The first job it completes ends that. A 503 `not_configured` is neither a miss nor one of these failures: the server sends the [settings](#settings) and asks again. So a provider that loses its sign-in should keep answering and fail jobs with an `error` that says so, rather than declining every request: declined jobs record misses as before. `GET /api/v1/admin/acquisition/jobs` lists every job with who asked, the provider, the status and the error.

## What the server enforces

- Only users the operator has allowed may trigger a fetch (admins, and members with "can acquire"). A song a provider holds for the collection is the exception: anyone who can play the collection plays it.
- One job in flight per track or album: requests from several devices or users join it.
- Per-file size limit, a byte and file budget per job, concurrency per provider, and a limit on how many jobs a member may have running.
- An optional cache limit: past it, the least recently played delivered files nobody holds on to are deleted. Requests are never refused because of it.
- Every job is recorded with who asked, what for, which provider, and the outcome.
- Files that arrive this way are marked with their source, so they can be listed and removed.
- Every call to a provider has a timeout, sends the shared secret, follows redirects only within the provider's own address, reads at most 4 MiB, and is validated against the schemas. A provider that misbehaves fails its own jobs and nothing else.
- Setting values are stored on the server, `secret` fields encrypted, and sent only to the provider they belong to.
