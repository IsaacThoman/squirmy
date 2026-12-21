import type { SearchItem } from '@squirmy/client-core'
import type { PlaybackContext, TrackSummary } from '@squirmy/contracts'
import { Download, Play, SearchX, Trash2 } from 'lucide-react'
import { useContext, useId, useMemo, useState } from 'react'
import { ActionError } from '@/api/errors'
import { SearchItemArt, SearchRowBody } from '@/components/music/SearchRow'
import { useSearchRows } from '@/components/music/use-search-rows'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/dialog'
import { EmptyState } from '@/components/ui/feedback'
import { FormError } from '@/components/ui/input'
import { IconButton } from '@/components/ui/icon-button'
import { SearchField } from '@/components/ui/search-field'
import { matches } from '@/components/views/library-state'
import { explicitBlocked, isTrackBlocked } from '@/lib/catalog'
import { isDesktopRuntime } from '@/lib/desktop'
import { localStorageLocation } from '@/lib/device'
import { formatBytes, plural } from '@/lib/format'
import { useViewer } from '@/player/on-demand-context'
import { PlayerControlsContext } from '@/player/player-context'
import { useDownloadIndex, useDownloadProgress, useOfflineDownloads } from './context'

type DownloadsPanelProps = {
  onPlay?: () => void
  /** The page stores the search in its address. Settings keeps it in the dialog. */
  search?: { query: string; onQueryChange: (value: string) => void }
}

