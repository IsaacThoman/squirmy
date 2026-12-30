import type { PlaybackContext, TrackSummary } from '@squirmy/contracts'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState, type ReactNode } from 'react'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { track } from '@/fixtures/catalog'
import type { Viewer } from '@/lib/catalog'
import { FetchStatusStore } from '@/player/fetch-status'
import { OnDemandContext } from '@/player/on-demand-context'
import { NowPlayingContext, NowPlayingStore, PlayerControlsContext, usePlayerControls, type NowPlaying } from '@/player/player-context'
import { renderWithApp } from '@/test/render'
import { TrackList, TrackRow } from './TrackList'

const requester: Viewer = { role: 'member', canAcquire: true }
const member: Viewer = { role: 'member', canAcquire: false }

type RowOptions = { nowPlaying?: NowPlaying; onTogglePlay?: () => void; viewer?: Viewer; fetches?: FetchStatusStore; wanted?: boolean; canDownloadFile?: boolean; track?: TrackSummary; context?: PlaybackContext; onContinue?: (index: number) => void }

/** The fixture player's commands, with play and pause going to `onTogglePlay`. */
function TogglePlay({ onTogglePlay, children }: { onTogglePlay?: () => void; children: ReactNode }) {
  const controls = usePlayerControls()
  return <PlayerControlsContext value={onTogglePlay ? { ...controls, togglePlay: onTogglePlay } : controls}>{children}</PlayerControlsContext>
}

function renderRow(slug: string, { viewer = requester, fetches, nowPlaying, onTogglePlay, ...props }: RowOptions = {}) {
  const onPlay = vi.fn()
  const onAction = vi.fn()
  renderWithApp(
    <OnDemandContext value={{ viewer, fetches }}>
      <NowPlayingContext value={new NowPlayingStore(nowPlaying ?? null)}>
        <TogglePlay onTogglePlay={onTogglePlay}>
          <ul><TrackRow track={track(slug)} index={0} variant="album" onPlay={onPlay} onAction={onAction} {...props} /></ul>
        </TogglePlay>
      </NowPlayingContext>
    </OnDemandContext>,
  )
  return { onPlay, onAction, row: screen.getByRole('listitem') }
}

/** A press from a mouse or a finger. jsdom's events carry no `pointerType`, so it is set by hand. */
function press(element: Element, pointerType: 'mouse' | 'touch') {
  const down = new MouseEvent('pointerdown', { bubbles: true })
  Object.defineProperty(down, 'pointerType', { value: pointerType })
  fireEvent(element, down)
  fireEvent.click(element)
}

const menuItems = async (title: string) => {
  await userEvent.click(screen.getByRole('button', { name: `More options for ${title}` }))
  return (await screen.findAllByRole('menuitem')).map(item => item.textContent)
}

