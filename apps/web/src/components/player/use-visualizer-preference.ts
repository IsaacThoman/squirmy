import { visualizerScene } from '@squirmy/client-core'
import { useState } from 'react'

/** A display choice belongs to this browser, even when it is controlling another player. */
function useVisualizerPreference(setting: 'backdrop' | 'artwork' | 'scene') {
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
  const [art, saveArt] = useVisualizerPreference('artwork')
  const [scene, saveScene] = useVisualizerPreference('scene')
  const enabled = guest || !!backdrop
  // Only use the background's default until the listener explicitly chooses a layout.
  const artwork = art === 'corner' || art === 'center' || art === 'hidden'
    ? art
    : enabled && backdrop !== 'aura' ? 'hidden' : 'center'
  return { enabled, artwork, saveArt, scene: visualizerScene(scene), saveScene, toggle: () => saveBackdrop(enabled ? null : 'on') }
}
