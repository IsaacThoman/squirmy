import type { AlbumSummary, HomeItem, HomeQuery, HomeResponse, HomeSection, MixSummary, MostPlayedWindow, TrackSummary } from '@squirmy/contracts'
import { sql, type SQL } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { getServerSettings } from '../../lib/settings.js'
import { newReleases as findNewReleases } from '../enrichment/releases.js'
import { homeMixId, homeMixIds, homeMixSummaryOf, homeMostPlayedQuery, listCustomMixes, madeForYouMixes, mixOwnedByUser, mixSummaries } from '../radio/index.js'
import { playlistVisibleTo } from '../userdata/playlist-access.js'
import { listPlaylists, playlistSummaries } from '../userdata/playlists.js'
import { refreshWants, wantedAlbumIds } from '../userdata/wants.js'
import { albumByBlockedArtist, blockedArtistIds, blockedRecordingsFor } from './blocked.js'
import { viewerFlags, withoutExplicit, withViewerFlags } from './explicit.js'
import { homePicksOf, queueHomePicksWhenDue } from './home-picks.js'
import { listLibraryAlbums } from './library.js'
import { uuidArray } from './sql.js'
import { albumSummaries, artistSummaries, artistSummaryMap, trackSummaries } from './summaries.js'

const RAIL = 20
/** Made for you mixes surfaced on Home's rail; Library → Mixes discovers all of them plus every preset. */
const HOME_MADE_FOR_YOU_LIMIT = 8
/** Cards in Jump back in, and how many places are read to fill them past ones that cannot be played now. */
const JUMP_BACK_IN = 12
const JUMP_BACK_IN_READ = 30
/** Fewest artists for Your top artists to show. */
const MIN_TOP_ARTISTS = 3
/** Plays at this time of day, over the 90 days the picks' profile covers, before Home is ordered by them. */
const MIN_DAYPART_PLAYS = 10
/** Plays of an artist before what time of day it is played at counts. */
const MIN_ARTIST_PLAYS = 3

/**
 * The Home screen (`GET /home`), made of the user's own listening and the server's music;
 * nothing on it is chosen by anyone else. Section ids are stable; a section without content
 * is left out.
 *
 * - `jump-back-in` (items): the albums, playlists, artists, Liked Songs and mixes the user
 *   last started playback from, in the Library's Recently played order, saved or not
 *   (`jumpBackIn`).
 * - `made-for-you` (items): the user's mixes (radio/mixes.ts), made each morning.
 * - `because-you-listened` (artists): "Similar to <artist>", artists like one the
 *   user played most this month, with music on the server (radio/because.ts).
 * - `top-artists` (artists): the artists of the user's most completed plays over 30 days,
 *   when there are at least three.
 * - `rediscover` (tracks): songs the user played a lot six to 24 months ago and not lately
 *   (without explicit ones for a user who has explicit content off, as Most played).
 * - `most-played`: the user's tracks with the most completed plays over their chosen
 *   `mostPlayedWindow` (90 days by default), without explicit ones for a user who has explicit
 *   content off.
 * - `playlists`: the user's own playlists, recently updated first.
 * - `new-releases`: recent albums by the user's own artists that their library lacks,
 *   newest first, each with its release date (`newReleases`).
 * - `recently-added`: the server's albums (its collection), the newest collection file
 *   first, whatever is in the user's library: Home is where the server's music is found,
 *   and its See all is `/collection/albums`. Music fetched for playing never enters it.
 * - `wantlist`: albums on the user's wantlist, newest first. Only while the wantlist is on.
 *
 * Mixes, Similar to (an artist), Your top artists, Rediscover and the time-of-day profile
 * are made ahead of time, once a day (home-picks.ts); reading Home queues that run when it is
 * due. With the device's time zone, the rails from Made for you to Most played are ordered by
 * how well they fit this part of the day, by when the user plays their artists (`daypartFit`),
 * and the mixes among themselves too (`byTimeOfDay`); nothing says so.
 */
export async function home(userId: string, query: HomeQuery = {}): Promise<HomeResponse> {
  return withViewerFlags(() => loadHome(userId, query))
}