export function DownloadsPanel({ onPlay, search }: DownloadsPanelProps) {
  const downloads = useOfflineDownloads()
  const index = useDownloadIndex()
  const progress = useDownloadProgress()
  const controls = useContext(PlayerControlsContext)
  const user = useViewer()
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const query = search?.query ?? draft
  const onQueryChange = search?.onQueryChange ?? setDraft
  const term = query.trim()
  const { fieldId, rows, onFieldKeyDown, onRowsKeyDown } = useSearchRows(term ? first => first.click() : undefined)
  // Only completed downloads have a track in the index. Keep each collection's original
  // order (including repeats), skipping missing or evicted songs just as playback does.
  const { tracks, collections, bytes, hasGroups } = useMemo(() => {
    const tracks = Object.entries(index.tracks)
    const groups = Object.entries(index.groups)
    const collections = groups.flatMap(([key, { target, keys }]) => {
      if (target.kind === 'track') return []
      const title = target.kind === 'album' ? target.summary.title : target.summary.name
      const songs = keys.flatMap(id => index.tracks[id]?.track ?? [])
      return [{ key, target, title, songs, total: keys.length }]
    })
    return { tracks, collections, bytes: tracks.reduce((total, [, item]) => total + item.bytes, 0), hasGroups: groups.length > 0 }
  }, [index])
  if (!downloads) return <p className="text-sm text-muted-foreground">{isDesktopRuntime() ? 'Offline storage isn’t available on this computer.' : 'Offline storage requires a supported browser on HTTPS or localhost.'}</p>
  if (downloads.error) return <FormError message={downloads.error} />

  const empty = !tracks.length && !progress
  const visibleTracks = term ? tracks.filter(([, { track }]) =>
    matches(term, track.title, track.artistCredit, track.album?.title ?? '')) : tracks
  const visibleCollections = term ? collections.filter(({ title, target, songs }) =>
    songs.length && matches(term, title, target.kind === 'album' ? target.summary.artistCredit : target.summary.ownerName)) : collections
  const playable = (track: TrackSummary) => !explicitBlocked(track, user) && !isTrackBlocked(track, user)
  const play = (tracks: TrackSummary[], context?: PlaybackContext) => {
    controls?.playTracks(tracks, 0, context, { collection: !!context })
    onPlay?.()
  }
  const remove = async (key: string, work: () => Promise<void>) => {
    setError(null)
    setBusy(key)
    try {
      await work()
    } catch {
      setError('Couldn’t remove the download. Try again.')
    } finally {
      setBusy(null)
    }
  }

  return (
    <div ref={rows} onKeyDown={onRowsKeyDown} className="space-y-4">
      {(tracks.length > 0 || query) && (
        <SearchField id={fieldId} value={query} onValueChange={onQueryChange} onKeyDown={onFieldKeyDown}
          placeholder="Find in downloads" className="w-full sm:max-w-md" />
      )}
      {(!empty || hasGroups) && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="status" className="text-sm text-muted-foreground">
            {term && !empty
              ? plural(visibleTracks.length + visibleCollections.length, 'match', 'matches')
              : `${formatBytes(bytes)} used · ${plural(tracks.length, 'song')}`}
          </p>
          {!term && hasGroups && <Button variant="outline" size="sm" disabled={!!progress || !!busy} onClick={() => setConfirm(true)}>Clear all downloads</Button>}
        </div>
      )}
      <div role="status" className="text-sm text-muted-foreground empty:hidden">
        {progress && (
          <div className="space-y-1.5">
            <p>{progress.title} · {progress.total ? `${progress.done} of ${progress.total} songs saved` : 'Getting songs…'}</p>
            <progress className="block w-full accent-primary" aria-label={`Downloading ${progress.title}`} value={progress.total ? progress.done : undefined} max={progress.total || undefined} />
          </div>
        )}
      </div>
      <FormError message={error ?? undefined} />
      {empty && (
        <EmptyState icon={<Download />} title={`No downloads ${localStorageLocation()}`} headingLevel={search ? 2 : 3}
          description={downloads.canDownload
            ? 'Saved music elsewhere? Open that app or browser to listen offline. To save music here, choose “Download for offline” from a song, album or playlist menu while online.'
            : 'This account does not have permission to download music from this server.'} />
      )}
      {term && tracks.length > 0 && !visibleCollections.length && !visibleTracks.length && (
        <EmptyState icon={<SearchX />} title={`No downloads match “${term}”`} description="Try a song, artist, album or playlist."
          action={<Button onClick={() => {
            onQueryChange('')
            document.getElementById(fieldId)?.focus()
          }}>Show all downloads</Button>} />
      )}
      {!!visibleCollections.length && (
        <section aria-label="Downloaded albums and playlists">
          <h3 className="mb-2 text-sm font-semibold">Albums and playlists</h3>
          <ul className="divide-y divide-border">
            {visibleCollections.map(({ key, target, title, songs, total }) => {
              const kind = target.kind === 'album' ? `Album · ${target.summary.artistCredit}` : 'Playlist'
              const count = songs.length === total ? plural(songs.length, 'song') : `${songs.length} of ${total} songs downloaded`
              return (
                <DownloadRow key={key} title={title} detail={`${kind} · ${count}`}
                  item={target.kind === 'album' ? { type: 'album', album: target.summary } : { type: 'playlist', playlist: target.summary }}
                  playable={songs.some(playable)} onPlay={() => play(songs, { type: target.kind, id: target.summary.id, title })}
                  busy={!!progress || !!busy} onRemove={() => void remove(key, () => downloads.store.remove(key))} />
              )
            })}
          </ul>
        </section>
      )}
      {!!visibleTracks.length && (
        <section aria-label="Downloaded songs">
          <h3 className="mb-2 text-sm font-semibold">Songs</h3>
          <ul className="divide-y divide-border">
            {visibleTracks.map(([key, { track }]) => (
              <DownloadRow key={key} title={track.title} detail={[track.artistCredit, track.album?.title].filter(Boolean).join(' · ')}
                item={{ type: 'track', track }} playable={playable(track)} onPlay={() => play([track])}
                busy={!!progress || !!busy} onRemove={() => void remove(key, () => downloads.store.removeTrack(track))} />
            ))}
          </ul>
        </section>
      )}
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title="Clear all downloads?"
        description={isDesktopRuntime() ? 'This removes the music saved for this account on this computer.' : 'This removes the music saved for this account on this browser.'}
        confirmLabel="Clear downloads"
        onConfirm={() => downloads.store.remove().catch((cause: unknown) => {
          throw new ActionError('Couldn’t clear downloads. Try again.', { cause })
        })}
      />
    </div>
  )
}

function DownloadRow({ title, detail, item, playable, onPlay, busy, onRemove }: {
  title: string; detail: string; item: SearchItem; playable: boolean; onPlay: () => void; busy: boolean; onRemove: () => void
}) {
  const detailId = useId()
  return (
    <li className="flex items-center gap-3 py-1 text-sm">
      <div className="relative -ml-2 flex min-h-12 min-w-0 flex-1 items-center gap-3 rounded-md px-2 has-enabled:hover:bg-accent/60">
        <SearchRowBody title={title} detail={detail} detailId={detailId} dimmed={!playable}
          explicit={item.type === 'track' && !!item.track.explicit}
          art={<SearchItemArt item={item} dimmed={!playable} className="size-10" />} />
        <Play aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <button type="button" data-search-row="" aria-label={`Play ${title}`} aria-describedby={detailId} disabled={!playable} onClick={onPlay}
          className="absolute inset-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring" />
      </div>
      <IconButton label={`Remove download for ${title}`} size="sm" className="pointer-coarse:size-11" disabled={busy} onClick={onRemove}><Trash2 /></IconButton>
    </li>
  )
}
