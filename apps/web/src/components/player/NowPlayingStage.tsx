import type { Artwork } from '@squirmy/contracts'
import { useState, type ReactNode } from 'react'
import { Cover } from '@/components/music/Cover'
import type { GuestPlayer } from '@/jam/RemoteView'
import { PlaybackVisibilityContext, type Player } from '@/player/player-context'
import { LyricsPane } from './Lyrics'
import type { StagePane } from './use-stage-pane'
import { QueueContent } from './Queue'
import { SongContextMenu } from './SongMenu'
import './now-playing.css'

/** Mount details on first use, then keep their scroll positions when switching panes. */
export function NowPlayingStage(props: {
  open: boolean
  pane: StagePane
  artwork: Artwork | null
  centered: boolean
  onClose: () => void
} & ({ guest?: false; player: Player } | { guest: true; player: GuestPlayer; lines: ReactNode })) {
  const { player, open, pane, artwork, centered, onClose } = props
  const lyrics = pane === 'lyrics' || pane === 'both'
  const queue = pane === 'queue' || pane === 'both'
  const [visited, setVisited] = useState(() => new Set([pane]))
  if (!visited.has(pane)) setVisited(new Set([...visited, pane]))
  return (
    <div data-centered={centered} data-pane={pane} className="now-playing-stage relative grid min-h-0 flex-1 px-6 py-4 md:px-8 lg:px-10 short-landscape:self-stretch short-landscape:py-2">
      {centered && <div className="now-playing-art relative flex min-h-0 min-w-0 items-center justify-center [container-type:size]">
        {!props.guest && player.state.current
          // A right-click (or a long press) on the artwork opens the song's menu, as on a row.
          ? <SongContextMenu track={player.state.current.track} onNavigate={onClose}><div><Cover artwork={artwork} size={1200} crossfade className="size-[min(100cqw,100cqh,var(--now-cover-limit,34rem))] rounded-cover-lg shadow-[0_32px_80px_-24px_rgb(0_0_0/0.6)]" /></div></SongContextMenu>
          : <Cover artwork={artwork} size={1200} crossfade className="size-[min(100cqw,100cqh,var(--now-cover-limit,34rem))] rounded-cover-lg shadow-[0_32px_80px_-24px_rgb(0_0_0/0.6)]" />}
      </div>}
      <div className="now-playing-details relative min-h-0 min-w-0">
        <div data-now-playing-scroll id="now-playing-lyrics" inert={!lyrics} aria-hidden={!lyrics} className="now-playing-pane now-playing-lyrics overflow-clip">
          {(lyrics || visited.has('lyrics') || visited.has('both')) && (props.guest ? props.lines : <LyricsPane lyrics={props.player.state.lyrics} onSeek={player.controls.seek} visible={open && lyrics} />)}
        </div>
        <div data-now-playing-scroll id="now-playing-queue" role="region" aria-label="Playback queue" inert={!queue} aria-hidden={!queue} className="now-playing-pane now-playing-queue flex flex-col overflow-hidden">
          {(queue || visited.has('queue') || visited.has('both')) && (
            <PlaybackVisibilityContext value={open && queue}>
              <QueueContent player={player} modes={false} shown={open && queue} onNavigate={onClose} className="h-full" />
            </PlaybackVisibilityContext>
          )}
        </div>
      </div>
    </div>
  )
}
