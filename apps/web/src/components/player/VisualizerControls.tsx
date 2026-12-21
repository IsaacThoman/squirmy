import { Image, ListMusic, MessageSquareQuote } from 'lucide-react'
import { IconButton } from '@/components/ui/icon-button'
import { DropdownMenu } from '@/components/ui/menu'
import { useVisualizerSyncOffset, type VisualizerDisplay } from './use-visualizer-preference'

function formatOffset(ms: number) {
  return ms === 0 ? '0 ms' : `${ms > 0 ? '+' : ''}${ms} ms`
}

export function ArtworkMenu({ display, onMenuChange }: {
  display: VisualizerDisplay
  onMenuChange: (open: boolean) => void
}) {
  const { artwork, saveArt } = display
  const [offsetMs, setOffsetMs] = useVisualizerSyncOffset()
  return (
    <DropdownMenu
      align="end" onOpenChange={onMenuChange}
      trigger={<IconButton label="Album artwork" className="text-foreground max-md:size-11 pointer-coarse:size-11"><Image /></IconButton>}
      entries={[
        { kind: 'label', label: 'Album artwork' },
        { label: 'Hidden', checked: artwork === 'hidden', onSelect: () => saveArt('hidden') },
        { label: 'Centered', checked: artwork === 'center', onSelect: () => saveArt('center') },
        { label: 'Compact', checked: artwork === 'corner', onSelect: () => saveArt('corner') },
        { kind: 'separator' },
        { kind: 'label', label: `Sync offset (${formatOffset(offsetMs)})` },
        { label: 'Earlier (−25 ms)', onSelect: () => setOffsetMs(offsetMs - 25) },
        { label: 'Later (+25 ms)', onSelect: () => setOffsetMs(offsetMs + 25) },
        ...(offsetMs !== 0 ? [{ label: 'Reset sync offset', onSelect: () => setOffsetMs(0) }] : []),
      ]}
    />
  )
}

export function PaneButtons({ lyrics, queue, toggle }: {
  lyrics: boolean
  queue: boolean
  toggle: (pane: 'lyrics' | 'queue') => void
}) {
  return (
    <>
      <IconButton label={lyrics ? 'Hide lyrics' : 'Show lyrics'} aria-controls="now-playing-lyrics" pressed={lyrics} onClick={() => toggle('lyrics')} className="max-md:size-11 pointer-coarse:size-11"><MessageSquareQuote /></IconButton>
      <IconButton label={queue ? 'Hide queue' : 'Show queue'} aria-controls="now-playing-queue" pressed={queue} onClick={() => toggle('queue')} className="max-md:size-11 pointer-coarse:size-11"><ListMusic /></IconButton>
    </>
  )
}
