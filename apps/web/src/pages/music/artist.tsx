import { artistSongEmpty, artistSongKinds, artistSongTitles } from '@squirmy/client-core'
import { useParams } from 'react-router'
import { useCachedSummary } from '@/api/prefetch'
import { firstLoadFailure, isNotFound, itemsOf, useArtist, useArtistReleases, useArtistSongs, useNextPage } from '@/api/queries'
import { useIsExternal } from '@/auth/external'
import { mixMenuEntries } from '@/components/music/mix-menu'
import { CollectionSkeleton } from '@/components/music/Skeletons'
import { ArtistReleasesView, ArtistView } from '@/components/views/ArtistView'
import { SongsView } from '@/components/views/PlaylistView'
import { ArtistPreview } from '@/components/views/Previews'
import { isArtistSectionKey, isPlayable } from '@/lib/catalog'
import { ErrorPage, NotFoundPage } from '@/pages/home'
import { useLibrary } from '@/player/library-context'
import { useViewer } from '@/player/on-demand-context'
import { usePlayerControls } from '@/player/player-context'
import { usePlayCollections } from '@/player/use-play-collections'
import { Loaded } from './loaded'
import { LoadedMix } from './mix'

export function ArtistPage() {
  const { playAlbum } = usePlayCollections()
  const id = useParams().id ?? ''
  const query = useArtist(id)
  const summary = useCachedSummary('artist', id, query.data === undefined)
  return (
    <Loaded query={query} skeleton={summary ? <ArtistPreview artist={summary} /> : <CollectionSkeleton round />}>
      {artist => <ArtistView key={artist.id} artist={artist} onPlayAlbum={album => void playAlbum(album)} />}
    </Loaded>
  )
}

export function ArtistSongsPage() {
  const { id = '', kind: slug } = useParams()
  const external = useIsExternal()
  const kind = artistSongKinds.find(value => value === slug && (!external || value === 'top'))
  const mix = useArtistSongs(id, kind ?? 'top', Boolean(kind) && !external)
  if (!kind) return <NotFoundPage />
  return external ? <ExternalTopSongs id={id} /> : <LoadedMix query={mix} />
}

function ExternalTopSongs({ id }: { id: string }) {
  const artist = useArtist(id)
  const controls = usePlayerControls()
  const library = useLibrary()
  const viewer = useViewer()
  return (
    <Loaded query={artist} skeleton={<CollectionSkeleton />}>
      {data => (
        <SongsView
          artist={data}
          section={{ id: data.id, title: artistSongTitles.top, tracks: data.topTracks }}
          emptyMessage={artistSongEmpty.top}
          menu={mixMenuEntries({
            onEnqueue: placement => controls.enqueue(data.topTracks.filter(track => isPlayable(track, viewer)), placement),
            playlists: library.playlists,
            onAddToPlaylist: playlist => (playlist ? library.addToPlaylist(playlist, data.topTracks) : library.newPlaylist(data.topTracks)),
          })}
        />
      )}
    </Loaded>
  )
}

/** "See all" of one section of an artist page: `/artist/:id/releases/:section`. */
export function ArtistReleasesPage() {
  const { playAlbum } = usePlayCollections()
  const { id = '', section = '' } = useParams()
  const known = isArtistSectionKey(section)
  const artist = useArtist(id)
  const summary = useCachedSummary('artist', id, artist.data === undefined)
  const releases = useArtistReleases(id, known ? section : 'album', known)
  const next = useNextPage(releases)
  if (!known || isNotFound(artist.error) || isNotFound(releases.error)) return <NotFoundPage />
  const failure = firstLoadFailure(releases)
  if (failure) return <ErrorPage error={failure.error} retrying={failure.retrying} onRetry={failure.onRetry} />
  return (
    <ArtistReleasesView
      key={`${id}/${section}`}
      artist={artist.data ?? summary}
      artistId={id}
      section={section}
      total={artist.data?.sections?.find(candidate => candidate.key === section)?.total}
      albums={releases.data && itemsOf(releases.data)}
      onEndReached={next.onEndReached}
      moreFailure={next.moreFailure}
      onPlayAlbum={album => void playAlbum(album)}
    />
  )
}
