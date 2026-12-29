import { createInitialSession } from '@squirmy/client-core'
import { COMMAND_TRACK_LIMIT, LIKED_SONGS_ID, queryKeys } from '@squirmy/contracts/runtime'
import { JamCommandRequest, type AlbumDetail, type JamJoined, type JamSnapshot, type QueueEntry, type SearchResponse, type SearchResults, type TrackSummary } from '@squirmy/contracts'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { StrictMode } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppRoutes } from '@/App'
import { TooltipProvider } from '@/components/ui/tooltip'
import { album, allTracks, artistDetail, customMix, lyricsFor, playlists, summary, track } from '@/fixtures/catalog'
import { fakeServices } from '@/test/fake-services'
import { renderWithApp } from '@/test/render'
import type { GuestPlayer } from './RemoteView'

vi.mock('@/components/player/visualizers/Visualizer', () => ({
  Visualizer: ({ guest }: { guest: GuestPlayer }) => (
    <canvas data-bpm={guest.timing?.bpm} data-subscription={typeof guest.subscribeVisualizer} />
  ),
}))

const link = 'a'.repeat(32)
const guestToken = 'temporary-guest'
const host = '00000000-0000-4000-8000-000000000001'
const participantId = '00000000-0000-4000-8000-000000000002'
const song = track('night-swimming')
const demo = track('night-swimming-demo')
const unavailable = track('soft-signal-live')
const record = album('blue-hour')
const artist = artistDetail(song.artists[0]!.id)!

function entry(slug: string): QueueEntry {
  const song = track(slug)
  return { id: slug, trackId: song.id, albumId: song.album?.id ?? null, durationMs: song.durationMs, state: 'ready', addedBy: participantId }
}

function session(): JamSnapshot {
  const now = Date.now()
  return {
    version: 7, queueVersion: 3, hostName: 'Kai', deviceName: 'Kitchen', outputId: 'speaker-1', volume: 0.5, appliedCommandId: null, serverTime: now,
    members: [{ userId: host, name: 'Kai', joinedAt: now }, { userId: participantId, name: 'Guest 1', joinedAt: now }],
    state: { ...createInitialSession(), current: entry('night-swimming'), playing: false, anchorAt: now, positionMs: 10_000 },
    queue: { manual: [entry('soft-signal'), entry('blue-in-the-dark')], queue: [entry('underwater-light')], autoplayQueue: [], history: [], playedInCycle: [] },
  }
}

const results = (part: Partial<SearchResults>): SearchResults => ({
  tracks: [], albums: [], artists: [], provider: null, top: null,
  ranked: [
    ...(part.tracks ?? []).map(({ id }) => ({ id, type: 'track' as const, score: 0.9 })),
    ...(part.artists ?? []).map(({ id }) => ({ id, type: 'artist' as const, score: 0.8 })),
    ...(part.albums ?? []).map(({ id }) => ({ id, type: 'album' as const, score: 0.7 })),
  ],
  ...part,
})
const search = (): SearchResponse => ({
  library: results({ tracks: [song], albums: [{ ...summary(record), liked: true }], artists: [{ ...artist, liked: true }] }),
  catalog: results({ tracks: [demo, unavailable] }), catalogStatus: 'ready',
})

function invite(snapshot = session()) {
  const commands: JamCommandRequest[] = []
  const reads: { signal: AbortSignal; answer: (response: Response) => void }[] = []
  const joined: JamJoined = { guestToken, participantId, snapshot }
  const find = vi.fn((_url: URL) => search())
  const albumPage = vi.fn((_url: URL): AlbumDetail => record)
  const summaryFor = vi.fn((id: string) => allTracks.find(track => track.id === id))
  const library = vi.fn((_path: string, _url: URL, _init: RequestInit): Response | Promise<Response> => Response.json({ ok: true }))
  const reply = vi.fn(async () => Response.json({ ok: true, version: snapshot.version + commands.length }))
  const fetch = vi.fn(async (path: string, init: RequestInit) => {
    const url = new URL(path, 'https://example.test')
    const route = url.pathname.slice('/api/v1/jam/'.length)
    if (route === 'join') return Response.json(joined)
    if (route === 'session') return new Promise<Response>(answer => reads.push({ signal: init.signal!, answer }))
    if (route === 'tracks/summaries') {
      const wanted: { id: string }[] = JSON.parse(String(init.body)).tracks
      return Response.json({ tracks: wanted.map(({ id }) => summaryFor(id)), requestedIds: wanted.map(track => track.id) })
    }
    if (route.startsWith('library/')) return library(route.slice('library/'.length), url, init)
    if (route === 'command') {
      commands.push(JamCommandRequest.parse(JSON.parse(String(init.body))))
      return reply()
    }
    if (route === 'name' || route === 'leave') return Response.json({ ok: true })
    if (route === 'search') return Response.json(find(url))
    if (route === 'tracks/' + song.id + '/lyrics') return Response.json(lyricsFor(song.id))
    if (route === 'albums/' + record.id) return Response.json(albumPage(url))
    if (route === 'artists/' + artist.id) return Response.json(artist)
    throw new Error('Unexpected guest request ' + path)
  })
  vi.stubGlobal('fetch', fetch)
  return {
    fetch, commands, reads, find, albumPage, reply, library, summaryFor,
    route: (path: string) => fetch.mock.calls.filter(([url]) => url.split('?')[0] === '/api/v1/jam/' + path),
    async update(reply: Response) { await act(async () => { reads.at(-1)!.answer(reply) }) },
  }
}

// Start with the public page's real providers: no user, query client, engine, or fixture player.
async function open(title = song.title) {
  const view = render(
    <StrictMode>
      <MemoryRouter initialEntries={['/jam/' + link]}>
        <TooltipProvider><AppRoutes /></TooltipProvider>
      </MemoryRouter>
    </StrictMode>,
  )
  await screen.findByRole('heading', { name: 'Listening with Kai' })
  await screen.findByRole('heading', { name: title })
  return view
}

const button = (name: string | RegExp) => screen.getByRole('button', { name })
const click = (name: string | RegExp) => userEvent.click(button(name))

afterEach(() => {
  sessionStorage.clear()
  vi.unstubAllGlobals()
})

