import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  getVisualizerSettings,
  reloadVisualizerSettings,
  setVisualizerSettings,
  useVisualizerSettings,
  VISUALIZER_STORAGE_KEY,
} from './visualizer-settings'

beforeEach(() => {
  localStorage.clear()
  reloadVisualizerSettings()
})

afterEach(() => {
  localStorage.clear()
  reloadVisualizerSettings()
})

describe('visualizer-settings', () => {
  it('starts with safe defaults', () => {
    expect(getVisualizerSettings()).toEqual({
      mode: 'liquid-aura',
      ambientBackdrop: false,
      showLyrics: true,
      quality: 'auto',
      popOutScope: true,
    })
  })

  it('persists updates to localStorage and notifies subscribers', () => {
    const { result } = renderHook(() => useVisualizerSettings())
    expect(result.current.mode).toBe('liquid-aura')

    act(() => {
      setVisualizerSettings({ mode: 'studio-scope', ambientBackdrop: true, quality: 'high', popOutScope: false })
    })

    expect(result.current).toEqual({
      mode: 'studio-scope',
      ambientBackdrop: true,
      showLyrics: true,
      quality: 'high',
      popOutScope: false,
    })
    expect(JSON.parse(localStorage.getItem(VISUALIZER_STORAGE_KEY)!)).toEqual(result.current)
  })

  it('falls back to defaults on corrupt JSON or invalid field values', () => {
    localStorage.setItem(VISUALIZER_STORAGE_KEY, '{not-json')
    reloadVisualizerSettings()
    expect(getVisualizerSettings().mode).toBe('liquid-aura')

    localStorage.setItem(
      VISUALIZER_STORAGE_KEY,
      JSON.stringify({ mode: 'bogus-mode', ambientBackdrop: 'yes', showLyrics: 123, quality: 'ultra', popOutScope: null }),
    )
    reloadVisualizerSettings()
    expect(getVisualizerSettings()).toEqual({
      mode: 'liquid-aura',
      ambientBackdrop: false,
      showLyrics: true,
      quality: 'auto',
      popOutScope: true,
    })
  })

  it('syncs changes across tabs via storage events', () => {
    const { result } = renderHook(() => useVisualizerSettings())
    expect(result.current.mode).toBe('liquid-aura')

    localStorage.setItem(
      VISUALIZER_STORAGE_KEY,
      JSON.stringify({ mode: 'sonic-ridge', ambientBackdrop: true, showLyrics: false, quality: 'low', popOutScope: false }),
    )

    // Unrelated storage key is ignored.
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'squirmy.other' }))
    })
    expect(result.current.mode).toBe('liquid-aura')

    // Matching key updates immediately.
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: VISUALIZER_STORAGE_KEY }))
    })
    expect(result.current).toEqual({
      mode: 'sonic-ridge',
      ambientBackdrop: true,
      showLyrics: false,
      quality: 'low',
      popOutScope: false,
    })
  })
})
