import { ApiError, LYRICS_FOLLOW_MS, queueBehind } from '@squirmy/client-core'
import { queryKeys } from '@squirmy/contracts/runtime'
import type { TrackSummary } from '@squirmy/contracts'
import { AudioLines, AudioWaveform, Ellipsis, Library, ListMusic, MessageSquareQuote, Music2, Search, SkipForward } from 'lucide-react'
import { useEffect, useMemo, useReducer, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { useApi } from '@/api/services'
import { ArtistLinks } from '@/components/music/ArtistLinks'
import { Cover } from '@/components/music/Cover'
import { AmbientArtwork } from '@/components/player/AmbientArtwork'
import { GuestVisualizer } from '@/components/player/GuestVisualizer'
import { LyricsPane } from '@/components/player/Lyrics'
import { playbackSpeedMenuEntries } from '@/components/player/playback-speed'
import { PlayerStatusLine } from '@/components/player/PlayerStatus'
import { QueueContent } from '@/components/player/Queue'
import { GuestQueueContext } from '@/components/player/queue-guest'
import { SleepTimerButton } from '@/components/player/SleepTimer'
import { PlayPauseButton, SeekBar, TransportButtons, VolumeControl } from '@/components/player/Transport'
import { useVisualizerDisplay } from '@/components/player/use-visualizer-preference'
import { useLeanBack } from '@/components/player/use-lean-back'
import { Button } from '@/components/ui/button'
import { Dialog, DialogFrame, DialogTitle } from '@/components/ui/dialog'
import { EmptyState, Spinner } from '@/components/ui/feedback'
import { IconButton } from '@/components/ui/icon-button'
import { DropdownMenu } from '@/components/ui/menu'
import { useAppearance } from '@/lib/appearance'
import { artworkVariables, backdropFlat } from '@/lib/backdrop'
import { useDocumentTitle } from '@/lib/document-title'
import { playerLyrics } from '@/lib/lyrics'
import { useEventCallback } from '@/lib/use-event-callback'
import { useMediaQuery } from '@/lib/use-media-query'
import { cn } from '@/lib/utils'
import { LibraryFailuresContext } from '@/player/library-context'
import { NowPlayingContext, useNowPlayingStore, usePosition, type QueueItem } from '@/player/player-context'
import { useHydratedQueue } from '@/player/queue-items'
import { useShortcuts } from '@/player/shortcuts'
import { useLoadingSpinner } from '@/player/use-still-loading'
import { queueMenu, songMenu, type Destination, type MusicActions } from './actions'
import { Catalog } from './Catalog'
import { GuestHeader } from './GuestHeader'
import { GuestHeart, QueueHeart } from './GuestHeart'
import { PlaylistPicker } from './PlaylistPicker'
import type { JamRemote } from './remote'
import { useDetail } from './use-detail'

type Snapshot = ReturnType<JamRemote['getSnapshot']>

function useGuestPlayer(remote: JamRemote, { session, volume, timing }: Snapshot) {
  const { tracks, controls } = remote
  const [version, arrived] = useReducer((value: number) => value + 1, 0)
  useEffect(() => tracks.subscribe(arrived), [tracks])
  const { current: entry } = session
  const track = entry && tracks.get(entry.trackId, entry.albumId)
  const current = useMemo(() => entry && track ? { entry, track } : null, [entry, track])
  const { history, previous } = useMemo(() => queueBehind(session.history, session.playedInCycle), [session.history, session.playedInCycle])
  const state = {
    ...session, current, volume, canSetRate: true, canSetSleepTimer: true, serverNow: remote.serverNow,
    sleepTimerQueue: { current: entry, manual: session.manual, queue: session.queue },
    waiting: session.playing && (session.stalled || entry?.state === 'preparing'),
    manual: useHydratedQueue(tracks, session.manual, version),
    queue: useHydratedQueue(tracks, session.queue, version),
    autoplayQueue: useHydratedQueue(tracks, session.autoplayQueue, version),
    history: useHydratedQueue(tracks, history, version),
    previous: useHydratedQueue(tracks, previous, version),
  }
  return {
    state,
    controls,
    timing,
    subscribeVisualizer: remote.subscribeVisualizer,
    subscribeVisualizerSync: remote.subscribeVisualizerSync,
    visualizerEnvelopeRequest: remote.visualizerEnvelopeRequest,
  }
}

export type GuestPlayer = ReturnType<typeof useGuestPlayer>

function Lyrics({ track, seek }: { track: TrackSummary; seek: (positionMs: number) => void }) {
  const api = useApi()
  const { id, hasLyrics } = track
  const enabled = hasLyrics !== false
  const ask = (wait: number, signal: AbortSignal) => api.catalog.lyrics(id, { wait }, { signal }).catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 404) return null
    throw error
  })
  const { query, late, retry } = useDetail(queryKeys.lyrics(id), ask, answer => Boolean(answer?.pending), { enabled, forMs: LYRICS_FOLLOW_MS })
  const shown = playerLyrics({ hasLyrics, answer: query.data, failed: late || (Boolean(query.error) && !query.isFetching), kept: null, offline: false })
  return <LyricsPane {...shown} onSeek={seek} onRetry={retry} />
}

