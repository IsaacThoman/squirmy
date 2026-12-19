import type { AlbumRef, Artwork, Page, PageQuery, PlaybackDescriptor, SearchRanked, SearchResults, TrackSummary } from '@squirmy/contracts'

/** Album responses can carry a disc cover or parent ID omitted by a later queue refresh.
 * Keep only compact references from this account, never the tracks or media URLs. */
export function trackAlbums() {
  const parents = new Map<string, { album: AlbumRef; discCover?: Artwork | null }>()
  return (
    trackId: string, albumId: string | undefined, title: string | null | undefined,
    cover: Artwork | null, parent?: AlbumRef, discCover?: Artwork | null,
  ): AlbumRef | null => {
    const previous = parents.get(trackId)
    const id = parent?.id ?? albumId ?? previous?.album.id
    if (!id) return null
    // A full album or a move to a different album supersedes the remembered picture.
    const fallback = !parent && previous?.album.id === id ? previous : undefined
    const disc = discCover ?? fallback?.discCover
    const album = {
      id, title: parent?.title || title || fallback?.album.title || '',
      artwork: disc ?? cover ?? parent?.artwork ?? fallback?.album.artwork ?? null,
    }
    parents.delete(trackId)
    parents.set(trackId, { album, discCover: disc })
    if (parents.size > 1000) parents.delete(parents.keys().next().value!)
    return album
  }
}

/** A playlist or mix uses its first four distinct pictures, in playback order. */
export function collectionArt(items: readonly (TrackSummary | { track: TrackSummary })[]): Artwork[] {
  const covers = new Map<string, Artwork>()
  for (const item of items) {
    const track = 'track' in item ? item.track : item
    const cover = track.album?.artwork
    if (cover) covers.set(cover.id, cover)
    if (covers.size === 4) break
  }
  return [...covers.values()]
}

export function pageOf<T>(items: T[], query: Partial<PageQuery> = {}): Page<T> {
  const offset = Number(query.cursor) || 0
  const end = offset + (query.limit ?? 50)
  return { items: items.slice(offset, end), nextCursor: end < items.length ? String(end) : null }
}

/** Keep the server's ordering within each match class, with exact names ahead of prefixes. */
export function searchResults(q: string, data: Partial<SearchResults>): SearchResults {
  const { artists = [], albums = [], tracks = [] } = data
  const query = q.trim().toLowerCase()
  const ranked: SearchRanked[] = []
  function add(type: SearchRanked['type'], id: string, title: string) {
    const name = title.toLowerCase()
    ranked.push({ type, id, score: name === query ? 1 : name.startsWith(query) ? 0.9 : name.includes(query) ? 0.7 : 0.5 })
  }
  for (const artist of artists) add('artist', artist.id, artist.name)
  for (const album of albums) add('album', album.id, album.title)
  for (const track of tracks) add('track', track.id, track.title)
  ranked.sort((a, b) => b.score - a.score)
  const first = ranked[0]
  return {
    artists, albums, tracks, provider: null, ranked,
    top: first && first.score >= 0.9 ? { ...first, score: first.score === 1 ? 3 : 1 } : null,
    ...data,
  }
}

const mimeTypes: Record<string, string> = {
  mp3: 'audio/mpeg', flac: 'audio/flac', wav: 'audio/wav', aac: 'audio/aac', alac: 'audio/mp4',
  m4a: 'audio/mp4', opus: 'audio/ogg', ogg: 'audio/ogg', vorbis: 'audio/ogg', aiff: 'audio/aiff',
}

export function externalPlayback(input: Pick<PlaybackDescriptor, 'url' | 'fileId' | 'trackId' | 'durationMs' | 'codec'> & Partial<PlaybackDescriptor>): PlaybackDescriptor {
  const { codec, bitrate = null, sampleRate = null, bitDepth = null, bytes = null } = input
  const lossless = input.lossless ?? ['flac', 'alac', 'wav', 'aiff'].includes(codec)
  return {
    albumId: null, mime: mimeTypes[codec] ?? 'application/octet-stream', profile: 'original',
    bitrate, sampleRate, bitDepth, bytes, lossless, transcoded: false, transcodeReason: null,
    normalization: null, timing: null, expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    source: { codec, bitrate, sampleRate, bitDepth, bytes, lossless, channels: null, versionId: null },
    ...input,
  }
}

/** Runs `fn` over `items` with at most `concurrency` in flight, preserving input order. */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return []
  const results = new Array<R>(items.length)
  let next = 0
  let failed = false
  const workers = Math.min(Math.max(1, concurrency), items.length)
  await Promise.all(Array.from({ length: workers }, async () => {
    while (!failed && next < items.length) {
      const index = next++
      try {
        results[index] = await fn(items[index]!, index)
      } catch (error) {
        failed = true
        throw error
      }
    }
  }))
  return results
}
