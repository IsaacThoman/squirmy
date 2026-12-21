import type { Artwork } from '@squirmy/contracts'
import { useState, type ReactNode, type CSSProperties } from 'react'
import { Cover } from '@/components/music/Cover'
import type { GuestPlayer } from '@/jam/RemoteView'
import { PlaybackVisibilityContext, type Player } from '@/player/player-context'
import { LyricsPane } from './Lyrics'
import type { StagePane } from './use-stage-pane'
import { QueueRowHeight, useQueueRowHeight } from './queue-row-height'
import { QueueContent } from './Queue'
import { SongContextMenu } from './SongMenu'
import './now-playing.css'

/** Mount details on first use, then keep their scroll positions when switching panes. */
export function NowPlayingStage(props: {
  open: boolean
  pane: StagePane
  artwork: Artwork | null
  centered: boolean
  tv: boolean
  caption: ReactNode
  onClose: () => void
} & ({ guest?: false; player: Player } | { guest: true; player: GuestPlayer; lines: ReactNode })) {
  const { player, open, pane, artwork, centered, onClose } = props
  const rowHeight = useQueueRowHeight(props.tv)
  const lyrics = pane === 'lyrics' || pane === 'both'
  const queue = pane === 'queue' || pane === 'both'
  const [visited, setVisited] = useState(() => new Set([pane]))
  if (!visited.has(pane)) setVisited(new Set([...visited, pane]))
  const cover = <Cover artwork={artwork} size={1200} crossfade className="size-full rounded-cover-lg shadow-[0_32px_80px_-24px_rgb(0_0_0/0.6)]" />
  return (
    <div data-centered={centered} data-pane={pane} className="now-playing-stage relative grid min-h-0 flex-1 px-6 py-4 md:px-8 lg:px-10 short-landscape:self-stretch short-landscape:py-2">
      {centered && <div className="now-playing-art relative flex min-h-0 min-w-0 items-center justify-center [container-type:size]">
        <div className="now-playing-album">
          {!props.guest && player.state.current
            ? <SongContextMenu track={player.state.current.track} onNavigate={onClose}><div className="aspect-square">{cover}</div></SongContextMenu>
            : <div className="aspect-square">{cover}</div>}
          {props.caption}
        </div>
      </div>}
      <div className="now-playing-details relative min-h-0 min-w-0">
        <div data-now-playing-scroll id="now-playing-lyrics" inert={!lyrics} aria-hidden={!lyrics} className="now-playing-pane now-playing-lyrics overflow-clip">
          {(lyrics || visited.has('lyrics') || visited.has('both')) && (props.guest ? props.lines : <LyricsPane lyrics={props.player.state.lyrics} onSeek={player.controls.seek} visible={open && lyrics} />)}
        </div>
        <div data-now-playing-scroll id="now-playing-queue" style={{ '--queue-row': rowHeight + 'px' } as CSSProperties} role="region" aria-label="Playback queue" inert={!queue} aria-hidden={!queue} className="now-playing-pane now-playing-queue flex flex-col overflow-hidden">
          {(queue || visited.has('queue') || visited.has('both')) && (
            <PlaybackVisibilityContext value={open && queue}>
              <QueueRowHeight value={rowHeight}>
                <QueueContent player={player} modes={false} shown={open && queue} onNavigate={onClose} className="h-full" />
              </QueueRowHeight>
            </PlaybackVisibilityContext>
          )}
        </div>
      </div>
    </div>
  )
}
