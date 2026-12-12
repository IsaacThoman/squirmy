import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { track } from '@/fixtures/catalog'
import { NowPlayingContext, useNowPlayingStore, useTrackPlayback, type PlayerState } from './player-context'
import { LOADING_SPINNER_DELAY_MS, STILL_LOADING_MS, useLoadingSpinner, useStillLoading } from './use-still-loading'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function HookProbe({ entryId, waiting }: { entryId: string | null; waiting: boolean }) {
  const entry = entryId ? { id: entryId } : null
  const spinner = useLoadingSpinner(entry, waiting)
  const still = useStillLoading(entry, waiting)
  return (
    <div>
      <span data-testid="spinner">{String(spinner)}</span>
      <span data-testid="still">{String(still)}</span>
    </div>
  )
}

describe('useLoadingSpinner and useStillLoading', () => {
  it('waits 6000 ms before showing the spinner and 8000 ms before saying Still loading', () => {
    expect(LOADING_SPINNER_DELAY_MS).toBe(6000)
    expect(STILL_LOADING_MS).toBe(8000)
    render(<HookProbe entryId="e1" waiting />)
    expect(screen.getByTestId('spinner')).toHaveTextContent('false')
    expect(screen.getByTestId('still')).toHaveTextContent('false')

    act(() => { vi.advanceTimersByTime(LOADING_SPINNER_DELAY_MS - 1) })
    expect(screen.getByTestId('spinner')).toHaveTextContent('false')
    expect(screen.getByTestId('still')).toHaveTextContent('false')

    act(() => { vi.advanceTimersByTime(1) })
    expect(screen.getByTestId('spinner')).toHaveTextContent('true')
    expect(screen.getByTestId('still')).toHaveTextContent('false')

    act(() => { vi.advanceTimersByTime(STILL_LOADING_MS - LOADING_SPINNER_DELAY_MS - 1) })
    expect(screen.getByTestId('still')).toHaveTextContent('false')

    act(() => { vi.advanceTimersByTime(1) })
    expect(screen.getByTestId('still')).toHaveTextContent('true')
  })

  it('clears immediately when waiting stops and restarts the 6000 ms timer on a later stall', () => {
    const { rerender } = render(<HookProbe entryId="e1" waiting />)
    act(() => { vi.advanceTimersByTime(LOADING_SPINNER_DELAY_MS) })
    expect(screen.getByTestId('spinner')).toHaveTextContent('true')

    // Playback starts: spinner clears immediately.
    rerender(<HookProbe entryId="e1" waiting={false} />)
    expect(screen.getByTestId('spinner')).toHaveTextContent('false')

    // A later mid-song stall starts a fresh 6000 ms timer.
    rerender(<HookProbe entryId="e1" waiting />)
    expect(screen.getByTestId('spinner')).toHaveTextContent('false')
    act(() => { vi.advanceTimersByTime(LOADING_SPINNER_DELAY_MS - 1) })
    expect(screen.getByTestId('spinner')).toHaveTextContent('false')
    act(() => { vi.advanceTimersByTime(1) })
    expect(screen.getByTestId('spinner')).toHaveTextContent('true')
  })

  it('never flashes a spinner if a short wait resolves before 6000 ms and restarts cleanly', () => {
    const { rerender } = render(<HookProbe entryId="e1" waiting />)
    act(() => { vi.advanceTimersByTime(4000) })
    expect(screen.getByTestId('spinner')).toHaveTextContent('false')

    rerender(<HookProbe entryId="e1" waiting={false} />)
    act(() => { vi.advanceTimersByTime(7000) })
    expect(screen.getByTestId('spinner')).toHaveTextContent('false')

    rerender(<HookProbe entryId="e1" waiting />)
    act(() => { vi.advanceTimersByTime(LOADING_SPINNER_DELAY_MS - 1) })
    expect(screen.getByTestId('spinner')).toHaveTextContent('false')
    act(() => { vi.advanceTimersByTime(1) })
    expect(screen.getByTestId('spinner')).toHaveTextContent('true')
  })

  it('resets the 6000 ms timer cleanly when switching tracks', () => {
    const { rerender } = render(<HookProbe entryId="e1" waiting />)
    act(() => { vi.advanceTimersByTime(5500) })
    expect(screen.getByTestId('spinner')).toHaveTextContent('false')

    // Switching to another track resets the wait.
    rerender(<HookProbe entryId="e2" waiting />)
    act(() => { vi.advanceTimersByTime(5500) })
    expect(screen.getByTestId('spinner')).toHaveTextContent('false')
    act(() => { vi.advanceTimersByTime(500) })
    expect(screen.getByTestId('spinner')).toHaveTextContent('true')

    // Switching away while already spinning clears immediately and starts a fresh wait.
    rerender(<HookProbe entryId="e3" waiting />)
    expect(screen.getByTestId('spinner')).toHaveTextContent('false')
    act(() => { vi.advanceTimersByTime(LOADING_SPINNER_DELAY_MS - 1) })
    expect(screen.getByTestId('spinner')).toHaveTextContent('false')
    act(() => { vi.advanceTimersByTime(1) })
    expect(screen.getByTestId('spinner')).toHaveTextContent('true')
  })

  it('shares wait start time with a view opened while the same entry is already waiting', () => {
    function Secondary() {
      const spinner = useLoadingSpinner({ id: 'e1' }, true)
      return <span data-testid="secondary">{String(spinner)}</span>
    }
    const { rerender } = render(<HookProbe entryId="e1" waiting />)
    act(() => { vi.advanceTimersByTime(4000) })

    // A second view (e.g. Now Playing) mounts 4 s into the wait and spins after the remaining 2 s.
    rerender(<><HookProbe entryId="e1" waiting /><Secondary /></>)
    expect(screen.getByTestId('secondary')).toHaveTextContent('false')
    act(() => { vi.advanceTimersByTime(1999) })
    expect(screen.getByTestId('secondary')).toHaveTextContent('false')
    act(() => { vi.advanceTimersByTime(1) })
    expect(screen.getByTestId('spinner')).toHaveTextContent('true')
    expect(screen.getByTestId('secondary')).toHaveTextContent('true')

    // Closing the second view does not disrupt the primary view.
    rerender(<HookProbe entryId="e1" waiting />)
    expect(screen.getByTestId('spinner')).toHaveTextContent('true')

    // Reopening the second view after 6 s shows the spinner right away.
    rerender(<><HookProbe entryId="e1" waiting /><Secondary /></>)
    expect(screen.getByTestId('secondary')).toHaveTextContent('true')
  })
})