async function loadHome(userId: string, { tz }: HomeQuery = {}): Promise<HomeResponse> {
  const [{ wantlistEnabled }, picks, viewer, blockedArtists, savedHomeMixes] = await Promise.all([
    getServerSettings(),
    homePicksOf(userId),
    viewerFlags(userId),
    blockedArtistIds(userId).then((list) => new Set(list)),
    db.execute<{ id: string }>(sql`
      select entity_id as id from likes
      where user_id = ${userId} and entity_type = 'mix' and entity_id = any(${uuidArray(homeMixIds(userId))})`),
  ])
  const { requester, allowsExplicit, mostPlayedWindow } = viewer
  const likedHomeMixIds = new Set(savedHomeMixes.map((row) => row.id))
  const playable = (track: TrackSummary) =>
    !track.blocked
    && !track.artists.some((artist) => blockedArtists.has(artist.id))
    && (track.availability === 'server' || track.availability === 'remote' || (track.availability === 'on_demand' && requester))
    && (allowsExplicit || track.explicit !== true)
  const pickArtistIds = picks
    ? [...new Set([...picks.becauseArtistIds, ...(picks.becauseArtistId ? [picks.becauseArtistId] : []), ...picks.topArtistIds])]
    : []
  const [mixes, jumpPlaces, pickArtistById, rediscover, mostPlayed, playlists, customMixes, recentlyAdded, newReleases, wanted, daypart] = await Promise.all([
    madeForYouMixes(userId, picks?.madeForYouSlugs),
    db.execute<Place>(jumpBackInQuery(userId)),
    pickArtistIds.length ? artistSummaryMap(pickArtistIds, userId) : Promise.resolve(new Map()),
    picks ? trackSummaries(userId, picks.rediscover).then(async (tracks) => {
      const blocked = blockedArtists.size > 0 ? await blockedRecordingsFor(userId, tracks.map((track) => track.id)) : new Set<string>()
      return tracks.filter((track) => !blocked.has(track.id) && playable(track)).slice(0, RAIL)
    }) : [],
    mostPlayedTracks(userId, allowsExplicit, blockedArtists, mostPlayedWindow, playable),
    listPlaylists(userId, { limit: RAIL }, { ownOnly: true }),
    listCustomMixes(userId, { limit: RAIL }),
    listLibraryAlbums(null, { sort: 'recent', limit: RAIL }),
    datedNewReleases(userId),
    wantlistEnabled ? homeWantedAlbums(userId) : [],
    tz && picks ? daypartFit(picks.hourly, tz) : null,
  ])
  void queueHomePicksWhenDue(userId, picks, picks?.madeForYouSlugs.length ?? 0).catch(() => {})
  const because = picks
    ? picks.becauseArtistIds.flatMap((id) => { const artist = pickArtistById.get(id); return artist && !artist.blocked ? [artist] : [] })
    : []
  const becauseSeed = picks?.becauseArtistId
    ? (() => { const artist = pickArtistById.get(picks.becauseArtistId); return artist && !artist.blocked ? artist : undefined })()
    : undefined
  const topArtists = picks
    ? picks.topArtistIds.flatMap((id) => { const artist = pickArtistById.get(id); return artist && !artist.blocked ? [artist] : [] })
    : []

  const fit = (cards: string[][]) => (daypart ? fitOf(daypart, cards) : 0)
  const eachArtist = (ids: string[]) => ids.map((id) => [id])
  const currentDaypart = tz ? daypartName(tz) : null
  const rankedMixes = byTimeOfDay(mixes, (one) => mixDaypartFit(daypart, currentDaypart, one.artistIds, one.dayparts))
    .slice(0, HOME_MADE_FOR_YOU_LIMIT)
  const orderedMixes = rankedMixes.map((one) => one.mix)
  const becauseArtists = becauseSeed ? because : []
  const rediscoverMix = homeMixSummaryOf({
    userId, slug: 'rediscover', tracks: rediscover, generatedAt: picks?.generatedAt ?? new Date(0),
    liked: likedHomeMixIds.has(homeMixId(userId, 'rediscover')), blockedArtists,
  })
  const mostPlayedMix = homeMixSummaryOf({
    userId, slug: 'most-played', tracks: mostPlayed.tracks, generatedAt: mostPlayed.generatedAt,
    liked: likedHomeMixIds.has(homeMixId(userId, 'most-played')), blockedArtists, mostPlayedWindow,
  })
  const precomputedMixes = new Map<string, MixSummary>([
    [rediscoverMix.id, rediscoverMix],
    [mostPlayedMix.id, mostPlayedMix],
    ...mixes.map((one) => [one.mix.id, one.mix] as const),
    ...customMixes.items.map((mix) => [mix.id, mix] as const),
  ])
  const jump = await hydrateJumpBackIn(userId, requester, jumpPlaces, precomputedMixes)
  const personal: { section: HomeSection; cards: string[][] }[] = [
    { section: { kind: 'items', id: 'made-for-you', title: 'Made for you', items: orderedMixes.map(mixItem) }, cards: rankedMixes.map((one) => one.artistIds) },
    {
      section: { kind: 'artists', id: 'because-you-listened', title: becauseSeed ? `Similar to ${becauseSeed.name}` : '', artists: becauseArtists },
      cards: becauseSeed ? [[becauseSeed.id], ...eachArtist(becauseArtists.map((artist) => artist.id))] : [],
    },
    {
      section: { kind: 'artists', id: 'top-artists', title: 'Your top artists', artists: topArtists.length >= MIN_TOP_ARTISTS ? topArtists : [] },
      cards: eachArtist(topArtists.map((artist) => artist.id)),
    },
    { section: { kind: 'tracks', id: 'rediscover', title: 'Rediscover', tracks: rediscover, mix: rediscoverMix }, cards: rediscover.map(trackArtists) },
    { section: { kind: 'tracks', id: 'most-played', title: 'Most played', tracks: mostPlayed.tracks, mix: mostPlayedMix }, cards: mostPlayed.tracks.map(trackArtists) },
  ]
  const sections: HomeSection[] = [
    { kind: 'items', id: 'jump-back-in', title: 'Jump back in', items: jump },
    ...byTimeOfDay(personal.filter((one) => hasItems(one.section)), (one) => fit(one.cards)).map((one) => one.section),
    { kind: 'playlists', id: 'playlists', title: 'Your playlists', playlists: playlists.items },
    { kind: 'items', id: 'your-mixes', title: 'Your mixes', items: customMixes.items.slice(0, RAIL).map(mixItem) },
    { kind: 'albums', id: 'new-releases', title: 'New releases', albums: newReleases },
    { kind: 'albums', id: 'recently-added', title: 'New on this server', albums: recentlyAdded.items },
    { kind: 'albums', id: 'wantlist', title: 'Wantlist', albums: wanted },
  ]
  return { sections: sections.filter(hasItems) }
}