function MiniProgress({ duration }: { duration: number }) {
  const percent = usePosition(ms => Math.min(100, Math.floor(ms * 100 / duration)))
  return <div aria-hidden className="h-0.5 bg-foreground/15"><div className="h-full bg-foreground/70" style={{ width: percent + '%' }} /></div>
}

function MiniPlayer({ player: { state, controls }, expand, actions }: { player: GuestPlayer; expand: () => void; actions: MusicActions }) {
  const { current } = state
  const loading = useLoadingSpinner(current?.entry, state.waiting)
  if (!current) return null
  return (
    <div className="mx-2 shrink-0 overflow-hidden rounded-lg bg-secondary">
      <div className="flex items-center gap-1 px-2 py-1.5">
        <button type="button" aria-label="Show Now Playing" onClick={expand} className="flex min-w-0 flex-1 items-center gap-3 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <Cover artwork={current.track.album?.artwork ?? null} size={96} crossfade className="size-10 rounded-cover-sm" />
          <span className="min-w-0">
            <span className="block truncate text-sm font-medium">{current.track.title}</span>
            <span className="block truncate text-xs text-muted-foreground">{current.track.artistCredit}</span>
          </span>
        </button>
        <GuestHeart library={actions.library} type="track" item={current.track} />
        <PlayPauseButton playing={state.playing} loading={loading} onClick={controls.togglePlay} className="mx-1" />
        <IconButton label="Next" size="lg" shape="round" className="text-foreground" onClick={controls.next}><SkipForward fill="currentColor" /></IconButton>
      </div>
      {current.entry.durationMs > 0 && <MiniProgress duration={current.entry.durationMs} />}
    </div>
  )
}