describe('a guest link', () => {
  it('joins once, stays silent, omits cookies and resumes the same participant on reload', async () => {
    const guest = invite()
    const audio = vi.spyOn(HTMLMediaElement.prototype, 'play')
    try {
      const first = await open()
      expect(guest.route('join')).toHaveLength(1)
      expect(JSON.parse(String(guest.route('join')[0]![1].body))).toEqual({ token: link })
      expect(screen.getByText('Kitchen').parentElement).toHaveTextContent('Playing on Kitchen')
      await click('Play')
      await waitFor(() => expect(guest.commands[0]?.command).toEqual({ type: 'play' }))
      expect(document.querySelector('audio')).toBeNull()
      expect(audio).not.toHaveBeenCalled()
      first.unmount()
      expect(guest.reads.at(-1)!.signal.aborted).toBe(true)
      await open()
      expect(JSON.parse(String(guest.route('join')[1]![1].body))).toEqual({ token: link, guestToken })
      for (const [path, init] of guest.fetch.mock.calls) {
        expect(path).toMatch(/^\/api\/v1\/jam\/(join|session|tracks\/summaries|command)\b/)
        expect(path).not.toContain(guestToken)
        expect(init).toMatchObject({ credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' })
        const headers = new Headers(init.headers)
        expect(headers.get('X-Jam-Token')).toBe(path.endsWith('/join') ? null : guestToken)
        expect(headers.has('Authorization')).toBe(false)
      }
    } finally {
      audio.mockRestore()
    }
  })

  it('allows an optional name and explicit departure, without a removal notice', async () => {
    const guest = invite()
    await open()
    await click('Set name')
    await userEvent.type(screen.getByLabelText('Your name'), '  Jo  ')
    await click('Save name')
    await waitFor(() => expect(guest.route('name')).toHaveLength(1))
    expect(JSON.parse(String(guest.route('name')[0]![1].body))).toEqual({ name: 'Jo' })
    const snapshot = session()
    snapshot.members[1]!.name = 'Jo'
    await guest.update(Response.json({ ...snapshot, queue: undefined, version: 8 }))
    await click('Jo')
    await click('Leave session')
    expect(await screen.findByRole('heading', { name: 'You left the session' })).toBeVisible()
    expect(guest.route('leave')).toHaveLength(1)
    expect(sessionStorage.getItem('squirmy.jam.' + link)).toBeNull()
    expect(guest.reads.at(-1)?.signal.aborted).toBe(true)
  })

  it('doesn’t use a signed-in visitor’s account, library actions or cached album', async () => {
    const guest = invite()
    const account = fakeServices()
    const { queryClient } = renderWithApp(<AppRoutes />, '/jam/' + link, account.services)
    queryClient.setQueryData(queryKeys.album(record.id), { ...record, title: 'Private edition' })
    await screen.findByRole('heading', { name: song.title })
    await click('Queue')
    expect(screen.queryByRole('button', { name: /library/ })).toBeNull()
    await click('More options for Night Swimming')
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Go to album' }))
    expect(await screen.findByRole('heading', { name: 'Blue Hour' })).toBeVisible()
    expect(screen.queryByText('Private edition')).toBeNull()
    expect(account.api.auth.me).not.toHaveBeenCalled()
    expect(account.api.catalog.album).not.toHaveBeenCalled()
    expect(account.api.userdata.playlists).not.toHaveBeenCalled()
    expect(guest.albumPage).toHaveBeenCalled()
  }, 15_000)

  it('opens the visualizer with the guest subscription, beat timing and lyrics while staying silent', async () => {
    const snapshot = session()
    snapshot.timing = { bpm: 117, beatOffsetMs: 10, audibleStartMs: 0, audibleEndMs: null, introEndMs: null, outroStartMs: null }
    const guest = invite(snapshot)
    await open()
    const trigger = button('Show visualizer')
    await userEvent.click(trigger)
    const dialog = await screen.findByRole('dialog', { name: 'Visualizer' })
    expect(dialog.querySelector('canvas')).toHaveAttribute('data-bpm', '117')
    expect(dialog.querySelector('canvas')).toHaveAttribute('data-subscription', 'function')
    await userEvent.keyboard('l')
    expect(await within(dialog).findByRole('listbox', { name: 'Lyrics' })).toBeVisible()
    expect(guest.commands).toHaveLength(0)
    expect(document.querySelector('audio')).toBeNull()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(trigger).toHaveFocus())
    expect(screen.queryByRole('dialog', { name: 'Visualizer' })).toBeNull()
  })

  it('uses the host clock for the slider and synced lyrics, and preserves new edits over a late snapshot', async () => {
    const guest = invite()
    await open()
    const volume = screen.getByRole('slider', { name: 'Volume' })
    const seek = screen.getByRole('slider', { name: 'Seek' })
    expect(seek).toHaveAttribute('aria-valuenow', '10000')
    fireEvent.keyDown(volume, { key: 'ArrowUp' })
    fireEvent.keyDown(seek, { key: 'ArrowRight' })
    await waitFor(() => expect(guest.commands).toHaveLength(2))
    expect(guest.commands.map(request => request.command)).toEqual([{ type: 'setVolume', value: 0.55 }, { type: 'seek', positionMs: 11_000 }])
    expect(guest.commands[0]?.ifOutputId).toBe('speaker-1')
    expect(guest.commands[1]?.ifEntryId).toBe('night-swimming')
    await guest.update(Response.json({ ...session(), queue: undefined }))
    expect(volume).toHaveAttribute('aria-valuenow', '55')
    expect(seek).toHaveAttribute('aria-valuenow', '11000')
    await click('Show lyrics')
    const lyrics = await screen.findByRole('listbox', { name: 'Lyrics' })
    await userEvent.click(within(lyrics).getAllByRole('option')[2]!)
    await waitFor(() => expect(guest.commands.at(-1)?.command).toEqual({ type: 'seek', positionMs: lyricsFor(song.id)!.lines![2]!.startMs }))
  })

  it('starts an idle queue with the first playable song even if its first entry failed', async () => {
    const snapshot = session()
    snapshot.state.current = null
    snapshot.queue!.manual[0]!.state = 'failed'
    const guest = invite(snapshot)
    await open('Nothing playing')
    await click('Play queue')
    await waitFor(() => expect(guest.commands[0]?.command).toEqual({ type: 'play' }))
  })

  it('offers to play a queue of suggestions only when autoplay is on', async () => {
    const snapshot = session()
    snapshot.state.current = null
    snapshot.state.autoplay = false
    snapshot.queue = { manual: [{ ...entry('soft-signal'), state: 'failed' }], queue: [], autoplayQueue: [entry('blue-in-the-dark')], history: [], playedInCycle: [] }
    const guest = invite(snapshot)
    await open('Nothing playing')
    expect(screen.queryByRole('button', { name: 'Play queue' })).toBeNull()
    await guest.update(Response.json({ ...snapshot, version: 8, queue: undefined, state: { ...snapshot.state, autoplay: true } }))
    expect(button('Play queue')).toBeEnabled()
  })

  it('retains the held queue, shows attribution and edits the correct entries, including undo', async () => {
    const guest = invite()
    await open()
    await guest.update(Response.json({ ...session(), version: 8, queue: undefined }))
    await click('Queue')
    expect(button('Play Soft Signal')).toHaveTextContent('Added by Guest 1')
    expect(screen.queryByRole('button', { name: /to library/ })).toBeNull()
    await click('More options for Soft Signal')
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Move to bottom' }))
    await waitFor(() => expect(guest.commands[0]?.command).toMatchObject({ type: 'moveInQueue', entryId: 'soft-signal', toIndex: 1 }))
    await click('Play Underwater Light')
    await click('Remove Blue in the Dark from queue')
    await waitFor(() => expect(guest.commands[2]?.command).toEqual({ type: 'removeFromQueue', entryId: 'blue-in-the-dark' }))
    expect(guest.commands[1]?.command).toEqual({ type: 'playQueueEntry', entryId: 'underwater-light' })
    await click('Undo')
    await waitFor(() => expect(guest.commands[3]?.command).toEqual({ type: 'undo', commandId: guest.commands[2]!.commandId }))
    await click('Autoplay')
    await waitFor(() => expect(guest.commands[4]?.command.type).toBe('setAutoplay'))
  })

  it('shows the songs already heard together, plays them again, and leaves clearing the history to the host', async () => {
    const snapshot = session()
    snapshot.queue!.playedInCycle = [entry('stay-until-morning')]
    snapshot.queue!.history = [entry('after-the-rain'), entry('stay-until-morning')]
    const guest = invite(snapshot)
    await open()
    await click('Queue')
    expect(screen.getByRole('heading', { name: 'History' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Previous' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Clear queue history' })).toBeNull()
    await click('Play Stay Until Morning')
    await waitFor(() => expect(guest.commands[0]?.command).toEqual({ type: 'playQueueEntry', entryId: 'stay-until-morning' }))
    await click(`Play ${track('after-the-rain').title}`)
    await waitFor(() => expect(guest.commands.slice(1).map(edit => edit.command)).toMatchObject([
      { type: 'enqueue', tracks: [{ trackId: track('after-the-rain').id }], placement: 'next' }, { type: 'next' },
    ]))
  })

  it.each(['touch', 'mouse'])('moves a suggestion to the start of the queue with a %s drag', async pointerType => {
    const snapshot = session()
    snapshot.state.autoplay = true
    snapshot.queue!.autoplayQueue = [{ ...entry('stay-until-morning'), autoplay: true }]
    const guest = invite(snapshot)
    if (pointerType === 'mouse') {
      const match = window.matchMedia.bind(window)
      vi.stubGlobal('matchMedia', (query: string) => ({ ...match(query), matches: query.includes('min-width: 56rem') }))
    }
    await open()
    if (pointerType === 'touch') await click('Queue')
    const lists = screen.getAllByRole('list')
    expect(lists).toHaveLength(3)
    lists.forEach((list, index) => {
      list.getBoundingClientRect = () => new DOMRect(0, [100, 270, 390][index], 300, 96)
    })
    const row = button('Play Stay Until Morning')
    const pointer = { pointerType, pointerId: 1, button: 0 }
    vi.useFakeTimers()
    try {
      fireEvent.pointerDown(row, { ...pointer, clientY: 414 })
      if (pointerType === 'touch') act(() => { vi.advanceTimersByTime(360) })
      fireEvent.pointerMove(row, { ...pointer, clientY: 124 })
      fireEvent.pointerUp(row, pointer)
    } finally {
      vi.useRealTimers()
    }
    await waitFor(() => expect(guest.commands.map(edit => edit.command)).toEqual([
      { type: 'moveInQueue', entryId: 'stay-until-morning', toList: 'manual', toIndex: 0 },
    ]))
    expect(within(lists[0]!).getAllByRole('listitem')[0]).toHaveTextContent('Stay Until Morning')
  })

  it('moves across all three lists with the keyboard, keeps focus, and exposes the queue actions without a pointer', async () => {
    const snapshot = session()
    snapshot.state.autoplay = true
    snapshot.queue!.autoplayQueue = [{ ...entry('stay-until-morning'), autoplay: true }]
    const guest = invite(snapshot)
    const user = userEvent.setup()
    await open()
    act(() => button('Queue').focus())
    await user.keyboard('{Enter}')
    act(() => button('Play Blue in the Dark').focus())
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}')
    expect(button('Play Blue in the Dark')).toHaveFocus()
    expect(guest.commands.map(edit => edit.command)).toEqual([
      { type: 'moveInQueue', entryId: 'blue-in-the-dark', toIndex: 0, toList: 'queue' },
      { type: 'moveInQueue', entryId: 'blue-in-the-dark', toIndex: 1 },
      { type: 'moveInQueue', entryId: 'blue-in-the-dark', toIndex: 0, toList: 'autoplayQueue' },
    ])
    await user.keyboard('{Shift>}{F10}{/Shift}')
    const menu = await screen.findByRole('menu')
    for (const name of ['Play now', 'Play next', 'Add to queue', 'Remove from queue', 'Go to artist', 'Go to album']) {
      expect(within(menu).getByRole('menuitem', { name })).toBeEnabled()
    }
    await user.keyboard('{Escape}')
    act(() => button('Clear queue').focus())
    await user.keyboard('{Enter}')
    expect(guest.commands.at(-1)?.command).toEqual({ type: 'clearQueue' })
    const clear = guest.commands.at(-1)!
    act(() => button('Undo').focus())
    await user.keyboard('{Enter}')
    expect(guest.commands.at(-1)?.command).toEqual({ type: 'undo', commandId: clear.commandId })
  }, 15_000)

  it('tabs to the row actions and supports Shift-selection and batch removal from the keyboard', async () => {
    const guest = invite()
    const user = userEvent.setup()
    await open()
    act(() => button('Queue').focus())
    await user.keyboard('{Enter}')
    const row = button('Play Soft Signal')
    act(() => row.focus())
    await user.tab()
    expect(button('More options for Soft Signal')).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(await screen.findByRole('menuitem', { name: 'Move to bottom' })).toBeEnabled()
    expect(screen.getByRole('menuitem', { name: 'Move to top' })).toHaveAttribute('aria-disabled', 'true')
    await user.keyboard('{Escape}')
    await user.tab()
    expect(button('Remove Soft Signal from queue')).toHaveFocus()
    act(() => row.focus())
    await user.keyboard('{Shift>}{ArrowDown}{/Shift}')
    const bar = within(await screen.findByRole('toolbar', { name: 'Selected songs' }))
    for (const name of ['Move to top', 'Move to end', 'Remove from queue', 'Clear selection']) expect(bar.getByRole('button', { name })).toBeEnabled()
    expect(bar.queryByRole('button', { name: /library|playlist/ })).toBeNull()
    act(() => bar.getByRole('button', { name: 'Remove from queue' }).focus())
    await user.keyboard('{Enter}')
    expect(guest.commands.map(edit => edit.command)).toEqual([
      { type: 'removeFromQueue', entryId: 'soft-signal' },
      { type: 'removeFromQueue', entryId: 'blue-in-the-dark' },
    ])
  }, 15_000)

  it('searches both sources and plays and queues on demand', async () => {
    const guest = invite()
    await open()
    await click('Search')
    await userEvent.type(screen.getByRole('searchbox'), 'blue')
    const result = await screen.findByRole('button', { name: 'Play ' + demo.title })
    expect(button('Play Night Swimming')).toBeEnabled()
    expect(button(/Soft Signal \(Live\), Not available/)).toBeDisabled()
    expect(within(screen.getByRole('group', { name: 'Show' })).getAllByRole('button').map(chip => chip.textContent))
      .toEqual(['All', 'Songs', 'Albums', 'Artists', 'Lyrics', 'Credits'])
    expect(screen.queryByRole('button', { name: 'Playlists' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Mixes' })).toBeNull()
    await userEvent.click(result)
    await click('Add ' + demo.title + ' to queue')
    await click('More options for ' + demo.title)
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Play next' }))
    await waitFor(() => expect(guest.commands).toHaveLength(3))
    const tracks = [expect.objectContaining({ trackId: demo.id, state: 'preparing' })]
    expect(guest.commands[0]!.command).toMatchObject({ type: 'playTracks', context: { type: 'search', title: 'blue', id: null }, tracks })
    expect(guest.commands[1]!.command).toMatchObject({ type: 'enqueue', placement: 'last', tracks })
    expect(guest.commands[2]!.command).toMatchObject({ type: 'enqueue', placement: 'next', tracks })
  }, 15_000)

  it('keeps album and artist navigation inside the remote and preserves the search', async () => {
    const guest = invite()
    guest.albumPage.mockImplementation(url => Number(url.searchParams.get('wait')) > 0 ? record : { ...record, detailPending: true, discs: [] })
    await open()
    await click('Search')
    await userEvent.type(screen.getByRole('searchbox'), 'blue')
    await userEvent.click(await screen.findByRole('button', { name: /Blue Hour Album/ }))
    expect(await screen.findByRole('heading', { name: 'Blue Hour' })).toBeVisible()
    await userEvent.click(await screen.findByRole('button', { name: 'Shuffle' }))
    expect(Number(guest.albumPage.mock.calls.at(-1)![0].searchParams.get('wait'))).toBeGreaterThan(0)
    await waitFor(() => expect(guest.commands[0]?.command).toMatchObject({ type: 'playTracks', context: { type: 'album', id: record.id }, shuffle: true }))
    await click('Mira Vale')
    expect(await screen.findByRole('heading', { name: 'Mira Vale' })).toBeVisible()
    await click('Back')
    expect(await screen.findByRole('heading', { name: 'Blue Hour' })).toBeVisible()
    await click('Back')
    expect(screen.getByRole('searchbox')).toHaveValue('blue')
    expect(guest.fetch.mock.calls.every(([url]) => url.startsWith('/api/v1/jam/'))).toBe(true)
  }, 15_000)

  it('keeps the collection available while the catalog responds, then pages without losing earlier songs', async () => {
    const guest = invite()
    const initial = allTracks.slice(0, 30)
    let status: SearchResponse['catalogStatus'] = 'pending'
    guest.find.mockImplementation(url => ({
      library: results({ tracks: status !== 'ready' ? [song] : url.searchParams.get('offset') === '30' ? [song, allTracks[30]!] : initial }),
      catalog: null, catalogStatus: status,
    }))
    await open()
    await click('Search')
    await click('Songs')
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'blue' } })
    expect(await screen.findByText('Searching the catalog…')).toBeVisible()
    status = 'failed'
    expect(await screen.findByText('The catalog didn’t respond')).toBeVisible()
    expect(button('Play Night Swimming')).toBeEnabled()
    status = 'ready'
    await click('Try again')
    await userEvent.click(await screen.findByRole('button', { name: 'Show more' }))
    await waitFor(() => expect(guest.find.mock.calls.at(-1)![0].searchParams.get('offset')).toBe('30'))
    expect(guest.find.mock.calls.at(-1)![0].searchParams.get('type')).toBe('track')
    expect(await screen.findByText(allTracks[30]!.title)).toBeVisible()
    expect(screen.getAllByRole('button', { name: 'Play Night Swimming' })).toHaveLength(1)
  }, 15_000)

  it('coalesces volume changes without snapping back when an older command is acknowledged', async () => {
    const guest = invite()
    let acknowledge!: (response: Response) => void
    guest.reply.mockImplementationOnce(() => new Promise(resolve => { acknowledge = resolve }))
    await open()
    const volume = screen.getByRole('slider', { name: 'Volume' })
    fireEvent.keyDown(volume, { key: 'ArrowUp' })
    await waitFor(() => expect(guest.commands).toHaveLength(1))
    fireEvent.keyDown(volume, { key: 'ArrowUp' })
    fireEvent.keyDown(volume, { key: 'ArrowUp' })
    await guest.update(Response.json({ ...session(), version: 8, queue: undefined, volume: 0.55 }))
    expect(volume).toHaveAttribute('aria-valuenow', '65')
    await act(async () => acknowledge(Response.json({ ok: true, version: 8 })))
    expect(guest.commands.map(item => item.command)).toEqual([{ type: 'setVolume', value: 0.55 }, { type: 'setVolume', value: 0.65 }])
    expect(volume).toHaveAttribute('aria-valuenow', '65')
    await guest.update(Response.json({ ...session(), version: 10, queue: undefined, volume: 0.25 }))
    expect(volume).toHaveAttribute('aria-valuenow', '25')
  })

  it('drops a queued seek when another guest changes songs before it can be sent', async () => {
    const guest = invite()
    let acknowledge!: (response: Response) => void
    guest.reply.mockImplementationOnce(() => new Promise(resolve => { acknowledge = resolve }))
    await open()
    await click('Mute')
    await waitFor(() => expect(guest.commands).toHaveLength(1))
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Seek' }), { key: 'ArrowRight' })
    const next = session()
    next.state.current = entry('stay-until-morning')
    next.state.positionMs = 0
    await guest.update(Response.json({ ...next, version: 9, queue: undefined }))
    await act(async () => acknowledge(Response.json({ ok: true, version: 8 })))
    expect(await screen.findByRole('heading', { name: 'Stay Until Morning' })).toBeVisible()
    expect(screen.getByRole('slider', { name: 'Seek' })).toHaveAttribute('aria-valuenow', '0')
    expect(guest.commands).toHaveLength(1)
  })

  it('drops a queued volume change when playback moves to a speaker with the same name', async () => {
    const guest = invite()
    let acknowledge!: (response: Response) => void
    guest.reply.mockImplementationOnce(() => new Promise(resolve => { acknowledge = resolve }))
    await open()
    await click('Play')
    await waitFor(() => expect(guest.commands).toHaveLength(1))
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Volume' }), { key: 'ArrowUp' })
    await guest.update(Response.json({ ...session(), version: 9, queue: undefined, outputId: 'speaker-2', volume: 0.3 }))
    await act(async () => acknowledge(Response.json({ ok: true, version: 8 })))
    expect(screen.getByRole('slider', { name: 'Volume' })).toHaveAttribute('aria-valuenow', '30')
    expect(guest.commands).toHaveLength(1)
  })

  it('rolls back rejected edits and uses the regular playback keys outside fields', async () => {
    const guest = invite()
    guest.reply.mockResolvedValueOnce(Response.json({ error: { code: 'device_unavailable', message: 'No playback device' } }, { status: 409 }))
    await open()
    fireEvent.keyDown(window, { key: ' ' })
    expect(await screen.findByText('No playback device')).toBeVisible()
    expect(button('Play')).toBeEnabled()
    fireEvent.keyDown(window, { key: 'ArrowLeft', shiftKey: true })
    await waitFor(() => expect(guest.commands[1]?.command).toEqual({ type: 'previous' }))
    await click('Search')
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: ' ' })
    await click('Show Now Playing')
    expect(guest.commands).toHaveLength(2)
  })

  it('leaves the current song alone when the one picked from the history can’t be queued', async () => {
    const snapshot = session()
    snapshot.queue!.history = [entry('after-the-rain')]
    const guest = invite(snapshot)
    guest.reply.mockResolvedValueOnce(Response.json({ error: { code: 'queue_full', message: 'The queue is full' } }, { status: 409 }))
    await open()
    await click('Queue')
    await click(`Play ${track('after-the-rain').title}`)
    expect(await screen.findByText('The queue is full')).toBeVisible()
    await click('Play')
    await waitFor(() => expect(guest.commands.map(edit => edit.command.type)).toEqual(['enqueue', 'play']))
  })

  it('replaces a held read on wake, ignores its stale answer, and stops on host removal', async () => {
    const guest = invite()
    await open()
    const old = guest.reads.at(-1)!
    act(() => window.dispatchEvent(new Event('pageshow')))
    expect(old.signal.aborted).toBe(true)
    expect(guest.route('session').at(-1)![0]).toBe('/api/v1/jam/session?queueVersion=3')
    await guest.update(Response.json({ ...session(), version: 9, deviceName: null, outputId: null, queue: undefined }))
    await act(async () => old.answer(Response.json({ ...session(), version: 8 })))
    expect(screen.getByText(/Ask the host to open Squirmy/)).toBeVisible()
    act(() => window.dispatchEvent(new Event('offline')))
    expect(screen.getByText('Reconnecting…')).toBeVisible()
    act(() => window.dispatchEvent(new Event('online')))
    await guest.update(Response.json({ error: { code: 'jam_removed', message: 'Removed' } }, { status: 403 }))
    expect(await screen.findByRole('heading', { name: /host removed you/ })).toBeVisible()
    expect(sessionStorage.getItem('squirmy.jam.' + link)).toBe(guestToken)
    expect(screen.queryByRole('slider')).toBeNull()
    expect(guest.route('join')).toHaveLength(1)
  })

  it('keeps a guest’s queue timer open-ended when the next song has no summary', async () => {
    const snapshot = session()
    snapshot.state.repeat = 'one'
    snapshot.state.sleepTimer = { kind: 'queue' }
    snapshot.queue = { ...snapshot.queue!, manual: [], queue: [] }
    const guest = invite(snapshot)
    await open()
    expect(button(/Sleep timer/)).toHaveAccessibleName(/left$/)

    guest.summaryFor.mockImplementation(() => { throw new TypeError('Connection lost') })
    await guest.update(Response.json({
      ...snapshot, version: 8, queueVersion: 4, queue: { ...snapshot.queue, queue: [entry('soft-signal')] },
    }))
    await waitFor(() => expect(guest.summaryFor).toHaveBeenCalledWith(track('soft-signal').id))
    expect(button(/Sleep timer/)).toHaveAccessibleName('Sleep timer, end of queue')
  })

  it('previews sleep timer edits optimistically and settles pending edits from appliedCommandId before HTTP ack', async () => {
    const guest = invite()
    let acknowledge!: (response: Response) => void
    guest.reply.mockImplementationOnce(() => new Promise(resolve => { acknowledge = resolve }))
    await open()
    await click('Sleep timer')
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'End of song' }))
    await waitFor(() => expect(guest.commands).toHaveLength(1))
    expect(guest.commands[0]?.command).toEqual({ type: 'setSleepTimer', timer: { kind: 'track' } })
    const timerButton = screen.getByRole('button', { name: /Sleep timer/ })
    expect(timerButton).toHaveAttribute('aria-pressed', 'true')
    // Snapshot arrives before the HTTP command reply: host already applied the command
    // and then turned the sleep timer off at a newer version.
    await guest.update(Response.json({
      ...session(),
      version: 9,
      appliedCommandId: guest.commands[0]!.commandId,
      queue: undefined,
    }))
    expect(screen.getByRole('button', { name: 'Sleep timer' })).toHaveAttribute('aria-pressed', 'false')
    await act(async () => acknowledge(Response.json({ ok: true, version: 8 })))
    expect(screen.getByRole('button', { name: 'Sleep timer' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('clears the stored token on jam_expired so reloading or retrying joins cleanly without looping', async () => {
    const guest = invite()
    await open()
    expect(sessionStorage.getItem('squirmy.jam.' + link)).toBe(guestToken)
    await guest.update(Response.json({ error: { code: 'jam_expired', message: 'This remote has expired.' } }, { status: 401 }))
    expect(await screen.findByRole('heading', { name: 'Your access has expired' })).toBeVisible()
    expect(sessionStorage.getItem('squirmy.jam.' + link)).toBeNull()
    await click('Try again')
    expect(await screen.findByRole('heading', { name: song.title })).toBeVisible()
    expect(guest.route('join')).toHaveLength(2)
    expect(JSON.parse(String(guest.route('join')[1]![1].body))).toEqual({ token: link })
  })

  it('clears a stale token when join rejects with jam_expired and shows dedicated copy for jam_full', async () => {
    sessionStorage.setItem('squirmy.jam.' + link, 'stale-token')
    const joined: JamJoined = { guestToken, participantId, snapshot: session() }
    const joins: Record<string, unknown>[] = []
    let attempt = 0
    vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit) => {
      const url = new URL(path, 'https://example.test')
      const route = url.pathname.slice('/api/v1/jam/'.length)
      if (route === 'join') {
        joins.push(JSON.parse(String(init.body)))
        attempt++
        if (attempt === 1) return Response.json({ error: { code: 'jam_expired', message: 'This remote has expired.' } }, { status: 401 })
        if (attempt === 2) return Response.json({ error: { code: 'jam_full', message: 'This listening session is full.' } }, { status: 409 })
        return Response.json(joined)
      }
      if (route === 'session') return new Promise<Response>(() => {})
      if (route === 'tracks/summaries') {
        const wanted: { id: string }[] = JSON.parse(String(init.body)).tracks
        return Response.json({ tracks: wanted.map(({ id }) => allTracks.find(item => item.id === id)), requestedIds: wanted.map(item => item.id) })
      }
      throw new Error('Unexpected guest request ' + path)
    }))
    render(
      <StrictMode>
        <MemoryRouter initialEntries={['/jam/' + link]}>
          <TooltipProvider><AppRoutes /></TooltipProvider>
        </MemoryRouter>
      </StrictMode>,
    )
    expect(await screen.findByRole('heading', { name: 'Your access has expired' })).toBeVisible()
    expect(sessionStorage.getItem('squirmy.jam.' + link)).toBeNull()
    expect(joins[0]).toEqual({ token: link, guestToken: 'stale-token' })
    await click('Try again')
    expect(await screen.findByRole('heading', { name: 'This listening session is full' })).toBeVisible()
    expect(screen.queryByText('Couldn’t load this listening session')).toBeNull()
    expect(joins[1]).toEqual({ token: link })
    await click('Try again')
    expect(await screen.findByRole('heading', { name: song.title })).toBeVisible()
    expect(joins[2]).toEqual({ token: link })
  })

  it('explains preparing and failed playback, and can skip a failed song', async () => {
    const snapshot = session()
    snapshot.state.current!.state = 'preparing'
    const guest = invite(snapshot)
    await open()
    expect(screen.getByText('Preparing song…')).toBeVisible()
    snapshot.state.current!.state = 'failed'
    await guest.update(Response.json({ ...snapshot, version: 8, queue: undefined }))
    expect(screen.getByText('Couldn’t play this song')).toBeVisible()
    await click('Skip')
    await waitFor(() => expect(guest.commands[0]!.command).toEqual({ type: 'next' }))
  })
})

