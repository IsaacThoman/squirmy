import type { AlbumSummary, HomeItem, HomeQuery, HomeResponse, HomeSection, MixSummary, RadioSummary, StationSummary, TrackSummary } from '@squirmy/contracts'
import { sql, type SQL } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { getServerSettings } from '../../lib/settings.js'
import { newReleaseAlbumIds } from '../enrichment/releases.js'
import { isRequester, listMixes, listStations, mixSummaries } from '../radio/index.js'
import { stationPlayId } from '../sessions/collection-plays.js'
import { playlistVisibleTo } from '../userdata/playlist-access.js'
import { listPlaylists, playlistSummaries } from '../userdata/playlists.js'
import { refreshWants, wantedAlbumIds } from '../userdata/wants.js'
import { albumByBlockedArtist, recordingBlocked } from './blocked.js'
import { explicitAllowed, withoutExplicit } from './explicit.js'
import { homePicksOf, queueHomePicksWhenDue } from './home-picks.js'
import { listLibraryAlbums } from './library.js'
import { completedPlay } from './sql.js'
import { albumSummaries, artistSummaries, trackSummaries } from './summaries.js'

const RAIL = 20
/** Cards in Jump back in, and how many places are read to fill them past ones that cannot be played now. */
const JUMP_BACK_IN = 12
const JUMP_BACK_IN_READ = 30
/** Days of listening behind Most played. */
const MOST_PLAYED_DAYS = 90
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
 * - `jump-back-in` (items): the albums, playlists, artists, Liked Songs, mixes, radios and
 *   stations the user last started playback from, in the Library's Recently played order,
 *   saved or not (`jumpBackIn`).
 * - `made-for-you` (items): the user's mixes (radio/mixes.ts), made each morning.
 * - `because-you-listened` (artists): "Because you listened to <artist>", artists like one the
 *   user played most this month, with music on the server (radio/because.ts).
 * - `top-artists` (artists): the artists of the user's most completed plays over 30 days,
 *   when there are at least three.
 * - `rediscover` (tracks): songs the user played a lot six to 24 months ago and not lately
 *   (without explicit ones for a user who has explicit content off, as Most played).
 * - `stations`: playable radio presets, in mood, Deep cuts and decade order.
 * - `most-played`: the user's tracks with the most completed plays over the last 90 days,
 *   without explicit ones for a user who has explicit content off.
 * - `playlists`: the user's own playlists, recently updated first.
 * - `new-releases`: recent albums by the user's own artists that their library lacks,
 *   newest first (`newReleaseAlbumIds`).
 * - `recently-added`: the server's albums (its collection), the newest collection file
 *   first, whatever is in the user's library: Home is where the server's music is found,
 *   and its See all is `/collection/albums`. Music fetched for playing never enters it.
 * - `wantlist`: albums on the user's wantlist, newest first. Only while the wantlist is on.
 *
 * Mixes, Because you listened to, Your top artists, Rediscover and the time-of-day profile
 * are made ahead of time, once a day (home-picks.ts); reading Home queues that run when it is
 * due. With the device's time zone, the rails from Made for you to Most played are ordered by
 * how well they fit this part of the day, by when the user plays their artists (`daypartFit`),
 * and the mixes among themselves too (`byTimeOfDay`); nothing says so.
 */