function NowPlaying({ actions, player, snapshot, findMusic }: {
  actions: MusicActions; player: GuestPlayer; snapshot: Snapshot; findMusic: () => void
}) {
  const [lyrics, setLyrics] = useState(false)
  const compact = useMediaQuery('(orientation: landscape) and (max-height: 22rem)')
  const { state, controls } = player
  const { current } = state
  const { session, outputId } = snapshot
  const display = useVisualizerDisplay(true)
  const lean = useLeanBack(snapshot.connected && !!session.current)
  const track = current?.track
  const artwork = track?.album?.artwork ?? null
  const menu = playbackSpeedMenuEntries(player)
  if (track) menu.push({ kind: 'separator' }, ...songMenu(actions, track))
  if (!session.current) {
    const lists = [session.manual, session.queue]
    if (session.autoplay) lists.push(session.autoplayQueue)
    const hasNext = lists.some(list => list.some(entry => entry.state !== 'failed'))
    return (
      <div className="grid h-full place-items-center overflow-y-auto px-4">
        <EmptyState
          icon={<Music2 />} title="Nothing playing" description="Choose a song to play on the host’s device."
          action={(
            <div className="flex flex-wrap items-center justify-center gap-2">
              {hasNext && <Button variant="primary" onClick={controls.togglePlay}>Play queue</Button>}
              <Button variant={hasNext ? 'secondary' : 'primary'} onClick={findMusic}><Search />Find music</Button>
            </div>
          )}
        />
      </div>
    )
  }
  return (
    <div className="mx-auto flex h-full max-w-[31rem] flex-col items-stretch gap-3 overflow-auto px-6 pb-2 pt-1 max-[359px]:px-3 sm:pb-4 short-landscape:max-w-none short-landscape:flex-row short-landscape:items-center short-landscape:gap-6 short-landscape:py-1">
      <div className="relative min-h-24 flex-1 short-landscape:self-stretch">
        {lyrics && track
          ? <Lyrics key={track.id} track={track} seek={controls.seek} />
          : <div className="absolute inset-0 flex items-center justify-center [container-type:size]">
            {track
              ? <Cover artwork={artwork} size={600} crossfade className="size-[min(100cqw,100cqh)] rounded-cover-lg shadow-[0_32px_80px_-24px_rgb(0_0_0/0.6)]" />
              : <Spinner label="Loading song" />}
          </div>}
      </div>
      <div className="flex min-w-0 shrink-0 flex-col gap-2 py-2 short-landscape:w-[min(55%,26rem)] short-landscape:gap-0 short-landscape:py-0">
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <h2 dir="auto" className="truncate text-2xl font-semibold tracking-tight short-landscape:text-xl">{track?.title ?? 'Loading song…'}</h2>
            {track && <p className="truncate text-lg text-muted-foreground short-landscape:text-sm"><ArtistLinks credit={track} openArtist={id => actions.open({ kind: 'artist', id })} /></p>}
          </div>
          {track && <GuestHeart library={actions.library} type="track" item={track} className="size-11 [&_svg]:size-5" />}
          <DropdownMenu entries={menu} side="top" trigger={<IconButton label="More options" className="size-11"><Ellipsis /></IconButton>} />
        </div>
        <SeekBar key={session.current.id} stacked={!compact} durationMs={session.current.durationMs} onSeek={controls.seek} disabled={!session.current.durationMs} />
        <TransportButtons player={player} large />
        <div className="flex items-center gap-3">
          <IconButton label={lyrics ? 'Hide lyrics' : 'Show lyrics'} pressed={lyrics} className="size-11" onClick={() => setLyrics(!lyrics)}><MessageSquareQuote /></IconButton>
          <IconButton label="Show visualizer" className="size-11" onClick={lean.enter}><AudioWaveform /></IconButton>
          <VolumeControl key={outputId} deviceId={'guest:' + outputId} volume={state.volume} onChange={controls.setVolume} fill className="min-w-0 flex-1" />
          <SleepTimerButton player={player} className="size-11" />
        </div>
      </div>
      <Dialog open={lean.open} onOpenChange={open => { if (!open) lean.exit() }}>
        <DialogFrame
          data-player-keys="" showClose={false} onOpenAutoFocus={event => event.preventDefault()}
          className="inset-0 max-h-none w-full translate-x-0 translate-y-0 overflow-hidden rounded-none border-0"
        >
          <DialogTitle className="sr-only">Visualizer</DialogTitle>
          <GuestVisualizer
            display={display} player={player} onExit={lean.exit}
            lyrics={track && <Lyrics key={track.id} track={track} seek={controls.seek} />}
          />
        </DialogFrame>
      </Dialog>
    </div>
  )
}

