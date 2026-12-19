import { useParams } from 'react-router'
import { itemsOf, useGenreRecommendations, useLibraryList } from '@/api/queries'
import { GenreView } from '@/components/views/GenreView'
import { usePlayCollections } from '@/player/use-play-collections'

/** A genre from Search's tiles: albums of it recommended for the user, then their own. */
export function GenrePage() {
  const { playAlbum } = usePlayCollections()
  const { genre = '' } = useParams()
  const recommended = useGenreRecommendations(genre)
  const albums = useLibraryList('albums', { sort: 'artist', genre })
  return (
    <GenreView
      key={genre}
      genre={genre}
      // A failure leaves the row out rather than holding up the user's own albums.
      recommended={recommended.isError ? [] : recommended.data}
      albums={albums.data && itemsOf(albums.data)}
      more={Boolean(albums.hasNextPage)}
      albumsFailure={albums.error && !albums.data ? { error: albums.error, retrying: albums.isFetching, onRetry: () => void albums.refetch() } : undefined}
      onPlayAlbum={album => void playAlbum(album)}
    />
  )
}