export async function home(userId: string, { tz }: HomeQuery = {}): Promise<HomeResponse> {
  const { wantlistEnabled } = await getServerSettings()
  if (wantlistEnabled) await refreshWants(userId)
  const [picks, mixes, requester, allowsExplicit] = await Promise.all([homePicksOf(userId), listMixes(userId), isRequester(userId), explicitAllowed(userId)])
  const playable = (track: TrackSummary) =>
    (track.availability === 'server' || (track.availability === 'on_demand' && requester)) && (allowsExplicit || track.explicit !== true)
  const hour = tz ? localHour(tz, new Date()) : null
  const stationsReady = listStations(userId, allowsExplicit, requester, hour !== null && (hour >= 17 || hour < 5))
  const [jump, because, becauseSeed, topArtists, rediscover, mostPlayed, playlists, recentlyAdded, newReleases, wanted, daypart, stations] = await Promise.all([
    jumpBackIn(userId, stationsReady, playable, requester),
    picks ? artistSummaries(picks.becauseArtistIds, userId) : [],
    picks?.becauseArtistId ? artistSummaries([picks.becauseArtistId], userId).then((found) => found[0]) : undefined,
    picks ? artistSummaries(picks.topArtistIds, userId) : [],
    picks ? trackSummaries(userId, picks.rediscover).then((tracks) => tracks.filter(playable).slice(0, RAIL)) : [],
    mostPlayedTracks(userId),
    listPlaylists(userId, { limit: RAIL }, { ownOnly: true }),
    listLibraryAlbums(null, { sort: 'recent', limit: RAIL }),
    newReleaseAlbumIds(userId, RAIL).then(albumSummaries),
    wantlistEnabled ? wantedAlbumIds(userId, RAIL).then(albumSummaries) : [],
    tz && picks ? daypartFit(picks.hourly, tz) : null,
    stationsReady,
    queueHomePicksWhenDue(userId, picks, mixes.length),
  ])

  const fit = (cards: string[][]) => (daypart ? fitOf(daypart, cards) : 0)
  const eachArtist = (ids: string[]) => ids.map((id) => [id])
  const orderedMixes = byTimeOfDay(mixes, (one) => fit(eachArtist(one.artistIds))).map((one) => one.mix)
  const becauseArtists = becauseSeed ? because : []
  const personal: { section: HomeSection; cards: string[][] }[] = [
    { section: { kind: 'items', id: 'made-for-you', title: 'Made for you', items: orderedMixes.map(mixItem) }, cards: mixes.map((one) => one.artistIds) },
    {
      section: { kind: 'artists', id: 'because-you-listened', title: becauseSeed ? `Because you listened to ${becauseSeed.name}` : '', artists: becauseArtists },
      cards: becauseSeed ? [[becauseSeed.id], ...eachArtist(becauseArtists.map((artist) => artist.id))] : [],
    },
    {
      section: { kind: 'artists', id: 'top-artists', title: 'Your top artists', artists: topArtists.length >= MIN_TOP_ARTISTS ? topArtists : [] },
      cards: eachArtist(topArtists.map((artist) => artist.id)),
    },
    { section: { kind: 'tracks', id: 'rediscover', title: 'Rediscover', tracks: rediscover }, cards: rediscover.map(trackArtists) },
    { section: { kind: 'tracks', id: 'most-played', title: 'Most played', tracks: mostPlayed }, cards: mostPlayed.map(trackArtists) },
  ]
  const sections: HomeSection[] = [
    { kind: 'items', id: 'jump-back-in', title: 'Jump back in', items: jump },
    stationsSection(stations),
    ...byTimeOfDay(personal.filter((one) => hasItems(one.section)), (one) => fit(one.cards)).map((one) => one.section),
    { kind: 'playlists', id: 'playlists', title: 'Your playlists', playlists: playlists.items },
    { kind: 'albums', id: 'new-releases', title: 'New releases', albums: newReleases },
    { kind: 'albums', id: 'recently-added', title: 'New on this server', albums: recentlyAdded.items },
    { kind: 'albums', id: 'wantlist', title: 'Wantlist', albums: wanted },
  ]
  return { sections: sections.filter(hasItems) }
}

const stationsSection = (stations: StationSummary[]): HomeSection => ({ kind: 'stations', id: 'stations', title: 'Stations', stations })
const trackArtists = (track: TrackSummary) => track.artists.map((artist) => artist.id)
const mixItem = (mix: MixSummary): HomeItem => ({ kind: 'mix', mix })

export const mostPlayedQuery = (userId: string) => sql`
  select recording_id as id, (array_agg(album_id order by started_at desc))[1] as "albumId"
  from plays p where user_id = ${userId} and ${completedPlay('p')} and started_at > now() - make_interval(days => ${MOST_PLAYED_DAYS})
  group by recording_id order by count(*) desc, max(started_at) desc limit ${RAIL}`

async function mostPlayedTracks(userId: string): Promise<TrackSummary[]> {
  const [rows, allowed] = await Promise.all([db.execute<{ id: string; albumId: string | null }>(mostPlayedQuery(userId)), explicitAllowed(userId)])
  return withoutExplicit(await trackSummaries(userId, rows), allowed)
}

type Place = { kind: 'album' | 'artist' | 'playlist' | 'liked' | 'mix' | 'track-radio' | 'artist-radio' | 'station'; id: string }

/**
 * Condition: the user can still open the place `p` (a `collection_plays` row) names: an album
 * or artist that is not merged away or blocked, a playlist they may see, Liked Songs, a mix of
 * theirs, a radio of a song or artist that is not blocked, or a station (`jumpBackIn` keeps those
 * Home lists).
 */
