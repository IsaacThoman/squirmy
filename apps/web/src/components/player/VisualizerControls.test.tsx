import { DEFAULT_MILKDROP_CYCLE_SECONDS, MILKDROP_BLEND_SECONDS, milkdropPreset } from '@squirmy/client-core'
import { act, fireEvent, renderHook, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { renderWithApp } from '@/test/render'
import { useMilkdropAutoCycle, useVisualizerDisplay } from './use-visualizer-preference'
import { VisualizerMenu } from './VisualizerControls'

afterEach(() => {
  for (const key of Object.keys(localStorage)) if (key.startsWith('squirmy.visualizer.')) localStorage.removeItem(key)
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function Picker() {
  const display = useVisualizerDisplay()
  return <VisualizerMenu display={display} onMenuChange={() => {}} />
}

it('opens on featured presets and finds any preset by author or name', async () => {
  renderWithApp(<Picker />)
  fireEvent.click(screen.getByRole('button', { name: 'Visualizer mode' }))
  fireEvent.click(await screen.findByRole('button', { name: 'MilkDrop' }))
  const rows = () => within(screen.getByRole('tabpanel')).getAllByRole('button')
  expect(rows()).toHaveLength(24)
  expect(rows()[0]).toHaveAttribute('aria-pressed', 'true')
  const input = screen.getByRole('searchbox')
  const target = milkdropPreset(70)
  fireEvent.change(input, { target: { value: target.author.toUpperCase() } })
  expect(screen.getByRole('tab', { name: /All/ })).toHaveAttribute('aria-selected', 'true')
  expect(rows().some(row => row.textContent?.includes(target.name))).toBe(true)
  fireEvent.change(input, { target: { value: target.name } })
  fireEvent.click(rows().find(row => row.textContent?.includes(target.author))!)
  expect(localStorage.getItem('squirmy.visualizer.milkdrop.preset')).toBe(target.id)
  fireEvent.click(screen.getByRole('button', { name: 'Clear search' }))
  expect(rows()).toHaveLength(100)
  expect(rows()[70]).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(screen.getByRole('button', { name: 'Next preset' }))
  expect(rows()[71]).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(screen.getByRole('switch', { name: 'Auto-cycle' }))
  expect(localStorage.getItem('squirmy.visualizer.milkdrop.autoCycle')).toBe('false')
  fireEvent.click(screen.getByRole('button', { name: 'Liquid' }))
  expect(screen.queryByRole('searchbox')).toBeNull()
})

function useDisplay(playing: boolean) {
  const display = useVisualizerDisplay()
  useMilkdropAutoCycle(display, playing)
  return display
}

it('persists settings, cycles while playing and gives each manual choice a full interval', () => {
  vi.useFakeTimers()
  const { result, rerender, unmount } = renderHook(useDisplay, { initialProps: true })
  expect(result.current).toMatchObject({
    mode: 'liquid', autoCycle: true, cycleSeconds: DEFAULT_MILKDROP_CYCLE_SECONDS,
    presetId: milkdropPreset(0).id, blendSeconds: MILKDROP_BLEND_SECONDS,
  })
  act(() => {
    result.current.setMode('milkdrop')
    result.current.setCycleSeconds(15)
  })
  act(() => vi.advanceTimersByTime(14000))
  act(() => result.current.nextPreset())
  act(() => vi.advanceTimersByTime(14000))
  expect(result.current.presetId).toBe(milkdropPreset(1).id)
  act(() => vi.advanceTimersByTime(1000))
  const presetId = result.current.presetId
  expect(presetId).not.toBe(milkdropPreset(1).id)
  rerender(false)
  act(() => vi.advanceTimersByTime(15000))
  expect(result.current.presetId).toBe(presetId)
  act(() => result.current.toggleAutoCycle())
  rerender(true)
  act(() => vi.advanceTimersByTime(15000))
  expect(result.current.presetId).toBe(presetId)
  unmount()
  const guest = renderHook(() => useVisualizerDisplay(true))
  expect(guest.result.current).toMatchObject({ enabled: true, mode: 'milkdrop', presetId, autoCycle: false, cycleSeconds: 15 })
})

it('disables automatic changes and blending for reduced motion while allowing manual selection', () => {
  vi.useFakeTimers()
  const media = window.matchMedia
  vi.spyOn(window, 'matchMedia').mockImplementation(query => ({ ...media(query), matches: query.includes('reduced-motion') }))
  const { result } = renderHook(useDisplay, { initialProps: true })
  act(() => result.current.setMode('milkdrop'))
  act(() => vi.advanceTimersByTime(30000))
  expect(result.current).toMatchObject({ blendSeconds: 0, presetId: milkdropPreset(0).id })
  act(() => result.current.nextPreset())
  expect(result.current.presetId).toBe(milkdropPreset(1).id)
})
