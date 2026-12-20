import { useState } from 'react'

/** A display choice belongs to this browser, even when it is controlling another player. */
export function useVisualizerPreference(setting: 'mode' | 'backdrop' | 'scope') {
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