describe('useNowPlayingStore delayed track row loading', () => {
  const first = track('night-swimming')
  const second = track('soft-signal')

  function RowProbe({ state, trackId }: {
    state: Pick<PlayerState, 'current' | 'playing' | 'waiting' | 'outage' | 'context'>
    trackId: string
  }) {
    const store = useNowPlayingStore(state)
    return (
      <NowPlayingContext value={store}>
        <TrackState trackId={trackId} />
      </NowPlayingContext>
    )
  }

  function TrackState({ trackId }: { trackId: string }) {
    return <span data-testid="playback">{useTrackPlayback(trackId) ?? 'null'}</span>
  }

  const stateOf = (song: typeof first, entryId: string, waiting: boolean): Pick<PlayerState, 'current' | 'playing' | 'waiting' | 'outage' | 'context'> => ({
    current: { track: song, entry: { id: entryId, trackId: song.id, albumId: song.album?.id ?? null, durationMs: song.durationMs, state: waiting ? 'preparing' : 'ready' } },
    playing: true,
    waiting,
    outage: null,
    context: null,
  })

  it('delays the loading state on track rows until 6000 ms, clears on play, and resets on track switch', () => {
    const { rerender } = render(<RowProbe state={stateOf(first, 'e1', true)} trackId={first.id} />)
    expect(screen.getByTestId('playback')).toHaveTextContent('playing')

    act(() => { vi.advanceTimersByTime(LOADING_SPINNER_DELAY_MS - 1) })
    expect(screen.getByTestId('playback')).toHaveTextContent('playing')

    act(() => { vi.advanceTimersByTime(1) })
    expect(screen.getByTestId('playback')).toHaveTextContent('loading')

    // Clears immediately once playback starts.
    rerender(<RowProbe state={stateOf(first, 'e1', false)} trackId={first.id} />)
    expect(screen.getByTestId('playback')).toHaveTextContent('playing')

    // Subsequent stall restarts the 6000 ms timer.
    rerender(<RowProbe state={stateOf(first, 'e1', true)} trackId={first.id} />)
    act(() => { vi.advanceTimersByTime(LOADING_SPINNER_DELAY_MS - 1) })
    expect(screen.getByTestId('playback')).toHaveTextContent('playing')
    act(() => { vi.advanceTimersByTime(1) })
    expect(screen.getByTestId('playback')).toHaveTextContent('loading')

    // Switching tracks resets the timer cleanly.
    rerender(<RowProbe state={stateOf(second, 'e2', true)} trackId={second.id} />)
    expect(screen.getByTestId('playback')).toHaveTextContent('playing')
    act(() => { vi.advanceTimersByTime(LOADING_SPINNER_DELAY_MS - 1) })
    expect(screen.getByTestId('playback')).toHaveTextContent('playing')
    act(() => { vi.advanceTimersByTime(1) })
    expect(screen.getByTestId('playback')).toHaveTextContent('loading')
  })
})
