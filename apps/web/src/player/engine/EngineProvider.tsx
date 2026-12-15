import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { getAudioSettings, subscribeAudioSettings } from '../audio-settings'
import { createBrowserEngine } from './choose'
import { CrossfadeEngine } from './crossfade-engine'
import { EngineContext } from './engine-context'
import { eqGains } from './equalizer'
import { supportsOutputDevice } from './output'
import type { BrowserEngine } from './types'
import { WebPlayerEngine } from './web-engine'

/** What counts as a user gesture for starting audio. */
const GESTURES = ['pointerdown', 'keydown'] as const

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
  const slot = useMemo(() => ({ engine: replacement ?? standard, replace }), [replacement, standard])
  const engine = slot.engine
  const mounted = useRef(false)
  useEffect(() => {
    if (!elementOnly) return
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
  // This browser's equalizer, crossfade (and Smart transitions) and output device, as they are set and whenever they change.
  useEffect(() => {
    let sink: string | null = null
    const apply = () => {
      const { equalizer, outputDevice, crossfadeSeconds, smartTransitions } = getAudioSettings()
      engine.setEqualizer(eqGains(equalizer))
      engine.setCrossfade?.(crossfadeSeconds)
      engine.setSmartTransitions?.(smartTransitions)
      if (!supportsOutputDevice() || outputDevice === sink) return
      sink = outputDevice
      // A device that is gone (unplugged, or its permission withdrawn) leaves the default playing.
      engine.setOutputDevice(outputDevice).catch(() => engine.setOutputDevice('').catch(() => {}))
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
      unsubscribe()
      navigator.mediaDevices?.removeEventListener?.('devicechange', replugged)
    }
  }, [engine])
  // The first press anywhere opens the audio output, so the first song is heard as soon as it has loaded.
  useEffect(() => {
    // Without Web Audio (a test's DOM) there is no output to open.
    if (typeof AudioContext === 'undefined') return
    const warm = () => {
      engine.warm()
      for (const type of GESTURES) window.removeEventListener(type, warm, true)
    }
    for (const type of GESTURES) window.addEventListener(type, warm, true)
    return () => { for (const type of GESTURES) window.removeEventListener(type, warm, true) }
  }, [engine])
  return <EngineContext value={slot}>{children}</EngineContext>
}