describe('the host’s library on a guest link', () => {
  const room = (allowed = true, libraryVersion = 0) => ({ ...session(), allowLibraryEdits: allowed, libraryVersion })
  const playlist = { ...playlists[0], editable: true }
  const shared = { ...playlists[1], editable: false }
  const cards = [
    { kind: 'liked', pinned: true },
    { kind: 'playlist', playlist, pinned: false },
    { kind: 'mix', mix: customMix, pinned: false },
    { kind: 'album', album: summary(record), pinned: false },
    { kind: 'artist', artist, pinned: false },
  ]
  const page = (items: unknown[], nextCursor: string | null = null) => Response.json({ items, nextCursor })
  const menu = (label: string) => userEvent.click(screen.getByRole('menuitem', { name: label }))

  function hosted(allowed = true) {
    const guest = invite(room(allowed))
    guest.library.mockImplementation((path, url, init) => {
      if (init.method !== 'GET') return Response.json({ ok: true })
      switch (path) {
        case 'items': return page(cards)
        case 'albums': return page([summary(record)])
        case 'artists': return page([artist])
        case 'tracks': return page([song, demo])
        case 'liked': return url.searchParams.has('cursor') ? page([track('amber')]) : page([song], 'more+/songs')
        case 'playlists': return page([playlist, shared])
        case 'mixes': return page([customMix])
        case 'playlists/' + playlist.id: return Response.json(playlist)
        case 'playlists/' + shared.id: return Response.json(shared)
        case 'mixes/' + customMix.id: return Response.json(customMix)
        default: throw new Error('Unexpected library path ' + path)
      }
    })
    return guest
  }

  beforeEach(() => {
    // The same layout stand-in used by LibraryView's virtual lists.
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(460)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(700)
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(200)
  })
  afterEach(() => vi.restoreAllMocks())

  it('shows the host’s real collections, plays paginated Liked Songs and returns to Library after browsing', async () => {
    const guest = hosted()
    await open()
    expect(guest.route('session')[0][0]).toContain('queueVersion=3&libraryVersion=0')
    expect(guest.library).not.toHaveBeenCalled()
    await click('Library')
    expect(await screen.findByRole('heading', { name: /Kai.*Library/ })).toBeVisible()
    expect(await screen.findByRole('button', { name: 'After Dark' })).toBeVisible()
    expect(screen.getByText('Can edit')).toBeVisible()
    expect(guest.route('library/items')[0][0]).toContain('sort=played')
    await click('Liked Songs')
    await screen.findByRole('button', { name: 'Play Amber' })
    expect(guest.route('library/liked').at(-1)![0]).toContain('cursor=more%2B%2Fsongs')
    await click('Play Amber')
    expect(guest.commands[0]?.command).toMatchObject({
      type: 'playTracks', context: { type: 'liked', title: 'Liked Songs', id: null }, startIndex: 1,
      tracks: [{ trackId: song.id }, { trackId: track('amber').id }],
    })
    await click('Back')
    expect(button('Library')).toHaveAttribute('aria-current', 'page')
    await click('Albums')
    await userEvent.click(await screen.findByRole('button', { name: record.title }))
    expect(await screen.findByRole('heading', { name: record.title })).toBeVisible()
    await click('Back')
    expect(button('Albums')).toHaveAttribute('aria-pressed', 'true')
    await click('Artists')
    await userEvent.click(await screen.findByRole('button', { name: artist.name }))
    expect(await screen.findByRole('heading', { name: artist.name })).toBeVisible()
    await click('Back')
    await click('Songs')
    await userEvent.click(await screen.findByRole('button', { name: 'Play ' + demo.title }))
    expect(guest.commands.at(-1)?.command).toMatchObject({ type: 'playTracks', startIndex: 1, tracks: [{}, { trackId: demo.id }] })
    await click('Mixes')
    await userEvent.click(await screen.findByRole('button', { name: customMix.name }))
    expect(await screen.findByRole('heading', { name: customMix.name })).toBeVisible()
    expect(screen.queryByRole('button', { name: /Remove Morning Focus/ })).toBeNull()
    await click('Shuffle')
    expect(guest.commands.at(-1)?.command).toMatchObject({ type: 'playTracks', shuffle: true, context: { type: 'mix', id: customMix.id } })
  }, 15_000)

  it.each([
    ['playlist', playlist.id, playlist.name],
    ['mix', customMix.id, customMix.name],
  ])('returns to the Library when an open %s disappears on another device', async (kind, id, name) => {
    const guest = hosted()
    await open()
    await click('Library')
    await userEvent.click(await screen.findByRole('button', { name }))
    expect(await screen.findByRole('heading', { name })).toBeVisible()
    const read = guest.library.getMockImplementation()!
    guest.library.mockImplementation((path, url, init) => {
      if (path === (kind === 'mix' ? 'mixes/' : 'playlists/') + id) {
        return Response.json({ error: { code: kind + '_not_found', message: 'No longer in Library.' } }, { status: 404 })
      }
      return path === 'items' ? page(cards.filter(card => card.kind !== kind)) : read(path, url, init)
    })
    await guest.update(Response.json({ ...room(true, 1), queue: undefined }))
    expect(await screen.findByRole('heading', { name: /Kai.*Library/ })).toBeVisible()
    await waitFor(() => expect(screen.queryByRole('button', { name })).toBeNull())
    expect(screen.queryByRole('heading', { name })).toBeNull()
    expect(guest.route('join')).toHaveLength(1)
  })

  it('lets guests view, play and queue music in read-only mode and follows live hearts without a playback change', async () => {
    const guest = hosted(false)
    await open()
    expect(screen.getByRole('img', { name: /Night Swimming saved in Kai/ })).toBeVisible()
    await click('Library')
    expect(await screen.findByRole('button', { name: record.title })).toBeVisible()
    expect(screen.getByText('View only')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'New playlist' })).toBeNull()
    expect(screen.queryByRole('button', { name: /More options for Liked/ })).toBeNull()
    await click('After Dark')
    await userEvent.click(await screen.findByRole('button', { name: 'Play Amber' }))
    expect(guest.commands.at(-1)?.command).toMatchObject({ type: 'playTracks', context: { type: 'playlist', id: playlist.id } })
    await click('Add Amber to queue')
    expect(guest.commands.at(-1)?.command).toMatchObject({ type: 'enqueue', placement: 'last' })
    await click('More options for Amber')
    expect(screen.queryByRole('menuitem', { name: /library|playlist/i })).toBeNull()
    await userEvent.keyboard('{Escape}')
    await click('Now Playing')
    guest.summaryFor.mockImplementation(id => id === song.id ? { ...song, liked: false } : allTracks.find(item => item.id === id))
    await guest.update(Response.json({ ...room(true, 1), queue: undefined }))
    expect(await screen.findByRole('button', { name: 'Save Night Swimming to library' })).toBeVisible()
    expect(guest.route('session').at(-1)![0]).toContain('libraryVersion=1')
    await click('Queue')
    expect(button('Save Soft Signal to library')).toBeEnabled()
    await click('More options for Soft Signal')
    expect(screen.getByRole('menuitem', { name: 'Add to playlist…' })).toBeEnabled()
    await guest.update(Response.json({ ...room(false, 2), queue: undefined }))
    expect(screen.queryByRole('menuitem', { name: /library|playlist/i })).toBeNull()
    expect(screen.getByRole('menuitem', { name: 'Remove from queue' })).toBeEnabled()
    expect(guest.library.mock.calls.every(([, , init]) => init.method === 'GET')).toBe(true)
  }, 15_000)

  it('uses the isolated guest credential for hearts and pins, even inside a signed-in browser', async () => {
    const guest = hosted()
    const account = fakeServices()
    const { queryClient } = renderWithApp(<AppRoutes />, '/jam/' + link, account.services)
    queryClient.setQueryData(queryKeys.album(record.id), { ...record, title: 'Private edition' })
    await userEvent.click(await screen.findByRole('button', { name: 'Remove Night Swimming from library' }))
    expect(button('Save Night Swimming to library')).toBeEnabled()
    await click('Queue')
    await click('Save Soft Signal to library')
    expect(button('Remove Soft Signal from library')).toBeEnabled()
    await click('Search')
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'blue' } })
    await userEvent.click(await screen.findByRole('button', { name: 'Remove Blue Hour from library' }))
    await click('Remove Mira Vale from library')
    await click('Library')
    await userEvent.click(await screen.findByRole('button', { name: 'More options for Liked Songs' }))
    await menu('Unpin')
    const writes = guest.library.mock.calls.filter(([, , init]) => init.method !== 'GET')
    expect(writes.map(([path, , init]) => [init.method, path])).toEqual([
      ['DELETE', 'likes/track/' + song.id], ['PUT', 'likes/track/' + track('soft-signal').id],
      ['DELETE', 'likes/album/' + record.id], ['DELETE', 'likes/artist/' + artist.id],
      ['DELETE', 'pins/liked/' + LIKED_SONGS_ID],
    ])
    for (const [url, init] of guest.fetch.mock.calls) {
      expect(url).toMatch(/^\/api\/v1\/jam\//)
      expect(init).toMatchObject({ credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' })
      const headers = new Headers(init.headers)
      expect(headers.has('Authorization')).toBe(false)
      if (!url.endsWith('/join')) expect(headers.get('X-Jam-Token')).toBe(guestToken)
    }
    expect(queryClient.getQueryData(queryKeys.album(record.id))).toMatchObject({ title: 'Private edition', liked: true })
    expect(account.api.userdata.like).not.toHaveBeenCalled()
    expect(account.api.userdata.unlike).not.toHaveBeenCalled()
    expect(account.api.userdata.playlists).not.toHaveBeenCalled()
  }, 15_000)

  it('rolls a heart back on live revocation, stays connected and dismisses open editing dialogs', async () => {
    const guest = hosted()
    guest.library.mockResolvedValueOnce(Response.json({ error: { code: 'library_read_only', message: 'The library is view only.' } }, { status: 403 }))
    await open()
    await click('Remove Night Swimming from library')
    expect(await screen.findByRole('img', { name: /Night Swimming saved in Kai/ })).toBeVisible()
    expect(screen.getByText(/Night Swimming. The library is view only/)).toBeInTheDocument()
    await click('Library')
    expect(screen.queryByRole('button', { name: 'New playlist' })).toBeNull()
    await guest.update(Response.json({ ...room(true, 1), queue: undefined }))
    await click('New playlist')
    expect(await screen.findByRole('dialog')).toBeVisible()
    await guest.update(Response.json({ ...room(false, 2), version: 8, queue: undefined }))
    expect(screen.queryByRole('dialog')).toBeNull()
    await guest.update(Response.json({ ...room(true, 3), version: 9, queue: undefined }))
    expect(screen.queryByRole('dialog')).toBeNull()
    await click('Now Playing')
    await click('Play')
    expect(guest.commands.at(-1)?.command).toEqual({ type: 'play' })
  })

  it('updates desktop player and collection hearts together, serializes a quick reversal, and honors newer host edits', async () => {
    const match = window.matchMedia.bind(window)
    vi.stubGlobal('matchMedia', (query: string) => ({ ...match(query), matches: query.includes('min-width: 56rem') }))
    const guest = hosted()
    await open()
    await click('Library')
    await userEvent.click(await screen.findByRole('button', { name: 'Liked Songs' }))
    await screen.findByRole('button', { name: 'Play Amber' })
    const saved = { name: 'Remove Night Swimming from library' }
    const unsaved = { name: 'Save Night Swimming to library' }
    let acknowledge!: (response: Response) => void
    guest.library.mockImplementationOnce(() => new Promise(resolve => { acknowledge = resolve }))
    await userEvent.click(screen.getAllByRole('button', saved)[0])
    expect(screen.getAllByRole('button', unsaved)).toHaveLength(2)
    await userEvent.click(screen.getAllByRole('button', unsaved)[1])
    expect(screen.getAllByRole('button', saved)).toHaveLength(2)
    const methods = () => guest.route('library/likes/track/' + song.id).map(([, init]) => init.method)
    expect(methods()).toEqual(['DELETE'])
    await act(async () => acknowledge(Response.json({ ok: true })))
    await waitFor(() => expect(methods()).toEqual(['DELETE', 'PUT']))
    const read = guest.library.getMockImplementation()!
    guest.library.mockImplementation((path, url, init) => path === 'liked' ? page([track('amber')]) : read(path, url, init))
    guest.summaryFor.mockImplementation(id => id === song.id ? { ...song, liked: false } : allTracks.find(item => item.id === id))
    await guest.update(Response.json({ ...room(true, 1), queue: undefined }))
    expect(await screen.findByRole('button', unsaved)).toBeVisible()
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Play Night Swimming' })).toBeNull())
    expect(button('Play Amber')).toBeEnabled()
  })

  it('retries adding songs without creating another private playlist if the second step fails', async () => {
    const guest = hosted()
    await open()
    await click('More options')
    await menu('Add to playlist…')
    const dialog = within(await screen.findByRole('dialog'))
    await dialog.findByRole('button', { name: /After Dark/ })
    await userEvent.click(dialog.getByRole('button', { name: 'New playlist' }))
    await userEvent.type(screen.getByLabelText('Name'), 'Afternoon')
    guest.library.mockResolvedValueOnce(Response.json({ ...playlist, name: 'Afternoon' }))
      .mockResolvedValueOnce(Response.json({ error: { code: 'failed', message: 'Try again.' } }, { status: 500 }))
    await click('Create and add')
    await userEvent.click(await screen.findByRole('button', { name: 'Retry adding songs' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(guest.route('library/playlists').filter(([, init]) => init.method === 'POST')).toHaveLength(1)
    expect(guest.route('library/playlists/' + playlist.id + '/items')).toHaveLength(2)
  })

  it('adds to editable playlists only, creates private playlists, and edits existing songs by playlist item id', async () => {
    const guest = hosted()
    await open()
    await click('More options')
    await menu('Add to playlist…')
    const dialog = within(await screen.findByRole('dialog'))
    const choice = await dialog.findByRole('button', { name: /After Dark/ })
    expect(dialog.queryByRole('button', { name: /First Light/ })).toBeNull()
    await userEvent.click(choice)
    expect(guest.route('library/playlists/' + playlist.id + '/items')[0][1].body).toBe(JSON.stringify({ tracks: [{ trackId: song.id, albumId: record.id }] }))
    await click('Library')
    await click('Playlists')
    await userEvent.click(await screen.findByRole('button', { name: 'After Dark' }))
    await userEvent.click(await screen.findByRole('button', { name: 'More options for Night Swimming' }))
    await menu('Move down')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    expect(JSON.parse(String(guest.route('library/playlists/' + playlist.id + '/items/move')[0][1].body))).toEqual({
      itemId: playlist.items[0].itemId, toIndex: 1, anchor: { itemId: playlist.items[1].itemId, side: 'after' },
    })
    await click('More options for Night Swimming')
    await menu('Remove from playlist')
    expect(guest.route('library/playlists/' + playlist.id + '/items/' + playlist.items[0].itemId)[0][1].method).toBe('DELETE')
    await click('Back')
    await click('First Light')
    await userEvent.click(await screen.findByRole('button', { name: 'More options for Strange Seasons' }))
    expect(screen.queryByRole('menuitem', { name: 'Remove from playlist' })).toBeNull()
    await userEvent.keyboard('{Escape}')
    await click('Back')
    await click('New playlist')
    await userEvent.type(screen.getByLabelText('Name'), '  New from phone  ')
    guest.library.mockResolvedValueOnce(Response.json({ ...playlist, name: 'New from phone' }))
    await click('Create')
    const create = guest.route('library/playlists').find(([, init]) => init.method === 'POST')
    expect(JSON.parse(String(create![1].body))).toEqual({ name: 'New from phone' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  }, 15_000)

  it('plays a Liked Songs row past COMMAND_TRACK_LIMIT without dropping the tail or surrounding tracks', async () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(56)
    const generated = (index: number): TrackSummary => ({
      ...song,
      id: `00000000-0000-4000-8000-${(index + 1).toString(16).padStart(12, '0')}`,
      title: `Liked Song ${index}`,
    })
    const firstPage = Array.from({ length: COMMAND_TRACK_LIMIT + 100 }, (_, index) => generated(index))
    const tailPage = Array.from({ length: 300 }, (_, index) => generated(COMMAND_TRACK_LIMIT + 100 + index))
    const guest = hosted()
    const baseLibrary = guest.library.getMockImplementation()!
    guest.library.mockImplementation((path, url, init) => {
      if (path === 'liked') {
        return url.searchParams.get('cursor') === 'tail' ? page(tailPage) : page(firstPage, 'tail')
      }
      return baseLibrary(path, url, init)
    })
    await open()
    await click('Library')
    await userEvent.click(await screen.findByRole('button', { name: 'Liked Songs' }))
    const list = await screen.findByRole('list', { name: 'Liked Songs' })
    const scroller = list.closest('section')!
    const targetIndex = COMMAND_TRACK_LIMIT + 5
    fireEvent.scroll(scroller, { target: { scrollTop: targetIndex * 56 } })
    await userEvent.click(await within(list).findByRole('button', { name: `Play Liked Song ${targetIndex}` }))
    await waitFor(() => expect(guest.commands).toHaveLength(1))
    const command = guest.commands[0]!.command
    expect(command.type).toBe('playTracks')
    if (command.type !== 'playTracks') return
    expect(command.tracks).toHaveLength(COMMAND_TRACK_LIMIT)
    expect(command.startIndex).toBe(COMMAND_TRACK_LIMIT - 300)
    expect(command.tracks[command.startIndex!]?.trackId).toBe(firstPage[targetIndex]!.id)
    // Tail songs after the tapped row are loaded and kept in the command window.
    expect(command.tracks.at(-1)?.trackId).toBe(tailPage[204]!.id)
    // Preceding songs remain available before startIndex for Previous.
    expect(command.tracks[0]?.trackId).toBe(firstPage[305]!.id)
    expect(guest.route('library/liked').some(([url]) => url.includes('cursor=tail'))).toBe(true)
  }, 15_000)
})
