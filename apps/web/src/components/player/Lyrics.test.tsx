import type { Lyrics } from '@squirmy/contracts'
import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { memo, Profiler, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { lineLook, resumeFollowMs } from '@/lib/lyrics'
import { PlayerContext, PositionClock, PositionContext, type Player } from '@/player/player-context'
import { renderWithApp } from '@/test/render'
import { LyricsPane } from './Lyrics'

const synced: Lyrics = { trackId: '00000000-0000-4000-8300-000000000002', synced: '[00:01.00]One\n[00:02.00]Two\n[00:03.00]Three', plain: null, instrumental: false, source: 'LRCLIB',
  lines: [{ startMs: 1000, text: 'One' }, { startMs: 2000, text: 'Two' }, { startMs: 3000, text: 'Three' }] }
const plain: Lyrics = { trackId: '00000000-0000-4000-8300-000000000001', synced: null, plain: 'Paper boats\nOn the water', instrumental: false, source: 'LRCLIB', lines: [] }

describe('LyricsPane', () => {
  it('says the lyrics are loading, not that there are none, while they are on their way', () => {
    renderWithApp(<LyricsPane lyrics={null} status="loading" onSeek={vi.fn()} />)
    expect(screen.getByRole('status', { name: 'Loading lyrics' })).toBeInTheDocument()
    expect(screen.queryByText('No lyrics for this song')).toBeNull()
  })

  it('offers a retry when they did not load', async () => {
    const onRetry = vi.fn()
    renderWithApp(<LyricsPane lyrics={null} status="failed" onRetry={onRetry} onSeek={vi.fn()} />)
    expect(screen.getByRole('alert')).toHaveTextContent('The lyrics did not load')
    expect(screen.queryByText('No lyrics for this song')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(onRetry).toHaveBeenCalledOnce()
  })

  it('says there are none only once the server said so', () => {
    renderWithApp(<LyricsPane lyrics={null} status="none" onSeek={vi.fn()} />)
    expect(screen.getByRole('heading', { name: 'No lyrics for this song' })).toBeInTheDocument()
  })

  it('shows them once they came', () => {
    renderWithApp(<LyricsPane lyrics={plain} status="ready" onSeek={vi.fn()} />)
    expect(screen.getByText(/Paper boats/)).toBeInTheDocument()
    expect(screen.getByText('Lyrics from LRCLIB')).toBeInTheDocument()
  })

  it('shows an instrumental gap as a line of its own, sung while the break lasts', () => {
    const gapped: Lyrics = { ...synced, lines: [{ startMs: 1000, text: 'One' }, { startMs: 2000, text: '' }, { startMs: 3000, text: 'Three' }] }
    renderWithApp(<PositionContext.Provider value={new PositionClock(() => 2500)}><LyricsPane lyrics={gapped} status="ready" onSeek={vi.fn()} /></PositionContext.Provider>)
    expect(screen.getByRole('option', { name: '♪' })).toHaveAttribute('aria-selected', 'true')
  })

  it('holds the first line at the middle of the pane before it is sung', () => {
    const reveal = vi.spyOn(Element.prototype, 'scrollIntoView')
    try {
      renderWithApp(<PositionContext.Provider value={new PositionClock(() => 0)}><LyricsPane lyrics={synced} status="ready" onSeek={vi.fn()} /></PositionContext.Provider>)
      expect(reveal.mock.contexts.at(-1)).toBe(screen.getByRole('option', { name: 'One' }))
      expect(reveal).toHaveBeenLastCalledWith(expect.objectContaining({ block: 'center' }))
    } finally {
      reveal.mockRestore()
    }
  })

  it('is one stop for Tab, moved through with the arrow keys, and seeks with Enter', async () => {
    const onSeek = vi.fn()
    renderWithApp(<><button type="button">Before</button><LyricsPane lyrics={synced} status="ready" onSeek={onSeek} /><button type="button">After</button></>)
    const list = screen.getByRole('listbox', { name: 'Lyrics' })
    expect(screen.getAllByRole('option')).toHaveLength(3)
    screen.getByRole('button', { name: 'Before' }).focus()
    await userEvent.tab()
    // Tab comes to the line playing, or the first.
    const playing = screen.getAllByRole('option').find(option => option.getAttribute('aria-selected') === 'true') ?? screen.getByRole('option', { name: 'One' })
    expect(document.activeElement).toBe(playing)
    await userEvent.keyboard('{Home}{ArrowDown}{ArrowDown}')
    expect(document.activeElement).toBe(screen.getByRole('option', { name: 'Three' }))
    await userEvent.keyboard('{Enter}')
    expect(onSeek).toHaveBeenLastCalledWith(3000)
    await userEvent.keyboard('{ArrowUp}')
    expect(document.activeElement).toBe(screen.getByRole('option', { name: 'Two' }))
    // One more Tab leaves the lyrics, whatever line the keyboard was on.
    await userEvent.tab()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'After' }))
    expect(list).toBeInTheDocument()
  })

  it('dims and blurs the lines more the farther they are from the sung one, and sharpens them all while a reader scrolls', () => {
    vi.useFakeTimers()
    try {
      renderWithApp(<LyricsPane lyrics={synced} status="ready" onSeek={vi.fn()} />)
      const options = screen.getAllByRole('option')
      const sung = options.findIndex(option => option.getAttribute('aria-selected') === 'true')
      // Every line takes its look from how far it is from the sung one (before the first, from just above it).
      for (const [index, option] of options.entries()) {
        const look = lineLook(index - sung, false)
        expect(option.style.getPropertyValue('--lyric-blur')).toBe(`${look.blur}px`)
        expect(option.style.getPropertyValue('--lyric-opacity')).toBe(String(look.opacity))
      }
      const two = screen.getByRole('option', { name: 'Two' })
      const resting = two.style.getPropertyValue('--lyric-blur')
      fireEvent.wheel(screen.getByRole('listbox', { name: 'Lyrics' }), { deltaY: 40 })
      expect(two.style.getPropertyValue('--lyric-blur')).toBe('0px')
      expect(two.style.getPropertyValue('--lyric-opacity')).toBe('0.62')
      expect(two.className).not.toContain('filter:blur')
      expect(options.every(option => option.style.getPropertyValue('--lyric-blur') === '0px')).toBe(true)
      act(() => vi.advanceTimersByTime(resumeFollowMs))
      expect(two.style.getPropertyValue('--lyric-blur')).toBe(resting)
    } finally {
      vi.useRealTimers()
    }
  })

  it('resets keyboard cursor and keeps a valid tab stop when a shorter track starts', async () => {
    const onSeek = vi.fn()
    const clock = new PositionClock(() => 0)
    const view = (lyrics: Lyrics) => (
      <PositionContext value={clock}>
        <button type="button">Before</button>
        <LyricsPane lyrics={lyrics} status="ready" onSeek={onSeek} />
        <button type="button">After</button>
      </PositionContext>
    )
    const { rerender } = render(view(long))
    screen.getByRole('button', { name: 'Before' }).focus()
    await userEvent.tab()
    await userEvent.keyboard('{End}')
    expect(document.activeElement).toBe(screen.getByRole('option', { name: 'Line 40' }))

    rerender(view(synced))
    const options = screen.getAllByRole('option')
    expect(options).toHaveLength(3)
    expect(options.filter(option => option.tabIndex === 0)).toHaveLength(1)

    // Pressing Enter or Space on the listbox must not throw and must seek to a valid line.
    const list = screen.getByRole('listbox', { name: 'Lyrics' })
    fireEvent.keyDown(list, { key: 'Enter' })
    expect(onSeek).toHaveBeenLastCalledWith(1000)
    fireEvent.keyDown(list, { key: ' ' })
    expect(onSeek).toHaveBeenLastCalledWith(1000)

    // Keyboard navigation still reaches the listbox with Tab.
    screen.getByRole('button', { name: 'Before' }).focus()
    await userEvent.tab()
    expect(document.activeElement).toBe(screen.getByRole('option', { name: 'One' }))
  })

  it('clears manual scrolling immediately when a synced line is clicked to seek', () => {
    vi.useFakeTimers()
    try {
      const onSeek = vi.fn()
      renderWithApp(<LyricsPane lyrics={synced} status="ready" onSeek={onSeek} />)
      const two = screen.getByRole('option', { name: 'Two' })
      const three = screen.getByRole('option', { name: 'Three' })
      const resting = three.style.getPropertyValue('--lyric-blur')
      fireEvent.wheel(screen.getByRole('listbox', { name: 'Lyrics' }), { deltaY: 40 })
      expect(three.style.getPropertyValue('--lyric-blur')).toBe('0px')

      fireEvent.click(two)
      expect(onSeek).toHaveBeenCalledWith(2000)
      // Clicking restores normal blur immediately instead of waiting out the scroll timeout.
      expect(three.style.getPropertyValue('--lyric-blur')).toBe(resting)

      // A subsequent manual scroll is not cancelled early by the cleared timer.
      vi.advanceTimersByTime(resumeFollowMs - 500)
      fireEvent.wheel(screen.getByRole('listbox', { name: 'Lyrics' }), { deltaY: 40 })
      expect(three.style.getPropertyValue('--lyric-blur')).toBe('0px')
      act(() => vi.advanceTimersByTime(500))
      expect(three.style.getPropertyValue('--lyric-blur')).toBe('0px')
      act(() => vi.advanceTimersByTime(resumeFollowMs))
      expect(three.style.getPropertyValue('--lyric-blur')).toBe(resting)
    } finally {
      vi.useRealTimers()
    }
  })

  it('resets scrollTop to 0 when plain lyrics change to a new track', () => {
    const nextPlain: Lyrics = { ...plain, trackId: '00000000-0000-4000-8300-000000000009', plain: 'Second song\nPlain words' }
    const clock = new PositionClock(() => 0)
    const view = (lyrics: Lyrics) => <PositionContext value={clock}><LyricsPane lyrics={lyrics} status="ready" onSeek={vi.fn()} /></PositionContext>
    const { rerender } = render(view(plain))
    const scroller = screen.getByText(/Paper boats/).parentElement!
    scroller.scrollTop = 240
    expect(scroller.scrollTop).toBe(240)

    rerender(view(nextPlain))
    expect(screen.getByText(/Second song/).parentElement).toBe(scroller)
    expect(scroller.scrollTop).toBe(0)
  })
})

