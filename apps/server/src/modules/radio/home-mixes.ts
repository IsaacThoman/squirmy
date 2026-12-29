/**
 * Built-in Home song lists exposed as live mixes (`Most played` and `Rediscover`). Each has a
 * deterministic UUID per user (`homeMixId`), so saving one (`PUT /me/likes/mix/:id`), pinning
 * it, jumping back into it and syncing it offline all work through the mix endpoints with no
 * extra table, while its songs always reflect the user's current listening.
 */
import {
  DEFAULT_MOST_PLAYED_WINDOW, mostPlayedWindowDays, parseUserSettings,
  type Artwork, type MixDetail, type MixSummary, type MostPlayedWindow, type TrackSummary,
} from '@squirmy/contracts'
import { createHash } from 'node:crypto'
import { eq, sql, type SQL } from 'drizzle-orm'
import { db, type Executor } from '../../database/client.js'
import { homePicks, users } from '../../database/schema.js'
import { blockedArtistIds, blockedRecordingsFor, recordingNotBlocked } from '../catalog/blocked.js'
import { explicitAllowed, recordingExplicit } from '../catalog/explicit.js'
import { tastePlay, uuidArray } from '../catalog/sql.js'
import { trackSummaries } from '../catalog/summaries.js'
import { artistLine } from './mix-shared.js'
import { isRequester, playable } from './ranking.js'

export const HOME_MIX_SLUGS = ['most-played', 'rediscover'] as const
export type HomeMixSlug = (typeof HOME_MIX_SLUGS)[number]

/** Default days of listening behind Most played (`90d`), matching Home's rail. */
export const MOST_PLAYED_DAYS = 90
/** Songs in a Home live mix, matching Home's rail. */
export const HOME_MIX_LIMIT = 20
/** Leading artists listed in a Home mix's description. */
const LEADING_ARTISTS = 4
const EPOCH = new Date(0)

const titles: Record<HomeMixSlug, string> = {
  'most-played': 'Most played',
  rediscover: 'Rediscover',
}

export function homeMixTitle(slug: HomeMixSlug): string {
  return titles[slug]
}

const fallbackDescriptions: Record<HomeMixSlug, string> = {
  'most-played': 'Your most played songs',
  rediscover: 'Songs you haven’t played in a while',
}

