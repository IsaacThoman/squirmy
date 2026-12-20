import { useParams } from 'react-router'
import { useCachedSummary } from '@/api/prefetch'
import { useAlbum, useArtist, useSimilarMix } from '@/api/queries'
import { CollectionSkeleton } from '@/components/music/Skeletons'
import { AlbumView } from '@/components/views/AlbumView'
import { AlbumPreview } from '@/components/views/Previews'
import { artistBlocked, isPlayable } from '@/lib/catalog'
import { useViewer } from '@/player/on-demand-context'
import { usePlayCollections } from '@/player/use-play-collections'
import { Loaded } from './loaded'

export function AlbumPage() {
  const { playAlbum } = usePlayCollections()
  const id = useParams().id ?? ''
  const query = useAlbum(id)
  const summary = useCachedSummary('album', id, query.data === undefined)
  // The lead artist's discography, for other versions and "More by" under the songs; asked once the album is here.
  const leadId = query.data?.artists[0]?.id
  const artist = useArtist(leadId ?? '', { enabled: Boolean(leadId), poll: false }).data
  // Songs like the album, under its own, as on iOS: its Similar songs mix, made by the server at most
  // once a day, from an album with music that plays and not by a blocked artist (the server refuses those).
  const viewer = useViewer()
  const mixable = Boolean(query.data && !artistBlocked(query.data, viewer) && query.data.discs.some(disc => disc.tracks.some(track => isPlayable(track, viewer))))
  const similar = useSimilarMix('album', id, { enabled: mixable }).data
  return (
    <Loaded query={query} skeleton={summary ? <AlbumPreview album={summary} /> : <CollectionSkeleton />}>
      {album => (
        <AlbumView
          key={album.id}
          album={album}
          artist={artist}
          similar={mixable ? similar : undefined}
          onPlayAlbum={other => void playAlbum(other)}
          onRefresh={() => query.refetch()}
        />
      )}
    </Loaded>
  )
}