function opens(userId: string): SQL {
  const artistOpens = sql`exists (select 1 from artists ar where ar.id = p.entity_id and ar.merged_into_id is null)
    and not exists (select 1 from blocked_artists ba where ba.user_id = ${userId} and ba.artist_id = p.entity_id)`
  return sql`case p.entity_type
    when 'album' then exists (
      select 1 from albums a where a.id = p.entity_id and a.merged_into_id is null
        and not ${albumByBlockedArtist(sql`a.id`, sql`a.primary_artist_id`, userId)})
    when 'artist' then ${artistOpens}
    when 'artist-radio' then ${artistOpens}
    when 'playlist' then exists (select 1 from playlists pl where pl.id = p.entity_id and ${playlistVisibleTo(userId, 'pl')})
    when 'liked' then true
    when 'mix' then exists (select 1 from mixes m where m.id = p.entity_id and m.user_id = ${userId})
      or exists (select 1 from similar_mixes sm where sm.id = p.entity_id and sm.user_id = ${userId})
    when 'track-radio' then exists (
      select 1 from recordings r where r.id = p.entity_id and r.merged_into_id is null
        and not ${recordingBlocked(sql`r.id`, sql`r.primary_artist_id`, userId)})
    when 'station' then true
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
 * playlists, Liked Songs, mixes, radios and stations of `collection_plays`, in the order of the
 * Library's Recently played, whether or not they are in the library. A song started from
 * Search, a song row on Home or the history names no place. What the user can no longer open
 * is left out (`opens`), and so is what they cannot play now: an album with nothing they can
 * play, a radio whose song they cannot play, a station Home does not list.
 */
async function jumpBackIn(userId: string, stations: Promise<StationSummary[]>, playable: (track: TrackSummary) => boolean, requester: boolean): Promise<HomeItem[]> {
  const places = await db.execute<Place>(jumpBackInQuery(userId))
  const idsOf = (kind: Place['kind']) => places.flatMap((place) => (place.kind === kind ? [place.id] : []))
  const [albums, artists, playlists, mixes, radioTracks, radioArtists, listedStations] = await Promise.all([
    albumSummaries(idsOf('album')),
    artistSummaries(idsOf('artist'), userId),
    playlistSummaries(idsOf('playlist'), userId),
    mixSummaries(userId, idsOf('mix')),
    trackSummaries(userId, idsOf('track-radio').map((id) => ({ id }))),
    artistSummaries(idsOf('artist-radio'), userId),
    idsOf('station').length ? stations : [],
  ])
  const opensAlbum = (album: AlbumSummary) => album.availability !== 'none' && (album.availability !== 'on_demand' || requester)
  const albumOf = new Map(albums.filter(opensAlbum).map((album) => [album.id, album]))
  const artistOf = new Map(artists.map((artist) => [artist.id, artist]))
  const playlistOf = new Map(playlists.map((playlist) => [playlist.id, playlist]))
  const mixOf = new Map(mixes.map((mix) => [mix.id, mix]))
  const trackRadioOf = new Map(radioTracks.filter(playable).map((track): [string, RadioSummary] => [track.id,
    { seed: 'track', id: track.id, title: track.title, subtitle: track.artistCredit, albumId: track.album?.id ?? null, artwork: track.album?.artwork ?? null }]))
  const artistRadioOf = new Map(radioArtists.map((artist): [string, RadioSummary] => [artist.id,
    { seed: 'artist', id: artist.id, title: artist.name, subtitle: null, albumId: null, artwork: artist.image }]))
  const stationOf = new Map(listedStations.map((station) => [stationPlayId(station.id), station]))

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
      case 'track-radio': {
        const radio = trackRadioOf.get(place.id)
        return radio && { kind: 'radio', radio }
      }
      case 'artist-radio': {
        const radio = artistRadioOf.get(place.id)
        return radio && { kind: 'radio', radio }
      }
      case 'station': {
        const station = stationOf.get(place.id)
        return station && { kind: 'station', station }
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

/** The local hours of the part of the day it is now in the time zone: morning, afternoon, evening or night. */
export function daypartHours(tz: string, now = new Date()): number[] | null {
  const hour = localHour(tz, now)
  return hour === null ? null : dayparts.find((part) => part.includes(hour)) ?? null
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
    case 'stations': return section.stations.length > 0
  }
}
