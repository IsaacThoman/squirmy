import type { PlaybackContext, TrackSummary } from '@squirmy/contracts'
import { Disc3, Download, ListMusic, Music2, Play, Trash2 } from 'lucide-react'
import { useContext, useState } from 'react'
import { ActionError } from '@/api/errors'
import { Cover } from '@/components/music/Cover'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/dialog'
import { FormError } from '@/components/ui/input'
import { IconButton } from '@/components/ui/icon-button'
import { explicitBlocked, isTrackBlocked } from '@/lib/catalog'
import { formatBytes, plural } from '@/lib/format'
import { useViewer } from '@/player/on-demand-context'
import { PlayerControlsContext } from '@/player/player-context'
import { useDownloadIndex, useDownloadProgress, useOfflineDownloads } from './context'

export function DownloadsPanel({ onPlay }: { onPlay?: () => void }) {
  const downloads = useOfflineDownloads()
  const index = useDownloadIndex()
  const progress = useDownloadProgress()
  const controls = useContext(PlayerControlsContext)
  const user = useViewer()
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (!downloads) return <p className="text-sm text-muted-foreground">Offline storage requires a supported browser on HTTPS or localhost.</p>
  if (downloads.error) return <FormError message={downloads.error} />

  const tracks = Object.entries(index.tracks)
  const groups = Object.entries(index.groups)
  const collections = groups.filter(([, group]) => group.target.kind !== 'track')
  const bytes = tracks.reduce((total, [, item]) => total + item.bytes, 0)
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
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">{formatBytes(bytes)} used · {plural(tracks.length, 'song')}</p>
        {groups.length > 0 && <Button variant="outline" size="sm" disabled={!!progress || !!busy} onClick={() => setConfirm(true)}>Clear all downloads</Button>}
      </div>
      <div role="status" className="text-sm text-muted-foreground">
        {progress && (
          <div className="space-y-1.5">
            <p>{progress.title} · {progress.total ? `${progress.done} of ${progress.total} songs saved` : 'Getting songs…'}</p>
            <progress className="block w-full accent-primary" aria-label={`Downloading ${progress.title}`} value={progress.total ? progress.done : undefined} max={progress.total || undefined} />
          </div>
        )}
      </div>
      <FormError message={error ?? undefined} />
      {!tracks.length && !collections.length && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Download className="size-4" aria-hidden />
          {downloads.canDownload
            ? 'Use a song, album or playlist menu to download it.'
            : 'This account does not have permission to download music from this server.'}
        </p>
      )}
      {!!collections.length && (
        <section aria-label="Downloaded albums and playlists">
          <h3 className="mb-2 text-sm font-semibold">Albums and playlists</h3>
          <ul className="divide-y divide-border">
            {collections.map(([key, { target, keys }]) => {
              if (target.kind === 'track') return null
              const album = target.kind === 'album' ? target.summary : null
              const title = target.kind === 'playlist' ? target.summary.name : target.summary.title
              const songs = keys.flatMap(key => index.tracks[key]?.track ?? [])
              const kind = album ? 'Album' : 'Playlist'
              return (
                <li key={key} className="flex items-center gap-2.5 py-2">
                  {album ? <Disc3 aria-hidden className="size-5 shrink-0 text-primary" /> : <ListMusic aria-hidden className="size-5 shrink-0 text-primary" />}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium" title={title}>{title}</p>
                    <p className="text-xs text-muted-foreground">{kind} · {songs.length === keys.length ? plural(songs.length, 'song') : `${songs.length} of ${keys.length} songs downloaded`}</p>
                  </div>
                  <IconButton label={`Play ${title}`} size="sm" disabled={!songs.some(song => !explicitBlocked(song, user) && !isTrackBlocked(song, user))} onClick={() => play(songs, { type: target.kind, id: target.summary.id, title })}><Play /></IconButton>
                  <IconButton label={`Remove download for ${title}`} size="sm" disabled={!!progress || !!busy} onClick={() => void remove(key, () => downloads.store.remove(key))}><Trash2 /></IconButton>
                </li>
              )
            })}
          </ul>
        </section>
      )}
      {!!tracks.length && (
        <section aria-label="Downloaded songs">
          <h3 className="mb-2 text-sm font-semibold">Songs</h3>
          <ul className="divide-y divide-border">
            {tracks.map(([key, { track }]) => (
              <li key={key} className="flex items-center gap-2.5 py-2">
                {track.album?.artwork ? <Cover artwork={track.album.artwork} size={96} className="w-8" /> : <Music2 aria-hidden className="mx-1.5 size-5 shrink-0 text-primary" />}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium" title={track.title}>{track.title}</p>
                  <p className="truncate text-xs text-muted-foreground">{track.artistCredit}</p>
                </div>
                <IconButton label={`Play ${track.title}`} size="sm" disabled={explicitBlocked(track, user) || isTrackBlocked(track, user)} onClick={() => play([track])}><Play /></IconButton>
                <IconButton label={`Remove download for ${track.title}`} size="sm" disabled={!!progress || !!busy} onClick={() => void remove(key, () => downloads.store.removeTrack(track))}><Trash2 /></IconButton>
              </li>
            ))}
          </ul>
        </section>
      )}
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title="Clear all downloads?"
        description="This removes the music saved for this account on this browser."
        confirmLabel="Clear downloads"
        onConfirm={() => downloads.store.remove().catch((cause: unknown) => {
          throw new ActionError('Couldn’t clear downloads. Try again.', { cause })
        })}
      />
    </div>
  )
}
