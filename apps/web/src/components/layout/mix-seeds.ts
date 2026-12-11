import type { Artwork, SearchResults } from '@squirmy/contracts'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useApi } from '@/api/services'

/** Finding artists, albums and songs to seed a mix: the builder's start and its seed view. */

export type SeedKind = 'artists' | 'albums' | 'tracks'

/** An artist, album or song found to seed a mix, with the name its chip shows. */
export type SeedPick = { kind: SeedKind; id: string; label: string; detail: string; artwork: Artwork | null }

const kindWord: Record<SeedKind, string> = { artists: 'Artist', albums: 'Album', tracks: 'Song' }

/** A seed's chip label: a song keeps its artist, as the seeds source's own pickers name it. */
export const seedLabel = (pick: Pick<SeedPick, 'kind' | 'label' | 'detail'>) => (pick.kind === 'tracks' && pick.detail ? `${pick.label} · ${pick.detail}` : pick.label)

function seedPicksOf(results: SearchResults): SeedPick[] {
  return [
    ...results.artists.map((artist): SeedPick => ({ kind: 'artists', id: artist.id, label: artist.name, detail: '', artwork: artist.image })),
    ...results.albums.map((album): SeedPick => ({ kind: 'albums', id: album.id, label: album.title, detail: album.artistCredit, artwork: album.artwork })),
    ...results.tracks.map((track): SeedPick => ({ kind: 'tracks', id: track.id, label: track.title, detail: track.artistCredit, artwork: track.album?.artwork ?? null })),
  ]
}

/** "Artist", "Album · Mira Vale", "Song · Mira Vale": what a found seed is, under its name. */
export const seedDetail = (pick: SeedPick) => (pick.detail ? `${kindWord[pick.kind]} · ${pick.detail}` : kindWord[pick.kind])

/** Artists, albums and songs on the server matching `q` (already debounced), a few of each. */
export function useSeedSearch(q: string, limit = 4) {
  const api = useApi()
  return useQuery({
    queryKey: ['mix-seeds', 'any', q, limit],
    queryFn: ({ signal }) => api.search.library({ q, limit, scope: 'server' }, { signal }),
    enabled: q.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    select: seedPicksOf,
  })
}
