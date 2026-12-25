import { milkdropPreset } from '@squirmy/client-core'
import { act, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { track } from '@/fixtures/catalog'
import { FixtureProviders } from '@/fixtures/FixtureProviders'
import { BACKDROP_FADE_MS } from '@/lib/backdrop'
import { renderWithApp } from '@/test/render'
import { nextArtwork } from './use-next-artwork'
import { NowPlaying } from './NowPlaying'
import { LEAN_BACK_IDLE_MS } from './use-idle'

vi.mock('./visualizers/Visualizer', () => ({
  Visualizer: ({ dim, mode, presetId }: { dim: number; mode: string; presetId: string }) =>
    <canvas data-visualizer="" data-dim={dim} data-mode={mode} data-preset={presetId} />,
}))

const nowPlaying = () => renderWithApp(<NowPlaying open onOpenChange={() => {}} pane="art" onPaneChange={() => {}} />)
const backdrop = () => document.querySelector<HTMLElement>('.now-playing-slide [data-slot="artwork-backdrop"]')!

class ImageDataStub {
  readonly data: Uint8ClampedArray
  readonly width: number
  readonly height: number
  constructor(data: Uint8ClampedArray, width: number, height: number) {
    this.data = data
    this.width = width
    this.height = height
  }
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  // jsdom draws no canvas: the backdrop's pixels are kept, and drawing them is a no-op.
  vi.stubGlobal('ImageData', ImageDataStub)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ putImageData: () => {} } as unknown as CanvasRenderingContext2D)
})
afterEach(() => {
  localStorage.removeItem('squirmy.visualizer.artwork')
  localStorage.removeItem('squirmy.visualizer.mode')
  localStorage.removeItem('squirmy.visualizer.milkdrop.preset')
  localStorage.removeItem('squirmy.visualizer.backdrop')
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it.each([
  [{ activeDeviceId: 'phone', playing: false }, 'Paused on Alex’s iPhone'],
  [{ activeDeviceId: 'phone', playing: true }, 'Playing on Alex’s iPhone'],
  [{ activeDeviceId: 'gone', away: { id: 'gone', device: null } }, 'Reconnecting to the playing device…'],
] as const)('keeps the album and the remote destination visible together (%s)', (initial, destination) => {
  renderWithApp(
    <FixtureProviders initial={initial}>
      <NowPlaying open onOpenChange={() => {}} pane="art" onPaneChange={() => {}} />
    </FixtureProviders>,
  )
  expect(screen.getByText('Blue Hour', { selector: 'p' })).toBeVisible()
  const caption = screen.getByText(destination, { selector: 'p' })
  expect(caption).toBeVisible()
  // The Devices button already announces the full destination.
  expect(caption).toHaveAttribute('aria-hidden', 'true')
  expect(screen.getByRole('button', { name: 'Devices' })).toHaveAccessibleDescription(destination)
})

it('keeps the controls under an open device picker out of the focus order', async () => {
  const onOpenChange = vi.fn()
  renderWithApp(<NowPlaying open onOpenChange={onOpenChange} pane="art" onPaneChange={() => {}} />)
  const trigger = screen.getByRole('button', { name: 'Devices' })
  fireEvent.click(trigger)
  expect(await screen.findByRole('dialog', { name: 'Playback devices' })).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Shuffle' })).toBeNull()
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.getByRole('button', { name: 'Shuffle' })).toBeVisible()
  await act(() => vi.advanceTimersByTimeAsync(50))
  expect(trigger).toHaveFocus()
  expect(onOpenChange).not.toHaveBeenCalled()
  expect(screen.queryByRole('tooltip')).toBeNull()
  fireEvent.keyDown(trigger, { key: 'Escape' })
  expect(onOpenChange).toHaveBeenCalledWith(false)
})

describe('Now Playing\'s backdrop', () => {
  it('turns the cover\'s colors in two layers, and stops turning while the music is paused', () => {
    nowPlaying()
    const artwork = track('night-swimming').album!.artwork!
    const layers = backdrop().querySelectorAll<HTMLElement>('.backdrop-layer')
    expect(layers).toHaveLength(1)
    expect(layers[0]!.style.backgroundColor).not.toBe('')
    // Drawn from the ThumbHash: a canvas of a few dozen pixels each, scaled up by the compositor.
    const canvases = backdrop().querySelectorAll('canvas')
    expect(canvases).toHaveLength(2)
    expect(canvases[0]!.width).toBeLessThanOrEqual(32)
    expect(artwork.thumbhash).toBeTruthy()
    expect(backdrop()).toHaveAttribute('data-turning', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    expect(backdrop()).toHaveAttribute('data-turning', 'false')
  })

  it('puts everything on it in the artwork palette, its action color the text\'s', () => {
    nowPlaying()
    const surface = backdrop().closest('.now-playing-slide')!.querySelector<HTMLElement>(':scope > .now-playing-surface')!
    expect(['#FFFFFF', '#000000']).toContain(surface.style.getPropertyValue('--foreground'))
    expect(surface.style.getPropertyValue('--primary')).toBe(surface.style.getPropertyValue('--foreground'))
    expect(surface.style.getPropertyValue('--background')).toMatch(/^#[0-9a-f]{6}$/)
  })

  it('fades the next song\'s colors in over the last song\'s', () => {
    nowPlaying()
    // On to the first song in the queue from another album.
    for (let skip = 0; skip < 6 && backdrop().querySelectorAll('.backdrop-layer').length < 2; skip++) fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    const layers = backdrop().querySelectorAll('.backdrop-layer')
    expect(layers).toHaveLength(2)
    expect(layers[1]).toHaveClass('backdrop-fade')
    act(() => vi.advanceTimersByTime(BACKDROP_FADE_MS))
    expect(backdrop().querySelectorAll('.backdrop-layer')).toHaveLength(1)
  })

  it('preloads the cover of the song after this one', () => {
    const current = { track: track('night-swimming') }
    const next = { track: track('strange-seasons') }
    expect(nextArtwork({ current, manual: [], queue: [next], autoplayQueue: [] } as never)).toBe(next.track.album!.artwork)
    // With the queue done, Autoplay's next song.
    expect(nextArtwork({ current, manual: [], queue: [], autoplayQueue: [next] } as never)).toBe(next.track.album!.artwork)
    // The same cover (the next song is on the same album) needs nothing.
    expect(nextArtwork({ current, manual: [], queue: [current], autoplayQueue: [] } as never)).toBeNull()
  })
})

describe('lean-back mode', () => {
  it('fills the screen from the Full screen button and leaves with Escape, keeping Now Playing open', () => {
    const requestFullscreen = vi.fn(() => Promise.resolve())
    document.documentElement.requestFullscreen = requestFullscreen
    Object.defineProperty(document, 'fullscreenEnabled', { value: true, configurable: true })
    nowPlaying()
    fireEvent.click(screen.getByRole('button', { name: 'Full screen' }))
    expect(requestFullscreen).toHaveBeenCalledOnce()
    expect(document.querySelector('[data-lean-back]')).not.toBeNull()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(document.querySelector('[data-lean-back]')).toBeNull()
    expect(screen.getByRole('button', { name: 'Close Now Playing' })).toBeInTheDocument()
  })

  it('goes in and out with F', () => {
    nowPlaying()
    fireEvent.keyDown(screen.getByRole('button', { name: 'Close Now Playing' }), { key: 'f' })
    expect(document.querySelector('[data-lean-back]')).not.toBeNull()
    // It starts on the screen itself, where Enter plays and pauses as Space does.
    const screenItself = screen.getByLabelText('Full screen player')
    expect(document.activeElement).toBe(screenItself)
    fireEvent.keyDown(screenItself, { key: 'Enter' })
    expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument()
    fireEvent.keyDown(screenItself, { key: 'f' })
    expect(document.querySelector('[data-lean-back]')).toBeNull()
  })

  it('switches between queue and lyrics without leaving full screen', () => {
    const media = window.matchMedia
    vi.spyOn(window, 'matchMedia').mockImplementation(query => query === '(width >= 64rem)' ? { ...media(query), matches: true } : media(query))
    nowPlaying()
    fireEvent.click(screen.getByRole('button', { name: 'Show visualizer' }))
    fireEvent.click(screen.getByRole('button', { name: 'Full screen' }))
    const stage = screen.getByLabelText('Full screen player')
    const queue = () => screen.queryByRole('region', { name: 'Playback queue' })
    fireEvent.keyDown(stage, { key: 'q' })
    expect(queue()).toBeVisible()
    expect(screen.queryByRole('listbox', { name: 'Lyrics' })).toBeNull()
    fireEvent.keyDown(stage, { key: 'y' })
    act(() => vi.advanceTimersByTime(LEAN_BACK_IDLE_MS))
    expect(queue()).toBeNull()
    expect(screen.getByRole('listbox', { name: 'Lyrics' })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Show queue' }))
    expect(queue()).toBeVisible()
    expect(screen.queryByRole('listbox', { name: 'Lyrics' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Hide queue' }))
    expect(queue()).toBeNull()
    expect(stage).toBeVisible()
  })

  it('opens the song\'s menu from a right-click on the cover, whose letters stay in the menu', async () => {
    nowPlaying()
    fireEvent.keyDown(screen.getByRole('button', { name: 'Close Now Playing' }), { key: 'f' })
    fireEvent.contextMenu(document.querySelector('[data-lean-back] .now-playing-art img')!)
    const item = await screen.findAllByRole('menuitem')
    // F picks an item here: it neither leaves full screen nor reaches the shell.
    fireEvent.keyDown(item[0]!, { key: 'f' })
    expect(document.querySelector('[data-lean-back]')).not.toBeNull()
  })

  it('hides the controls while the music plays untouched, and a key that only wakes them does nothing else', () => {
    nowPlaying()
    fireEvent.keyDown(screen.getByRole('button', { name: 'Close Now Playing' }), { key: 'f' })
    const leanBack = document.querySelector('[data-lean-back]')!
    expect(leanBack).not.toHaveAttribute('data-idle')
    act(() => vi.advanceTimersByTime(LEAN_BACK_IDLE_MS))
    expect(leanBack).toHaveAttribute('data-idle')
    const pause = screen.getByRole('button', { name: 'Pause' })
    pause.focus()
    act(() => vi.advanceTimersByTime(LEAN_BACK_IDLE_MS))
    expect(leanBack).toHaveAttribute('data-idle')
    // Enter on a hidden button only brings the controls back: the music keeps playing.
    fireEvent.keyDown(pause, { key: 'Enter' })
    expect(leanBack).not.toHaveAttribute('data-idle')
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument()
    // ← and → move along the transport, as a TV remote does.
    fireEvent.keyDown(pause, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Next' }))
    // Paused, they stay.
    fireEvent.click(pause)
    act(() => vi.advanceTimersByTime(LEAN_BACK_IDLE_MS * 2))
    expect(leanBack).not.toHaveAttribute('data-idle')
  })
})

describe('the visualizer', () => {
  const canvas = () => document.querySelector('canvas[data-visualizer]')
  const button = (name: string) => screen.getByRole('button', { name })

  it('toggles Liquid with V and leaves the old scene shortcuts free', () => {
    localStorage.setItem('squirmy.visualizer.mode', 'retired')
    nowPlaying()
    fireEvent.keyDown(button('Close Now Playing'), { key: 'f' })
    const stage = screen.getByLabelText('Full screen player')
    fireEvent.keyDown(stage, { key: 'v' })
    expect(canvas()).toBeInTheDocument()
    expect(canvas()).toHaveAttribute('data-mode', 'liquid')
    expect(button('Visualizer mode')).toBeVisible()
    expect(fireEvent.keyDown(stage, { key: 'r' })).toBe(true)
    expect(fireEvent.keyDown(stage, { key: '[' })).toBe(true)
    expect(fireEvent.keyDown(stage, { key: ']' })).toBe(true)
    fireEvent.keyDown(stage, { key: 'v', repeat: true })
    expect(canvas()).toBeInTheDocument()
    fireEvent.keyDown(stage, { key: 'v' })
    expect(canvas()).toBeNull()
    expect(stage.querySelector('img')).not.toBeNull()
  })

  it('keeps MilkDrop controls awake, reserves its shortcuts only while active and fades the caption', async () => {
    nowPlaying()
    fireEvent.click(button('Full screen'))
    const stage = screen.getByLabelText('Full screen player')
    fireEvent.click(button('Visualizer mode'))
    fireEvent.click(await screen.findByRole('button', { name: 'MilkDrop' }))
    expect(canvas()).toHaveAttribute('data-mode', 'milkdrop')
    act(() => vi.advanceTimersByTime(LEAN_BACK_IDLE_MS * 2))
    expect(stage).not.toHaveAttribute('data-idle')
    const field = screen.getByRole('searchbox')
    for (const key of ['v', 'r', '.', '[']) fireEvent.keyDown(field, { key })
    expect(canvas()).toHaveAttribute('data-preset', milkdropPreset(0).id)
    fireEvent.keyDown(field, { key: 'Escape' })
    await act(() => vi.advanceTimersByTimeAsync(50))
    expect(screen.queryByRole('searchbox')).toBeNull()
    for (const key of [']', '.', ',', '[']) expect(fireEvent.keyDown(stage, { key })).toBe(false)
    expect(canvas()).toHaveAttribute('data-preset', milkdropPreset(0).id)
    fireEvent.keyDown(stage, { key: ']' })
    const caption = screen.getByText(milkdropPreset(1).name)
    expect(caption.parentElement).toHaveTextContent(milkdropPreset(1).author)
    act(() => vi.advanceTimersByTime(3000))
    expect(caption.parentElement).toHaveClass('opacity-0')
    expect(fireEvent.keyDown(stage, { key: 'r' })).toBe(false)
    expect(canvas()).not.toHaveAttribute('data-preset', milkdropPreset(1).id)
    fireEvent.keyDown(stage, { key: 'v' })
    expect(fireEvent.keyDown(stage, { key: 'r' })).toBe(true)
    expect(canvas()).toBeNull()
  })

  it('keeps requested lyrics when idle, restores full brightness without them and wakes on touch', () => {
    nowPlaying()
    fireEvent.keyDown(button('Close Now Playing'), { key: 'v' })
    fireEvent.click(button('Full screen'))
    const stage = screen.getByLabelText('Full screen player')
    expect(fireEvent.keyDown(stage, { key: 'l' })).toBe(false)
    act(() => vi.advanceTimersByTime(LEAN_BACK_IDLE_MS))
    expect(stage).toHaveAttribute('data-idle')
    expect(screen.getByRole('listbox', { name: 'Lyrics' })).toBeVisible()
    expect(Number(canvas()?.getAttribute('data-dim'))).toBeGreaterThan(0)
    fireEvent.keyDown(stage, { key: 'l' })
    expect(screen.queryByRole('listbox')).toBeNull()
    act(() => vi.advanceTimersByTime(LEAN_BACK_IDLE_MS))
    expect(canvas()).toHaveAttribute('data-dim', '0')
    fireEvent.touchStart(stage)
    expect(stage).not.toHaveAttribute('data-idle')
  })

  it('keeps the artwork menu awake and reserves its letters', async () => {
    nowPlaying()
    fireEvent.click(button('Show visualizer'))
    fireEvent.click(button('Full screen'))
    const stage = screen.getByLabelText('Full screen player')
    const picker = button('Album artwork')
    fireEvent.keyDown(picker, { key: 'ArrowDown' })
    const choices = await screen.findAllByRole('menuitemradio')
    expect(choices).toHaveLength(3)
    act(() => vi.advanceTimersByTime(LEAN_BACK_IDLE_MS * 2))
    expect(stage).not.toHaveAttribute('data-idle')
    fireEvent.keyDown(choices[0]!, { key: 'v' })
    expect(canvas()).toBeInTheDocument()
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Centered' }))
    await act(() => vi.advanceTimersByTimeAsync(50))
    expect(picker).toHaveFocus()
  })

  it('shares Liquid and artwork between Now Playing and full screen without requesting full screen on V', async () => {
    nowPlaying()
    fireEvent.keyDown(button('Close Now Playing'), { key: 'v' })
    expect(screen.queryByLabelText('Full screen player')).toBeNull()
    expect(document.querySelector('.now-playing-art')).toBeNull()
    expect(canvas()).toBeInTheDocument()
    const place = async (name: string) => {
      fireEvent.keyDown(button('Album artwork'), { key: 'ArrowDown' })
      fireEvent.click(await screen.findByRole('menuitemradio', { name }))
      await act(() => vi.advanceTimersByTimeAsync(50))
    }
    const original = canvas()
    await place('Centered')
    expect(document.querySelector('.now-playing-art img')).not.toBeNull()
    fireEvent.click(button('Full screen'))
    const stage = screen.getByLabelText('Full screen player')
    expect(canvas()).toBe(original)
    expect(stage.querySelector('img')).not.toBeNull()
    expect(screen.getByRole('slider', { name: 'Volume' })).toBeInTheDocument()
    await place('Compact')
    expect(stage).toHaveAttribute('data-compact-cover')
    const compactTitle = screen.getByRole('heading', { name: 'Night Swimming' })
    expect(compactTitle.closest('.now-playing-track')?.querySelector('img')).not.toBeNull()
    expect(compactTitle.closest('.now-playing-track')?.textContent).toContain(track('night-swimming').artistCredit)
    act(() => vi.advanceTimersByTime(LEAN_BACK_IDLE_MS))
    expect(stage).toHaveAttribute('data-idle')
    expect(compactTitle).toBeVisible()
    expect(stage.querySelector('img')).not.toBeNull()
    fireEvent.click(button('Exit full screen'))
    expect(document.querySelector('.now-playing-track img')).not.toBeNull()
    expect(document.querySelectorAll('canvas[data-visualizer]')).toHaveLength(1)
    await place('Hidden')
    expect(stage).not.toHaveAttribute('data-compact-cover')
    expect(document.querySelector('.now-playing-track img')).toBeNull()
    fireEvent.click(button('Hide visualizer'))
    expect(canvas()).toBeNull()
    expect(backdrop()).toBeInTheDocument()
  })

  it('keeps the chosen artwork layout independent of the visualizer', async () => {
    nowPlaying()
    fireEvent.keyDown(button('Album artwork'), { key: 'ArrowDown' })
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Hidden' }))
    await act(() => vi.advanceTimersByTimeAsync(50))
    expect(document.querySelector('.now-playing-art')).toBeNull()
    expect(canvas()).toBeNull()
    fireEvent.click(button('Show visualizer'))
    fireEvent.click(button('Hide visualizer'))
    expect(document.querySelector('.now-playing-art')).toBeNull()
    fireEvent.keyDown(button('Album artwork'), { key: 'ArrowDown' })
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Centered' }))
    await act(() => vi.advanceTimersByTimeAsync(50))
    fireEvent.click(button('Show visualizer'))
    expect(document.querySelector('.now-playing-art img')).not.toBeNull()
  })

  it('keeps a phone\'s toolbar for the source, with the display choices in the song\'s menu', async () => {
    const media = window.matchMedia
    vi.spyOn(window, 'matchMedia').mockImplementation(query => query === '(width < 48rem)' ? { ...media(query), matches: true } : media(query))
    nowPlaying()
    for (const name of ['Show visualizer', 'Visualizer mode', 'Album artwork', 'Full screen']) expect(screen.queryByRole('button', { name })).toBeNull()
    const menu = async () => {
      fireEvent.keyDown(button('More options for Night Swimming'), { key: 'ArrowDown' })
      return screen.findByRole('menuitem', { name: 'Visualizer' })
    }
    const choose = async (name: string, role = 'menuitemradio') => {
      fireEvent.keyDown(await menu(), { key: 'ArrowRight' })
      fireEvent.click(await screen.findByRole(role, { name }))
      await act(() => vi.advanceTimersByTimeAsync(50))
    }
    await choose('MilkDrop')
    expect(canvas()).toHaveAttribute('data-mode', 'milkdrop')
    await choose('MilkDrop presets', 'menuitem')
    expect(screen.getByRole('dialog', { name: 'Visualizer settings' })).toBeVisible()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    await act(() => vi.advanceTimersByTimeAsync(50))
    expect(button('More options for Night Swimming')).toHaveFocus()
    await choose('Off')
    expect(canvas()).toBeNull()

    await menu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Full screen' }))
    await act(() => vi.advanceTimersByTimeAsync(50))
    fireEvent.click(button('Exit full screen'))
    expect(screen.queryByLabelText('Full screen player')).toBeNull()
  })

  it('groups the caption with TV artwork and resizes the queue with the screen', () => {
    const media = window.matchMedia
    vi.spyOn(window, 'matchMedia').mockImplementation(query =>
      ['(width >= 64rem)', '(height >= 40rem)'].includes(query) ? { ...media(query), matches: true } : media(query))
    vi.stubGlobal('innerWidth', 1920)
    vi.stubGlobal('innerHeight', 1080)
    nowPlaying()
    fireEvent.click(button('Full screen'))
    const stage = screen.getByLabelText('Full screen player')
    expect(stage.querySelector('.now-playing-album h2')).toHaveTextContent('Night Swimming')
    fireEvent.keyDown(stage, { key: 'q' })
    const queue = screen.getByRole('region', { name: 'Playback queue' })
    expect(queue.style.getPropertyValue('--queue-row')).toBe('97px')
    vi.stubGlobal('innerHeight', 800)
    fireEvent.resize(window)
    expect(queue.style.getPropertyValue('--queue-row')).toBe('72px')
    fireEvent.click(button('Exit full screen'))
    expect(document.querySelector('.now-playing-controls h2')).toHaveTextContent('Night Swimming')
    expect(queue.style.getPropertyValue('--queue-row')).toBe('48px')
  })

  it('keeps the large cover for an existing Liquid backdrop', () => {
    localStorage.setItem('squirmy.visualizer.backdrop', 'aura')
    nowPlaying()
    expect(canvas()).toBeInTheDocument()
    expect(document.querySelector('.now-playing-art img')).not.toBeNull()
  })
})
