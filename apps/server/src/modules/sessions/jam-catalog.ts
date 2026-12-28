import { albumFormat, albumPresentation, isPlayable, type Viewer } from '@squirmy/client-core'
import { parseUserSettings } from '@squirmy/contracts'
import type {
  AlbumDetail, AlbumSummary, ArtistDetail, ArtistSummary, JamAlbumDetail, JamLikes, SearchResults, TrackSummary,
} from '@squirmy/contracts'
import { eq, sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { users } from '../../database/schema.js'
import { AppError } from '../../lib/errors.js'
import { membership } from '../catalog/availability.js'
import { albumByBlockedArtist, blockedArtistIds, blockedRecordingsFor } from '../catalog/blocked.js'
import { uuidArray } from '../catalog/sql.js'

/** A single query for visible hearts. Never return the rest of a user's likes. */
export async function libraryLikes(hostId: string, { tracks, albums, artists }: JamLikes): Promise<JamLikes> {
  const saved: JamLikes = { tracks: [], albums: [], artists: [] }
  if (!tracks.length && !albums.length && !artists.length) return saved
  const rows = await db.execute<{ id: string; type: 'recording' | 'album' | 'artist' }>(sql`
    select entity_id as id, entity_type as type from likes where user_id = ${hostId} and (
      (entity_type = 'recording' and entity_id = any(${uuidArray(tracks)})) or
      (entity_type = 'album' and entity_id = any(${uuidArray(albums)})) or
      (entity_type = 'artist' and entity_id = any(${uuidArray(artists)})))`)
  for (const row of rows) {
    const list = row.type === 'recording' ? saved.tracks : row.type === 'album' ? saved.albums : saved.artists
    list.push(row.id)
  }
  return saved
}

export async function activeHost(hostId: string) {
  const [host] = await db.select({
    role: users.role, canAcquire: users.canAcquire, disabled: users.disabledAt,
    restricted: users.explicitRestricted, settings: users.settings,
  }).from(users).where(eq(users.id, hostId))
  if (!host || host.disabled || host.role === 'pending') throw new AppError(410, 'jam_ended', 'This listening session has ended.')
  return host
}

/** Show the host's saves and what can play, without account settings, ratings or block lists. */
export async function guestPresentation(hostId: string) {
  const [host, artists] = await Promise.all([activeHost(hostId), blockedArtistIds(hostId)])
  const allowsExplicit = !host.restricted && host.settings.allowExplicit !== false
  const viewer: Viewer = { role: host.role, canAcquire: host.canAcquire, allowsExplicit, blockedArtistIds: artists }
  const album = <T extends AlbumSummary>(item: T): T => ({
    ...item, availability: albumPresentation(item, viewer) === 'dimmed' ? 'none' : item.availability,
  })
  const artist = <T extends ArtistSummary>(item: T): T => ({ ...item, blocked: false })

  // Outside search, catalog summaries omit hearts. Resolve all cards on a page at once.
  async function cards(albums: AlbumSummary[], artists: ArtistSummary[] = [], tracks: string[] = []) {
    const saved = await libraryLikes(hostId, {
      tracks, albums: albums.map(item => item.id), artists: artists.map(item => item.id),
    })
    const savedAlbums = new Set(saved.albums)
    const savedArtists = new Set(saved.artists)
    return {
      tracks: new Set(saved.tracks),
      album: (item: AlbumSummary) => album({ ...item, liked: savedAlbums.has(item.id) }),
      artist: (item: ArtistSummary) => artist({ ...item, liked: savedArtists.has(item.id) }),
    }
  }

  async function tracks(items: readonly TrackSummary[]) {
    const blocked = await blockedRecordingsFor(hostId, items.map(item => item.id))
    return (item: TrackSummary): TrackSummary => ({
      ...item, rating: null, blocked: false,
      availability: !blocked.has(item.id) && isPlayable(item, viewer) ? item.availability : 'none',
    })
  }

  // Keep the participant's search ranking independent of listening history. Attach
  // host hearts only after ranking, including results matched on lyrics or credits.
  async function results(found: SearchResults): Promise<SearchResults> {
    const { playlists: _playlists, lyrics, credits, ...rest } = found
    const songs = [...rest.tracks, ...[...lyrics ?? [], ...credits ?? []].map(hit => hit.track)]
    const recordings = songs.map(item => item.id)
    const [card, show, library] = await Promise.all([
      cards(rest.albums, rest.artists, recordings), tracks(songs),
      membership(hostId, { recordings, artists: rest.artists.map(item => item.id) }),
    ])
    const track = (item: TrackSummary) => show({ ...item, liked: card.tracks.has(item.id), inLibrary: library.recordings.get(item.id) ?? false })
    return {
      ...rest, artists: rest.artists.map(item => ({ ...card.artist(item), inLibrary: library.artists.get(item.id) ?? false })),
      albums: rest.albums.map(card.album), tracks: rest.tracks.map(track),
      lyrics: lyrics?.map(hit => ({ ...hit, track: track(hit.track) })),
      credits: credits?.map(hit => ({ ...hit, track: track(hit.track) })),
    }
  }

  async function albumPage(page: AlbumDetail): Promise<JamAlbumDetail> {
    const [track, card] = await Promise.all([
      tracks(page.discs.flatMap(disc => disc.tracks)), cards([...page.versions, ...page.moreBy?.albums ?? []]),
    ])
    const format = albumFormat(page, { audioFormats: parseUserSettings(host.settings).audioFormats })
    return {
      ...album(page), wanted: false, versionId: null, ownedVersions: [],
      formatLabel: format?.label, formatAccessibilityLabel: format?.accessibilityLabel,
      canAcquireFormats: false, dolbyAtmosAvailable: false,
      discs: page.discs.map(disc => ({ ...disc, tracks: disc.tracks.map(track) })),
      versions: page.versions.map(card.album),
      moreBy: page.moreBy && { ...page.moreBy, albums: page.moreBy.albums.map(card.album) },
    }
  }

  async function artistPage(page: ArtistDetail): Promise<ArtistDetail> {
    const [track, card] = await Promise.all([
      tracks([...page.topTracks, ...page.composedOrProduced ?? []]),
      cards(page.sections.flatMap(section => section.items), page.similar),
    ])
    return {
      ...artist(page), topTracks: page.topTracks.map(track), composedOrProduced: page.composedOrProduced?.map(track),
      sections: page.sections.map(section => ({ ...section, items: section.items.map(card.album) })),
      similar: page.similar.map(card.artist),
    }
  }

  // A compilation may open with a song by someone other than the album artist.
  // Check its resolved credits too. Individual recordings go through tracks().
  async function allowsSeed({ type, id }: { type: 'track' | 'artist' | 'album'; id: string }) {
    if (!artists.length || type === 'track') return true
    if (type === 'artist') return !artists.includes(id)
    const [album] = await db.execute<{ blocked: boolean }>(sql`
      select ${albumByBlockedArtist(sql`a.id`, sql`a.primary_artist_id`, hostId)} as blocked
      from albums a where a.id = ${id}`)
    return album?.blocked === false
  }

  return { allowsExplicit, cards, tracks, results, albumPage, artistPage, allowsSeed }
}
