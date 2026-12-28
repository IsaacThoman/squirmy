import { AsyncLocalStorage } from 'node:async_hooks'
import { canFetch, isPlayable } from '@squirmy/client-core'
import { DEFAULT_MOST_PLAYED_WINDOW, parseUserSettings, type MostPlayedWindow, type TrackSummary, type UserRole } from '@squirmy/contracts'
import { eq, sql, type SQL } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { recordings } from '../../database/schema.js'
import { forbidden } from '../../lib/errors.js'
import { matchKey } from '../../lib/text.js'
import { editionFreeTitle, prefixEnd, textArray } from '../search/keys.js'
import { assertFileNotBlocked } from './blocked.js'
import { trackExplicit } from './credits.js'
import { uuidArray } from './sql.js'
import { trackSummaries } from './summaries.js'

/**
 * Explicit content controls. A user who does not allow explicit content (their own
 * `allowExplicit` setting, or an admin's `explicit_restricted`) sees explicit songs gray
 * and never hears them: the session's trusted entries, radio and autoplay leave them out,
 * search, Home and Subsonic hide them, and the playback descriptor refuses them.
 *
 * A song is explicit when its summary says so: a present file's advisory tag, else the
 * catalog's flag (Deezer's). MusicBrainz carries no flag, so unknown is not explicit.
 */

/** User flags read by hot catalog pages, loaded in one query and reused within `withViewerFlags`. */
export type ViewerFlags = {
  user: { role: UserRole; canAcquire: boolean } | null
  mayAcquire: boolean
  requester: boolean
  allowsExplicit: boolean
  libraryIncludesServerMusic: boolean
  mostPlayedWindow: MostPlayedWindow
}

const viewerScope = new AsyncLocalStorage<Map<string, Promise<ViewerFlags>>>()

async function loadViewerFlags(userId: string): Promise<ViewerFlags> {
  const [row] = await db.execute<{
    role: UserRole
    canAcquire: boolean
    disabledAt: Date | null
    allowsExplicit: boolean
    libraryIncludesServerMusic: boolean
    settings: Record<string, unknown>
  }>(sql`
    select role,
      can_acquire as "canAcquire",
      disabled_at as "disabledAt",
      not explicit_restricted and coalesce((settings ->> 'allowExplicit')::boolean, true) as "allowsExplicit",
      settings @> '{"libraryIncludesServerMusic": true}'::jsonb as "libraryIncludesServerMusic",
      settings
    from users where id = ${userId}`)
  if (!row) {
    return {
      user: null,
      mayAcquire: false,
      requester: false,
      allowsExplicit: true,
      libraryIncludesServerMusic: false,
      mostPlayedWindow: DEFAULT_MOST_PLAYED_WINDOW,
    }
  }
  const user = { role: row.role, canAcquire: row.canAcquire }
  return {
    user,
    mayAcquire: row.role === 'admin' || row.canAcquire,
    requester: !row.disabledAt && canFetch(user),
    allowsExplicit: row.allowsExplicit,
    libraryIncludesServerMusic: row.libraryIncludesServerMusic,
    mostPlayedWindow: parseUserSettings(row.settings).mostPlayedWindow,
  }
}

/**
 * Loads `userId`'s read-path flags in one `users` query. Inside `withViewerFlags`, repeated
 * calls for the same user reuse the in-flight or resolved result instead of hitting `users` again.
 */
export function viewerFlags(userId: string): Promise<ViewerFlags> {
  const scope = viewerScope.getStore()
  if (!scope) return loadViewerFlags(userId)
  let pending = scope.get(userId)
  if (!pending) {
    pending = loadViewerFlags(userId).catch((error) => {
      scope.delete(userId)
      throw error
    })
    scope.set(userId, pending)
  }
  return pending
}

/** Scopes a request/page read so `viewerFlags` and `explicitAllowed` query `users` at most once per user. */
export function withViewerFlags<T>(fn: () => T): T {
  if (viewerScope.getStore()) return fn()
  return viewerScope.run(new Map(), fn)
}

/**
 * Whether explicit songs play for a user: their own setting, unless an admin restricted it
 * (`User.allowsExplicit`, built by `auth/service.ts` with the same rule). No user (the
 * collection alone) and an unknown one allow it.
 */
