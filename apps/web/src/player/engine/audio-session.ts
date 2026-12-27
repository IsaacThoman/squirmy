type AudioSessionType = 'auto' | 'playback' | 'transient' | 'transient-solo' | 'ambient' | 'play-and-record'

interface AudioSessionLike extends Partial<EventTarget> {
  type?: AudioSessionType
  readonly state?: 'inactive' | 'active' | 'interrupted'
}

function audioSession(): AudioSessionLike | null {
  if (typeof navigator === 'undefined') return null
  const session = (navigator as Navigator & { audioSession?: AudioSessionLike }).audioSession
  return session && typeof session === 'object' ? session : null
}

/**
 * Claims the Web Audio Session `'playback'` type where the browser exposes `navigator.audioSession`
 * (Safari on iOS, iPadOS and macOS). Under Safari's default `'auto'` type, losing focus or locking
 * the screen moves the `AudioContext` to `'interrupted'`, cutting Web Audio output to silence even
 * though the `<audio>` element keeps playing. Call only when playback starts so browsing or using
 * this tab as a remote never interrupts other audio on the device.
 */
export function claimPlaybackAudioSession(): void {
  const session = audioSession()
  if (!session || session.type === 'playback') return
  try {
    session.type = 'playback'
  } catch {
    // Read-only or unsupported session type in this browser; ignore.
  }
}

/**
 * Keeps an active `AudioContext` running across OS/browser interruptions and page visibility
 * changes (e.g. phone calls, route changes, Safari focus transitions on older iOS versions without
 * `navigator.audioSession`). Calls `onRunning` whenever the context transitions back to `'running'`
 * while active so the engine can re-apply gain automation and timers.
 */
export function watchAudioContext(
  context: AudioContext,
  isActive: () => boolean,
  onRunning?: () => void,
): () => void {
  const cleanups: (() => void)[] = []
  let recovering = false

  const recover = () => {
    const state = context.state as string
    if (recovering || !isActive() || state === 'running' || state === 'closed') return
    recovering = true
    try {
      claimPlaybackAudioSession()
      void context.resume().catch(() => {})
    } finally {
      recovering = false
    }
  }

  const onContextStateChange = () => {
    const state = context.state as string
    if (state === 'closed') return
    if (state === 'running') {
      if (isActive()) onRunning?.()
      return
    }
    if (state === 'interrupted' || state === 'suspended') recover()
  }

  if (typeof context.addEventListener === 'function' && typeof context.removeEventListener === 'function') {
    context.addEventListener('statechange', onContextStateChange)
    cleanups.push(() => context.removeEventListener('statechange', onContextStateChange))
  }

  if (typeof document !== 'undefined') {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') recover()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    cleanups.push(() => document.removeEventListener('visibilitychange', onVisibilityChange))
  }

  if (typeof window !== 'undefined') {
    const onPageShow = () => recover()
    window.addEventListener('pageshow', onPageShow)
    cleanups.push(() => window.removeEventListener('pageshow', onPageShow))
  }

  const session = audioSession()
  if (session && typeof session.addEventListener === 'function' && typeof session.removeEventListener === 'function') {
    const onSessionStateChange = () => {
      if (session.state !== 'interrupted') recover()
    }
    session.addEventListener('statechange', onSessionStateChange)
    cleanups.push(() => session.removeEventListener?.('statechange', onSessionStateChange))
  }

  return () => {
    for (const cleanup of cleanups.splice(0)) cleanup()
  }
}