const long: Lyrics = { ...synced, lines: Array.from({ length: 40 }, (_, index) => ({ startMs: 1000 * (index + 1), text: `Line ${index + 1}` })) }

describe('LyricsPane in a tall window', () => {
  it('blurs lines within the visible window around the sung line and defers far off-screen lines', () => {
    let at = 0
    const clock = new PositionClock(() => at)
    renderWithApp(<PositionContext value={clock}><LyricsPane lyrics={long} status="ready" onSeek={vi.fn()} /></PositionContext>)
    const options = screen.getAllByRole('option')
    const hasBlur = (option: HTMLElement) => option.className.includes('[filter:blur(var(--lyric-blur))]')
    const hasContentVis = (option: HTMLElement) => option.className.includes('[content-visibility:auto]')
    // Before the first line, the window around line 0 is blurred while distant lines skip blur and use content-visibility.
    expect(hasBlur(options[0]!)).toBe(true)
    expect(hasBlur(options[8]!)).toBe(true)
    expect(hasBlur(options[9]!)).toBe(false)
    expect(hasContentVis(options[8]!)).toBe(false)
    expect(hasContentVis(options[39]!)).toBe(true)
    for (const sung of [0, 20, 39]) {
      at = long.lines[sung]!.startMs
      act(() => clock.sync())
      expect(options[sung]!.style.getPropertyValue('--lyric-blur')).toBe('0px')
      for (const [index, option] of options.entries()) {
        const near = Math.abs(index - sung) <= 8
        expect(hasBlur(option)).toBe(near && index !== sung)
        expect(hasContentVis(option)).toBe(!near)
      }
    }
  })
})

