import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useLoadingSpinner } from './use-loading-spinner'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function advance(ms: number) {
  act(() => { vi.advanceTimersByTime(ms) })
}

describe('useLoadingSpinner', () => {
  it('clears on playback and requires a fresh three seconds for a subsequent stall', () => {
    const { result, rerender } = renderHook(waiting => useLoadingSpinner('entry-a', waiting), { initialProps: true })
    advance(2500)
    expect(result.current).toBe(false)

    rerender(false)
    rerender(true)
    advance(2999)
    expect(result.current).toBe(false)
    advance(1)
    expect(result.current).toBe(true)

    rerender(false)
    expect(result.current).toBe(false)
    rerender(true)
    advance(2999)
    expect(result.current).toBe(false)
    advance(1)
    expect(result.current).toBe(true)
  })

  it('starts a new timer when switching entries before or after the spinner appears', () => {
    const { result, rerender } = renderHook(id => useLoadingSpinner(id, true), { initialProps: 'entry-a' })
    advance(2500)
    rerender('entry-b')
    advance(2999)
    expect(result.current).toBe(false)
    advance(1)
    expect(result.current).toBe(true)

    rerender('entry-a')
    expect(result.current).toBe(false)
    advance(2999)
    expect(result.current).toBe(false)
    advance(1)
    expect(result.current).toBe(true)
  })
})
