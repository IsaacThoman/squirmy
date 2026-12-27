import { isDesktopRuntime } from '@/lib/desktop'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { getAudioSettings, subscribeAudioSettings } from '../audio-settings'
import { createBrowserEngine } from './choose'
import { CrossfadeEngine } from './crossfade-engine'
import { EngineContext } from './engine-context'
import { supportsOutputDevice } from './output'
import type { BrowserEngine } from './types'
import { WebPlayerEngine } from './web-engine'

/** What counts as a user gesture for starting audio; iOS Safari needs `touchend` or `click` rather than `pointerdown`. */
const GESTURES = ['pointerdown', 'touchend', 'click', 'keydown'] as const

declare global {
  /** The page's engine in development builds, for the end-to-end scripts. */
  interface Window { squirmyPageEngine?: BrowserEngine }
}

function createElementEngine(): BrowserEngine {
  return new CrossfadeEngine({ createEngine: options => new WebPlayerEngine(options) })
}

/** One audio engine per page (or an element-only engine for external servers). Nothing plays until something drives it. */
export function EngineProvider({ children, elementOnly = false }: { children: ReactNode; elementOnly?: boolean }) {
  const [standard] = useState(() => elementOnly ? createElementEngine() : createBrowserEngine())
  const [replacement, replace] = useState<BrowserEngine | null>(null)
  const [outputDevice, setOutput] = useState('')
  const slot = useMemo(() => ({ engine: replacement ?? standard, replace, outputDevice }), [replacement, standard, outputDevice])
  const engine = slot.engine
  const mounted = useRef(false)
  useEffect(() => {
    if (!elementOnly && !isDesktopRuntime()) return
    mounted.current = true
    return () => {
      mounted.current = false
      // StrictMode replays effects on the same instance. Disposing removes the
      // element listeners permanently, so wait until that replay has finished.
      queueMicrotask(() => { if (!mounted.current) standard.dispose() })
    }
  }, [elementOnly, standard])
  useEffect(() => {
    if (!import.meta.env.DEV) return
    window.squirmyPageEngine = engine
    return () => { delete window.squirmyPageEngine }
  }, [engine])
  // A missing device plays through the default and uses its EQ until the original returns.
  useEffect(() => {
    let sink: string | null = null
    let request = 0
    const apply = () => {
      const { outputDevice, crossfadeSeconds, smartTransitions } = getAudioSettings()
      engine.setCrossfade?.(crossfadeSeconds)
      engine.setSmartTransitions?.(smartTransitions)
      if (!supportsOutputDevice() || outputDevice === sink) return
      sink = outputDevice
      const id = ++request
      const fallback = () => {
        if (request !== id) return
        setOutput('')
        void engine.setOutputDevice('').catch(() => {})
      }
      void engine.setOutputDevice(outputDevice, fallback).then(() => {
        if (request === id) setOutput(outputDevice)
      }, fallback)
    }
    // A device plugged back in is the chosen one again.
    const replugged = () => {
      sink = null
      apply()
    }
    apply()
    const unsubscribe = subscribeAudioSettings(apply)
    navigator.mediaDevices?.addEventListener?.('devicechange', replugged)
    return () => {
      request++
      unsubscribe()
      navigator.mediaDevices?.removeEventListener?.('devicechange', replugged)
    }
  }, [engine])
  // The first gesture that successfully opens the audio output warms it ahead of playback, so the
  // first song is heard as soon as it has loaded. Keep listening until the context actually runs:
  // on iOS Safari, `pointerdown` or a scroll gesture may not unlock Web Audio.
  useEffect(() => {
    // Without Web Audio (a test's DOM) there is no output to open.
    if (typeof AudioContext === 'undefined') return
    let active = true
    const detach = () => {
      if (!active) return
      active = false
      for (const type of GESTURES) window.removeEventListener(type, warm, true)
    }
    const warm = () => {
      void Promise.resolve(engine.warm()).then(ready => {
        if (ready !== false) detach()
      })
    }
    for (const type of GESTURES) window.addEventListener(type, warm, true)
    return detach
  }, [engine])
  return <EngineContext value={slot}>{children}</EngineContext>
}
