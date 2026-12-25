import { VISUALIZER_MODES } from '@squirmy/client-core'
import { AudioWaveform, Image } from 'lucide-react'
import type { MenuEntry } from '@/components/ui/menu'
import { useVisualizerSyncOffset, type VisualizerDisplay } from './use-visualizer-preference'

function formatOffset(ms: number) {
  return ms === 0 ? '0 ms' : `${ms > 0 ? '+' : ''}${ms} ms`
}

export function useArtworkEntries({ artwork, saveArt }: VisualizerDisplay): MenuEntry[] {
  const [offsetMs, setOffsetMs] = useVisualizerSyncOffset()
  return [
    { label: 'Hidden', checked: artwork === 'hidden', onSelect: () => saveArt('hidden') },
    { label: 'Centered', checked: artwork === 'center', onSelect: () => saveArt('center') },
    { label: 'Compact', checked: artwork === 'corner', onSelect: () => saveArt('corner') },
    { kind: 'separator' },
    { kind: 'label', label: `Sync offset (${formatOffset(offsetMs)})` },
    { label: 'Earlier (−25 ms)', onSelect: () => setOffsetMs(offsetMs - 25) },
    { label: 'Later (+25 ms)', onSelect: () => setOffsetMs(offsetMs + 25) },
    ...(offsetMs !== 0 ? [{ label: 'Reset sync offset', onSelect: () => setOffsetMs(0) }] : []),
  ]
}

/** The toolbar's visualizer and artwork buttons as entries of the song's menu, for a phone whose toolbar has no room for them. */
export function useDisplayMenuEntries(display: VisualizerDisplay, onOpenPresets: () => void): MenuEntry[] {
  const artwork = useArtworkEntries(display)
  const { enabled, mode, setMode, toggle } = display
  return [
    {
      kind: 'submenu', label: 'Visualizer', icon: <AudioWaveform />, items: [
        { label: 'Off', checked: !enabled, onSelect: () => { if (enabled) toggle() } },
        ...VISUALIZER_MODES.map(({ id, name }) => ({ label: name, checked: enabled && mode === id, onSelect: () => setMode(id) })),
        ...(enabled && mode === 'milkdrop' ? [{ kind: 'separator' as const }, { label: 'MilkDrop presets', onSelect: onOpenPresets }] : []),
      ],
    },
    { kind: 'submenu', label: 'Album artwork', icon: <Image />, items: artwork },
  ]
}
