import { DEFAULT_MILKDROP_CYCLE_SECONDS, MILKDROP_BLEND_SECONDS, milkdropPreset } from '@squirmy/client-core'
import { act, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { fakeServices } from '@/test/fake-services'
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

const presetButtons = () => within(screen.getByRole('tabpanel'))
  .getAllByRole('button')
  .filter(button => !/^(Like|Unlike) /.test(button.getAttribute('aria-label') ?? ''))

it('manages synced liked presets, searches all presets, and switches cycle source and order', async () => {
  const fake = fakeServices()
  renderWithApp(<Picker />, '/', fake.services)
  fireEvent.click(screen.getByRole('button', { name: 'Visualizer mode' }))
  fireEvent.click(await screen.findByRole('button', { name: 'MilkDrop' }))

  // With no liked presets yet, opens on All and keeps the Liked cycle option disabled.
  expect(screen.getByRole('tab', { name: /All/ })).toHaveAttribute('aria-selected', 'true')
  expect(screen.getByRole('tab', { name: /Liked/ })).toHaveTextContent('Liked 0')
  expect(presetButtons()).toHaveLength(100)
  expect(presetButtons()[0]).toHaveAttribute('aria-pressed', 'true')

  const cycleGroup = screen.getByRole('group', { name: 'Cycle presets' })
  expect(within(cycleGroup).getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true')
  expect(within(cycleGroup).getByRole('button', { name: 'Liked' })).toBeDisabled()

  // Search finds any preset by author or name.
  const input = screen.getByRole('searchbox')
  const target = milkdropPreset(70)
  fireEvent.change(input, { target: { value: target.author.toUpperCase() } })
  expect(presetButtons().some(row => row.textContent?.includes(target.name))).toBe(true)
  fireEvent.change(input, { target: { value: target.name } })
  fireEvent.click(presetButtons().find(row => row.textContent?.includes(target.author))!)
  expect(localStorage.getItem('squirmy.visualizer.milkdrop.preset')).toBe(target.id)

  // Like the current preset and another preset; updates sync via UserSettings.
  fireEvent.click(screen.getByRole('button', { name: 'Like current preset' }))
  await waitFor(() => expect(fake.api.userdata.updateSettings).toHaveBeenCalledWith({
    likedMilkdropPresets: [target.id],
  }))
  fireEvent.click(screen.getByRole('button', { name: 'Clear search' }))
  expect(presetButtons()).toHaveLength(100)
  expect(presetButtons()[70]).toHaveAttribute('aria-pressed', 'true')

  const secondLiked = milkdropPreset(5)
  fireEvent.click(screen.getByRole('button', { name: `Like ${secondLiked.name}` }))
  await waitFor(() => expect(fake.api.userdata.updateSettings).toHaveBeenLastCalledWith({
    likedMilkdropPresets: [target.id, secondLiked.id],
  }))

  // Switch to the Liked tab and verify only liked presets are listed.
  fireEvent.mouseDown(screen.getByRole('tab', { name: /Liked/ }))
  fireEvent.click(screen.getByRole('tab', { name: /Liked/ }))
  expect(screen.getByRole('tab', { name: /Liked/ })).toHaveTextContent('Liked 2')
  expect(presetButtons()).toHaveLength(2)

  // Select Liked as the cycle source; Next steps only within liked presets.
  const likedCycleButton = within(cycleGroup).getByRole('button', { name: 'Liked' })
  expect(likedCycleButton).toBeEnabled()
  fireEvent.click(likedCycleButton)
  expect(localStorage.getItem('squirmy.visualizer.milkdrop.cycleSource')).toBe('liked')
  expect(localStorage.getItem('squirmy.visualizer.milkdrop.preset')).toBe(target.id)
  fireEvent.click(screen.getByRole('button', { name: 'Next preset' }))
  expect(localStorage.getItem('squirmy.visualizer.milkdrop.preset')).toBe(secondLiked.id)
  fireEvent.click(screen.getByRole('button', { name: 'Next preset' }))
  expect(localStorage.getItem('squirmy.visualizer.milkdrop.preset')).toBe(target.id)

  // Toggle Randomize and Auto-cycle.
  fireEvent.click(screen.getByRole('switch', { name: 'Randomize' }))
  expect(localStorage.getItem('squirmy.visualizer.milkdrop.randomize')).toBe('true')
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

it('cycles sequentially by default, optionally randomized, and restricts cycling to liked presets when chosen', () => {
  vi.useFakeTimers()
  const { result, rerender, unmount } = renderHook(useDisplay, { initialProps: true })
  expect(result.current).toMatchObject({
    mode: 'liquid', autoCycle: true, cycleSeconds: DEFAULT_MILKDROP_CYCLE_SECONDS,
    cycleSource: 'all', randomize: false,
    presetId: milkdropPreset(0).id, blendSeconds: MILKDROP_BLEND_SECONDS,
  })
  act(() => {
    result.current.setMode('milkdrop')
    result.current.setCycleSeconds(15)
  })
  // Manual choice resets the full interval.
  act(() => vi.advanceTimersByTime(14000))
  act(() => result.current.nextPreset())
  act(() => vi.advanceTimersByTime(14000))
  expect(result.current.presetId).toBe(milkdropPreset(1).id)
  // Sequential auto-cycle advances to preset 2.
  act(() => vi.advanceTimersByTime(1000))
  expect(result.current.presetId).toBe(milkdropPreset(2).id)

  // Like two presets and switch cycle source to Liked; jumps immediately to the first liked preset.
  const firstLiked = milkdropPreset(10)
  const secondLiked = milkdropPreset(20)
  act(() => {
    result.current.toggleLiked(secondLiked.id)
    result.current.toggleLiked(firstLiked.id)
  })
  act(() => result.current.setCycleSource('liked'))
  expect(result.current.presetId).toBe(firstLiked.id)

  // Sequential cycle stays within liked presets and wraps cleanly.
  act(() => vi.advanceTimersByTime(15000))
  expect(result.current.presetId).toBe(secondLiked.id)
  act(() => vi.advanceTimersByTime(15000))
  expect(result.current.presetId).toBe(firstLiked.id)

  // Turning on Randomize switches to randomized selection within the selected pool.
  act(() => {
    result.current.setCycleSource('all')
    result.current.toggleRandomize()
  })
  vi.spyOn(Math, 'random').mockReturnValue(0.5)
  act(() => vi.advanceTimersByTime(15000))
  expect(result.current.presetId).not.toBe(firstLiked.id)
  expect(result.current.presetId).not.toBe(milkdropPreset(11).id)

  const presetId = result.current.presetId
  rerender(false)
  act(() => vi.advanceTimersByTime(15000))
  expect(result.current.presetId).toBe(presetId)
  act(() => result.current.toggleAutoCycle())
  rerender(true)
  act(() => vi.advanceTimersByTime(15000))
  expect(result.current.presetId).toBe(presetId)
  unmount()

  const guest = renderHook(() => useVisualizerDisplay(true))
  expect(guest.result.current).toMatchObject({
    enabled: true, mode: 'milkdrop', presetId, autoCycle: false, cycleSeconds: 15, cycleSource: 'all', randomize: true,
  })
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