export async function explicitAllowed(userId: string | null): Promise<boolean> {
  if (!userId) return true
  if (viewerScope.getStore()) return (await viewerFlags(userId)).allowsExplicit
  const [row] = await db.execute<{ allowed: boolean }>(sql`
    select not explicit_restricted and coalesce((settings ->> 'allowExplicit')::boolean, true) as allowed
    from users where id = ${userId}`)
  return row?.allowed ?? true
}

/** SQL: the recording is explicit, the way its summary says (see `trackExplicit`). Unknown is false. */
export const recordingExplicit = (recordingId: SQL, explicitColumn: SQL): SQL =>
  sql`coalesce(${trackExplicit(recordingId, explicitColumn, sql`null::uuid`)}, false)`

/** `tracks` without the explicit ones when `allowed` is false. */
export function withoutExplicit<T extends { explicit: boolean | null }>(tracks: T[], allowed: boolean): T[] {
  return allowed ? tracks : tracks.filter((track) => track.explicit !== true)
}

/** The ids among `ids` (recording ids, merges not followed) that are explicit. */
export async function explicitRecordings(ids: readonly string[]): Promise<Set<string>> {
  const unique = [...new Set(ids)]
  if (!unique.length) return new Set()
  const rows = await db.execute<{ id: string }>(sql`
    select r.id from recordings r
    where r.id = any(${uuidArray(unique)}) and ${recordingExplicit(sql`r.id`, sql`r.explicit`)}`)
  return new Set(rows.map((row) => row.id))
}

/** Whether the explicit content setting keeps this user from hearing the recording. */
export async function explicitBlockedFor(userId: string, recordingId: string): Promise<boolean> {
  if (await explicitAllowed(userId)) return false
  return (await explicitRecordings([recordingId])).has(recordingId)
}

/** A clean version may be this much shorter or longer than the explicit one: an edit mutes words, it does not cut verses. */
const CLEAN_LENGTH_TOLERANCE_MS = 15_000

const songKey = (title: string) => matchKey(editionFreeTitle(title))

/**
 * Known clean versions of explicit recordings, best first: recordings of the same primary
 * artist with the same title once edition words ("(Clean)", "(Edited)", "Explicit") are
 * dropped, about as long, that are known not to be explicit (a file tagged clean, or a store
 * saying so) and not merged away. A version whose flag is unknown is not taken: it may well be
 * the explicit recording under another row. Owned versions come first, then the more popular.
 * Whether one plays for a given user is the caller's to check.
 */
export async function cleanVersions(ids: readonly string[]): Promise<Map<string, string[]>> {
  const unique = [...new Set(ids)]
  const result = new Map<string, string[]>()
  if (!unique.length) return result
  const originals = await db.execute<{ id: string; title: string; artistId: string; durationMs: number | null }>(sql`
    select id, title, primary_artist_id as "artistId", duration_ms as "durationMs" from recordings
    where id = any(${uuidArray(unique)}) and primary_artist_id is not null`)
  const wanted = originals.map((row) => ({ ...row, key: songKey(row.title) })).filter((row) => row.key)
  if (!wanted.length) return result
  // Title keys hold letters, digits and spaces only, safe in an array literal and as LIKE prefixes.
  const prefixes = `{${wanted.map(({ key }) => `${key}%`).join(',')}}`
  const durations = `{${wanted.map(({ durationMs }) => durationMs ?? 'NULL').join(',')}}`
  const rows = await db.execute<{ explicitId: string; cleanId: string; cleanTitle: string; owned: boolean; popularity: number | null }>(sql`
    select v.id as "explicitId", c.id as "cleanId", c.title as "cleanTitle", c.owned, c.popularity
    from unnest(${uuidArray(wanted.map((row) => row.id))}, ${uuidArray(wanted.map((row) => row.artistId))},
      ${prefixes}::text[], ${durations}::int[]) v(id, artist_id, prefix, duration_ms)
    cross join lateral (
      select c.id, c.title, c.popularity,
        exists (select 1 from media_files f where f.recording_id = c.id and (f.missing_since is null or f.remote)) as owned
      from recordings c
      where c.primary_artist_id = v.artist_id and c.id <> v.id and c.merged_into_id is null
        and c.title_key collate "C" like v.prefix collate "C"
        and (c.duration_ms is null or v.duration_ms is null or abs(c.duration_ms - v.duration_ms) <= ${CLEAN_LENGTH_TOLERANCE_MS})
        and ${trackExplicit(sql`c.id`, sql`c.explicit`, sql`null::uuid`)} is false
      -- The same title first, then the shortest suffixes: "(Clean)" before "Gold Rush".
      order by length(c.title_key), c.id
      limit 20
    ) c`)
  const titles = new Map(wanted.map(({ id, key }) => [id, key]))
  const ranked = rows
    .filter((row) => songKey(row.cleanTitle) === titles.get(row.explicitId))
    .sort((a, b) => Number(b.owned) - Number(a.owned) || (b.popularity ?? -1) - (a.popularity ?? -1) || a.cleanId.localeCompare(b.cleanId))
  for (const row of ranked) result.set(row.explicitId, [...result.get(row.explicitId) ?? [], row.cleanId])
  return result
}

