import { afterEach, describe, expect, it, vi } from 'vitest'
import { claimPlaybackAudioSession, watchAudioContext } from './audio-session'

class FakeAudioSession extends EventTarget {
  type: 'auto' | 'playback' | 'transient' = 'auto'
  state: 'inactive' | 'active' | 'interrupted' = 'inactive'
}

class FakeWatchContext extends EventTarget {
  state: AudioContextState | 'interrupted' = 'running'
  resume = vi.fn(async () => {})
}

function setAudioSession(value: unknown) {
  Object.defineProperty(navigator, 'audioSession', { value, configurable: true, writable: true })
}

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true })
  document.dispatchEvent(new Event('visibilitychange'))
}

afterEach(() => {
  setAudioSession(undefined)
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
})

describe('claimPlaybackAudioSession', () => {
  it('sets navigator.audioSession.type to playback when present', () => {
    const session = new FakeAudioSession()
    setAudioSession(session)
    claimPlaybackAudioSession()
    expect(session.type).toBe('playback')
  })

  it('ignores missing or read-only audioSession objects without throwing', () => {
    setAudioSession(undefined)
    expect(() => claimPlaybackAudioSession()).not.toThrow()

    setAudioSession({
      get type() { return 'auto' },
      set type(_value: string) { throw new TypeError('read-only') },
    })
    expect(() => claimPlaybackAudioSession()).not.toThrow()
  })
})

describe('watchAudioContext', () => {
  it('recovers when an active context is interrupted or suspended and invokes onRunning on resume', () => {
    const session = new FakeAudioSession()
    setAudioSession(session)
    const context = new FakeWatchContext()
    let active = true
    const onRunning = vi.fn()
    const stop = watchAudioContext(context as unknown as AudioContext, () => active, onRunning)

    context.state = 'interrupted'
    context.dispatchEvent(new Event('statechange'))
    expect(session.type).toBe('playback')
    expect(context.resume).toHaveBeenCalledTimes(1)
    expect(onRunning).not.toHaveBeenCalled()

    context.state = 'running'
    context.dispatchEvent(new Event('statechange'))
    expect(onRunning).toHaveBeenCalledTimes(1)

    // Inactive engine never resumes or claims the session.
    active = false
    context.state = 'suspended'
    context.dispatchEvent(new Event('statechange'))
    expect(context.resume).toHaveBeenCalledTimes(1)

    context.state = 'running'
    context.dispatchEvent(new Event('statechange'))
    expect(onRunning).toHaveBeenCalledTimes(1)

    stop()
    active = true
    context.state = 'interrupted'
    context.dispatchEvent(new Event('statechange'))
    expect(context.resume).toHaveBeenCalledTimes(1)
  })

  it('recovers on visibilitychange to visible, pageshow, and audioSession exit from interrupted', () => {
    const session = new FakeAudioSession()
    setAudioSession(session)
    const context = new FakeWatchContext()
    context.state = 'interrupted'
    const stop = watchAudioContext(context as unknown as AudioContext, () => true)

    setVisibility('hidden')
    expect(context.resume).not.toHaveBeenCalled()

    setVisibility('visible')
    expect(context.resume).toHaveBeenCalledTimes(1)

    window.dispatchEvent(new Event('pageshow'))
    expect(context.resume).toHaveBeenCalledTimes(2)

    session.state = 'interrupted'
    session.dispatchEvent(new Event('statechange'))
    expect(context.resume).toHaveBeenCalledTimes(2)

    session.state = 'active'
    session.dispatchEvent(new Event('statechange'))
    expect(context.resume).toHaveBeenCalledTimes(3)

    context.state = 'closed'
    setVisibility('visible')
    expect(context.resume).toHaveBeenCalledTimes(3)

    stop()
  })

  it('guards against synchronous statechange re-entrancy inside resume()', () => {
    const context = new FakeWatchContext()
    context.resume.mockImplementation(async () => {
      context.dispatchEvent(new Event('statechange'))
    })
    const stop = watchAudioContext(context as unknown as AudioContext, () => true)

    context.state = 'suspended'
    context.dispatchEvent(new Event('statechange'))
    expect(context.resume).toHaveBeenCalledTimes(1)

    stop()
  })
})