/** Deterministic UUIDv5-shaped id for one of a user's built-in Home mixes. */
export function homeMixId(userId: string, slug: HomeMixSlug): string {
  const bytes = createHash('sha256').update(`squirmy:home-mix:${userId.toLowerCase()}:${slug}`).digest().subarray(0, 16)
  bytes[6] = (bytes[6]! & 0x0f) | 0x50
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

/** All built-in Home mix ids belonging to `userId`. */
export function homeMixIds(userId: string): string[] {
  return HOME_MIX_SLUGS.map((slug) => homeMixId(userId, slug))
}

/** Which built-in Home mix `id` names for `userId`, or null. */
export function homeMixSlugOf(userId: string, id: string): HomeMixSlug | null {
  const normalized = id.toLowerCase()
  for (const slug of HOME_MIX_SLUGS) {
    if (homeMixId(userId, slug) === normalized) return slug
  }
  return null
}

/**
 * SQL condition: the mix id `idExpr` belongs to `userId` — a daily, artist, custom or Similar songs mix,
 * or one of their built-in Home mixes (`Most played`, `Rediscover`).
 */
export function mixOwnedByUser(idExpr: SQL, userId: string): SQL {
  return sql`(
    exists (select 1 from mixes m where m.id = ${idExpr} and m.user_id = ${userId})
    or exists (select 1 from similar_mixes sm where sm.id = ${idExpr} and sm.user_id = ${userId})
    or exists (select 1 from preset_mixes pm where pm.id = ${idExpr} and pm.user_id = ${userId})
    or exists (select 1 from artist_song_mixes am where am.id = ${idExpr} and am.user_id = ${userId})
    or exists (select 1 from custom_mixes cm where cm.id = ${idExpr} and cm.user_id = ${userId})
    or ${idExpr} = any(${uuidArray(homeMixIds(userId))})
  )`
}

/** The lookback window configured for `userId`'s built-in Most played mix. */
export async function mostPlayedWindowFor(userId: string, executor: Executor = db): Promise<MostPlayedWindow> {
  const [row] = await executor.select({ settings: users.settings }).from(users).where(eq(users.id, userId))
  return row ? parseUserSettings(row.settings).mostPlayedWindow : DEFAULT_MOST_PLAYED_WINDOW
}

/** The user's most played tracks over `window` (90 days by default), with when the most recent play occurred. */
export const homeMostPlayedQuery = (
  userId: string,
  window: MostPlayedWindow = DEFAULT_MOST_PLAYED_WINDOW,
  allowsExplicit?: boolean,
) => {
  const days = mostPlayedWindowDays(window)
  const cutoff = days === null ? sql`` : sql`and p.started_at > now() - make_interval(days => ${days})`
  const explicitFilter = allowsExplicit === true
    ? sql``
    : allowsExplicit === false
      ? sql`and not ${recordingExplicit(sql`r.id`, sql`r.explicit`)}`
      : sql`and (
          coalesce((select not u.explicit_restricted and coalesce((u.settings ->> 'allowExplicit')::boolean, true) from users u where u.id = ${userId}), true)
          or not ${recordingExplicit(sql`r.id`, sql`r.explicit`)}
        )`
  return sql`
  with counts as (
    select p.recording_id as id,
      count(*)::int as plays,
      max(p.started_at) as "lastPlayed"
    from plays p
    where p.user_id = ${userId} and ${tastePlay('p')} ${cutoff}
    group by p.recording_id
  ),
  top_unblocked as (
    select c.id, c.plays, c."lastPlayed"
    from (select id, plays, "lastPlayed" from counts order by plays desc, "lastPlayed" desc) c
    where exists (
      select 1 from recordings r
      where r.id = c.id and ${recordingNotBlocked(sql`r.id`, sql`r.primary_artist_id`, userId)}
        ${explicitFilter}
    )
    order by c.plays desc, c."lastPlayed" desc
    limit ${HOME_MIX_LIMIT}
  )
  select t.id,
    (select p.album_id from plays p
     where p.user_id = ${userId} and p.recording_id = t.id and ${tastePlay('p')} ${cutoff}
     order by p.started_at desc limit 1) as "albumId",
    t."lastPlayed"
  from top_unblocked t
  order by t.plays desc, t."lastPlayed" desc`
}

/** Up to four distinct covers from playable, unblocked tracks in play order. */
export function mosaicArtworks(tracks: readonly TrackSummary[], blockedArtists: ReadonlySet<string>): Artwork[] {
  const seen = new Set<string>()
  const artworks: Artwork[] = []
  for (const track of tracks) {
    if (track.blocked || track.artists.some((artist) => blockedArtists.has(artist.id))) continue
    const artwork = track.album?.artwork
    if (!artwork || seen.has(artwork.id)) continue
    seen.add(artwork.id)
    artworks.push(artwork)
    if (artworks.length >= 4) break
  }
  return artworks
}

/** The artists with the most songs in the list (by each song's lead), excluding blocked artists. */
function leadingArtistNames(tracks: readonly TrackSummary[], blockedArtists: ReadonlySet<string>): string[] {
  const counts = new Map<string, { name: string; count: number }>()
  for (const track of tracks) {
    const lead = track.artists[0]
    if (!lead || blockedArtists.has(lead.id)) continue
    const entry = counts.get(lead.id)
    if (entry) entry.count++
    else counts.set(lead.id, { name: lead.name, count: 1 })
  }
  return [...counts.values()].sort((a, b) => b.count - a.count).slice(0, LEADING_ARTISTS).map((entry) => entry.name)
}

/** Builds a `MixSummary` for a Home live mix from its already-resolved tracks. */
export function homeMixSummaryOf({ userId, slug, tracks, generatedAt, liked, blockedArtists, mostPlayedWindow }: {
  userId: string
  slug: HomeMixSlug
  tracks: readonly TrackSummary[]
  generatedAt: Date
  liked: boolean
  blockedArtists: ReadonlySet<string>
  mostPlayedWindow?: MostPlayedWindow
}): MixSummary {
  const names = leadingArtistNames(tracks, blockedArtists)
  return {
    id: homeMixId(userId, slug),
    name: titles[slug],
    description: names.length > 0 ? artistLine(names) : fallbackDescriptions[slug],
    artworks: mosaicArtworks(tracks, blockedArtists),
    trackCount: tracks.length,
    durationMs: tracks.reduce((sum, track) => sum + track.durationMs, 0),
    generatedAt: generatedAt.toISOString(),
    seed: null,
    ...(slug === 'most-played' ? { mostPlayedWindow: mostPlayedWindow ?? DEFAULT_MOST_PLAYED_WINDOW } : {}),
    liked,
    custom: false,
  }
}

async function resolveTracks(
  userId: string,
  slug: HomeMixSlug,
  requester: boolean,
  allowsExplicit: boolean,
  blockedArtists: ReadonlySet<string>,
  mostPlayedWindow: MostPlayedWindow,
): Promise<{ tracks: TrackSummary[]; generatedAt: Date }> {
  if (slug === 'most-played') {
    const rows = await db.execute<{ id: string; albumId: string | null; lastPlayed: Date | string }>(
      homeMostPlayedQuery(userId, mostPlayedWindow, allowsExplicit),
    )
    const tracks = rows.length ? await trackSummaries(userId, rows) : []
    const blocked = blockedArtists.size > 0 ? await blockedRecordingsFor(userId, tracks.map((track) => track.id)) : new Set<string>()
    const latest = rows.reduce((max, row) => {
      const time = new Date(row.lastPlayed).getTime()
      return time > max ? time : max
    }, 0)
    return {
      tracks: tracks.filter((track) => !track.blocked && !blocked.has(track.id) && !track.artists.some((artist) => blockedArtists.has(artist.id)) && playable(track, requester, allowsExplicit)),
      generatedAt: latest > 0 ? new Date(latest) : EPOCH,
    }
  }
  const [picks] = await db.select().from(homePicks).where(eq(homePicks.userId, userId))
  const refs = picks?.rediscover ?? []
  const tracks = refs.length ? await trackSummaries(userId, refs) : []
  const blocked = blockedArtists.size > 0 ? await blockedRecordingsFor(userId, tracks.map((track) => track.id)) : new Set<string>()
  return {
    tracks: tracks.filter((track) => !track.blocked && !blocked.has(track.id) && !track.artists.some((artist) => blockedArtists.has(artist.id)) && playable(track, requester, allowsExplicit)).slice(0, HOME_MIX_LIMIT),
    generatedAt: picks?.generatedAt ?? EPOCH,
  }
}

/** Live `MixDetail`s for the requested built-in Home mix slugs of `userId`. */
export async function homeMixDetails(userId: string, slugs: readonly HomeMixSlug[]): Promise<MixDetail[]> {
  if (slugs.length === 0) return []
  const ids = slugs.map((slug) => homeMixId(userId, slug))
  const needsWindow = slugs.includes('most-played')
  const [requester, allowsExplicit, blockedArtists, saved, mostPlayedWindow] = await Promise.all([
    isRequester(userId),
    explicitAllowed(userId),
    blockedArtistIds(userId).then((list) => new Set(list)),
    db.execute<{ id: string }>(sql`
      select entity_id as id from likes
      where user_id = ${userId} and entity_type = 'mix' and entity_id = any(${uuidArray(ids)})`),
    needsWindow ? mostPlayedWindowFor(userId) : Promise.resolve<MostPlayedWindow>(DEFAULT_MOST_PLAYED_WINDOW),
  ])
  const likedIds = new Set(saved.map((row) => row.id))
  const resolved = await Promise.all(slugs.map((slug) => resolveTracks(userId, slug, requester, allowsExplicit, blockedArtists, mostPlayedWindow)))
  return slugs.map((slug, index) => {
    const { tracks, generatedAt } = resolved[index]!
    const id = homeMixId(userId, slug)
    const summary = homeMixSummaryOf({ userId, slug, tracks, generatedAt, liked: likedIds.has(id), blockedArtists, mostPlayedWindow })
    return { ...summary, tracks }
  })
}

/** Live `MixDetail` for `id` if it is one of `userId`'s built-in Home mixes, else null. */
export async function homeMixDetail(userId: string, id: string): Promise<MixDetail | null> {
  const slug = homeMixSlugOf(userId, id)
  if (!slug) return null
  const [detail] = await homeMixDetails(userId, [slug])
  return detail ?? null
}
