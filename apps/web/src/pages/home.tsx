import type { HomeSection } from '@squirmy/contracts'
import { Compass } from 'lucide-react'
import { useState } from 'react'
import { Link, Navigate, useSearchParams } from 'react-router'
import { useHome, useLikedTracks } from '@/api/queries'
import { useCurrentUser } from '@/auth/session'
import { Page } from '@/components/layout/Page'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/feedback'
import { LoadError } from '@/components/ui/query-state'
import { HomeView, type ScanProgress } from '@/components/views/HomeView'
import type { LibraryFilterName } from '@/components/views/library-state'
import { canFetch } from '@/lib/catalog'
import { usePageTitle } from '@/lib/document-title'
import { usePlayerControls } from '@/player/player-context'
import { usePlayCollections } from '@/player/use-play-collections'
import { useServerEvent } from '@/realtime/realtime-context'

export function NotFoundPage() {
  usePageTitle('Nothing here')
  return (
    <Page>
      <EmptyState icon={<Compass />} title="Nothing here" description="This page does not exist, or the music it pointed to is gone." headingLevel={1} action={<Button asChild variant="primary"><Link to="/">Go home</Link></Button>} />
    </Page>
  )
}

export function ErrorPage({ error, onRetry, retrying }: { error: unknown; onRetry: () => void; retrying?: boolean }) {
  usePageTitle('Page did not load')
  return (
    <Page>
      <LoadError variant="page" title="This page did not load" error={error} onRetry={onRetry} retrying={retrying} />
    </Page>
  )
}

/** Files read so far by the scans running now, from the server's progress events. */
function useScanProgress(): ScanProgress | null {
  const [roots, setRoots] = useState<Record<string, ScanProgress>>({})
  useServerEvent('scan.progress', event => setRoots(current => {
    const { [event.rootId]: _, ...rest } = current
    return event.phase === 'idle' ? rest : { ...rest, [event.rootId]: { processed: event.processed, total: event.total } }
  }))
  const scans = Object.values(roots)
  return scans.length ? { processed: scans.reduce((sum, scan) => sum + scan.processed, 0), total: scans.reduce((sum, scan) => sum + scan.total, 0) } : null
}

export function HomePage() {
  const { playAlbum, playPlaylist, playMix, playLoaded } = usePlayCollections()
  const controls = usePlayerControls()
  // The sidebar's Liked Songs keeps this list loaded already.
  const liked = useLikedTracks()
  const playLiked = () => void playLoaded(liked, 5000, tracks => controls.playTracks(tracks, 0, { type: 'liked', id: null, title: 'Liked Songs' }, { collection: true }))
  const user = useCurrentUser()
  const home = useHome()
  const scan = useScanProgress()
  // A failed refetch keeps the last answer on screen; only a first answer that failed replaces the page.
  if (home.error && !home.data) return <ErrorPage error={home.error} retrying={home.isFetching} onRetry={() => void home.refetch()} />
  return (
    <HomeView
      sections={home.data?.sections}
      empty={Boolean(home.data) && home.data!.sections.every(isEmptySection)}
      canAddMusic={user.role === 'admin'}
      canFindMusic={canFetch(user)}
      scan={scan}
      onPlayAlbum={album => void playAlbum(album)}
      onPlayPlaylist={playlist => void playPlaylist(playlist)}
      onPlayMix={mix => void playMix(mix)}
      onPlayLiked={playLiked}
    />
  )
}

const isEmptySection = (section: HomeSection) => {
  switch (section.kind) {
    case 'albums': return !section.albums.length
    case 'artists': return !section.artists.length
    case 'playlists': return !section.playlists.length
    case 'tracks': return !section.tracks.length
    case 'items': return !section.items.length
    // A kind from a newer server than this app shows nothing.
    default: return true
  }
}

/**
 * The old list pages (`/library/albums`, …) and links from before the combined Library: the
 * combined view with that filter chosen, keeping a sort or genre they carried.
 */
export function LibraryRedirect({ filter }: { filter: LibraryFilterName }) {
  const [params] = useSearchParams()
  const next = new URLSearchParams(params)
  next.set('filter', filter)
  return <Navigate to={`/library?${next}`} replace />
}