describe('following the song', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  /** Every time the list is put somewhere: the line brought to the middle, gliding (`smooth`) or at once (`auto`). */
  function watch() {
    const moves: string[] = []
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element, options) {
      moves.push(`${this.textContent} ${(options as ScrollIntoViewOptions).behavior}`)
    })
    const sizes: (() => void)[] = []
    vi.stubGlobal('ResizeObserver', class {
      private readonly callback: ResizeObserverCallback
      constructor(callback: ResizeObserverCallback) { this.callback = callback }
      observe() { sizes.push(() => this.callback([], this as unknown as ResizeObserver)) }
      unobserve() {}
      disconnect() {}
    })
    let at = 0
    const clock = new PositionClock(() => at)
    const seek = (ms: number) => { at = ms; act(() => clock.sync()) }
    const pane = (lyrics: Lyrics) => <PositionContext value={clock}><LyricsPane lyrics={lyrics} status="ready" onSeek={vi.fn()} /></PositionContext>
    return { moves, seek, pane, resize: () => act(() => sizes.forEach(report => report())) }
  }

  it('glides from line to line, and back to the first from far down after a seek to before it', () => {
    const { moves, seek, pane } = watch()
    render(pane(long))
    expect(moves).toEqual(['Line 1 auto'])
    seek(21_000)
    expect(moves.at(-1)).toBe('Line 21 smooth')
    seek(500)
    expect(moves.at(-1)).toBe('Line 1 smooth')
  })

  it('puts the next song\'s first line in place at once', () => {
    const { moves, seek, pane } = watch()
    const { rerender } = render(pane(long))
    seek(30_000)
    seek(0)
    moves.length = 0
    rerender(pane({ ...synced, trackId: '00000000-0000-4000-8300-000000000003' }))
    expect(moves).toEqual(['One auto'])
  })

  it('puts the sung line back in place at once when the window changes size', () => {
    const { moves, seek, pane, resize } = watch()
    render(pane(long))
    seek(21_000)
    moves.length = 0
    const scroller = screen.getByRole('listbox', { name: 'Lyrics' }).parentElement!
    Object.defineProperty(scroller, 'clientHeight', { value: 900, configurable: true })
    resize()
    expect(moves).toEqual(['Line 21 auto'])
    // A report of the size it already has moves nothing.
    resize()
    expect(moves).toEqual(['Line 21 auto'])
    seek(22_000)
    expect(moves.at(-1)).toBe('Line 22 smooth')
  })

  it('leaves the list where a reader put it through a resize', () => {
    const { moves, seek, pane, resize } = watch()
    render(pane(long))
    seek(21_000)
    const list = screen.getByRole('listbox', { name: 'Lyrics' })
    fireEvent.wheel(list, { deltaY: 40 })
    moves.length = 0
    Object.defineProperty(list.parentElement!, 'clientHeight', { value: 500, configurable: true })
    resize()
    seek(22_000)
    expect(moves).toEqual([])
  })
})