describe('TrackRow', () => {
  it('opens the row menu from the keyboard and right click and restores focus', async () => {
    const { row } = renderRow('soft-signal')
    const trigger = screen.getByRole('button', { name: 'More options for Soft Signal' })
    expect(screen.queryByRole('menu')).toBeNull()
    trigger.focus()
    expect(screen.queryByRole('menu')).toBeNull()
    await userEvent.keyboard('{ArrowDown}')
    expect((await screen.findAllByRole('menuitem'))[0]).toHaveFocus()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(trigger).toHaveFocus())
    fireEvent.contextMenu(row, { clientX: 100, clientY: 120 })
    expect(await screen.findByRole('menuitem', { name: 'Similar songs' })).toBeInTheDocument()
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
  })

  it('plays a track from its play button and on double click', async () => {
    const { onPlay, row } = renderRow('soft-signal')
    await userEvent.click(screen.getByRole('button', { name: 'Play Soft Signal' }))
    await userEvent.dblClick(row)
    expect(onPlay).toHaveBeenCalledTimes(2)
    expect(row).not.toHaveAttribute('aria-disabled')
  })

  it('does not start playback when double-clicking controls inside a row', () => {
    const song = track('soft-signal')
    const { onPlay, row } = renderRow('soft-signal', { track: song })
    fireEvent.doubleClick(within(row).getByRole('button', { name: `Save ${song.title} to library` }))
    fireEvent.doubleClick(within(row).getByRole('button', { name: `More options for ${song.title}` }))
    fireEvent.doubleClick(within(row).getByRole('link', { name: song.artistCredit }))
    expect(onPlay).not.toHaveBeenCalled()
  })

  it('shows the credit as it reads, each artist in it a link', () => {
    const base = track('soft-signal')
    const guest = { id: '00000000-0000-4000-8100-0000000000aa', name: 'Lune Park' }
    const { row } = renderRow('soft-signal', { track: { ...base, artistCredit: `${base.artistCredit} feat. ${guest.name}`, artists: [...base.artists, guest] } })
    expect(row.textContent).toContain(`${base.artistCredit} feat. ${guest.name}`)
    expect(within(row).getByRole('link', { name: guest.name })).toHaveAttribute('href', `/artist/${guest.id}`)
    expect(within(row).getByRole('link', { name: base.artistCredit })).toBeInTheDocument()
  })

  it('returns shortened artist and album links to the tab order after re-observing the row', () => {
    let measure!: (entries: ResizeObserverEntry[]) => void
    class LinkObserver extends ResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        super(callback)
        measure = entries => callback(entries, this)
      }
    }
    vi.stubGlobal('ResizeObserver', LinkObserver)
    onTestFinished(() => { vi.unstubAllGlobals() })
    const song = track('soft-signal')
    function Song() {
      const [short, setShort] = useState(false)
      const artist = short ? 'Mira' : song.artistCredit
      const title = short ? 'Blue' : song.album!.title
      const current = { ...song, artistCredit: artist, artists: [{ ...song.artists[0]!, name: artist }], album: { ...song.album!, title } }
      return (
        <>
          <button type="button" onClick={() => setShort(true)}>Shorten metadata</button>
          <ul><TrackRow track={current} variant="playlist" index={0} onPlay={() => {}} /></ul>
        </>
      )
    }
    renderWithApp(<Song />)
    const links = [screen.getByRole('link', { name: song.artistCredit }), screen.getByRole('link', { name: song.album!.title })]
    const lines = links.map(link => link.parentElement!)
    let clipped = true
    lines.forEach((line, index) => {
      Object.defineProperties(line, { clientWidth: { value: 50 }, scrollWidth: { get: () => clipped ? 100 : 50 } })
      line.getBoundingClientRect = () => new DOMRect(0, 0, 50, 10)
      links[index]!.getBoundingClientRect = () => new DOMRect(0, 0, 100, 10)
    })
    const resize = () => measure(lines.map(target => ({ target, contentRect: target.getBoundingClientRect(), borderBoxSize: [], contentBoxSize: [], devicePixelContentBoxSize: [] })))
    resize()
    for (const link of links) expect(link).toHaveAttribute('tabindex', '-1')

    clipped = false
    fireEvent.click(screen.getByRole('button', { name: 'Shorten metadata' }))
    resize()
    expect(screen.getByRole('link', { name: 'Mira' })).toBe(links[0])
    expect(screen.getByRole('link', { name: 'Blue' })).toBe(links[1])
    for (const link of links) expect(link).not.toHaveAttribute('tabindex')
  })

  it('lets a pointer reach the play button through the number it covers', () => {
    const { row } = renderRow('soft-signal')
    // jsdom does no hit testing: the faded number is a layer above the button, so it must let clicks through.
    expect(within(row).getByText('1')).toHaveClass('pointer-events-none')
  })

  it('marks a song playing would fetch for a requester, and says nothing of one on the server', () => {
    const { row: here } = renderRow('soft-signal')
    expect(within(here).queryByRole('img', { name: 'Not on this server yet' })).toBeNull()
    here.remove()
    const { row } = renderRow('night-swimming-demo')
    expect(within(row).getByRole('img', { name: 'Not on this server yet' })).toBeInTheDocument()
    // It plays like any other: not gray, with its play button.
    expect(row).not.toHaveAttribute('title')
    expect(within(row).getByText('Night Swimming (Demo)')).not.toHaveClass('text-muted-foreground')
    expect(within(row).getByRole('button', { name: 'Play Night Swimming (Demo)' })).toBeInTheDocument()
  })

  it('gives a member who may not fetch no mark: the song is gray', () => {
    const { row } = renderRow('night-swimming-demo', { viewer: member })
    expect(within(row).queryByRole('img', { name: 'Not on this server yet' })).toBeNull()
  })

  describe('while the server fetches its song', () => {
    const song = track('night-swimming-demo')
    const status = (row: HTMLElement) => row.querySelector('[data-slot=fetch-status]')?.textContent ?? null
    const heard = (...updates: ('queued' | 'downloading' | 'completed' | 'failed')[]) => {
      const fetches = new FetchStatusStore()
      const hear = (next: typeof updates[number]) => fetches.update({ type: 'acquisition.updated', jobId: 'job', trackId: song.id, status: next })
      updates.forEach(hear)
      return { fetches, hear }
    }
    const current = (part: Partial<NowPlaying>): NowPlaying => ({ trackId: song.id, playing: true, loading: false, ...part })

    it('says how it is going in place of the mark', () => {
      const { fetches, hear } = heard('queued')
      const { row } = renderRow('night-swimming-demo', { fetches })
      expect(status(row)).toBe('Waiting')
      expect(within(row).queryByRole('img', { name: 'Not on this server yet' })).toBeNull()
      for (const [next, word] of [['downloading', 'Getting'], ['completed', 'Ready'], ['failed', 'Failed']] as const) {
        act(() => hear(next))
        expect(status(row)).toBe(word)
      }
      expect(within(row).getByRole('button', { name: `Play ${song.title}` })).toBeInTheDocument()
    })

    it('does not look as if it were playing before it has sound', () => {
      const { row } = renderRow('night-swimming-demo', { fetches: heard('downloading').fetches, nowPlaying: current({ waiting: true }) })
      expect(within(row).getByRole('status', { name: 'Loading' })).toBeInTheDocument()
      expect(status(row)).toBe('Getting')
      row.remove()
      // Before the server has said anything of it.
      const { row: asked } = renderRow('night-swimming-demo', { nowPlaying: current({ waiting: true }) })
      expect(within(asked).getByRole('status', { name: 'Loading' })).toBeInTheDocument()
      expect(status(asked)).toBe('Waiting')
    })

    it('is ready, with no spinner, once it is heard', () => {
      const { row } = renderRow('night-swimming-demo', { fetches: heard('downloading').fetches, nowPlaying: current({}) })
      expect(within(row).queryByRole('status', { name: 'Loading' })).toBeNull()
      expect(status(row)).toBe('Ready')
      expect(within(row).queryByRole('img', { name: 'Not on this server yet' })).toBeNull()
    })

    it('says a song that could not be fetched failed, once', () => {
      const { row } = renderRow('night-swimming-demo', { fetches: heard('failed').fetches, nowPlaying: current({ failed: true }) })
      expect(row).toHaveAttribute('title', 'Failed')
      expect(status(row)).toBeNull()
      expect(row.textContent).not.toMatch(/not available/i)
    })

    it('is ready once its file is on the server, though its import has not ended', () => {
      const { row } = renderRow('night-swimming-demo', { fetches: heard('downloading').fetches, track: { ...song, availability: 'server' } })
      expect(status(row)).toBe('Ready')
    })
  })

  it.each([
    ['music no one can fetch', 'soft-signal-live', 'Soft Signal (Live)', requester],
    ['music the server fetches, to a member who may not fetch it', 'night-swimming-demo', 'Night Swimming (Demo)', member],
  ])('grays out %s and says only “Not available”', async (_case, slug, title, viewer) => {
    const { onPlay, row } = renderRow(slug, { viewer })
    // Only playing is unavailable: marking the row disabled would tell a screen reader its working heart and menu are too.
    expect(row).not.toHaveAttribute('aria-disabled')
    expect(row).toHaveAttribute('title', 'Not available')
    expect(within(row).getByText('(Not available)')).toHaveClass('sr-only')
    expect(within(row).getByText(title)).toHaveClass('text-muted-foreground')
    expect(within(row).getByText('Not available')).toBeVisible()
    expect(within(row).queryByRole('button', { name: `Play ${title}` })).toBeNull()
    // Not the whole row: its heart and More options still work.
    expect(within(row).getByRole('button', { name: `More options for ${title}` })).toBeEnabled()
    await userEvent.dblClick(row)
    expect(onPlay).not.toHaveBeenCalled()
  })

  it('shows the buffering spinner on the current track while its music is on its way, under the artist as always', () => {
    const id = track('night-swimming-demo').id
    const { row } = renderRow('night-swimming-demo', { nowPlaying: { trackId: id, playing: true, loading: true } })
    expect(within(row).getByRole('status', { name: 'Loading' })).toBeInTheDocument()
    expect(within(row).getByRole('link', { name: 'Mira Vale' })).toBeInTheDocument()
    expect(row.textContent).not.toMatch(/preparing/i)
  })

  it('shows nothing special on a song that is not current, while it waits to be fetched', () => {
    const { row } = renderRow('night-swimming-demo', { nowPlaying: { trackId: track('soft-signal').id, playing: true, loading: true } })
    expect(within(row).queryByRole('status')).toBeNull()
  })

  it('marks the playing track and pauses it from its button', async () => {
    const onTogglePlay = vi.fn()
    const { row } = renderRow('night-swimming', { nowPlaying: { trackId: track('night-swimming').id, playing: true, loading: false }, onTogglePlay })
    expect(row).toHaveAttribute('aria-current', 'true')
    // A fill and the playing glyph mark it; the title keeps the text color, which reads on the fill in every theme.
    expect(row).toHaveClass('bg-accent/40')
    expect(within(row).getByText('Night Swimming')).not.toHaveClass('text-primary')
    expect(within(row).getByRole('img', { name: 'Playing' })).toBeInTheDocument()
    await userEvent.click(within(row).getByRole('button', { name: 'Pause Night Swimming' }))
    expect(onTogglePlay).toHaveBeenCalled()
  })

  describe('the song playing, in another list', () => {
    const album: PlaybackContext = { type: 'album', id: 'album-1', title: 'Blue Hour' }
    const playing = (context: NowPlaying['context']): NowPlaying => ({ trackId: track('night-swimming').id, playing: true, loading: false, context })

    it('starts this list from it rather than pausing, and offers to continue from here', async () => {
      const onTogglePlay = vi.fn()
      const onContinue = vi.fn()
      const { row, onPlay } = renderRow('night-swimming', { nowPlaying: playing({ type: 'liked', id: null }), onTogglePlay, context: album, onContinue })
      // Still marked as the song playing.
      expect(row).toHaveAttribute('aria-current', 'true')
      await userEvent.click(within(row).getByRole('button', { name: 'Play Night Swimming' }))
      fireEvent.doubleClick(within(row).getByText('Night Swimming'))
      expect(onPlay).toHaveBeenCalledTimes(2)
      expect(onTogglePlay).not.toHaveBeenCalled()
      // Left of the heart.
      const button = within(row).getByRole('button', { name: 'Continue from here' })
      expect(button.compareDocumentPosition(within(row).getByRole('button', { name: /library/ })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      await userEvent.click(button)
      expect(onContinue).toHaveBeenCalledWith(0)
      expect(await menuItems('Night Swimming')).toContain('Continue from here')
    })

    it('pauses as before in the list it plays from, with nothing to continue from', async () => {
      const onTogglePlay = vi.fn()
      const { row, onPlay } = renderRow('night-swimming', { nowPlaying: playing({ type: 'album', id: 'album-1' }), onTogglePlay, context: album, onContinue: vi.fn() })
      await userEvent.click(within(row).getByRole('button', { name: 'Pause Night Swimming' }))
      expect(onTogglePlay).toHaveBeenCalled()
      expect(onPlay).not.toHaveBeenCalled()
      expect(within(row).queryByRole('button', { name: 'Continue from here' })).toBeNull()
      expect(await menuItems('Night Swimming')).not.toContain('Continue from here')
    })

    it('keeps its columns under the header and in line with the other rows', () => {
      const tracks = [track('soft-signal'), track('night-swimming')]
      const { container } = renderWithApp(
        <OnDemandContext value={{ viewer: requester }}>
          <NowPlayingContext value={new NowPlayingStore(playing({ type: 'liked', id: null }))}>
            <TrackList tracks={tracks} label="Songs" variant="playlist" onPlay={vi.fn()} onAction={vi.fn()} context={album} onContinue={vi.fn()} />
          </NowPlayingContext>
        </OnDemandContext>,
      )
      const [other, playingRow] = screen.getAllByRole('listitem')
      within(playingRow).getByRole('button', { name: 'Continue from here' })
      // Each row is a grid of its own, so the last column is as wide on every row only when its classes match.
      const actions = (row: HTMLElement) => within(row).getByRole('button', { name: /library/ }).parentElement!.className
      expect(actions(playingRow)).toBe(actions(other))
      expect(actions(other)).toMatch(/@2xl:min-w-37/)
      // The header's, which also ends where the menu button starts.
      const header = container.querySelector('[aria-hidden] .grid > :last-child')!
      expect(header.className.replace(/ pr-9 pointer-coarse:pr-11$/, '')).toBe(actions(other))
    })

    it('offers nothing on other songs, or in a list that names no context', () => {
      renderRow('soft-signal', { nowPlaying: playing({ type: 'liked', id: null }), context: album, onContinue: vi.fn() })
      expect(screen.queryByRole('button', { name: 'Continue from here' })).toBeNull()
    })
  })

  it('shows the current song its fetch failed for as unavailable, not as current', () => {
    const id = track('night-swimming-demo').id
    const { row } = renderRow('night-swimming-demo', { nowPlaying: { trackId: id, playing: false, loading: false, failed: true } })
    // Unavailable as #129 marks it: faded, the title and a hidden label say so, no play button;
    // its heart and menu still work, so the row is not disabled.
    expect(row).toHaveAttribute('title', 'Not available')
    expect(within(row).getByText('(Not available)')).toHaveClass('sr-only')
    expect(within(row).queryByRole('button', { name: `Play ${track('night-swimming-demo').title}` })).toBeNull()
    expect(row).not.toHaveAttribute('aria-current')
    expect(within(row).queryByRole('img', { name: 'Playing' })).toBeNull()
    expect(within(row).getByText(track('night-swimming-demo').title)).not.toHaveClass('text-primary')
  })

  describe('menu', () => {
    it('has one library entry, worded like the heart, that saves the song', async () => {
      const { onAction } = renderRow('night-swimming-demo')
      const items = await menuItems('Night Swimming (Demo)')
      expect(items.filter(item => /library|Liked Songs/.test(item ?? ''))).toEqual(['Save to library'])
      await userEvent.click(screen.getByRole('menuitem', { name: 'Save to library' }))
      expect(onAction).toHaveBeenCalledWith('like', track('night-swimming-demo'), 0)
    })

    it('offers Remove from library for a saved song, wherever its file is', async () => {
      // The heart shows the viewer's own save, so a song of the collection has the entry too.
      renderRow('soft-signal', { track: { ...track('soft-signal'), liked: true, inLibrary: true } })
      const items = await menuItems('Soft Signal')
      expect(items).toContain('Remove from library')
      expect(items).not.toContain('Save to library')
    })

    it('offers Save to library on a collection song the viewer has not saved', async () => {
      renderRow('soft-signal', { track: { ...track('soft-signal'), liked: false, inLibrary: true } })
      expect(screen.getByRole('button', { name: 'Save Soft Signal to library' })).toBeInTheDocument()
      expect(await menuItems('Soft Signal')).toContain('Save to library')
    })

    it('offers a page for each of the song\'s artists, each linking to its own', async () => {
      const lead = track('soft-signal').artists[0]!
      const guest = { id: '01a20236-8dd0-77ed-9c01-ab24582bf8cf', name: 'Guest Artist' }
      renderRow('soft-signal', { track: { ...track('soft-signal'), artistCredit: `${lead.name} feat. ${guest.name}`, artists: [lead, guest] } })
      expect(screen.getByRole('link', { name: lead.name })).toHaveAttribute('href', `/artist/${lead.id}`)
      expect(screen.getByRole('link', { name: guest.name })).toHaveAttribute('href', `/artist/${guest.id}`)
      const items = await menuItems('Soft Signal')
      expect(items).toContain(`Go to ${lead.name}`)
      expect(items).toContain(`Go to ${guest.name}`)
    })

    it('offers the Wantlist only for what does not play, and only with the Wantlist on', async () => {
      renderRow('night-swimming-demo', { wanted: false })
      expect(await menuItems('Night Swimming (Demo)')).not.toContain('Add to Wantlist')
      await userEvent.keyboard('{Escape}')
      screen.getByRole('listitem').remove()
      renderRow('soft-signal-live', { wanted: false })
      expect(await menuItems('Soft Signal (Live)')).toContain('Add to Wantlist')
      await userEvent.keyboard('{Escape}')
      screen.getByRole('listitem').remove()
      renderRow('soft-signal-live')
      expect(await menuItems('Soft Signal (Live)')).not.toContain('Add to Wantlist')
    })
  })

  it('plays from a tap anywhere on the row on a touch screen, but not from a mouse click or a tap on a link', async () => {
    const { onPlay, row } = renderRow('soft-signal')
    const title = within(row).getByText('Soft Signal')
    press(title, 'mouse')
    expect(onPlay).not.toHaveBeenCalled()
    press(title, 'touch')
    expect(onPlay).toHaveBeenCalledTimes(1)
    press(within(row).getByRole('link', { name: 'Mira Vale' }), 'touch')
    expect(onPlay).toHaveBeenCalledTimes(1)
  })

  it('does not play an unavailable song from a tap', () => {
    const { onPlay, row } = renderRow('soft-signal-live')
    press(row, 'touch')
    expect(onPlay).not.toHaveBeenCalled()
  })

  /** Soft Signal with a featured artist, so its credit has two links. */
  const featuring = (): TrackSummary => {
    const base = track('soft-signal')
    return { ...base, artistCredit: `${base.artists[0].name} feat. Lune Park`, artists: [...base.artists, { ...base.artists[0], id: 'artist-lune-park', name: 'Lune Park' }] }
  }
  const renderSong = (song: TrackSummary, variant: 'compact' | 'album' = 'compact') => renderWithApp(
    <OnDemandContext value={{ viewer: requester }}>
      <ul><TrackRow track={song} index={0} variant={variant} onPlay={vi.fn()} onAction={vi.fn()} /></ul>
    </OnDemandContext>,
  )

  it('keeps its artist and album links in the Tab order while they are drawn whole', () => {
    renderSong(featuring())
    const links = within(screen.getByRole('listitem')).getAllByRole('link')
    expect(links.map(link => link.textContent)).toEqual(['Mira Vale', 'Lune Park', 'Blue Hour'])
    for (const link of links) expect(link).not.toHaveAttribute('tabindex')
  })

  it('takes a link its ellipsis cuts out of the Tab order, and only that one', () => {
    // Lines 100 px wide: Mira Vale ends inside its line, Lune Park and the album's title run past the edge.
    const ends: Record<string, number> = { 'Mira Vale': 60, 'Lune Park': 140, 'Blue Hour': 150 }
    // The lines are measured when their observer first reports, as a browser's does once laid out.
    vi.stubGlobal('ResizeObserver', class {
      private readonly callback: ResizeObserverCallback
      constructor(callback: ResizeObserverCallback) { this.callback = callback }
      observe(target: Element) { this.callback([{ target } as ResizeObserverEntry], this as unknown as ResizeObserver) }
      unobserve() {}
      disconnect() {}
    })
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const right = this.tagName === 'A' ? ends[this.textContent ?? ''] ?? 0 : this.querySelector('a') ? 100 : 0
      return { right, left: 0, top: 0, bottom: 0, width: right, height: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
    })
    try {
      const song = featuring()
      renderSong(song)
      const row = screen.getByRole('listitem')
      expect(within(row).getByRole('link', { name: 'Mira Vale' })).not.toHaveAttribute('tabindex')
      expect(within(row).getByRole('link', { name: 'Lune Park' })).toHaveAttribute('tabindex', '-1')
      expect(within(row).getByRole('link', { name: 'Blue Hour' })).toHaveAttribute('tabindex', '-1')
      // The tooltip has the whole credit.
      expect(within(row).getByRole('link', { name: 'Mira Vale' }).parentElement).toHaveAttribute('title', song.artistCredit)
    } finally {
      rect.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it('offers the album and every credited artist in its menu, which opens with the whole title and credit', async () => {
    const song = featuring()
    renderSong(song)
    const items = await menuItems('Soft Signal')
    expect(items).toEqual(expect.arrayContaining(['Go to album', 'Go to Mira Vale', 'Go to Lune Park']))
    const menu = screen.getByRole('menu')
    expect(within(menu).getByText('Soft Signal')).toBeInTheDocument()
    expect(within(menu).getByText(song.artistCredit)).toBeInTheDocument()
  })

  it('on an album page offers each artist of a featured credit, but not the album it is on', async () => {
    renderSong(featuring(), 'album')
    const items = await menuItems('Soft Signal')
    expect(items).not.toContain('Go to album')
    expect(items).toEqual(expect.arrayContaining(['Go to Mira Vale', 'Go to Lune Park']))
  })

  it('grays an explicit song for a viewer who has explicit content off, and says why', () => {
    const { row } = renderRow('after-the-rain', { viewer: { ...requester, allowsExplicit: false } })
    expect(screen.queryByRole('button', { name: 'Play After the Rain' })).toBeNull()
    expect(row).toHaveTextContent('(Explicit content is off)')
    expect(screen.getByTitle('Explicit')).toBeInTheDocument()
  })

  it('plays a clean song for that viewer', () => {
    renderRow('soft-signal', { viewer: { ...requester, allowsExplicit: false } })
    expect(screen.getByRole('button', { name: 'Play Soft Signal' })).toBeInTheDocument()
  })

  it('shows the explicit badge and saves from the heart', async () => {
    const { onAction } = renderRow('after-the-rain')
    expect(screen.getByTitle('Explicit')).toHaveTextContent('Explicit')
    await userEvent.click(screen.getByRole('button', { name: 'Save After the Rain to library' }))
    expect(onAction).toHaveBeenCalledWith('like', track('after-the-rain'), 0)
  })

  it('offers Download file when enabled and the track is on disk', async () => {
    const { onAction, row } = renderRow('soft-signal', { canDownloadFile: true })
    await userEvent.click(within(row).getByRole('button', { name: 'More options for Soft Signal' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Download file' }))
    expect(onAction).toHaveBeenCalledWith('download-file', track('soft-signal'), 0)
  })

  it('hides Download file for on-demand tracks not on disk', async () => {
    const { row } = renderRow('night-swimming-demo', { canDownloadFile: true })
    await userEvent.click(within(row).getByRole('button', { name: 'More options for Night Swimming (Demo)' }))
    expect(await screen.findByRole('menuitem', { name: 'Play next' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Download file' })).toBeNull()
  })
})

describe('TrackList auto-virtualization', () => {
  it('auto-virtualizes large multi-disc album box sets and compact lists while preserving playback and headers', async () => {
    const base = track('soft-signal')
    const many: TrackSummary[] = Array.from({ length: 200 }, (_, i) => ({
      ...base,
      id: `00000000-0000-4000-8900-${String(i).padStart(12, '0')}`,
      title: `Box Track ${i + 1}`,
      position: (i % 100) + 1,
      disc: i < 100 ? 1 : 2,
    }))
    const discs = [
      { disc: 1, title: 'Opening', tracks: many.slice(0, 100) },
      { disc: 2, title: 'Closing', tracks: many.slice(100) },
    ]
    const onPlay = vi.fn()
    const { unmount } = renderWithApp(
      <OnDemandContext value={{ viewer: requester }}>
        <TrackList label="Box Set tracks" tracks={many} discs={discs} variant="album" onPlay={onPlay} onAction={vi.fn()} />
      </OnDemandContext>,
    )
    const list = screen.getByRole('list', { name: 'Box Set tracks' })
    const rows = list.querySelectorAll('[data-slot="track-row"]')
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.length).toBeLessThan(60)
    expect(rows[0]).toHaveAttribute('aria-setsize', '200')
    expect(within(list).getByText('Disc 1')).toBeInTheDocument()
    await userEvent.click(within(list).getByRole('button', { name: 'Play Box Track 1' }))
    expect(onPlay).toHaveBeenCalledWith(0)
    unmount()

    // Compact variant with header={false} (e.g. WantlistView) also auto-virtualizes without mounting a header.
    const { container } = renderWithApp(
      <OnDemandContext value={{ viewer: requester }}>
        <TrackList label="Wanted songs" tracks={many} variant="compact" header={false} onPlay={onPlay} onAction={vi.fn()} />
      </OnDemandContext>,
    )
    expect(container.querySelectorAll('[data-slot="track-row"]').length).toBeLessThan(60)
    expect(screen.queryByText('Title')).toBeNull()
  })
})