/**
 * Explicit recordings that a known-clean recording in `ids` can substitute for under
 * `cleanVersions` (same primary artist, same edition-free title, within length tolerance,
 * and explicit via catalog flag or a held file advisory). Used by library sync when
 * `allowExplicit` is off so a changed track only re-checks albums that can actually
 * substitute it rather than every library album by that artist.
 */
export async function explicitTargetsOf(ids: readonly string[]): Promise<string[]> {
  const unique = [...new Set(ids)]
  if (!unique.length) return []
  const clean = await db.execute<{ id: string; title: string; artistId: string; durationMs: number | null }>(sql`
    select r.id, r.title, r.primary_artist_id as "artistId", r.duration_ms as "durationMs"
    from recordings r
    where r.id = any(${uuidArray(unique)})
      and r.merged_into_id is null
      and r.primary_artist_id is not null
      and ${trackExplicit(sql`r.id`, sql`r.explicit`, sql`null::uuid`)} is false`)
  const wanted = clean.map((row) => ({ ...row, key: songKey(row.title) })).filter((row) => row.key)
  if (!wanted.length) return []
  const keys = textArray(wanted.map(({ key }) => key))
  const prefixEnds = textArray(wanted.map(({ key }) => prefixEnd(key)))
  const durations = `{${wanted.map(({ durationMs }) => durationMs ?? 'NULL').join(',')}}`
  const rows = await db.execute<{ cleanId: string; explicitId: string; explicitTitle: string }>(sql`
    select v.id as "cleanId", e.id as "explicitId", e.title as "explicitTitle"
    from unnest(${uuidArray(wanted.map((row) => row.id))}, ${uuidArray(wanted.map((row) => row.artistId))},
      ${keys}, ${prefixEnds}, ${durations}::int[]) v(id, artist_id, title_prefix, title_prefix_end, duration_ms)
    join recordings e
      on e.primary_artist_id = v.artist_id
     and e.id <> v.id
     and e.merged_into_id is null
     and e.title_key collate "C" >= v.title_prefix collate "C"
     and e.title_key collate "C" < v.title_prefix_end collate "C"
     and (e.duration_ms is null or v.duration_ms is null or abs(e.duration_ms - v.duration_ms) <= ${CLEAN_LENGTH_TOLERANCE_MS})
     and (
       e.explicit is true
       or exists (
         select 1 from media_files f
         where f.recording_id = e.id and (f.missing_since is null or f.remote)
           and f.tags ? 'explicit' and (f.tags ->> 'explicit')::boolean is true
       )
     )`)
  const titles = new Map(wanted.map(({ id, key }) => [id, key]))
  return [...new Set(rows.filter((row) => songKey(row.explicitTitle) === titles.get(row.cleanId)).map((row) => row.explicitId))]
}