describe('word-timed lyrics', () => {
  const words: Lyrics = {
    ...synced,
    synced: '[00:01.00]Paper boats\n[00:03.00]Ichi ni san',
    lines: [
      { startMs: 1000, text: 'Paper boats', words: [{ startMs: 1000, endMs: 1400, text: 'Paper ' }, { startMs: 1400, endMs: 2000, text: 'boats' }] },
      { startMs: 3000, text: 'Ichi ni san', translation: 'One two three' },
    ],
  }

  it('lights the sung line word by word as the clock moves, without rendering again', () => {
    let at = 1200
    const clock = new PositionClock(() => at)
    renderWithApp(<PositionContext.Provider value={clock}><LyricsPane lyrics={words} status="ready" onSeek={vi.fn()} /></PositionContext.Provider>)
    const paper = screen.getByText('Paper')
    const boats = screen.getByText('boats')
    expect(paper.style.getPropertyValue('--sung')).toBe('0.500')
    expect(boats.style.getPropertyValue('--sung')).toBe('0')
    at = 1700
    act(() => clock.sync())
    expect(paper.style.getPropertyValue('--sung')).toBe('1')
    expect(boats.style.getPropertyValue('--sung')).toBe('0.500')
    expect(screen.getByRole('option', { name: 'Paper boats' })).toHaveAttribute('aria-selected', 'true')
  })

  it('shows a line\'s translation under it, and lines without word times as text', () => {
    const clock = new PositionClock(() => 3500)
    renderWithApp(<PositionContext.Provider value={clock}><LyricsPane lyrics={words} status="ready" onSeek={vi.fn()} /></PositionContext.Provider>)
    expect(screen.getByRole('option', { name: 'Ichi ni san One two three' })).toHaveAttribute('aria-selected', 'true')
    // Only the sung line is split into words.
    expect(screen.getByRole('option', { name: 'Paper boats' }).querySelector('.lyric-word')).toBeNull()
  })

  it('stops following while hidden and catches up when shown', () => {
    let at = 1200
    const clock = new PositionClock(() => at)
    const onSeek = vi.fn()
    const pane = (visible: boolean) => <PositionContext value={clock}><LyricsPane lyrics={words} status="ready" onSeek={onSeek} visible={visible} /></PositionContext>
    const { rerender } = render(pane(true))
    const paper = screen.getByText('Paper')
    expect(paper.style.getPropertyValue('--sung')).toBe('0.500')
    rerender(pane(false))
    at = 3500
    act(() => clock.sync())
    expect(paper.style.getPropertyValue('--sung')).toBe('0.500')
    expect(screen.getByRole('option', { name: 'Paper boats' })).toHaveAttribute('aria-selected', 'true')
    rerender(pane(true))
    expect(screen.getByRole('option', { name: 'Ichi ni san One two three' })).toHaveAttribute('aria-selected', 'true')
  })
})

