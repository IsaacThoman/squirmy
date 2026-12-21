import { visualizerModes } from '@squirmy/client-core'
import { useState } from 'react'

/** A display choice belongs to this browser, even when it is controlling another player. */
export function useVisualizerPreference(setting: 'mode' | 'backdrop' | 'scope' | 'artwork') {
  const key = 'squirmy.visualizer.' + setting
  const [value, setValue] = useState(() => {
    try {
      return localStorage.getItem(key)
    } catch {
      return null
    }
  })
  const save = (next: string | null) => {
    setValue(next)
    try {
      if (next === null) localStorage.removeItem(key)
      else localStorage.setItem(key, next)
    } catch {
      // The setting still works in a private window that refuses storage.
    }
  }
  return [value, save] as const
}

export type VisualizerDisplay = ReturnType<typeof useVisualizerDisplay>

export function useVisualizerDisplay(guest = false) {
  const [backdrop, saveBackdrop] = useVisualizerPreference('backdrop')
  const [choice, saveMode] = useVisualizerPreference('mode')
  const [art, saveArt] = useVisualizerPreference('artwork')
  const enabled = guest || !!backdrop
  // Only use the background's default until the listener explicitly chooses a layout.
  const artwork = art === 'corner' || art === 'center' || art === 'hidden'
    ? art
    : enabled && backdrop !== 'aura' ? 'hidden' : 'center'
  const mode = !guest && backdrop === 'aura' ? 0 : Math.max(0, visualizerModes.findIndex(name => name === choice))
  const choose = (index: number) => {
    saveMode(visualizerModes[index]!)
    if (!guest) {
      if (backdrop === 'aura' && !art) saveArt('center')
      saveBackdrop('on')
    }
  }
  return {
    enabled, mode, artwork, saveArt, choose,
    toggle: () => enabled ? saveBackdrop(null) : choose(mode),
    cycle: (forward: boolean) => choose((mode + (forward ? 1 : -1) + visualizerModes.length) % visualizerModes.length),
  }
}