/** Whether a file is explicit: its own advisory tag, else its recording's flag. Unknown is not. */
export async function fileExplicit(file: { tags: { explicit?: boolean } | null; recordingId: string | null }): Promise<boolean> {
  if (typeof file.tags?.explicit === 'boolean') return file.tags.explicit
  if (!file.recordingId) return false
  const [row] = await db.select({ explicit: recordings.explicit }).from(recordings).where(eq(recordings.id, file.recordingId))
  return row?.explicit === true
}

/**
 * Refuses an explicit file to a user who does not allow explicit content (`explicit_not_allowed`),
 * or a file by a blocked artist (`artist_blocked`) or of a blocked song (`track_blocked`), with
 * 403: the playback descriptor and the stream routes, behind the queue's own filter, so a stale
 * queue, an older app or a saved link cannot play one.
 */
export async function assertFileAllowed(
  userId: string,
  file: { tags: { explicit?: boolean } | null; recordingId: string | null; albumId?: string | null },
): Promise<void> {
  await assertFileNotBlocked(userId, file)
  if (await fileExplicit(file) && !await explicitAllowed(userId)) {
    throw forbidden('Explicit content is turned off for this account', 'explicit_not_allowed')
  }
}

/**
 * An album page's songs for a user who has explicit content off: each explicit song with a
 * known clean version that plays for the user (a file on the server, or one a provider
 * fetches for a requester) shows as that version, in its place and under this album, so the
 * page is the clean edition where one is known. Songs without one stay, and clients gray them.
 * The same list for everyone else.
 */
export async function cleanTrackList(userId: string, tracks: readonly (TrackSummary | null)[], albumId: string): Promise<(TrackSummary | null)[]> {
  const explicit = tracks.flatMap((track) => (track?.explicit ? [track.id] : []))
  if (!explicit.length) return [...tracks]
  const viewer = await viewerFlags(userId)
  if (viewer.allowsExplicit) return [...tracks]
  const versions = await cleanVersions(explicit)
  if (!versions.size) return [...tracks]
  const summaries = await trackSummaries(userId, [...new Set([...versions.values()].flat())].map((id) => ({ id, albumId })))
  const byId = new Map(summaries.map((summary) => [summary.id, summary]))
  const plays = (track: TrackSummary) => track.explicit !== true && isPlayable(track, viewer.user)
  return tracks.map((track) => {
    const clean = track?.explicit ? versions.get(track.id)?.map((id) => byId.get(id)).find((one) => one && plays(one)) : undefined
    return clean ?? track
  })
}

/** Batched `cleanTrackList` across several albums for a single viewer. */
export async function cleanTrackLists(
  userId: string,
  entries: readonly { albumId: string; tracks: readonly (TrackSummary | null)[] }[],
): Promise<(TrackSummary | null)[][]> {
  const explicit = entries.flatMap(({ tracks }) => tracks.flatMap((track) => (track?.explicit ? [track.id] : [])))
  if (!explicit.length) return entries.map(({ tracks }) => [...tracks])
  const viewer = await viewerFlags(userId)
  if (viewer.allowsExplicit) return entries.map(({ tracks }) => [...tracks])
  const versions = await cleanVersions(explicit)
  if (!versions.size) return entries.map(({ tracks }) => [...tracks])
  const refs: { id: string; albumId: string }[] = []
  const seen = new Set<string>()
  for (const { albumId, tracks } of entries) {
    for (const track of tracks) {
      if (!track?.explicit) continue
      for (const id of versions.get(track.id) ?? []) {
        const key = `${id}|${albumId}`
        if (seen.has(key)) continue
        seen.add(key)
        refs.push({ id, albumId })
      }
    }
  }
  const summaries = await trackSummaries(userId, refs)
  const byPair = new Map(summaries.map((summary) => [`${summary.id}|${summary.album?.id ?? ''}`, summary]))
  const byId = new Map(summaries.map((summary) => [summary.id, summary]))
  const plays = (track: TrackSummary) => track.explicit !== true && isPlayable(track, viewer.user)
  return entries.map(({ albumId, tracks }) => tracks.map((track) => {
    const clean = track?.explicit
      ? versions.get(track.id)?.map((id) => byPair.get(`${id}|${albumId}`) ?? byId.get(id)).find((one) => one && plays(one))
      : undefined
    return clean ?? track
  }))
}
