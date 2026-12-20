import { ArrowUpRight, Heart, SkipBack, SkipForward, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useState } from 'react'
import { Cover } from '@/components/music/Cover'
import { useMiniNoticeAction } from '@/desktop/notice-action'
import { PlayerStatusLine } from '@/components/player/PlayerStatus'
import { PlayPauseButton } from '@/components/player/Transport'
import { IconButton } from '@/components/ui/icon-button'
import { Slider } from '@/components/ui/slider'
import { TooltipProvider } from '@/components/ui/tooltip'
import { desktopBridge, isDesktopMiniWindow, subscribeDesktop, type DesktopPlaybackSnapshot, type DesktopThemeSync } from '@/lib/desktop'
import { formatDuration, formatPlaybackPosition } from '@/lib/format'
import { keyIsTaken } from '@/player/shortcuts'

function applyTheme(theme: DesktopThemeSync | null) {
  if (!theme) return
  const root = document.documentElement
  root.classList.toggle('dark', theme.resolved === 'dark')
  root.dataset.density = theme.density
  const style = document.getElementById('squirmy-color-theme') ?? document.createElement('style')
  style.id = 'squirmy-color-theme'
  style.textContent = theme.css
  if (!style.isConnected) document.head.append(style)
}

function Progress({ snapshot }: { snapshot: DesktopPlaybackSnapshot | null }) {
  const [now, setNow] = useState(Date.now)
  const [draft, setDraft] = useState<number>()
  const [requested, setRequested] = useState<{ snapshot: DesktopPlaybackSnapshot; position: number }>()
  const running = snapshot?.playing && !snapshot.waiting
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => setNow(Date.now()), 200)
    return () => clearInterval(timer)
  }, [running])
  const duration = snapshot?.durationMs ?? 0
  const elapsed = snapshot && running ? Math.max(0, now - snapshot.positionAt) * snapshot.playbackRate : 0
  const position = Math.min(duration, Math.max(0, (snapshot?.positionMs ?? 0) + elapsed))
  const disabled = !snapshot?.hasTrack || !duration
  // Hold the last seek until the main window publishes a new anchor. Repeated
  // arrow presses can arrive faster than the round trip through the bridge.
  const shown = draft ?? (requested && requested.snapshot === snapshot ? requested.position : position)
  function seek(value: number) {
    if (!snapshot || disabled) return
    setRequested({ snapshot, position: value })
    desktopBridge()!.playback.seek(value)
  }
  return (
    <div className="flex min-w-0 items-center gap-2 text-[11px] tabular text-muted-foreground"
      onPointerUp={() => setDraft(undefined)} onPointerCancel={() => setDraft(undefined)}
      onKeyDownCapture={event => {
        if (disabled || !['ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp'].includes(event.key)) return
        event.preventDefault()
        const forward = event.key === 'ArrowRight' || event.key === 'ArrowUp'
        seek(Math.max(0, Math.min(duration, Math.round(shown) + (forward ? 5000 : -5000))))
      }}
      onKeyDown={() => setDraft(undefined)}>
      <span aria-hidden className="min-w-8 shrink-0 text-right">{formatDuration(shown)}</span>
      <Slider label="Seek" className="h-6 min-w-0 cursor-pointer data-disabled:cursor-default"
        value={Math.round(shown)} max={Math.max(1, duration)} disabled={disabled}
        valueText={formatPlaybackPosition(shown, duration)} onValueChange={setDraft} onValueCommit={seek} />
      <span aria-hidden className="min-w-8 shrink-0">{duration ? formatDuration(duration) : '–'}</span>
    </div>
  )
}

function MiniPlayer() {
  const { playback, appearance, miniPlayer, windowControls } = desktopBridge()!
  const [snapshot, setSnapshot] = useState<DesktopPlaybackSnapshot | null>(null)
  useLayoutEffect(() => subscribeDesktop(appearance.get, appearance.onChanged, applyTheme), [appearance])
  useEffect(() => subscribeDesktop(playback.getSnapshot, playback.onSnapshotChanged, setSnapshot), [playback])
  const hasTrack = !!snapshot?.hasTrack
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.repeat || event.defaultPrevented) return
      if (event.key === 'Escape') void miniPlayer.close()
      if (hasTrack && event.key === ' ' && !keyIsTaken(event)) {
        event.preventDefault()
        playback.sendAction('play-pause')
      }
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  }, [hasTrack, miniPlayer, playback])
  const remote = snapshot?.remoteDeviceName
  const title = snapshot?.title ?? 'Nothing playing'
  const art = snapshot?.artworkUrl
  const notice = snapshot?.statusMessage
  const action = useMiniNoticeAction(notice)
  const liked = snapshot?.liked
  return (
    <main className="grid h-dvh grid-cols-1 grid-rows-[36px_224px_48px_24px_58px] overflow-hidden bg-background text-foreground ring-1 ring-border ring-inset pointer-coarse:grid-rows-[44px_196px_48px_44px_58px]">
      <header className="desktop-drag flex items-center gap-1 pl-3 pr-1 text-xs font-medium pointer-coarse:gap-0">
        <span className="min-w-0 flex-1 truncate">{remote ? `Playing on ${remote}` : 'Squirmy'}</span>
        <IconButton size="sm" className="pointer-coarse:size-11" label="Show main window" tooltip={false}
          onClick={async () => { await windowControls.showMain(); await miniPlayer.close() }}><ArrowUpRight /></IconButton>
        <IconButton size="sm" className="pointer-coarse:size-11" label="Close Mini Player" tooltip={false} onClick={() => void miniPlayer.close()}><X /></IconButton>
      </header>
      <Cover className="mx-auto size-[224px] rounded-cover-lg shadow-cover pointer-coarse:size-[196px]" size={600} crossfade
        artwork={art ? { id: art, thumbhash: null, color: null } : null} artUrl={image => image.id} />
      <div className="flex min-w-0 items-center gap-2 px-4">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium" title={title}>{title}</p>
          {notice ? <PlayerStatusLine status={{ key: notice, message: notice, detail: snapshot.statusDetail ?? undefined, tone: snapshot.statusTone ?? 'info', action }} />
            : <p className="truncate text-xs text-muted-foreground">{snapshot?.artist}</p>}
        </div>
        {hasTrack && snapshot?.canLike && <IconButton label={liked ? `Remove ${title} from library` : `Save ${title} to library`} tooltip={false}
          size="sm" className="pointer-coarse:size-11" pressed={liked} onClick={() => playback.sendAction('toggle-like')}><Heart fill={liked ? 'currentColor' : 'none'} /></IconButton>}
      </div>
      <div className="grid min-w-0 items-center px-4"><Progress key={snapshot?.title} snapshot={snapshot} /></div>
      <div className="flex items-center justify-center gap-3">
        <IconButton label="Previous" className="text-foreground pointer-coarse:size-11" tooltip={false} shape="round" disabled={!hasTrack} onClick={() => playback.sendAction('previous')}><SkipBack fill="currentColor" /></IconButton>
        <PlayPauseButton className="size-11" playing={!!snapshot?.playing} loading={snapshot?.loading} disabled={!hasTrack} onClick={() => playback.sendAction('play-pause')} />
        <IconButton label="Next" className="text-foreground pointer-coarse:size-11" tooltip={false} shape="round" disabled={!hasTrack} onClick={() => playback.sendAction('next')}><SkipForward fill="currentColor" /></IconButton>
      </div>
    </main>
  )
}

export function MiniPlayerWindow() {
  return isDesktopMiniWindow() ? <TooltipProvider><MiniPlayer /></TooltipProvider> : null
}
