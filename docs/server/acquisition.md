# Acquisition providers

An acquisition provider is a separate service that can supply audio files for music the server does not have yet. You run it next to Squirmy, or, under the [desktop app](./desktop.md), Squirmy runs one of the adapters that ship with it. With one connected, tracks it can supply stop being gray: playing one fetches the file in the background, imports it like any other music, and starts playback when it arrives.

This page explains how to connect one, managed providers, counting what a provider holds as part of your collection, the coverage modes, the policy settings, what users see, and how deliveries are checked, with the bundled cold-storage provider as a worked example.

## Before you start

- **It is off by default.** Nothing is fetched and no provider is contacted until an admin adds one.
- **Squirmy ships no providers that fetch from third parties and names none.** The [protocol](../provider-protocol.md) is generic. What you connect is your decision and your responsibility.
- The repository includes two reference providers: **cold storage**, which serves files from a folder of your own music that you keep off the main library, and a **mock** that makes quiet test tones, for trying the feature out.
- **Priced offers are ignored in this version.** The protocol reserves a `price` field for a later purchasing feature. Until then the server never chooses an offer that has one, and a track with only priced offers stays gray.
- Acquired music is filed into a [managed folder](./organizing.md#make-a-folder-managed), so you need one.

## Connecting a provider

In **Admin → Providers**:

1. **Add provider**, with a name, its base URL and the shared secret you configured on the provider (at least 8 characters). The server asks it for its capabilities right away; the card shows what it reports (its name, single songs or whole albums, formats, how many requests at once) and when it last answered, or its last error. The server asks every enabled provider again every five minutes, so these stay current; a provider that stops answering then shows its error, but is not marked **Failing** for that alone. When fetches of three different tracks fail in a row with nothing delivered in between (its sign-in to its source ran out, say), the card is marked **Failing** and says since when, with the last error; the first track it delivers after that clears it. **Test connection** asks again. When some tracks are unavailable because it could not supply them, the card says how many, with **Retry unavailable tracks (N)** (see [Tracks a provider could not supply](#tracks-a-provider-could-not-supply)). The secret is never shown again; editing leaves it alone unless you type a new one.
2. **Tell the provider where to deliver**, under **Policy → Delivery address**, when it reaches the server at another address than the server’s public or local address (see below).
3. **Allow people to fetch.** Admins always can. For members, turn on **Can fetch missing music** in **Admin → Users**.

A provider you run yourself and connect this way is a **custom provider**. Under the desktop app there is a shorter way for the adapters it ships: see [Managed providers](#managed-providers).

The switch on a provider's card turns it off and on, and its menu edits or deletes it. **Cache** shows what fetched music takes: **Cached** (size and number of files, with how many are lossy), **Kept** (files that are never deleted by eviction because someone queued them, played them in the last day, or pinned them when cache pins are enabled. With **Keep saved music in cache** on, this also includes saved songs, saved albums and playlist tracks), **Can make room** (the rest, least recently played first), and the **Limit** with how much of it is used, plus **Clear cache…** to delete lossy or all cached files on demand. **Requests**, at the bottom, lists every fetch with who asked, what for, the provider, the state and the error, as they happen, newest first; filter it by state. It shows 100 at a time, and **Show older requests** under the list loads the next 100.

### Through the API

These calls need an admin session token. For an account with two-factor authentication, [complete the second sign-in step](./authentication.md#two-factor-authentication) to get the token.

```sh
SERVER=https://music.example.com
TOKEN=$(curl -s -X POST $SERVER/api/v1/auth/login -H 'Content-Type: application/json' \
  -d '{"username":"admin","password":"your password"}' | jq -r .token)
```

1. **Add it** with its base URL and the shared secret you configured on the provider (at least 8 characters):

   ```sh
   curl -s -X POST $SERVER/api/v1/admin/acquisition/providers \
     -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
     -d '{"name":"Cold storage","baseUrl":"http://cold-storage:4800","secret":"the shared secret"}'
   ```

   The server asks the provider for its capabilities right away. The answer shows them, `coverage`, and `lastError: null` when it worked. The secret is never returned.

2. **Tell the provider where to deliver.** The provider uploads files back to Squirmy at a URL the server gives it. That URL starts with the policy's `deliveryBaseUrl`, else `PUBLIC_URL`, else `http://localhost:<PORT>` (port 4747 by default). A provider in another container usually needs the address of Squirmy on the Docker network:

   ```sh
   curl -s -X PATCH $SERVER/api/v1/admin/acquisition/policy \
     -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
     -d '{"deliveryBaseUrl":"http://app:4747"}'
   ```

3. **Allow people to fetch.** Admins always can. For members, turn on **Can fetch missing music** in **Admin → Users**.

Other calls:

| Call | What it does |
|---|---|
| `GET /api/v1/admin/acquisition/providers` | Lists providers with their capabilities, last success, last error and `unavailableTracks`. |
| `POST /api/v1/admin/acquisition/providers/:id/test` | Asks for capabilities again. |
| `POST /api/v1/admin/acquisition/providers/:id/clear-misses` | **Retry unavailable tracks**: answers `{ cleared, provider }`, with how many tracks it had made unavailable. |
| `PATCH /api/v1/admin/acquisition/providers/:id` | Changes `name`, `baseUrl`, `secret`, `enabled`, `priority`, `coverage` (see [Coverage modes](#coverage-modes)), `settings` (see [Provider settings](#provider-settings)) or `includeInCollection` (see [Music a provider holds](#music-a-provider-holds)). With several providers, higher priority is tried first. |
| `POST /api/v1/admin/acquisition/providers/:id/sync-holdings` | Reads everything the provider holds again, for a provider whose holdings count as part of the collection. Answers the provider with `collection.state` `syncing`, or 409 `provider_not_in_collection` when the option is off. |
| `DELETE /api/v1/admin/acquisition/providers/:id` | Removes it, and what it holds from the collection. A managed provider's process is stopped first. |
| `GET /api/v1/admin/acquisition/catalog` | The adapters this server can run as [managed providers](#managed-providers). Empty unless the desktop app runs the server. |
| `POST /api/v1/admin/acquisition/providers/:id/restart` | Restarts a managed provider's process. |
| `GET /api/v1/admin/acquisition/jobs` | Every fetch: who asked, for what, why (`origin`), which provider, status and error. |
| `GET /api/v1/admin/acquisition/usage` | The fetched-music cache: `cachedFiles`, `cachedBytes`, `pinnedFiles`, `pinnedBytes`, `lossyFiles`, `lossyBytes`, `lossyPinnedFiles`, `lossyPinnedBytes` and `limitBytes` (see [The cache](#the-cache)). |
| `POST /api/v1/admin/acquisition/cache/clear` | Clears cached files by `scope` (`"lossy"` or `"all"`) and `includePinned` (`true` or `false`), returning `{ deletedFiles, deletedBytes, usage }`. |
| `GET/PATCH /api/v1/admin/acquisition/server` | Configures sharing this Squirmy instance as a protocol v1 acquisition provider for other Squirmy servers (off by default). |
| `GET/POST /api/v1/admin/acquisition/server/keys`, `DELETE /api/v1/admin/acquisition/server/keys/:id` | Creates, lists, and revokes named peer keys used as the shared secret by downstream Squirmy instances. |

## Managed providers

When the desktop app runs the server, **Admin → Providers** also offers the adapters that ship with it, and the desktop app starts the one you add on this computer. There is no service to add to a Compose file, no shared secret to make up and no delivery address to set.

1. **Add provider** opens on a list: each adapter by name with a line about what it does, and **Custom provider** last, which is the address and shared secret form described above.
2. Choose an adapter and fill in its settings. **Back** returns to the list.
3. **Add provider**. The desktop app starts the adapter and the adapter reads its settings, which can take a few seconds; the dialog stays open until that has an answer. A setting the adapter refuses is said under its field, and nothing is added.

A server the desktop app does not run has no list: **Add provider** goes straight to the address and shared secret form.

One adapter ships today: **Music folder**, for music you own but keep off the library (the cold-storage provider of the [worked example](#worked-example-cold-storage)). Its settings:

| Setting | |
|---|---|
| **Folder** | The folder with the music files, on the computer running Squirmy. Browse to it or type its path, as when adding a library folder: the folder on screen is the one used. In a browser on that computer, **Choose folder…** opens the system's folder dialog. It is only read. A folder that does not exist or cannot be read is refused. |
| **Look for new files every** | Minutes between rescans. Default 60. With 0 the folder is read only when the settings are saved. |

What is different about a managed provider:

- **The desktop app runs it.** It starts and stops with the server, is restarted on its own when it crashes, and writes to the desktop app's log. Its card says nothing about this while it runs. Otherwise it says **Starting…**, that it is stopped, or **Not running** with the reason, and the last two have a **Restart** button. **Restart** is also in the card's menu. The card follows the process within a few seconds while the page is open.
- **Its address and secret are not yours to set.** The desktop app chooses a free local port and generates the secret, and the server follows them when they change. Its card shows no address, and **Edit…** has its name, its settings and its priority.
- **It delivers locally.** Files go straight to the server on this computer, whatever **Policy → Delivery address** or `PUBLIC_URL` say. With the [relay](./relay.md) on, nothing is uploaded through it.
- **Deleting it stops it.** Its process is stopped and the desktop app forgets its port and secret.

Everything else on this page applies to it as to any provider: coverage, priority, the policy, the cache, who may fetch.

The list of adapters is fixed: it is the adapters in Squirmy's own repository, built into the desktop app. Nothing can be added to it at runtime, and the server never runs adapter code inside itself. Managed providers are not available under Docker; there, run the adapter as a service (see the worked example).

If a later version of the desktop app no longer ships an adapter, its provider is kept, with an error on its card saying so. The same happens when the database is moved to a server the desktop app does not run. Delete it, or connect the adapter as a custom provider instead.

Through the API, `GET /api/v1/admin/acquisition/catalog` lists the adapters with their settings, and a provider is created with the adapter's id instead of an address and a secret:

```sh
curl -s -X POST $SERVER/api/v1/admin/acquisition/providers \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"adapterId":"cold-storage","settings":{"folder":"/Volumes/archive/music"}}'
```

The answer has `managed` (`adapterId`, `state`, `error`) and `settings`. When the adapter does not accept the settings the answer is 422 `provider_settings_rejected` with a message per field in `error.details.fields`, and nothing is created. `name` is optional and defaults to the adapter's.

## Music a provider holds

Some providers keep music you own: the **Music folder** adapter, or the cold-storage provider, serves a folder you keep off the library. Such a provider can list what it holds, and you can choose to count all of it as part of your collection. Its albums and songs then appear in Albums, Songs, Artists, Home's recently added and search, for everyone, as if the files were on the server, while nothing is copied until someone plays a song. Playing one fetches it from the provider, like any fetch; the copy is [cache](#the-cache), and when the cache lets it go the song stays in the collection and is fetched again next time.

The option is **Include in collection** on the provider's card. It is off for every provider until you turn it on, and only offered for a provider that can list what it holds. While it is on, the card says how many tracks are in the collection and when it last synced, that it is syncing, or why the last sync failed, with **Sync now**. Turning it off asks first, and the card says while its tracks are being removed. A provider that is turned off keeps its tracks in the collection, but they do not play until it is turned back on. Through the API it is `PATCH /api/v1/admin/acquisition/providers/:id` with `{ "includeInCollection": true }` (409 `provider_has_no_holdings` for a provider that cannot list them).

- **Everyone plays it.** A song a provider holds for the collection plays for everyone who can play the collection, including members without **Can fetch missing music**. That permission still decides everything else a provider could fetch.
- **It follows the provider.** Turning the option on reads the provider's whole list; a large folder takes a while, and the card says when it is syncing. After that the server asks for what changed whenever the provider says its list did (it checks every five minutes) and at least once a day, and again in full when you save the provider's settings. Files added there appear, files changed there are read and matched again, and files removed there leave the collection, with any album or artist only they used. A file the provider has moved keeps its match and plays when the provider can tell it is the same file. **Sync now** (`POST …/providers/:id/sync-holdings`) reads everything again.
- **Nothing is removed by mistake.** When the provider cannot be reached, is busy, or lists nothing at all while it held music before (its disk is not attached), what it held stays and the card shows why. Turn the option off to remove it all.
- **Matching, covers and lyrics work as for files on disk.** Its songs are matched from the tags the provider lists; an album's cover comes from the provider's folder or files, else from enrichment once it is matched. Fix a wrong match as you would for any album. What needs the audio itself (fingerprints, loudness, sonic analysis) has nothing to work on until a song is played, and these songs are left out of duplicates and file health.
- **Turning it off, or deleting the provider, takes it out of the collection.** Copies already fetched stay as cache until the cache lets them go.
- **Admin → Library** counts these songs in its tracks, albums and artists, and not in its files or size (the `remote` count in `GET /admin/library/stats`).

A provider's `collection` in `GET /api/v1/admin/acquisition/providers` says where it stands: `supported` (it can list what it holds), `enabled` (the option), `state` (`off`, `syncing`, `synced`, `error` or `removing`), `items` (how many of its songs are in the collection), `lastSyncedAt` and `error`.

A failed fetch of such a song does not make it unavailable for a day as other misses do: the song is left alone for ten minutes, then shows as playable again and is tried again. When the provider sends a different file from the one it listed, the server asks it what changed; a song it still lists as before keeps its wait.

Subsonic apps see this music too while [on-demand playback](./subsonic.md#on-demand-search-and-playback) is on.

## Provider settings

A provider can declare settings of its own (a folder, an access token, a region), and then you enter them in Squirmy instead of configuring the provider where it runs. Every managed provider works this way. A custom provider does when it was written to: after you add it, its card says **Waiting for its settings**, with **Edit…** beside it, and it supplies nothing until you save them.

The settings are in the provider's **Edit…** dialog, between its name and its priority. The form is drawn from what the provider declares: text, secrets, folders, numbers, switches and choices. A field left empty is unset.

- **The provider checks what you save.** A value it cannot use (a folder that is not there, a token it does not accept) is refused with a message under the field, and nothing is saved. The provider has to be running to save its settings.
- **Squirmy keeps the settings, not the provider.** They are stored in the database, secret values encrypted, and are part of a [backup](./backup.md). When the provider restarts, the server gives them to it again the next time it is used.
- **Secret values are never shown again.** The field is empty and says a value is saved. Leave it empty to keep it, or type a new one.
- **Saving can take a moment.** The provider reads the new values before it answers (a folder is read through), and the dialog stays open until it has. Settings you did not change are not sent again.
- **Saving settings asks again for unavailable tracks**, as changing the address does: another folder may hold what the last one did not.
- If a provider stops accepting its stored settings (the disk with the folder is unplugged), its card shows the reason as its last error. Fetches wait instead of failing, and no track is marked unavailable because of it. Fix the cause and press **Test connection**, or save the settings again.

Through the API, a provider's `settings` has the `fields` it declares, the stored `values` and whether it is `configured`. A secret field appears in `values` as `true` when it has a value and is absent otherwise. Save with `PATCH /api/v1/admin/acquisition/providers/:id` and `{ "settings": { … } }`: the values replace the stored ones, so a key left out or `null` is unset, except that a secret field left out keeps its value and `null` removes it.

## Coverage modes

A provider says how it covers music, which decides what turns from gray to playable:

- **`must_resolve`**: a track is shown as playable on demand only after the provider confirmed it has it. The server asks about tracks as lists and pages show them, in batches of up to 100, and remembers the answers: offers for 30 days, "nothing" for a day. Lists update a moment later, once the answers arrive. Cold storage works this way.
- **`assume_available`**: tracks you do not own initially show as playable on demand, and so does an album found by search before its track list is known. Opening an album checks the tracks in the background, and the server checks up to five tracks ahead as it prepares the playback queue. A track grays out live if no provider can supply it, and playback skips it if already queued. The server remembers misses for a day and reuses offers for up to an hour. An outage or a busy response leaves an unanswered track's availability as it was. If consecutive delivery failures mark a provider as failing, the tracks affected by that streak become playable again.

### Tracks a provider could not supply

A track a provider could not supply (it found nothing, refused, or delivered the wrong thing) is unavailable from it for a day. That day ends early when the provider changes, because the cause may be gone:

- it reports another version (or, if it reports none, other capabilities). The server asks every enabled provider every five minutes, so updating a provider is enough;
- you turn it off and on again, give it a new address or secret, or save its settings;
- you press **Retry unavailable tracks (N)** on its card. Use this when you fixed something the provider cannot report, such as its source's settings.

Then its tracks can be checked again when someone opens an album or prepares them for playback. The old records stay, for the history, until they expire.

An album page lists the songs of one edition, and a provider can only supply versions it carries. When MusicBrainz lists a digital release out the same day as the CD, the page shows the digital one, the edition stores sell: a CD can hold versions only it has (a solo take, a demo), which stay gray. Music fetched for an album does not tie its page to the edition it showed then; it chooses again the next time its details are refreshed. A provider that is only busy or rate limited never makes a track unavailable: the server asks again after a few seconds, longer each time, and the request waits.

If Squirmy cannot import a delivery, for example because the managed library drive is missing, the filesystem is read-only, or the disk is full, the job shows the import error and the track stays eligible for another fetch. The same applies when identification times out or the importer cannot read the audio. These errors leave provider health unchanged. A readable delivery verified as the wrong recording still counts as a miss.

### Setting the mode

The provider declares its mode, but you can set it: `PATCH /api/v1/admin/acquisition/providers/:id` with `{"coverage":"assume_available"}`. Do this for a provider that can fetch nearly anything, so search results are playable on first sight instead of a moment later. Your choice stays when the server asks the provider for its capabilities again; set the other value to change it back.

## Policy

Under **Admin → Providers → Policy**, or `GET` and `PATCH /api/v1/admin/acquisition/policy`:

| Key | Default | What it does |
|---|---|---|
| `subsonicOnDemand` | `false` | Let users with fetch permission search provider music and play it in [Subsonic clients](./subsonic.md#on-demand-search-and-playback), and list music a provider holds for the collection there, for everyone. |
| `subsonicStreamWaitSeconds` | `30` | Seconds a Subsonic request waits for a missing song, from 5 to 120. The job can finish after the client disconnects. |
| `preferLossless` | `true` | With several offers, take lossless first, then the highest quality. |
| `fetchDolbyAtmos` | `false` | **Also fetch Dolby Atmos** on screen. When a provider offers Dolby Atmos alongside stereo, also fetch it as an additional [version](./library.md#several-copies-of-one-album). |
| `maxFileBytes` | 500 MiB | A delivered file above this fails the job. A job may receive 1.25 × this per requested track in all, and four files per track plus two (audio, cover, lyrics, cue sheet); more fails the job. |
| `storageQuotaBytes` | `0` (no limit) | **Cache limit** on screen. The cache limit: once fetched music adds up to more, the least recently played files nobody holds on to are deleted, down to 90%. A fetch is never refused because of it. See [The cache](#the-cache). |
| `keepSavedMusic` | `true` | **Keep saved music in cache** on screen. While on, saving (hearting) an album or song fetches its missing tracks in the background and protects saved music and playlists from eviction. Turn it off so saving has no effect on fetching or eviction and unused library songs can be cleared and fetched again when played. |
| `cachePinsEnabled` | `false` | **Allow pinning music in cache** on screen. Lets people explicitly pin albums, songs or playlists (**Keep in server cache**) so eviction never deletes their cached files. Stored pins are kept if you turn it back off. |
| `timeoutSeconds` | `900` | A job that has not delivered by then fails. 30 to 86,400. |
| `targetRootId` | `null` | **Keep in** on screen. The managed folder whose `_Fetched/` holds the cache. `null` uses the same folder as uploads (`importRootId`, else the only managed folder). |
| `deliveryBaseUrl` | `null` | The origin of the delivery URLs handed to providers. Not used for managed providers, which deliver on this computer. |

## The cache

Everything a provider delivers is cache, not part of anyone's library. Playing a track fetches it and keeps its file so it plays at once next time; adding to a library is only ever the heart (**Save to library**) in Squirmy's apps, or a star in a Subsonic app. Fetched files:

- are filed under `_Fetched/` in the managed folder, with the folder's usual layout inside, so your own folders hold only music you brought. A filed file is not moved again when its album later gets a year or a corrected title, but it is when its artist credit changes (a folder named after the artists its tags ran together, `Grimes, VADAKIN`, becomes `Grimes & VADAKIN`), and folders left empty are removed;
- open no reviews, are left out of **Imports** (`GET /imports?kind=acquisition` lists them) and of the counts in **Admin → Library**, and are counted by `GET /admin/acquisition/usage` instead;
- are deleted when they are not what was asked for (another song, an extra track nobody uses, a file nothing identified), rather than kept for review.

With `storageQuotaBytes` set, an hourly job (and one after each fetch, policy change or cache-pin removal that leaves the cache over the limit) deletes the least recently played files until the cache is under 90% of the limit. A file is never deleted while it is in anyone's queue, was played in the last 24 hours, or is in its first hour on the server. While `keepSavedMusic` is on (the default), files are also kept while anyone has saved (hearted) the album or track or has the track in a playlist; turning `keepSavedMusic` off lets unused library and playlist songs be cleared like anything else and stops saving from fetching missing tracks ahead of time. When `cachePinsEnabled` is turned on, people can also choose **Keep in server cache** on specific albums, songs or playlists to protect them from eviction even with `keepSavedMusic` off. A deleted track stays in libraries and is still playable: the next play fetches it again. If what people hold on to is more than the limit, everything else goes and the cache stays over it; raise the limit. With `0` nothing is deleted.

To free space right away, or to let older lossy deliveries re-fetch as lossless after changing **Prefer lossless** or upgrading a provider, press **Clear cache…** under **Admin → Providers → Cache**. Choose **Lossy files only** or **Everything in the cache**, and optionally turn on **Include saved and pinned files** to include kept files as well. Active imports, read-only folders and songs playing right now are left alone, cached offers for the cleared songs are dropped so providers are asked fresh, and libraries and playlists stay untouched.

Files outside a managed folder are never deleted, and a fetched file you move out of `_Fetched/` yourself becomes part of your collection. An upload or inbox file is never dropped as a duplicate of a fetched file. If the database is ever restored without them, files found under a managed folder's `_Fetched/` are taken back in as cache.

Upgrading from a version where the quota refused new fetches: if fetched music was already near the quota, the first hourly run deletes everything unpinned down to 90% of it.

## Limits

- One fetch runs per track or album and requested tier at a time. If two people or devices ask for the same tier, they share it.
- Waiting fetches start in this order: the track being played, then tracks coming up in a queue, then downloads to a device, then songs and albums someone saved to their library. A playing track never waits behind a library save.
- A member allowed to fetch can have 100 fetches running at once (admins have no limit). The acquire routes, including format lookups, allow 120 requests a minute per user.

## What users see

- The album’s format picker lists the copies on the server and, for listeners with fetch permission, formats offered by a provider. Choosing an on-demand format sets it as your preference across devices. Missing songs are fetched in that format as you play them. Admins can see the requested tier under **Requests**.
- In the web app, albums and tracks a provider can supply look like any other for people who may fetch: nothing says where their files are ([The web app](../use/web.md#music-that-is-not-on-the-server-yet)). The [iOS app](../use/ios.md#on-demand-songs) shows them the same way, and downloading an album, playlist or song to the phone asks the server to fetch what it is missing, then downloads each song as it arrives. While **Keep saved music in cache** is on, hearting an album (saving it to your library) asks the server to fetch its missing songs; when it is off, saving adds the album to your library without fetching its files until you play them. Songs fetched by playing them, fetched ahead of playing, or downloaded to a device are kept as cache and are not added to anyone's library.
- Pressing play queues them as usual. While the current track is fetched the web player shows its buffering spinner (and "Still loading…" after eight seconds), and the session waits at its start; it plays as soon as the file arrives. Upcoming tracks in the queue are fetched ahead of time.
- If the provider doesn't have the song playing (it has no free offer, declines, or delivers something else), a light notice says **Skipped “Title” — not available** (one notice that counts them when several are skipped in a row), playback moves on to the next song it can play, and the song shows gray, "Not available", for a day. An upcoming song that fails turns gray at once and is skipped, with the same notice, when its turn comes. The song a listener started themselves is not skipped: playback stays on it, paused, with **Couldn’t play “Title”**. When none of the songs left in the queue are available, playback stops with one notice saying so. After five different songs in a row turn out unavailable with nothing delivered in between, playback pauses instead of skipping on: that usually means the provider is wrongly answering that it has nothing, so check its card.
- When fetching itself is down (the provider counts as failing, can't be reached, or no provider is enabled), playback pauses at the first song that fails, keeps the rest of the queue, and the notice says the server can't fetch music on demand right now. An outage grays nothing out: the songs it touched stay playable, including any skipped as unavailable before the provider was marked failing, and they are fetched again when playback goes on.
- Any other failure skips the song with **Couldn’t play “Title”**; after three of those in a row playback pauses rather than skipping through the queue.
- Autoplay and mixes include tracks the provider can fetch for members allowed to fetch, chosen for how well they fit, not for being on the server already (a song on the server only wins a near tie for the first spot, so it starts at once); other members get only tracks on the server. For members allowed to fetch, a **Similar songs** mix can start from any song or album the provider covers, even with none of it on the server; for others, it is offered only from a song or album they can play.
- A member without **Can fetch missing music** sees those tracks gray, and their row and menu say to ask an admin. Music a provider holds as part of the collection is the exception: it plays for everyone ([Music a provider holds](#music-a-provider-holds)).
- Subsonic apps sync each person’s library from files already on the server. The optional [on-demand policy](./subsonic.md#on-demand-search-and-playback) also lets eligible listeners discover provider music in live search and fetch it on first play, and adds music a provider holds for the collection to everyone's library there.

## How deliveries are verified

A delivery goes through the normal [import pipeline](./adding-music.md#what-an-import-does): tags are read, the album is identified, and it is filed into the managed folder. Then the server checks that what arrived is what was asked for. A requested track counts as delivered when:

- the import linked a delivered file to it (for example by the MusicBrainz id in the file's tags); or
- a delivered file is plainly the same recording: it shares an ISRC, or has the same title and artist with a length within 5 seconds. With an AcoustID key set and a MusicBrainz id requested, AcoustID must not identify the file only as other recordings. Two different MusicBrainz ids never count as the same recording.

When the file is linked to a track the server already has other files for (its tags carry that track's MusicBrainz id), the provider's word is not enough: the requested track must share an ISRC with that track in the server's own catalog, or AcoustID must identify the file as it. A provider cannot swap the audio of a track everyone plays by tagging a file that way.

A verified file goes on the album it was asked for, as that album's track, and is filed with it under `_Fetched/`. A track asked for without an album (a popular track on an artist page) goes on the album its own tags name, when one of its artists has exactly one album of that title; a bonus track of an edition the album's track list lacks (a Japanese edition, say) is filed with that album under its own number. When search knew an album under two rows, the file goes on the one with the full track list and the other row becomes a link to it. Deliveries made before these rules are placed the same way when the server starts and once a day.

A file that does not match is deleted, is never linked to the requested track, and the job fails. So are extra files the request did not ask for, unless one is the only copy of a track and already in use (queued, liked, saved, or fetched for someone else), which is kept as cache. An empty audio file is refused on upload.

Every call to a provider has a timeout, sends the shared secret, follows redirects only within the provider's own address and reads at most 4 MiB. A misbehaving provider fails its own jobs and nothing else.

## Sharing a Squirmy server as a provider

Another Squirmy instance can use your Squirmy server directly as an acquisition provider — no separate adapter service is required.

1. On the upstream server (the one with your music), open **Admin → Providers → Share this server as a provider** and turn on **Serve as an acquisition provider** (off by default).
2. Click **Add peer key**, give it a name (for example `"Preview deployments"`), and copy the generated secret (shown once).
3. Copy the **Provider address** (`https://your-server.example/api/v1/acquisition/provider`).
4. On the downstream Squirmy instance, open **Admin → Providers → Add provider**, paste the address and peer secret, and ensure its `PUBLIC_URL` (or **Policy → Delivery address**) is reachable from the upstream server.

### Passthrough and limits

- **Local files first.** Matching checks MusicBrainz recording ID, ISRC, and edition-free title + artist + duration. Whole-album requests are fulfilled when every wanted track exists locally (tracks marked `wanted: false` are omitted); partial albums fall back to per-track requests on the downstream server.
- **Include cached files** (on by default) also shares files previously fetched into `_Fetched/` from the upstream server's own providers.
- **Forward missing songs (passthrough)** (off by default) lets the upstream server forward missing recording requests to its own enabled acquisition providers. Fetched files are imported into the upstream server's `_Fetched/` cache first and then streamed to the downstream server, warming the cache for subsequent requests.
- **Concurrent peer fetches** (`maxConcurrent`) limits simultaneous requests served to peers. The default is 4, adjustable from 1 to 32.
- **Passthrough time limit** (`passthroughTimeoutSeconds`, default `60`, range `10`–`600`) caps how long the upstream server waits for its own provider before failing the peer's request. The upstream server's own fetch continues in the background to warm its cache. Resolve passthrough is separately capped under the protocol's 15-second resolve timeout; timed-out items are omitted rather than cached as misses.
- **Loop prevention and hop limits.** Chained Squirmy servers propagate `X-Squirmy-Origin-Chain` and `X-Squirmy-Max-Hops` (`passthroughMaxHops`, default `1`, range `1`–`3`). Self-loops and cycles are refused with `400 loop_detected`, and requests at `0` remaining hops serve local files only.
- **Delivery safety.** Upstream uploads validate matching origins, refuse redirects, and allow public internet delivery destinations only unless **Allow private delivery addresses** (`allowPrivateDelivery`) is enabled for LAN or Docker networks.

## Worked example: cold storage

The cold-storage provider is for music you own but keep off the server's library: an archive disk, a slow NAS, a bucket mounted as a folder. It indexes the tags of every audio file under one folder (read-only) and matches requests by MusicBrainz recording id, then ISRC, then artist, title and length. Delivery uploads the file as it is, unconverted.

1. Add a service to the `compose.yaml` in a clone of the repository. The provider's image is not published, so Compose builds it from the source:

   ```yaml
   services:
     cold-storage:
       build:
         context: .
         dockerfile: adapters/cold-storage/Dockerfile
       restart: unless-stopped
       environment:
         COLD_STORAGE_DIR: /archive
         COLD_STORAGE_SECRET: ${COLD_STORAGE_SECRET:?set a secret}
       volumes:
         - /mnt/archive/music:/archive:ro
   ```

2. Put a secret of at least 8 characters in `.env` as `COLD_STORAGE_SECRET=…`, and run `docker compose up -d --build cold-storage`, which builds and starts only the provider. The log (`docker compose logs cold-storage`) says how many files it indexed.
3. Add it with base URL `http://cold-storage:4800` and the same secret, and set `deliveryBaseUrl` to `http://app:4747`, as in [Connecting a provider](#connecting-a-provider).
4. Open an album that is in the archive but not in the library. Press play. Playback starts when the provider delivers the file and Squirmy imports it.

Its other settings: `COLD_STORAGE_NAME` (default `Cold storage`), `COLD_STORAGE_RESCAN_MINUTES` (default `60`; `0` never rescans), `COLD_STORAGE_MAX_CONCURRENT` (default `2`), `PORT` (default `4800`). See [its README](https://github.com/IsaacThoman/squirmy/blob/dev/adapters/cold-storage/README.md).

Under the desktop app, skip all of this: add **Music folder** from the adapters it offers and choose the folder (see [Managed providers](#managed-providers)). It is this same provider.

Either way, to have the archive's albums in everyone's library without copying them, turn on the provider's option to count what it holds as part of the collection ([Music a provider holds](#music-a-provider-holds)).

This flow was tested end to end with the provider and the server running directly on one machine (an album moved out of the library turned "on demand", was fetched and imported); the Compose setup above has not been run.

To try the feature without an archive, run the [mock provider](https://github.com/IsaacThoman/squirmy/blob/dev/adapters/mock/README.md), which answers every request with a quiet test tone of the right length.

## Writing your own

A provider is a small HTTP service with three calls: `GET /capabilities`, `POST /resolve` (what can you supply?) and `POST /acquire` (fetch this one), and it delivers by uploading to the URL it was given. `@squirmy/provider-kit` in `adapters/kit` implements everything except "what do you have" and "fetch it". A provider can also declare [settings](#provider-settings) so that it is configured from Squirmy's admin page, and list [what it holds](#music-a-provider-holds) (`POST /holdings`) so the operator can count it as part of the collection. The [provider protocol](../provider-protocol.md) specifies every message.
