import { Maximize2, Music2, X } from 'lucide-react'
import { useMemo } from 'react'
import { LyricsPane } from '@/components/player/Lyrics'
import { QueueContent } from '@/components/player/Queue'
import { touchTarget } from '@/components/player/Transport'
import { EmptyState } from '@/components/ui/feedback'
import { IconButton } from '@/components/ui/icon-button'
import { usePlayer } from '@/player/player-context'
import type { SidePanelPane } from './side-panel-state'

type SidePanelProps = {
  pane: SidePanelPane
  /** False while Now Playing covers it: it stops following playback. */
  shown: boolean
  onExpand: () => void
  onClose: () => void
}

/**
 * The queue or the lyrics beside the page, the same parts Now Playing shows. The player bar under
 * it has the song and its controls, so the panel has neither.
 */
export function SidePanel({ pane, shown, onExpand, onClose }: SidePanelProps) {
  const player = usePlayer()
  const { state, controls } = player
  // Kept between renders: the queue renders again for a new one.
  const actions = useMemo(() => (
    <div className="flex shrink-0 items-center">
      <IconButton label="Open in Now Playing" size="sm" onClick={onExpand} className={touchTarget}><Maximize2 /></IconButton>
      {/* No tooltip: shown on focus, it would take the first Escape, so closing would need two. */}
      <IconButton label={pane === 'queue' ? 'Close queue' : 'Close lyrics'} tooltip={false} size="sm" onClick={onClose} className={touchTarget}><X /></IconButton>
    </div>
  ), [pane, onExpand, onClose])
  if (pane === 'queue') return <QueueContent player={player} modes={false} shown={shown} actions={actions} className="h-full" />
  return (
    <div className="flex h-full flex-col">
      <div className="side-panel-toolbar flex h-12 shrink-0 items-center gap-2 border-b border-foreground/10 pl-4 pr-2">
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">Lyrics</h2>
        {actions}
      </div>
      <div className="min-h-0 flex-1 px-3">
        {state.current
          ? <LyricsPane lyrics={state.lyrics} onSeek={controls.seek} visible={shown} compact />
          : <EmptyState icon={<Music2 />} title="Nothing playing" className="h-full justify-center" />}
      </div>
    </div>
  )
}