async function datedNewReleases(userId: string): Promise<AlbumSummary[]> {
  const rows = await findNewReleases(userId, RAIL)
  const dates = new Map(rows.map((row) => [row.id, row.releaseDate]))
  return (await albumSummaries(rows.map((row) => row.id))).map((album) => ({ ...album, releaseDate: dates.get(album.id) }))
}

const trackArtists = (track: TrackSummary) => track.artists.map((artist) => artist.id)
const mixItem = (mix: MixSummary): HomeItem => ({ kind: 'mix', mix })

export const mostPlayedQuery = homeMostPlayedQuery

const refreshingWants = new Set<string>()

function refreshWantsInBackground(userId: string) {
  if (refreshingWants.has(userId)) return
  refreshingWants.add(userId)
  void refreshWants(userId)
    .catch(() => {})
    .finally(() => { refreshingWants.delete(userId) })
}

/**
 * Open album wants for Home: skips `refreshWants` entirely when the user has no open album
 * wants, filters out already-complete albums immediately, and reconciles `wants.fulfilled_at`
 * in the background so `GET /home` does not block on a write.
 */
async function homeWantedAlbums(userId: string): Promise<AlbumSummary[]> {
  const ids = await wantedAlbumIds(userId, RAIL)
  if (ids.length === 0) return []
  const albums = await albumSummaries(ids)
  refreshWantsInBackground(userId)
  return albums.filter((album) => album.availability !== 'full')
}

async function mostPlayedTracks(
  userId: string,
  allowed: boolean,
  blockedArtists: ReadonlySet<string>,
  window: MostPlayedWindow,
  playable: (track: TrackSummary) => boolean,
): Promise<{ tracks: TrackSummary[]; generatedAt: Date }> {
  const rows = await db.execute<{ id: string; albumId: string | null; lastPlayed: Date | string }>(mostPlayedQuery(userId, window, allowed))
  const latest = rows.reduce((max, row) => {
    const time = new Date(row.lastPlayed).getTime()
    return time > max ? time : max
  }, 0)
  const tracks = withoutExplicit(await trackSummaries(userId, rows), allowed)
  const blocked = blockedArtists.size > 0 ? await blockedRecordingsFor(userId, tracks.map((track) => track.id)) : new Set<string>()
  return {
    tracks: tracks.filter((track) => !blocked.has(track.id) && playable(track)),
    generatedAt: latest > 0 ? new Date(latest) : new Date(0),
  }
}