const tabs = [
  { key: 'now', icon: AudioLines, label: 'Now Playing' },
  { key: 'queue', icon: ListMusic, label: 'Queue' },
  { key: 'library', icon: Library, label: 'Library' },
  { key: 'search', icon: Search, label: 'Search' },
] as const
type Tab = typeof tabs[number]['key']

function Navigation({ tab, wide, select, library }: { tab: Tab; wide: boolean; select: (tab: Tab) => void; library: boolean }) {
  return (
    <nav aria-label="Remote" className={cn('flex shrink-0 items-center gap-1 py-1', wide ? 'rounded-full bg-secondary px-1' : 'px-3')}>
      {tabs.map(({ key, icon: Icon, label }) => (wide && key === 'now') || (!library && key === 'library') ? null : (
        <button
          type="button" key={key} onClick={() => select(key)} aria-current={tab === key ? 'page' : undefined}
          className={cn(
            'flex min-h-11 flex-1 items-center justify-center whitespace-nowrap rounded-full font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring',
            wide
              ? 'min-h-9 gap-2 text-sm pointer-coarse:min-h-11 aria-[current=page]:bg-foreground aria-[current=page]:text-background'
              : 'flex-col gap-1 py-1 text-[11px] aria-[current=page]:font-semibold aria-[current=page]:text-foreground short-landscape:flex-row short-landscape:gap-2',
          )}
        >
          <Icon aria-hidden className={cn(wide ? 'size-4' : 'size-5')} />{label}
        </button>
      ))}
    </nav>
  )
}

function Status({ remote, snapshot }: { remote: JamRemote; snapshot: Snapshot }) {
  const status = useSyncExternalStore(remote.status.subscribe, remote.status.get)
  const { current, stalled, playing } = snapshot.session
  const playback = current?.state === 'failed'
    ? { key: 'failed', tone: 'error' as const, message: 'Couldn’t play this song', action: { label: 'Skip', run: remote.controls.next } }
    : current?.state === 'preparing'
      ? { key: 'preparing', tone: 'busy' as const, message: 'Preparing song…' }
      : playing && stalled ? { key: 'stalled', tone: 'busy' as const, message: 'Waiting for playback…' } : null
  const line = 'min-h-7 shrink-0 justify-center px-4 text-sm'
  return (
    <>
      <PlayerStatusLine status={playback} className={line} />
      <PlayerStatusLine status={status} className={line} />
    </>
  )
}