describe('lineLook', () => {
  it('keeps the sung line bright and sharp, and blurs the rest by distance up to a limit', () => {
    expect(lineLook(0, false)).toEqual({ opacity: 1, blur: 0 })
    expect(lineLook(-1, false).blur).toBeCloseTo(1.1)
    expect(lineLook(3, false).blur).toBeCloseTo(3.3)
    expect(lineLook(6, false).blur).toBe(5.5)
    expect(lineLook(40, false)).toEqual({ opacity: 0.3, blur: 5.5 })
    expect(lineLook(4, true)).toEqual({ opacity: 0.62, blur: 0 })
  })
})

describe('LyricsPane memoization and PlayerContext isolation', () => {
  it('skips re-rendering on PlayerContext updates when lyrics are present, and falls back when lyrics are null', async () => {
    const onSeek = vi.fn()
    const retryLyrics = vi.fn()
    let renders = 0
    const IsolatedLyrics = memo(function IsolatedLyrics({ withLyrics }: { withLyrics: boolean }) {
      return (
        <Profiler id="lyrics" onRender={() => { renders += 1 }}>
          <LyricsPane lyrics={withLyrics ? synced : null} onSeek={onSeek} />
        </Profiler>
      )
    })
    function Harness({ withLyrics }: { withLyrics: boolean }) {
      const [volume, setVolume] = useState(0.5)
      const fakePlayer = {
        state: { volume, lyricsStatus: 'failed' as const, retryLyrics },
        controls: { seek: onSeek },
      } as unknown as Player
      return (
        <PlayerContext value={fakePlayer}>
          <button type="button" onClick={() => setVolume(v => Number((v + 0.1).toFixed(2)))}>Bump volume</button>
          <IsolatedLyrics withLyrics={withLyrics} />
        </PlayerContext>
      )
    }

    const { rerender } = render(<Harness withLyrics={true} />)
    renders = 0
    for (let i = 0; i < 10; i += 1) fireEvent.click(screen.getByRole('button', { name: 'Bump volume' }))
    expect(renders).toBe(0)

    // When lyrics are null and status is omitted, fallback still reads PlayerContext status and retry handler.
    rerender(<Harness withLyrics={false} />)
    expect(screen.getByRole('alert')).toHaveTextContent('The lyrics did not load')
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(retryLyrics).toHaveBeenCalledOnce()
  })
})