type Place = { kind: 'album' | 'artist' | 'playlist' | 'liked' | 'mix'; id: string }

/**
 * Condition: the user can still open the place `p` (a `collection_plays` row) names: an album
 * or artist that is not merged away or blocked, a playlist they may see, Liked Songs, or a mix
 * of theirs.
 */
function opens(userId: string): SQL {
  return sql`case p.entity_type
    when 'album' then exists (
      select 1 from albums a where a.id = p.entity_id and a.merged_into_id is null
        and not ${albumByBlockedArtist(sql`a.id`, sql`a.primary_artist_id`, userId)})
    when 'artist' then exists (select 1 from artists ar where ar.id = p.entity_id and ar.merged_into_id is null)
      and not exists (select 1 from blocked_artists ba where ba.user_id = ${userId} and ba.artist_id = p.entity_id)
    when 'playlist' then exists (select 1 from playlists pl where pl.id = p.entity_id and ${playlistVisibleTo(userId, 'pl')})
    when 'liked' then true
    when 'mix' then ${mixOwnedByUser(sql`p.entity_id`, userId)}
    else false
  end`
}

/** The places of Jump back in, newest first: the Library's Recently played order, over everything played from. */
export const jumpBackInQuery = (userId: string) => sql`
  select p.entity_type as kind, p.entity_id as id from collection_plays p
  where p.user_id = ${userId} and ${opens(userId)}
  order by p.played_at desc, p.entity_id desc limit ${JUMP_BACK_IN_READ}`

/**
 * Where the user last started playback from, newest first, each once: the albums, artists,
 * playlists, Liked Songs and mixes of `collection_plays`, in the order of the Library's
 * Recently played, whether or not they are in the library. A song started from Search, a song
 * row on Home or the history names no place. What the user can no longer open is left out
 * (`opens`), and so is an album with nothing they can play now.
 */
async function hydrateJumpBackIn(
  userId: string,
  requester: boolean,
  places: readonly Place[],
  knownMixes: ReadonlyMap<string, MixSummary>,
): Promise<HomeItem[]> {
  const idsOf = (kind: Place['kind']) => places.flatMap((place) => (place.kind === kind ? [place.id] : []))
  const missingMixIds = idsOf('mix').filter((id) => !knownMixes.has(id))
  const [albums, artists, playlists, fetchedMixes] = await Promise.all([
    albumSummaries(idsOf('album')),
    artistSummaries(idsOf('artist'), userId),
    playlistSummaries(idsOf('playlist'), userId),
    missingMixIds.length ? mixSummaries(userId, missingMixIds) : [],
  ])
  const opensAlbum = (album: AlbumSummary) => album.availability !== 'none' && (album.availability !== 'on_demand' || requester)
  const albumOf = new Map(albums.filter(opensAlbum).map((album) => [album.id, album]))
  const artistOf = new Map(artists.map((artist) => [artist.id, artist]))
  const playlistOf = new Map(playlists.map((playlist) => [playlist.id, playlist]))
  const mixOf = new Map<string, MixSummary>([...knownMixes, ...fetchedMixes.map((mix) => [mix.id, mix] as const)])

  const itemOf = (place: Place): HomeItem | undefined => {
    switch (place.kind) {
      case 'album': {
        const album = albumOf.get(place.id)
        return album && { kind: 'album', album }
      }
      case 'artist': {
        const artist = artistOf.get(place.id)
        return artist && { kind: 'artist', artist }
      }
      case 'playlist': {
        const playlist = playlistOf.get(place.id)
        return playlist && { kind: 'playlist', playlist }
      }
      case 'liked': return { kind: 'liked' }
      case 'mix': {
        const mix = mixOf.get(place.id)
        return mix && { kind: 'mix', mix }
      }
    }
  }
  return places.flatMap((place) => itemOf(place) ?? []).slice(0, JUMP_BACK_IN)
}


/** The hour (0..23) it is now in the time zone; null for a zone the runtime does not know. */
function localHour(tz: string, now: Date): number | null {
  try {
    return Number(new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hourCycle: 'h23' }).format(now))
  } catch {
    return null
  }
}

