import type { SearchItem } from '@squirmy/client-core'
import type { PlaybackContext, TrackSummary } from '@squirmy/contracts'
import { Download, Play, SearchX, Trash2 } from 'lucide-react'
import { memo, useCallback, useContext, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { ActionError } from '@/api/errors'
import { useScrollContainer } from '@/components/layout/scroll-context'
import { SearchItemArt, SearchRowBody } from '@/components/music/SearchRow'
import { useSearchRows } from '@/components/music/use-search-rows'
import { useVirtualRows } from '@/components/music/use-virtual-rows'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/dialog'
import { EmptyState } from '@/components/ui/feedback'
import { FormError } from '@/components/ui/input'
import { IconButton } from '@/components/ui/icon-button'
import { SearchField } from '@/components/ui/search-field'
import { searchText } from '@/components/views/library-state'
import { explicitBlocked, isTrackBlocked } from '@/lib/catalog'
import { isDesktopRuntime } from '@/lib/desktop'
import { localStorageLocation } from '@/lib/device'
import { formatBytes, plural } from '@/lib/format'
import { savedSongs } from '@/lib/offline-downloads'
import { useEventCallback } from '@/lib/use-event-callback'
import { useViewer } from '@/player/on-demand-context'
import { PlayerControlsContext } from '@/player/player-context'
import { useDownloadIndex, useDownloadProgress, useOfflineDownloads } from './context'

/** Fixed row height for virtualized song rows (`h-14` = 56 px: `min-h-12` body + `py-1` padding). */
const DOWNLOAD_ROW_HEIGHT = 56

type DownloadsPanelProps = {
  onPlay?: () => void
  /** The page stores the search in its address. Settings keeps it in the dialog. */
  search?: { query: string; onQueryChange: (value: string) => void }
}

type PreparedTrack = {
  key: string
  track: TrackSummary
  detail: string
  item: SearchItem
  haystack: string
}

type PreparedCollection = {
  key: string
  title: string
  detail: string
  item: SearchItem
  songs: TrackSummary[]
  context: PlaybackContext
  haystack: string
}

function matchesTokens(haystack: string, tokens: readonly string[]): boolean {
  for (let i = 0; i < tokens.length; i++) {
    if (!haystack.includes(tokens[i]!)) return false
  }
  return true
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
  const [focusedRow, setFocusedRow] = useState<number>()
  const query = search?.query ?? draft
  const onQueryChange = search?.onQueryChange ?? setDraft
  const term = query.trim()
  const { fieldId, rows, onFieldKeyDown, onRowsKeyDown } = useSearchRows(term ? first => first.click() : undefined)

  const contextScroller = useScrollContainer()
  const [localScroller, setLocalScroller] = useState<HTMLElement | null>(null)
  const songListRef = useRef<HTMLUListElement>(null)

  // Only completed downloads have a track in the index. Precompute normalized search haystacks
  // and row metadata once per index change instead of per keystroke.
  const { tracks, collections, bytes, hasGroups } = useMemo(() => {
    const rawTracks = Object.entries(index.tracks)
    const groups = Object.entries(index.groups)
    let totalBytes = 0
    const tracks: PreparedTrack[] = new Array(rawTracks.length)
    for (let i = 0; i < rawTracks.length; i++) {
      const [key, entry] = rawTracks[i]!
      const { track } = entry
      totalBytes += entry.bytes
      tracks[i] = {
        key,
        track,
        detail: [track.artistCredit, track.album?.title].filter(Boolean).join(' · '),
        item: { type: 'track', track },
        haystack: searchText(`${track.title} ${track.artistCredit} ${track.album?.title ?? ''}`),
      }
    }
    const collections: PreparedCollection[] = []
    for (const [key, group] of groups) {
      const { target, keys } = group
      if (target.kind === 'track') continue
      const title = target.kind === 'album' ? target.summary.title : target.summary.name
      const songs: TrackSummary[] = []
      for (const id of keys) {
        const saved = index.tracks[id]?.track
        if (saved) songs.push(saved)
      }
      const { saved, total } = savedSongs(index, group)
      const kind = target.kind === 'album' ? `Album · ${target.summary.artistCredit}` : 'Playlist'
      const count = saved === total ? plural(saved, 'song') : `${saved} of ${plural(total, 'song')}`
      const ownerOrArtist = target.kind === 'album' ? target.summary.artistCredit : target.summary.ownerName
      collections.push({
        key,
        title,
        detail: `${kind} · ${count}`,
        item: target.kind === 'album' ? { type: 'album', album: target.summary } : { type: 'playlist', playlist: target.summary },
        songs,
        context: { type: target.kind, id: target.summary.id, title },
        haystack: searchText(`${title} ${ownerOrArtist}`),
      })
    }
    return { tracks, collections, bytes: totalBytes, hasGroups: groups.length > 0 }
  }, [index])

  const { visibleTracks, visibleCollections } = useMemo(() => {
    if (!term) return { visibleTracks: tracks, visibleCollections: collections }
    const tokens = searchText(term).split(/\s+/).filter(Boolean)
    if (tokens.length === 0) return { visibleTracks: tracks, visibleCollections: collections }
    return {
      visibleTracks: tracks.filter(entry => matchesTokens(entry.haystack, tokens)),
      visibleCollections: collections.filter(entry => entry.songs.length > 0 && matchesTokens(entry.haystack, tokens)),
    }
  }, [tracks, collections, term])

  // Locate the enclosing scroll element when mounted outside AppShell (e.g. inside SettingsDialog).
  const hasVisibleTracks = visibleTracks.length > 0
  useLayoutEffect(() => {
    if (contextScroller || !hasVisibleTracks || !songListRef.current) return
    let element: HTMLElement | null = songListRef.current.parentElement
    while (element) {
      const { overflowY } = getComputedStyle(element)
      if (overflowY === 'auto' || overflowY === 'scroll') {
        setLocalScroller(element)
        return
      }
      element = element.parentElement
    }
  }, [contextScroller, hasVisibleTracks])

  const scroller = contextScroller ?? localScroller
  const getSongItemKey = useCallback((i: number) => visibleTracks[i]?.key ?? String(i), [visibleTracks])
  const virtualizer = useVirtualRows({
    list: songListRef,
    scroller,
    count: visibleTracks.length,
    rowHeight: DOWNLOAD_ROW_HEIGHT,
    focused: focusedRow,
    getItemKey: getSongItemKey,
  })

  const play = useEventCallback((songs: TrackSummary[], context?: PlaybackContext) => {
    controls?.playTracks(songs, 0, context, { collection: !!context })
    onPlay?.()
  })
  const remove = useEventCallback(async (key: string, work: () => Promise<void>) => {
    setError(null)
    setBusy(key)
    try {
      await work()
    } catch {
      setError('Couldn’t remove the download. Try again.')
    } finally {
      setBusy(null)
    }
  })
  const playSingleTrack = useEventCallback((track: TrackSummary) => play([track]))
  const removeSingleTrack = useEventCallback((key: string, track: TrackSummary) => {
    if (downloads) void remove(key, () => downloads.store.removeTrack(track))
  })
  const playCollection = useEventCallback((collection: PreparedCollection) => play(collection.songs, collection.context))
  const removeCollection = useEventCallback((key: string) => {
    if (downloads) void remove(key, () => downloads.store.remove(key))
  })

  if (!downloads) return <p className="text-sm text-muted-foreground">{isDesktopRuntime() ? 'Offline storage isn’t available on this computer.' : 'Offline storage requires a supported browser on HTTPS or localhost.'}</p>
  if (downloads.error) return <FormError message={downloads.error} />

  const empty = !tracks.length && !collections.length && !progress
  const isBusy = !!progress || !!busy
  const playable = (track: TrackSummary) => !explicitBlocked(track, user) && !isTrackBlocked(track, user)
  const virtualItems = virtualizer.getVirtualItems()
  const scrollMargin = virtualizer.options.scrollMargin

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
          {!term && hasGroups && <Button variant="outline" size="sm" disabled={!!busy} onClick={() => setConfirm(true)}>Clear all downloads</Button>}
        </div>
      )}
      <div role="status" className="text-sm text-muted-foreground empty:hidden">
        {progress && (
          <div className="space-y-1.5">
            <p>{progress.title} · {progress.total ? `${progress.done} of ${plural(progress.songs, 'song')} saved` : 'Getting songs…'}</p>
            <progress className="block w-full accent-primary" aria-label={`Downloading ${progress.title}`} value={progress.total ? progress.done : undefined} max={progress.total || undefined} />
          </div>
        )}
      </div>
      <FormError message={error ?? downloads.resumeError ?? undefined} />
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
            {visibleCollections.map(collection => (
              <CollectionDownloadRow
                key={collection.key}
                collection={collection}
                playable={collection.songs.some(playable)}
                // The one downloading can be removed: that stops it.
                busy={!!busy || (!!progress && progress.key !== collection.key)}
                onPlay={playCollection}
                onRemove={removeCollection}
              />
            ))}
          </ul>
        </section>
      )}
      {!!visibleTracks.length && (
        <section aria-label="Downloaded songs">
          <h3 className="mb-2 text-sm font-semibold">Songs</h3>
          <ul
            ref={songListRef}
            className="relative"
            style={{ height: virtualizer.getTotalSize() }}
            onBlur={event => {
              if (!event.currentTarget.contains(event.relatedTarget)) setFocusedRow(undefined)
            }}
          >
            {virtualItems.map(virtualItem => {
              const entry = visibleTracks[virtualItem.index]
              if (!entry) return null
              return (
                <TrackDownloadRow
                  key={virtualItem.key}
                  entry={entry}
                  index={virtualItem.index}
                  setSize={visibleTracks.length}
                  y={virtualItem.start - scrollMargin}
                  bordered={virtualItem.index < visibleTracks.length - 1}
                  playable={playable(entry.track)}
                  busy={isBusy}
                  onPlay={playSingleTrack}
                  onRemove={removeSingleTrack}
                  onFocusRow={setFocusedRow}
                />
              )
            })}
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

const CollectionDownloadRow = memo(function CollectionDownloadRow({
  collection, playable, busy, onPlay, onRemove,
}: {
  collection: PreparedCollection
  playable: boolean
  busy: boolean
  onPlay: (collection: PreparedCollection) => void
  onRemove: (key: string) => void
}) {
  const handlePlay = useCallback(() => onPlay(collection), [onPlay, collection])
  const handleRemove = useCallback(() => onRemove(collection.key), [onRemove, collection.key])
  return (
    <DownloadRow
      title={collection.title}
      detail={collection.detail}
      item={collection.item}
      playable={playable}
      busy={busy}
      onPlay={handlePlay}
      onRemove={handleRemove}
    />
  )
})

const TrackDownloadRow = memo(function TrackDownloadRow({
  entry, index, setSize, y, bordered, playable, busy, onPlay, onRemove, onFocusRow,
}: {
  entry: PreparedTrack
  index: number
  setSize: number
  y: number
  bordered: boolean
  playable: boolean
  busy: boolean
  onPlay: (track: TrackSummary) => void
  onRemove: (key: string, track: TrackSummary) => void
  onFocusRow: (index: number) => void
}) {
  const handlePlay = useCallback(() => onPlay(entry.track), [onPlay, entry.track])
  const handleRemove = useCallback(() => onRemove(entry.key, entry.track), [onRemove, entry.key, entry.track])
  const handleFocus = useCallback(() => onFocusRow(index), [onFocusRow, index])
  const style = useMemo<CSSProperties>(() => ({
    position: 'absolute',
    insetInline: 0,
    top: 0,
    height: DOWNLOAD_ROW_HEIGHT,
    transform: `translateY(${y}px)`,
  }), [y])
  return (
    <DownloadRow
      title={entry.track.title}
      detail={entry.detail}
      item={entry.item}
      playable={playable}
      busy={busy}
      onPlay={handlePlay}
      onRemove={handleRemove}
      style={style}
      className={bordered ? 'border-b border-border' : undefined}
      setSize={setSize}
      posInSet={index + 1}
      onFocus={handleFocus}
    />
  )
})

const DownloadRow = memo(function DownloadRow({
  title, detail, item, playable, onPlay, busy, onRemove, style, className, setSize, posInSet, onFocus,
}: {
  title: string
  detail: string
  item: SearchItem
  playable: boolean
  onPlay: () => void
  busy: boolean
  onRemove: () => void
  style?: CSSProperties
  className?: string
  setSize?: number
  posInSet?: number
  onFocus?: () => void
}) {
  const detailId = useId()
  return (
    <li
      style={style}
      aria-setsize={setSize}
      aria-posinset={posInSet}
      onFocus={onFocus}
      className={className ? `flex items-center gap-3 py-1 text-sm ${className}` : 'flex items-center gap-3 py-1 text-sm'}
    >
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
})
