import { albumPresentation, isPlayable, type Viewer } from '@squirmy/client-core'
import type {
  AlbumDetail, AlbumSummary, ArtistDetail, ArtistSummary, SearchResults, TrackSummary,
} from '@squirmy/contracts'
import { eq } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { users } from '../../database/schema.js'
import { AppError } from '../../lib/errors.js'
import { blockedArtistIds, blockedRecordingsFor } from '../catalog/blocked.js'

/**
 * Read the catalog under a participant id, with no account data or personalization.
 * Use the host only to decide what can play. A remote needs the answer, not the
 * account settings, list of blocks, or reason a particular song is unavailable.
 */
export async function guestPresentation(hostId: string) {
  const [[host], artists] = await Promise.all([
    db.select({
      role: users.role, canAcquire: users.canAcquire, disabled: users.disabledAt,
      restricted: users.explicitRestricted, settings: users.settings,
    }).from(users).where(eq(users.id, hostId)),
    blockedArtistIds(hostId),
  ])
  if (!host || host.disabled || host.role === 'pending') throw new AppError(410, 'jam_ended', 'This listening session has ended.')
  const allowsExplicit = !host.restricted && host.settings.allowExplicit !== false
  const viewer: Viewer = { role: host.role, canAcquire: host.canAcquire, allowsExplicit, blockedArtistIds: artists }
  const album = <T extends AlbumSummary>(item: T): T => ({
    ...item, liked: false, availability: albumPresentation(item, viewer) === 'dimmed' ? 'none' : item.availability,
  })
  const artist = <T extends ArtistSummary>(item: T): T => ({ ...item, liked: false, inLibrary: false, blocked: false })

  async function tracks(items: TrackSummary[]) {
    const blocked = await blockedRecordingsFor(hostId, items.map(item => item.id))
    return (item: TrackSummary): TrackSummary => ({
      ...item, inLibrary: false, liked: false, rating: null, blocked: false,
      availability: !blocked.has(item.id) && isPlayable(item, viewer) ? item.availability : 'none',
    })
  }

  async function results(found: SearchResults): Promise<SearchResults> {
    const { playlists: _playlists, lyrics, credits, ...rest } = found
    const track = await tracks([...rest.tracks, ...[...lyrics ?? [], ...credits ?? []].map(hit => hit.track)])
    return {
      ...rest, artists: rest.artists.map(artist), albums: rest.albums.map(album), tracks: rest.tracks.map(track),
      lyrics: lyrics?.map(hit => ({ ...hit, track: track(hit.track) })),
      credits: credits?.map(hit => ({ ...hit, track: track(hit.track) })),
    }
  }

  async function albumPage(page: AlbumDetail): Promise<AlbumDetail> {
    const track = await tracks(page.discs.flatMap(disc => disc.tracks))
    return {
      ...album(page), wanted: false, library: null, versionId: null, ownedVersions: [],
      canAcquireFormats: false, dolbyAtmosAvailable: false,
      discs: page.discs.map(disc => ({ ...disc, tracks: disc.tracks.map(track) })),
      versions: page.versions.map(album),
      moreBy: page.moreBy && { ...page.moreBy, albums: page.moreBy.albums.map(album) },
    }
  }

  async function artistPage(page: ArtistDetail): Promise<ArtistDetail> {
    const track = await tracks([...page.topTracks, ...page.composedOrProduced ?? []])
    return {
      ...artist(page), topTracks: page.topTracks.map(track), composedOrProduced: page.composedOrProduced?.map(track),
      sections: page.sections.map(section => ({ ...section, items: section.items.map(album) })),
      similar: page.similar.map(artist),
    }
  }

  return { playbackUserId: hostId, allowsExplicit, album, tracks, results, albumPage, artistPage }
}