export function RemoteView({ remote }: { remote: JamRemote }) {
  const snapshot = useSyncExternalStore(remote.subscribe, remote.getSnapshot)
  const player = useGuestPlayer(remote, snapshot)
  const { controls, state } = player
  const { resolved, overrideBackdrop } = useAppearance()
  const wide = useMediaQuery('(min-width: 56rem) and (min-height: 33rem)')
  const location = useLocation()
  const navigate = useNavigate()
  const place: Tab | Destination = location.state?.jam ?? 'now'
  const page = typeof place === 'string' ? null : place
  const { allowLibraryEdits, hostName } = snapshot
  const supported = allowLibraryEdits !== undefined
  const tab: Tab = typeof place === 'object'
    ? (location.state?.from === 'library' && supported ? 'library' : 'search')
    : wide && place === 'now' ? 'queue' : place
  // The URL remains the invite. Browser Back (including a phone's edge swipe) unwinds
  // album and artist pages without handing the guest to an account-only route.
  const select = useEventCallback((next: Tab | Destination) => {
    void navigate(location.pathname, { state: { jam: next, from: tab }, replace: typeof next === 'string' && !page })
  })
  const back = useEventCallback(() => void navigate(-1))
  const [adding, addToPlaylist] = useState<TrackSummary[] | null>(null)
  const actions: MusicActions = useMemo(() => ({
    open: select, controls,
    library: supported ? {
      host: hostName, read: remote.api.library,
      edit: allowLibraryEdits ? { change: remote.editLibrary, save: remote.setSaved, addToPlaylist } : undefined,
    } : undefined,
  }), [select, controls, hostName, supported, allowLibraryEdits, remote])
  if (adding && !allowLibraryEdits) addToPlaylist(null)
  const { members, session, connected, libraryVersion } = snapshot
  const queue = useMemo(() => {
    const names = new Map(members.map(member => [member.userId, member.name]))
    return {
      controls,
      heart: (item: QueueItem) => <QueueHeart remote={remote} version={libraryVersion} library={actions.library} item={item} />,
      addToPlaylist: actions.library?.edit?.addToPlaylist,
      addedBy: ({ entry }: QueueItem) => entry.addedBy ? names.get(entry.addedBy) ?? null : null,
      menu: (item: QueueItem, queued?: { index: number; count: number }, joins?: boolean) => queueMenu(actions, item, session.manual.length, queued, joins),
    }
  }, [members, controls, actions, session.manual.length, remote, libraryVersion])
  const track = state.current?.track ?? null
  const art = track?.album?.artwork ?? null
  const palette = useMemo(
    () => (overrideBackdrop ? undefined : artworkVariables(resolved, backdropFlat(art, resolved)) as CSSProperties),
    [art, overrideBackdrop, resolved],
  )
  const nowPlaying = useNowPlayingStore(state)
  const failure = useSyncExternalStore(remote.libraryFailures.subscribe, remote.libraryFailures.latest)
  useShortcuts(controls, remote.clock, session.current)
  useDocumentTitle(track, state.playing)
  useEffect(() => remote.start(), [remote])
  return (
    <NowPlayingContext value={nowPlaying}>
      <LibraryFailuresContext value={remote.libraryFailures}>
        <main className="relative isolate h-dvh overflow-hidden bg-background text-foreground" style={palette}>
          {!overrideBackdrop && <div aria-hidden className="absolute inset-0 -z-10"><AmbientArtwork artwork={art} appearance={resolved} playing={state.playing && connected} /></div>}
          <div className="mx-auto flex h-full max-w-6xl flex-col pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] pt-[env(safe-area-inset-top)]">
            <GuestHeader remote={remote} snapshot={snapshot} />
            <div inert={!connected} className={cn('min-h-0 flex-1', wide && 'grid grid-cols-2 gap-6 px-4 pb-4 pt-2')}>
              <section aria-label="Now playing" hidden={!wide && tab !== 'now'} className="h-full min-h-0 min-w-0">
                <GuestQueueContext value={queue}>
                  <NowPlaying player={player} snapshot={snapshot} actions={actions} findMusic={() => select('search')} />
                </GuestQueueContext>
              </section>
              <div hidden={!wide && tab === 'now'} className={cn('h-full min-h-0 min-w-0', wide && 'px-2 pb-2 pr-4')}>
                <div className="flex h-full flex-col gap-2">
                  {wide && <Navigation tab={tab} select={select} wide library={supported} />}
                  {tab === 'queue' && <div className="min-h-0 flex-1 px-2">
                    <GuestQueueContext value={queue}>
                      <QueueContent player={player} modes={!wide} className="h-full" />
                    </GuestQueueContext>
                  </div>}
                  <div hidden={tab !== 'search' && tab !== 'library'} className="min-h-0 flex-1">
                    <Catalog actions={actions} page={page} tab={tab} back={back} />
                  </div>
                </div>
              </div>
            </div>
            <Status remote={remote} snapshot={snapshot} />
            <span className="sr-only" role="status">{failure}</span>
            {!wide && tab !== 'now' && <MiniPlayer player={player} expand={() => select('now')} actions={actions} />}
            {!wide && <Navigation tab={tab} select={select} wide={false} library={supported} />}
          </div>
          {adding && actions.library?.edit && (
            <PlaylistPicker library={actions.library} edit={actions.library.edit} tracks={adding} close={() => addToPlaylist(null)} />
          )}
        </main>
      </LibraryFailuresContext>
    </NowPlayingContext>
  )
}
