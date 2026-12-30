import { useState } from 'react'
import { act, fireEvent, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { track } from '@/fixtures/catalog'
import { FetchStatusStore } from '@/player/fetch-status'
import { OnDemandContext } from '@/player/on-demand-context'
import type { QueueItem } from '@/player/player-context'
import { renderWithApp } from '@/test/render'
import { type Player, type PlayerControls, type PlayerState } from '@/player/player-context'
import { LOADING_SPINNER_DELAY_MS } from '@/player/use-still-loading'
import { QueueContent, SortableQueue } from './Queue'

const items: QueueItem[] = ['soft-signal', 'amber', 'passing-glass'].map((slug, index) => {
  const item = track(slug)
  return { track: item, entry: { id: `e${index}`, trackId: item.id, albumId: null, durationMs: item.durationMs, state: 'ready' } }
})

function renderQueue() {
  const handlers = { onMove: vi.fn(), onRemove: vi.fn(), onPlay: vi.fn() }
  renderWithApp(<SortableQueue items={items} {...handlers} />)
  return handlers
}

describe('SortableQueue', () => {
  it('keeps the full queue in the list semantics while mounting only a window', () => {
    const entries = Array.from({ length: 5000 }, (_, index) => ({
      ...items[0], entry: { ...items[0].entry, id: `queue-${index}` },
    }))
    const onMove = vi.fn()
    renderWithApp(<SortableQueue items={entries} onMove={onMove} onRemove={vi.fn()} onPlay={vi.fn()} />)
    const rows = screen.getAllByRole('listitem')
    expect(rows.length).toBeLessThan(50)
    expect(rows[0]).toHaveAttribute('aria-setsize', '5000')
    expect(rows[0]).toHaveAttribute('aria-posinset', '1')
    fireEvent.keyDown(rows[0].querySelector('button')!, { key: 'ArrowDown' })
    expect(onMove).toHaveBeenCalledWith('queue-0', 1)
  })

  it('moves an entry with the arrow keys on its song button', () => {
    const { onMove } = renderQueue()
    fireEvent.keyDown(screen.getByRole('button', { name: 'Play Amber' }), { key: 'ArrowDown' })
    expect(onMove).toHaveBeenCalledWith('e1', 2)
    fireEvent.keyDown(screen.getByRole('button', { name: 'Play Amber' }), { key: 'ArrowUp' })
    expect(onMove).toHaveBeenLastCalledWith('e1', 0)
    expect(screen.getByText('Amber moved to position 1 of 3')).toBeInTheDocument()
  })

  it('can remove the exact entry from its menu when the narrow queue hides the shortcut', async () => {
    const { onRemove, onPlay } = renderQueue()
    await userEvent.click(screen.getByRole('button', { name: 'More options for Amber' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Remove from queue' }))
    expect(onRemove).toHaveBeenCalledExactlyOnceWith('e1')
    expect(onPlay).not.toHaveBeenCalled()
  })

  it('does not move past either end', () => {
    const { onMove } = renderQueue()
    fireEvent.keyDown(screen.getByRole('button', { name: 'Play Soft Signal' }), { key: 'ArrowUp' })
    fireEvent.keyDown(screen.getByRole('button', { name: 'Play Passing Glass' }), { key: 'ArrowDown' })
    expect(onMove).not.toHaveBeenCalled()
  })

  it('drags the song row and suppresses the click that would play it', () => {
    const { onMove, onPlay } = renderQueue()
    const row = screen.getByRole('button', { name: 'Play Soft Signal' })
    fireEvent.pointerDown(row, { button: 0, clientY: 100, pointerId: 1 })
    fireEvent.pointerMove(row, { clientY: 100 + 48 * 2, pointerId: 1 })
    fireEvent.pointerUp(row, { pointerId: 1 })
    fireEvent.click(row, { detail: 1 })
    expect(onMove).toHaveBeenCalledWith('e0', 2)
    expect(onPlay).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: /Reorder/ })).toBeNull()
  })

  it('still plays when a pointer clicks without dragging', () => {
    const { onMove, onPlay } = renderQueue()
    const row = screen.getByRole('button', { name: 'Play Amber' })
    fireEvent.pointerDown(row, { button: 0, clientY: 100, pointerId: 1 })
    fireEvent.pointerMove(row, { clientY: 102, pointerId: 1 })
    fireEvent.pointerUp(row, { pointerId: 1 })
    fireEvent.click(row, { detail: 1 })
    expect(onMove).not.toHaveBeenCalled()
    expect(onPlay).toHaveBeenCalledWith('e1')
  })

  it('starts a touch drag after holding, but lets an ordinary swipe scroll', () => {
    vi.useFakeTimers()
    try {
      const { onMove } = renderQueue()
      const row = screen.getByRole('button', { name: 'Play Soft Signal' })
      const down = () => fireEvent.pointerDown(row, { button: 0, clientY: 100, pointerId: 1, pointerType: 'touch' })
      const swipe = () => fireEvent.pointerMove(row, { clientY: 148, pointerId: 1, pointerType: 'touch' })
      const up = () => fireEvent.pointerUp(row, { pointerId: 1, pointerType: 'touch' })
      down()
      swipe()
      act(() => vi.advanceTimersByTime(360))
      up()
      expect(onMove).not.toHaveBeenCalled()
      down()
      act(() => vi.advanceTimersByTime(360))
      swipe()
      up()
      expect(onMove).toHaveBeenCalledWith('e0', 1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('has the heart on every song, saved or not', () => {
    const mixed = items.map((item, index) => ({ ...item, track: { ...item.track, liked: index === 0 } }))
    renderWithApp(<SortableQueue items={mixed} onMove={vi.fn()} onRemove={vi.fn()} onPlay={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Remove Soft Signal from library' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save Amber to library' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save Passing Glass to library' })).toBeInTheDocument()
  })

  it('removes and plays entries', async () => {
    const { onRemove, onPlay } = renderQueue()
    await userEvent.click(screen.getByRole('button', { name: 'Remove Amber from queue' }))
    await userEvent.click(screen.getByRole('button', { name: 'Play Passing Glass' }))
    expect(onRemove).toHaveBeenCalledWith('e1')
    expect(onPlay).toHaveBeenCalledWith('e2')
  })

  it('marks upcoming songs that wait to be fetched, for a requester only', () => {
    const waiting = items.map(item => ({ ...item, track: { ...item.track, availability: 'on_demand' as const }, entry: { ...item.entry, state: 'preparing' as const } }))
    const fetches = new FetchStatusStore()
    const queue = <SortableQueue items={waiting} onMove={vi.fn()} onRemove={vi.fn()} onPlay={vi.fn()} />
    const { unmount } = renderWithApp(<OnDemandContext value={{ viewer: { role: 'member', canAcquire: false }, fetches }}>{queue}</OnDemandContext>)
    expect(screen.queryByRole('img', { name: 'Not on this server yet' })).toBeNull()
    unmount()
    renderWithApp(<OnDemandContext value={{ viewer: { role: 'member', canAcquire: true }, fetches }}>{queue}</OnDemandContext>)
    expect(screen.getAllByRole('img', { name: 'Not on this server yet' })).toHaveLength(items.length)
    act(() => fetches.update({ type: 'acquisition.updated', jobId: 'job', trackId: waiting[1]!.track.id, status: 'downloading' }))
    expect(screen.getByText('Getting')).toBeInTheDocument()
    expect(screen.getAllByRole('img', { name: 'Not on this server yet' })).toHaveLength(items.length - 1)
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByText(/preparing|on demand/i)).toBeNull()
    expect(screen.getByRole('button', { name: 'Play Amber' })).toHaveTextContent('Amber')
  })

  it('has no mark for a song whose file arrived after it was queued', () => {
    const arrived = items.map(item => ({ ...item, track: { ...item.track, availability: 'on_demand' as const }, entry: { ...item.entry, state: 'ready' as const } }))
    renderWithApp(<OnDemandContext value={{ viewer: { role: 'member', canAcquire: true } }}><SortableQueue items={arrived} onMove={vi.fn()} onRemove={vi.fn()} onPlay={vi.fn()} /></OnDemandContext>)
    expect(screen.queryByRole('img', { name: 'Not on this server yet' })).toBeNull()
  })

  it('grays out a song that could not be had and says “Not available”', () => {
    const failed = items.map((item, index) => (index === 1 ? { ...item, entry: { ...item.entry, state: 'failed' as const } } : item))
    renderWithApp(<SortableQueue items={failed} onMove={vi.fn()} onRemove={vi.fn()} onPlay={vi.fn()} />)
    expect(screen.queryByRole('button', { name: 'Play Amber' })).toBeNull()
    expect(screen.getByText('Not available')).toBeInTheDocument()
    expect(screen.getByText('Amber')).toHaveClass('text-muted-foreground')
  })
})

describe('QueueContent', () => {
  it('keeps history artwork and titles opaque', () => {
    const state = { current: null, playing: false, waiting: false, manual: [], queue: [], history: items, previous: [], autoplayQueue: [], autoplay: false, shuffle: false, repeat: 'off' } as unknown as PlayerState
    const player = { state, controls: new Proxy({}, { get: () => vi.fn() }) as PlayerControls } satisfies Player
    renderWithApp(<QueueContent player={player} />)
    expect(document.querySelector('.queue-row-cover')).not.toHaveClass('opacity-60')
    const title = screen.getByText('Amber')
    for (let node: HTMLElement | null = title; node; node = node.parentElement) expect(node.className).not.toMatch(/(^|\s)opacity-/)
  })

  const queueState = (overrides: Partial<PlayerState>) => ({
    current: null, playing: false, waiting: false, manual: [], queue: [], history: [], previous: [], autoplayQueue: [], autoplay: false, shuffle: false, repeat: 'off', context: null, outage: null, ...overrides,
  }) as unknown as PlayerState
  const render = (state: PlayerState, props: { modes?: boolean } = {}) => {
    const controls = new Proxy({}, { get: () => vi.fn() }) as PlayerControls
    renderWithApp(<QueueContent player={{ state, controls }} {...props} />)
  }

  it('lists the history, previous songs in this cycle, the song playing, the songs queued by hand, the rest and autoplay', () => {
    const [first, second, third] = items
    render(queueState({
      context: { type: 'album', id: 'a1', title: 'Night Drives' },
      history: [first],
      previous: [{ ...second, entry: { ...second.entry, id: 'p0' } }],
      current: third,
      manual: [{ ...second, entry: { ...second.entry, id: 'm0' } }],
      queue: [{ ...first, entry: { ...first.entry, id: 'q0' } }],
    }))
    const headings = screen.getAllByRole('heading').map(heading => heading.textContent)
    expect(headings).toEqual(['Queue', 'History', 'Previous from: Night Drives', 'Next in queue', 'Next from: Night Drives', 'Autoplay'])
    const titles = screen.getAllByText(/^(Soft Signal|Amber|Passing Glass)$/).map(node => node.textContent)
    expect(titles).toEqual(['Soft Signal', 'Amber', 'Passing Glass', 'Amber', 'Soft Signal'])
    const history = screen.getByRole('heading', { name: 'History' })
    const previous = screen.getByRole('heading', { name: 'Previous from: Night Drives' })
    const playing = screen.getByRole('region', { name: 'Now playing' })
    expect(history.compareDocumentPosition(previous) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(previous.compareDocumentPosition(playing) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('plays an entry clicked under Previous from by its entry id', () => {
    const playEntry = vi.fn()
    const [first, second] = items
    const controls = new Proxy({}, { get: (_, key) => (key === 'playEntry' ? playEntry : vi.fn()) }) as PlayerControls
    renderWithApp(<QueueContent player={{ state: queueState({ previous: [{ ...first, entry: { ...first.entry, id: 'p0' } }], current: second }), controls }} />)
    expect(screen.getByRole('heading', { name: 'Previous' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Play Soft Signal' }))
    expect(playEntry).toHaveBeenCalledWith('p0')
  })

  it('names where the rest comes from, and shows Next in queue only while songs were queued by hand', () => {
    render(queueState({ context: { type: 'album', id: 'a1', title: 'Night Drives' }, queue: items }))
    expect(screen.getByRole('heading', { name: 'Next from: Night Drives' })).toBeInTheDocument()
    expect(screen.getByText('3 songs')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Next in queue' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Clear queue' })).toBeNull()
  })

  it('clears only the songs queued by hand', () => {
    const clearQueue = vi.fn()
    const controls = new Proxy({}, { get: (_, key) => (key === 'clearQueue' ? clearQueue : vi.fn()) }) as PlayerControls
    renderWithApp(<QueueContent player={{ state: queueState({ manual: items.slice(0, 1), queue: items.slice(1) }), controls }} />)
    expect(screen.getByRole('heading', { name: 'Next in queue' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Next up' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Clear queue' }))
    expect(clearQueue).toHaveBeenCalledOnce()
  })

  it('says where songs added to the queue go while it is empty', () => {
    render(queueState({}))
    expect(screen.getByText('Songs you add to the queue appear here.')).toBeInTheDocument()
  })

  it.each([true, false])('omits the depleted source and replaces the Queue header when Autoplay takes over (modes %s)', modes => {
    const [current, next] = items
    render(queueState({
      context: { type: 'album', id: 'a1', title: 'Night Drives' },
      current, autoplay: true, autoplayQueue: [next],
    }), { modes })
    expect(screen.queryByText('Next from: Night Drives')).toBeNull()
    expect(screen.queryByText('Songs you add to the queue appear here.')).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Queue' })).toBeNull()
    const autoplay = screen.getByRole('region', { name: 'Autoplay' })
    expect(autoplay).toHaveTextContent(next.track.title)
    expect(autoplay.querySelector('.queue-row-cover')).not.toHaveClass('opacity-60')
    if (!modes) {
      expect(screen.getAllByText('Autoplay')).toHaveLength(1)
      expect(screen.getByRole('switch', { name: 'Autoplay' })).toBeChecked()
    }
  })

  it('keeps the Queue header when manual songs sit ahead of Autoplay', () => {
    const [current, queued, next] = items
    render(queueState({
      context: { type: 'album', id: 'a1', title: 'Night Drives' },
      current, manual: [queued], autoplay: true, autoplayQueue: [next],
    }), { modes: false })
    expect(screen.getByRole('heading', { name: 'Queue' })).toBeInTheDocument()
    expect(screen.queryByText('Next from: Night Drives')).toBeNull()
    expect(screen.getByRole('heading', { name: 'Next in queue' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Autoplay' })).toBeInTheDocument()
  })

  it('shows the inline Autoplay separator above home when past songs exist', () => {
    const [previous, current, next] = items
    render(queueState({
      context: { type: 'album', id: 'a1', title: 'Night Drives' },
      previous: [{ ...previous, entry: { ...previous.entry, id: 'p0' } }],
      current, autoplay: true, autoplayQueue: [next],
    }), { modes: false })
    expect(screen.queryByRole('heading', { name: 'Queue' })).toBeNull()
    expect(screen.getByRole('heading', { name: 'Autoplay' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Previous songs' })).toBeEnabled()
    expect(screen.getByRole('switch', { name: 'Autoplay' })).toBeChecked()
  })

  it('has Autoplay among the toggles', () => {
    render(queueState({}))
    expect(screen.getByRole('button', { name: 'Autoplay', pressed: false })).toBeInTheDocument()
    expect(screen.getByText('Turn on Autoplay to keep listening.')).toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: 'Autoplay' })).toBeNull()
  })

  it('gives Now Playing the upcoming list without repeating its current song', () => {
    const [first, current, next] = items
    render(queueState({ history: [first], current, queue: [next] }), { modes: false })
    expect(screen.queryByRole('region', { name: 'Now playing' })).toBeNull()
    expect(screen.getByRole('button', { name: 'History' })).toBeEnabled()
    expect(screen.getByText(next.track.title)).toBeVisible()
  })

  it('keeps the switch beside the Autoplay heading without the toggles', () => {
    render(queueState({ autoplay: true }), { modes: false })
    expect(screen.getByRole('switch', { name: 'Autoplay' })).toBeChecked()
    expect(screen.queryByRole('button', { name: 'Shuffle' })).toBeNull()
  })

  it('says above the list which list it is scrolled into, in the place of “Queue”, and nothing scrolls under it', async () => {
    const [first, second, third] = items
    render(queueState({ context: { type: 'album', id: 'a1', title: 'Night Drives' }, history: [first], current: second, queue: [third] }))
    const viewport = document.querySelector<HTMLElement>('[data-radix-scroll-area-viewport]')!
    const next = screen.getByRole('region', { name: 'Next from: Night Drives' })
    const box = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 0, width: 0, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect
    const real = Element.prototype.getBoundingClientRect
    // Scrolled into Up next: its heading is above the view's top, some of its songs still in view.
    Element.prototype.getBoundingClientRect = function (this: Element) {
      if (this === viewport) return box(100, 500)
      if (this === next) return box(40, 300)
      if (this === next.firstElementChild) return box(40, 84)
      return box(-1000, -900)
    }
    try {
      fireEvent.scroll(viewport)
      const bar = await screen.findByText('Next from: Night Drives', { selector: '[aria-hidden] p' })
      expect(bar).toBeInTheDocument()
      expect(screen.getByRole('heading', { name: 'Queue' })).toHaveClass('opacity-0')
      expect(screen.queryAllByRole('heading', { name: 'Next from: Night Drives' })).toHaveLength(1)
    } finally {
      Element.prototype.getBoundingClientRect = real
    }
  })

  it('skips re-rendering when unrelated player state like volume changes', () => {
    let titleReads = 0
    const current = {
      ...items[0],
      track: {
        ...items[0].track,
        get title() {
          titleReads += 1
          return items[0].track.title
        },
      },
    }
    const baseState = queueState({ current, queue: items.slice(1) })
    const controls = new Proxy({}, { get: () => vi.fn() }) as PlayerControls
    let setState!: (next: PlayerState) => void
    function Harness() {
      const [state, update] = useState(baseState)
      setState = update
      return <QueueContent player={{ state, controls }} />
    }
    renderWithApp(<Harness />)
    const afterMount = titleReads
    expect(afterMount).toBeGreaterThan(0)
    act(() => setState({ ...baseState, volume: 0.4, status: { message: 'Volume changed', tone: 'info', key: 'notice' } }))
    expect(titleReads).toBe(afterMount)
    act(() => setState({ ...baseState, shuffle: true }))
    expect(titleReads).toBeGreaterThan(afterMount)
    expect(screen.getByRole('button', { name: 'Shuffle' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('spins the current row at once while its song is being fetched, and says so', () => {
    const current = { ...items[0], track: { ...items[0].track, availability: 'on_demand' as const }, entry: { ...items[0].entry, id: 'e-fetch', state: 'preparing' as const } }
    const controls = new Proxy({}, { get: () => vi.fn() }) as PlayerControls
    renderWithApp(<OnDemandContext value={{ viewer: { role: 'member', canAcquire: true } }}><QueueContent player={{ state: queueState({ current, playing: true, waiting: true }), controls }} /></OnDemandContext>)
    expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument()
    expect(screen.getByText('Waiting')).toBeInTheDocument()
  })

  it('waits six seconds before spinning the current row in the queue and clears immediately when playback starts', () => {
    vi.useFakeTimers()
    try {
      const preparing = { ...items[0], entry: { ...items[0].entry, id: 'e-current-wait', state: 'preparing' as const } }
      const controls = new Proxy({}, { get: () => vi.fn() }) as PlayerControls
      let setState!: (next: PlayerState) => void
      function Harness() {
        const [state, update] = useState(queueState({ current: preparing, playing: true, waiting: true }))
        setState = update
        return <QueueContent player={{ state, controls }} />
      }
      renderWithApp(<Harness />)
      expect(screen.queryByRole('status', { name: 'Loading' })).toBeNull()
      act(() => { vi.advanceTimersByTime(LOADING_SPINNER_DELAY_MS - 1) })
      expect(screen.queryByRole('status', { name: 'Loading' })).toBeNull()
      act(() => { vi.advanceTimersByTime(1) })
      expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument()
      act(() => setState(queueState({ current: { ...preparing, entry: { ...preparing.entry, state: 'ready' } }, playing: true, waiting: false })))
      expect(screen.queryByRole('status', { name: 'Loading' })).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})


describe('moving songs between Next in queue, Next from and Autoplay', () => {
  const [first, second, third] = items
  const entry = (item: QueueItem, id: string) => ({ ...item, entry: { ...item.entry, id } })
  const state = (overrides: Partial<PlayerState> = {}) => ({
    current: null, playing: false, waiting: false, history: [], previous: [], shuffle: false, repeat: 'off', context: { type: 'album', id: 'a1', title: 'Night Drives' }, outage: null,
    manual: [entry(first, 'm0')],
    queue: [entry(second, 'q0'), entry(third, 'q1')],
    autoplayQueue: [entry(first, 'a0')],
    autoplay: true,
    ...overrides,
  }) as unknown as PlayerState

  function render(playerState = state()) {
    const moveEntry = vi.fn()
    const controls = new Proxy({}, { get: (_, key) => key === 'moveEntry' ? moveEntry : vi.fn() }) as PlayerControls
    renderWithApp(<QueueContent player={{ state: playerState, controls }} />)
    // Lay the three lists out as a browser would: Next in queue at 100, Next from at 200, Autoplay at 350.
    const lists = screen.getAllByRole('list')
    lists.forEach((list, index) => {
      const top = [100, 200, 350][index]!
      list.getBoundingClientRect = () => ({ top, bottom: top + 96, left: 0, right: 300, width: 300, height: 96, x: 0, y: top, toJSON: () => ({}) })
    })
    return { moveEntry, lists }
  }

  const drag = (name: string, from: number, to: number) => {
    const row = screen.getAllByRole('button', { name })[0]!
    fireEvent.pointerDown(row, { button: 0, clientY: from, pointerId: 1 })
    fireEvent.pointerMove(row, { clientY: from + 10, pointerId: 1 })
    fireEvent.pointerMove(row, { clientY: to, pointerId: 1 })
    return row
  }

  it('lets the only song of Next in queue be picked up while Next from has songs', () => {
    render()
    expect(screen.getAllByRole('list')).toHaveLength(3)
    expect(screen.getAllByRole('button', { name: 'Play Soft Signal' })[0]).toHaveClass('cursor-grab')
    // Autoplay's suggestions move too.
    expect(screen.getAllByRole('button', { name: 'Play Soft Signal' })[1]).toHaveClass('cursor-grab')
  })

  it('drags the only song of Next in queue down into Next from', () => {
    const { moveEntry } = render()
    // From the middle of Next in queue's row (124) to between Next from's two songs (272).
    const row = drag('Play Soft Signal', 124, 124 + 148)
    // Next from shows where it would go.
    expect(document.querySelector('li[aria-hidden]')).toHaveStyle({ top: '47px' })
    fireEvent.pointerUp(row, { pointerId: 1 })
    expect(moveEntry).toHaveBeenCalledWith('m0', 1, 'queue')
    expect(document.querySelector('li[aria-hidden]')).toBeNull()
  })

  it('drags songs of Next from and Autoplay up into Next in queue', () => {
    const { moveEntry } = render()
    fireEvent.pointerUp(drag('Play Passing Glass', 272, 272 - 148), { pointerId: 1 })
    expect(moveEntry).toHaveBeenLastCalledWith('q1', 0, 'manual')
    fireEvent.pointerUp(drag('Play Amber', 224, 224 - 76), { pointerId: 1 })
    expect(moveEntry).toHaveBeenLastCalledWith('q0', 1, 'manual')
    const suggestion = screen.getAllByRole('button', { name: 'Play Soft Signal' })[1]!
    fireEvent.pointerDown(suggestion, { button: 0, clientY: 374, pointerId: 2 })
    fireEvent.pointerMove(suggestion, { clientY: 364, pointerId: 2 })
    fireEvent.pointerMove(suggestion, { clientY: 248, pointerId: 2 })
    fireEvent.pointerUp(suggestion, { pointerId: 2 })
    expect(moveEntry).toHaveBeenLastCalledWith('a0', 1, 'queue')
  })

  it('keeps a song in its own list while one of its places is nearest', () => {
    const { moveEntry } = render()
    fireEvent.pointerUp(drag('Play Amber', 224, 224 + 48), { pointerId: 1 })
    expect(moveEntry).toHaveBeenLastCalledWith('q0', 1)
  })

  it('moves a song past the end of its list with the arrow keys into the next one', () => {
    const { moveEntry } = render()
    fireEvent.keyDown(screen.getAllByRole('button', { name: 'Play Soft Signal' })[0]!, { key: 'ArrowDown' })
    expect(moveEntry).toHaveBeenLastCalledWith('m0', 0, 'queue')
    fireEvent.keyDown(screen.getByRole('button', { name: 'Play Amber' }), { key: 'ArrowUp' })
    expect(moveEntry).toHaveBeenLastCalledWith('q0', 1, 'manual')
    fireEvent.keyDown(screen.getAllByRole('button', { name: 'Play Soft Signal' })[1]!, { key: 'ArrowUp' })
    expect(moveEntry).toHaveBeenLastCalledWith('a0', 2, 'queue')
    // Nothing above Next in queue.
    moveEntry.mockClear()
    fireEvent.keyDown(screen.getAllByRole('button', { name: 'Play Soft Signal' })[0]!, { key: 'ArrowUp' })
    expect(moveEntry).not.toHaveBeenCalled()
  })

  it('gives a lone song nothing to be dragged past', () => {
    render(state({ queue: [], autoplay: false }))
    expect(screen.getByRole('button', { name: 'Play Soft Signal' })).not.toHaveClass('cursor-grab')
  })
})