const dayparts = [[5, 6, 7, 8, 9, 10, 11], [12, 13, 14, 15, 16], [17, 18, 19, 20, 21], [22, 23, 0, 1, 2, 3, 4]]
const daypartNames = ['morning', 'afternoon', 'evening', 'night'] as const

/** The local hours of the part of the day it is now in the time zone: morning, afternoon, evening or night. */
export function daypartHours(tz: string, now = new Date()): number[] | null {
  const hour = localHour(tz, now)
  return hour === null ? null : dayparts.find((part) => part.includes(hour)) ?? null
}

/** The named part of the day in `tz` (`morning`, `afternoon`, `evening`, `night`), or null. */
function daypartName(tz: string, now = new Date()): (typeof daypartNames)[number] | null {
  const hour = localHour(tz, now)
  if (hour === null) return null
  const index = dayparts.findIndex((part) => part.includes(hour))
  return index >= 0 ? daypartNames[index]! : null
}

/**
 * How much of each artist's listening falls in this part of the day where the user is (0..1),
 * from the hourly profile the day's picks hold (plays per UTC hour): 1 for an artist the user
 * plays only in the morning, when it is morning. Artists with too few plays to tell are left
 * out, and so is everything when the user plays too little at this part of the day.
 */
export function daypartFit(hourly: Record<string, number[]>, tz: string, now = new Date()): Map<string, number> | null {
  const hour = localHour(tz, now)
  const local = daypartHours(tz, now)
  if (hour === null || !local) return null
  // Whole hours: a zone half an hour off is placed by the hour it shows.
  const offset = hour - now.getUTCHours()
  const utc = local.map((one) => (((one - offset) % 24) + 24) % 24)
  let atThisTime = 0
  const fit = new Map<string, number>()
  for (const [id, hours] of Object.entries(hourly)) {
    const all = hours.reduce((sum, plays) => sum + plays, 0)
    const here = utc.reduce((sum, one) => sum + (hours[one] ?? 0), 0)
    atThisTime += here
    if (all >= MIN_ARTIST_PLAYS) fit.set(id, here / all)
  }
  return atThisTime >= MIN_DAYPART_PLAYS ? fit : null
}

/**
 * How well a rail fits this part of the day: the mean, over its cards, of how much of their
 * artists' listening falls in it (`daypartFit`). Cards by artists it cannot tell about are left
 * out of the mean, so they neither lift nor sink a rail.
 */
export function fitOf(fit: Map<string, number>, cards: readonly (readonly string[])[]): number {
  const values = cards.flatMap((artistIds) => {
    const known = artistIds.flatMap((id) => fit.get(id) ?? [])
    return known.length ? [known.reduce((sum, one) => sum + one, 0) / known.length] : []
  })
  return values.length ? values.reduce((sum, one) => sum + one, 0) / values.length : 0
}

/**
 * How well one Made for you mix fits this part of the day: the user's listening fit over its
 * artists whenever any of them have enough plays to tell (even when that fit is 0), falling back
 * to the preset's static daypart hints only when none do.
 */
export function mixDaypartFit(
  daypart: Map<string, number> | null,
  currentDaypart: (typeof daypartNames)[number] | null,
  artistIds: readonly string[],
  dayparts?: readonly (typeof daypartNames)[number][],
): number {
  if (daypart && artistIds.some((id) => daypart.has(id))) {
    return fitOf(daypart, artistIds.map((id) => [id]))
  }
  if (!currentDaypart || !dayparts?.length) return 0
  return dayparts.includes(currentDaypart) ? 0.6 : 0.15
}

/**
 * Items that fit this part of the day best first, in quarters, so only a clear difference
 * moves anything; within a quarter they keep their order.
 */
export function byTimeOfDay<T>(items: readonly T[], share: (item: T) => number): T[] {
  return items.map((item, index) => ({ item, index, rank: Math.round(share(item) * 4) }))
    .sort((a, b) => b.rank - a.rank || a.index - b.index)
    .map((one) => one.item)
}

function hasItems(section: HomeSection): boolean {
  switch (section.kind) {
    case 'albums': return section.albums.length > 0
    case 'artists': return section.artists.length > 0
    case 'tracks': return section.tracks.length > 0
    case 'playlists': return section.playlists.length > 0
    case 'items': return section.items.length > 0
  }
}
