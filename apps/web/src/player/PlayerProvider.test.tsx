import { act, createEvent, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ApiError, splitSession, type EngineEvent } from '@squirmy/client-core'
import { COMMAND_TRACK_LIMIT, QUEUE_LIMIT, queryKeys, UNDO_LIMIT } from '@squirmy/contracts/runtime'
import type { PlaybackDescriptor, QueueEntry, TrackSummary } from '@squirmy/contracts'
import { Suspense, useEffect } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppRoutes } from '@/App'
import { CurrentUserContext } from '@/auth/session'
import { album, allTracks, playlistDetail, track } from '@/fixtures/catalog'
import { currentUser, userSettings } from '@/fixtures/server'
import { AUDIO_STORAGE_KEY, BYPASS_EQUALIZER_CURVE, readOutputKey, reloadAudioSettings, setEqualizerPreview, setOutputEqualizer } from '@/player/audio-settings'
import { EngineContext } from '@/player/engine/engine-context'
import { DEFAULT_EQUALIZER, type EqualizerCurve } from '@/player/engine/equalizer'
import type { BrowserEngine } from '@/player/engine/types'
import { LibraryProvider } from '@/player/LibraryProvider'
import { OnDemandProvider } from '@/player/OnDemandProvider'
import { usePlayer, type Player } from '@/player/player-context'
import { PlayerProvider } from '@/player/PlayerProvider'
import { RealtimeProvider } from '@/realtime/RealtimeProvider'
import { claimTabDevice } from '@/lib/device'
import { endTrackDrag, startTrackDrag } from '@/lib/drag'
import { TRACK_ROW_HEIGHT } from '@/lib/density'
import { dataTransfer } from '@/test/data-transfer'
import { fakeServices } from '@/test/fake-services'
import { renderWithApp } from '@/test/render'

const blueHour = album('blue-hour')
const availability = (trackId: string) => allTracks.find(track => track.id === trackId)?.availability

/** Plays the album on the page as a whole, from its ⋯ menu. */
async function playAlbum() {
  await userEvent.click(await screen.findByRole('button', { name: 'Play & more' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Play' }))
}

describe('PlayerProvider', () => {
  it('plays an album through the session, never sending what cannot play', async () => {
    const { services, socket } = fakeServices()
    renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
    await playAlbum()

    await waitFor(() => expect(socket.session.current).not.toBeNull())
    const { current, queue, context } = socket.session
    const entries = [current!, ...queue]
    expect(entries.map(entry => availability(entry.trackId))).not.toContain('none')
    expect(entries.find(entry => availability(entry.trackId) === 'on_demand')?.state).toBe('preparing')
    expect(entries).toHaveLength(blueHour.discs.flatMap(disc => disc.tracks).filter(track => track.availability !== 'none').length)
    expect(context).toEqual({ type: 'album', id: blueHour.id, title: 'Blue Hour' })
    expect(socket.session.activeDeviceId).not.toBeNull()
    expect(document.title).toBe('Night Swimming · Mira Vale')
  })

  it('shows the queue hydrated from track summaries, and edits it', async () => {
    const { services, socket } = fakeServices()
    renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
    await playAlbum()
    await userEvent.click(screen.getByRole('button', { name: 'Queue' }))

    const panel = await screen.findByRole('dialog', { name: 'Now Playing' })
    const next = within(panel).getByRole('region', { name: 'Next from: Blue Hour' })
    expect(await within(next).findByRole('button', { name: 'Play Soft Signal' })).toBeInTheDocument()
    await userEvent.click(within(panel).getByRole('button', { name: 'Remove Soft Signal from queue' }))
    await waitFor(() => expect(socket.session.queue.map(entry => entry.trackId)).not.toContain(blueHour.discs[0].tracks[1].id))
    expect(within(next).queryByRole('button', { name: 'Play Soft Signal' })).toBeNull()
  })

  it('stops the queue countdown when a remote addition has no summary', async () => {
    const { services, socket, api } = fakeServices()
    const current = track('night-swimming')
    socket.session.current = { id: 'first', trackId: current.id, albumId: current.album!.id, durationMs: 200_000, state: 'ready' }
    socket.session.positionMs = 195_000
    socket.session.repeat = 'one'
    socket.session.sleepTimer = { kind: 'queue' }
    renderWithApp(<AppRoutes />, '/', services)
    const bar = within(await screen.findByRole('region', { name: 'Player' }))
    expect(await bar.findByRole('button', { name: 'Sleep timer, 5 seconds left' })).toHaveTextContent('0:05')

    api.catalog.trackSummaries.mockRejectedValue(new TypeError('Connection lost'))
    const next = track('soft-signal')
    act(() => socket.serverApply({
      type: 'enqueue', placement: 'last', tracks: [{ trackId: next.id, albumId: next.album!.id, durationMs: next.durationMs }],
    }))
    await waitFor(() => expect(api.catalog.trackSummaries).toHaveBeenCalled())
    expect(bar.getByRole('button', { name: /Sleep timer/ })).toHaveAccessibleName('Sleep timer, end of queue')
  })

  it('retries unresolved summaries when the queue is reopened', async () => {
    const { services, socket, api } = fakeServices()
    const song = track('soft-signal')
    renderWithApp(<AppRoutes />, '/', services)
    await userEvent.click(await screen.findByRole('button', { name: 'Queue' }))
    api.catalog.trackSummaries.mockRejectedValueOnce(new TypeError('Connection lost'))
    act(() => socket.serverApply({
      type: 'enqueue', placement: 'last', tracks: [{ trackId: song.id, albumId: song.album!.id, durationMs: song.durationMs }],
    }))
    await waitFor(() => expect(api.catalog.trackSummaries).toHaveBeenCalledTimes(1))
    const panel = () => within(screen.getByRole('dialog', { name: 'Now Playing' }))
    expect(panel().queryByRole('button', { name: 'Play Soft Signal' })).toBeNull()

    await userEvent.click(panel().getByRole('button', { name: 'Close Now Playing' }))
    await userEvent.click(screen.getByRole('button', { name: 'Queue' }))
    expect(await panel().findByRole('button', { name: 'Play Soft Signal' })).toBeInTheDocument()
    expect(api.catalog.trackSummaries).toHaveBeenCalledTimes(2)
  })

  it('offers Undo on the status line after a queue edit, and the server puts it back', async () => {
    const { services, socket } = fakeServices()
    renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
    await playAlbum()
    await userEvent.click(screen.getByRole('button', { name: 'Queue' }))
    const panel = await screen.findByRole('dialog', { name: 'Now Playing' })
    await waitFor(() => expect(within(panel).getByRole('button', { name: 'Remove Soft Signal from queue' })).toBeInTheDocument())
    const queued = socket.session.queue.map(entry => entry.id)
    await userEvent.click(within(panel).getByRole('button', { name: 'Remove Soft Signal from queue' }))

    expect(await within(panel).findByText('Removed “Soft Signal”')).toBeInTheDocument()
    await userEvent.click(within(panel).getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(socket.session.queue.map(entry => entry.id)).toEqual(queued))
    expect(socket.commands.at(-1)).toEqual({ type: 'undo', commandId: expect.any(String) })
    expect(within(panel).queryByText('Removed “Soft Signal”')).toBeNull()
    expect(await within(panel).findByRole('button', { name: 'Play Soft Signal' })).toBeInTheDocument()
  })

  it('changes the playing track’s heart at once and tells the server', async () => {
    const { services, api } = fakeServices()
    const first = blueHour.discs[0].tracks[0]
    expect(first.liked).toBe(true)
    renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
    await playAlbum()
    const player = await screen.findByRole('region', { name: 'Player' })
    await userEvent.click(await within(player).findByRole('button', { name: `Remove ${first.title} from library` }))
    expect(api.userdata.unlike).toHaveBeenCalledWith('track', first.id)
    expect(await within(player).findByRole('button', { name: `Save ${first.title} to library` })).toBeInTheDocument()
    // The album page shows the same track, from its own cached answer.
    expect(within(screen.getByRole('list', { name: 'Blue Hour tracks' })).getByRole('button', { name: `Save ${first.title} to library` })).toBeInTheDocument()
  })

  it('asks before clearing the history, then clears it at once without removing Previous from', async () => {
    const { services, socket } = fakeServices()
    renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
    await playAlbum()
    // Start the album a second time so the first song stays in History (not part of the new cycle),
    // then advance once so Previous from: Blue Hour also has a song.
    await playAlbum()
    await userEvent.click(screen.getAllByRole('button', { name: 'Next' })[0]!)
    await waitFor(() => expect(socket.session.history).toHaveLength(2))
    await userEvent.click(screen.getByRole('button', { name: 'Queue' }))
    const panel = await screen.findByRole('dialog', { name: 'Now Playing' })
    expect(within(panel).getByRole('heading', { name: 'Previous from: Blue Hour' })).toBeInTheDocument()

    // Cancel keeps it.
    await userEvent.click(within(panel).getByRole('button', { name: 'Clear queue history' }))
    const ask = await screen.findByRole('dialog', { name: 'Clear queue history?' })
    expect(ask).toHaveTextContent('Recently played won’t change.')
    await userEvent.click(within(ask).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Clear queue history?' })).toBeNull())
    expect(socket.session.history).toHaveLength(2)

    await userEvent.click(within(panel).getByRole('button', { name: 'Clear queue history' }))
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Clear queue history?' })).getByRole('button', { name: 'Clear history' }))
    await waitFor(() => expect(socket.session.history).toEqual([]))
    expect(within(panel).queryByRole('heading', { name: 'History' })).toBeNull()
    expect(within(panel).getByRole('heading', { name: 'Previous from: Blue Hour' })).toBeInTheDocument()
    expect(within(panel).getByText('History cleared')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it('shows previous cycle tracks under Previous from without duplicating them in History, and rewinds when clicked', async () => {
    const { services, socket } = fakeServices()
    const tracks = blueHour.discs[0].tracks.filter(song => song.availability !== 'none')
    renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
    // Play a track from another album first so History has a song from before Blue Hour.
    await playAlbum()
    await userEvent.click(screen.getAllByRole('button', { name: 'Next' })[0]!)
    await userEvent.click(screen.getAllByRole('button', { name: 'Next' })[0]!)
    await waitFor(() => expect(socket.session.current?.trackId).toBe(tracks[2]!.id))
    await userEvent.click(screen.getByRole('button', { name: 'Queue' }))
    const panel = await screen.findByRole('dialog', { name: 'Now Playing' })

    // Both played tracks are in Previous from: Blue Hour and not duplicated under History.
    expect(within(panel).queryByRole('heading', { name: 'History' })).toBeNull()
    const previous = within(panel).getByRole('region', { name: 'Previous from: Blue Hour' })
    expect(await within(previous).findByRole('button', { name: `Play ${tracks[0]!.title}` })).toBeInTheDocument()
    expect(within(previous).getByRole('button', { name: `Play ${tracks[1]!.title}` })).toBeInTheDocument()

    // Clicking the first song rewinds the cycle so tracks[1] and tracks[2] return to Next from.
    await userEvent.click(within(previous).getByRole('button', { name: `Play ${tracks[0]!.title}` }))
    await waitFor(() => expect(socket.session.current?.trackId).toBe(tracks[0]!.id))
    expect(socket.session.playedInCycle).toEqual([])
    expect(socket.session.queue.slice(0, 2).map(entry => entry.trackId)).toEqual([tracks[1]!.id, tracks[2]!.id])
  })

  it('says what a command from elsewhere told it on the status line, under the song', async () => {
    const { services, api } = fakeServices()
    const target = album('glass-city')
    const { queryClient } = renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
    // This test exercises the status line. Leave retry and backoff to the query client's tests.
    queryClient.setQueryDefaults(queryKeys.album(target.id), { retry: false })
    await playAlbum()
    api.catalog.album.mockRejectedValue(new ApiError(503, 'unavailable', 'The server is busy.'))
    await userEvent.click(screen.getByRole('link', { name: 'Home' }))
    const rail = await screen.findByRole('region', { name: 'Recently played' })
    await userEvent.click(await within(rail).findByRole('button', { name: `Play ${target.title}` }))
    const player = screen.getByRole('region', { name: 'Player' })
    expect(await within(player).findByText(/^Couldn’t play “.+”\. /)).toBeInTheDocument()
    expect(within(player).getByText(/The server is busy\./)).toBeInTheDocument()
  })
})

describe('the song playing, seen in another list', () => {
  const first = blueHour.discs[0].tracks[0]!

  /** Plays the album's first song from Liked Songs, then opens the album from its row. */
  async function fromLiked() {
    const fake = fakeServices()
    renderWithApp(<AppRoutes />, '/liked', fake.services)
    const liked = await screen.findByRole('list', { name: 'Liked Songs tracks' })
    await userEvent.click(await within(liked).findByRole('button', { name: `Play ${first.title}` }))
    await waitFor(() => expect(fake.socket.session.context).toMatchObject({ type: 'liked' }))
    const playing = fake.socket.session.current!
    expect(playing.trackId).toBe(first.id)
    await userEvent.click(within(liked).getAllByRole('link', { name: blueHour.title })[0]!)
    const list = await screen.findByRole('list', { name: 'Blue Hour tracks' })
    const row = (await within(list).findByRole('button', { name: `Play ${first.title}` })).closest('li')!
    return { ...fake, playing, row }
  }

  it('goes on from that list without stopping', async () => {
    const { socket, playing, row } = await fromLiked()
    await userEvent.click(within(row).getByRole('button', { name: 'Continue from here' }))
    await waitFor(() => expect(socket.session.context).toEqual({ type: 'album', id: blueHour.id, title: blueHour.title }))
    expect(socket.session).toMatchObject({ current: playing, playing: true })
    expect(socket.session.queue[0]?.trackId).toBe(blueHour.discs[0].tracks[1]!.id)
    // It is the list playing now: nothing more to continue from, and its button pauses.
    await waitFor(() => expect(within(row).queryByRole('button', { name: 'Continue from here' })).toBeNull())
    expect(within(row).getByRole('button', { name: `Pause ${first.title}` })).toBeInTheDocument()
  }, 15_000)

  it('starts that list over from the song on a click', async () => {
    const { socket, playing, row } = await fromLiked()
    await userEvent.click(within(row).getByRole('button', { name: `Play ${first.title}` }))
    await waitFor(() => expect(socket.session.context).toMatchObject({ type: 'album', id: blueHour.id }))
    expect(socket.session.current?.id).not.toBe(playing.id)
    expect(socket.session.current?.trackId).toBe(first.id)
  }, 15_000)
})

describe('song menus in the queue and Now Playing', () => {
  const [first, second, third] = blueHour.discs[0].tracks

  it('queues a song of what plays from its menu, and moves a song queued by hand instead of queueing it again', async () => {
    const { services, socket } = fakeServices()
    renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
    await playAlbum()
    await userEvent.click(screen.getByRole('button', { name: 'Queue' }))
    const panel = await screen.findByRole('dialog', { name: 'Now Playing' })
    const next = within(panel).getByRole('region', { name: 'Next from: Blue Hour' })

    // A song of the album moves into Next in queue, as on iOS: it does not play twice.
    for (const song of [second!, third!]) {
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
      await userEvent.click(await within(next).findByRole('button', { name: `More options for ${song.title}` }))
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Add to queue' }))
    }
    await waitFor(() => expect(socket.session.manual.map(entry => entry.trackId)).toEqual([second!.id, third!.id]))
    expect(socket.session.queue.map(entry => entry.trackId)).not.toContain(second!.id)
    expect(socket.session.queue.map(entry => entry.trackId)).not.toContain(third!.id)
    const queued = await within(panel).findByRole('region', { name: 'Next in queue' })

    // The first song queued by hand is next already: its menu moves it to the end.
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    await userEvent.click(within(queued).getByRole('button', { name: `More options for ${second!.title}` }))
    expect(screen.queryByRole('menuitem', { name: 'Play next' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'Add to queue' })).toBeNull()
    await userEvent.click(screen.getByRole('menuitem', { name: 'Move to end' }))
    await waitFor(() => expect(socket.session.manual.map(entry => entry.trackId)).toEqual([third!.id, second!.id]))

    // Now last, it comes back to the front with Play next, and is not queued a second time.
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    await userEvent.click(within(queued).getByRole('button', { name: `More options for ${second!.title}` }))
    expect(screen.queryByRole('menuitem', { name: 'Move to end' })).toBeNull()
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Play next' }))
    await waitFor(() => expect(socket.session.manual.map(entry => entry.trackId)).toEqual([second!.id, third!.id]))
  }, 20_000)

  it('moves a song queued by hand into Next from, offering Undo', async () => {
    const { services, socket } = fakeServices()
    renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
    await playAlbum()
    await userEvent.click(screen.getByRole('button', { name: 'Queue' }))
    const panel = await screen.findByRole('dialog', { name: 'Now Playing' })
    const next = within(panel).getByRole('region', { name: 'Next from: Blue Hour' })
    await userEvent.click(await within(next).findByRole('button', { name: `More options for ${third!.title}` }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Add to queue' }))
    await waitFor(() => expect(socket.session.manual.map(entry => entry.trackId)).toEqual([third!.id]))
    const before = { manual: socket.session.manual.map(entry => entry.id), queue: socket.session.queue.map(entry => entry.id) }

    // The only song of Next in queue moves past its end, to the top of Next from.
    const queued = await within(panel).findByRole('region', { name: 'Next in queue' })
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    fireEvent.keyDown(within(queued).getByRole('button', { name: `Play ${third!.title}` }), { key: 'ArrowDown' })
    await waitFor(() => expect(socket.session.manual).toEqual([]))
    expect(socket.session.queue[0]?.trackId).toBe(third!.id)
    expect(await within(panel).findByText(`Moved “${third!.title}” to Next from: Blue Hour`)).toBeInTheDocument()

    await userEvent.click(within(panel).getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(socket.session.manual.map(entry => entry.id)).toEqual(before.manual))
    expect(socket.session.queue.map(entry => entry.id)).toEqual(before.queue)
  }, 15_000)

  it('has the playing song’s menu in Now Playing, which closes as it goes to the artist', async () => {
    const { services } = fakeServices()
    renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
    await playAlbum()
    const player = await screen.findByRole('region', { name: 'Player' })
    await userEvent.click(within(player).getByRole('button', { name: 'Now Playing' }))
    const nowPlaying = await screen.findByRole('dialog', { name: 'Now Playing' })
    await userEvent.click(await within(nowPlaying).findByRole('button', { name: `More options for ${first!.title}` }))
    expect(await screen.findByRole('menuitem', { name: 'Similar songs' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Add to playlist' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('menuitem', { name: 'Go to album' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Now Playing' })).toBeNull())
  })
})

/** jsdom's drag events carry no pointer position; this gives one. */
const at = (event: Event, clientY: number) => Object.defineProperty(event, 'clientY', { value: clientY })

/** Drags `songs` over `target` and drops them `clientY` px down. */
async function drop(target: HTMLElement, songs: TrackSummary[], clientY: number) {
  const transfer = dataTransfer()
  startTrackDrag({ dataTransfer: transfer }, { tracks: songs, list: null, index: 0 })
  expect(fireEvent(target, at(createEvent.dragOver(target, { dataTransfer: transfer }), clientY))).toBe(false)
  fireEvent(target, at(createEvent.drop(target, { dataTransfer: transfer }), clientY))
  endTrackDrag()
}

describe('queue limits', () => {
  afterEach(endTrackDrag)

  function entries(slug: string, count = 1): QueueEntry[] {
    const song = track(slug)
    return Array.from({ length: count }, (_, index) => ({
      id: `${slug}.${index}`, trackId: song.id, albumId: song.album!.id, durationMs: song.durationMs, state: 'ready',
    }))
  }

  it('refuses an oversized selection whole, without a success message in the bar or its menu', async () => {
    const { services, socket, api } = fakeServices()
    const playlist = playlistDetail('00000000-0000-4000-8400-000000000001')!
    api.userdata.playlist.mockResolvedValue({
      ...playlist,
      items: Array.from({ length: COMMAND_TRACK_LIMIT + 1 }, (_, index) => ({
        ...playlist.items[0]!, itemId: String(index), track: track('amber'),
      })),
    })
    renderWithApp(<AppRoutes />, `/playlist/${playlist.id}`, services)
    const list = await screen.findByRole('list', { name: `${playlist.name} tracks` })
    fireEvent.keyDown(list, { key: 'a', ctrlKey: true })
    const bar = within(screen.getByRole('toolbar', { name: 'Selected songs' }))
    await userEvent.click(bar.getByRole('button', { name: 'Add to queue' }))
    const player = within(screen.getByRole('region', { name: 'Player' }))
    expect(await player.findByText(/Too many songs to queue at once/)).toHaveTextContent(`Add up to ${COMMAND_TRACK_LIMIT.toLocaleString()} songs at a time.`)
    expect(bar.queryByText('Added to queue')).toBeNull()
    await userEvent.click(bar.getByRole('button', { name: 'More options for the selected songs' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Play next' }))
    expect(screen.queryByText('Playing next')).toBeNull()
    expect(player.queryByRole('button', { name: 'Undo' })).toBeNull()
    expect(socket.commands).toEqual([])
  })

  it('accepts exactly the available space after filtering, ignoring history and Autoplay', async () => {
    const { services, socket } = fakeServices()
    socket.session.manual = entries('riverside')
    socket.session.queue = entries('soft-signal', QUEUE_LIMIT - COMMAND_TRACK_LIMIT - 1)
    socket.session.history = entries('night-swimming')
    socket.session.autoplayQueue = entries('static-bloom')
    renderWithApp(<AppRoutes />, '/', services)
    const player = await screen.findByRole('region', { name: 'Player' })
    const songs = Array<TrackSummary>(COMMAND_TRACK_LIMIT).fill(track('amber'))
    songs[1] = { ...track('open-window'), blocked: true }
    await drop(player, [track('soft-signal-live'), ...songs], 0)
    await waitFor(() => expect(socket.session.manual).toHaveLength(COMMAND_TRACK_LIMIT + 1))
    expect(socket.session.manual[0]?.trackId).toBe(track('amber').id)
    expect(socket.session.manual[1]).toMatchObject({ trackId: track('open-window').id, blocked: true })
    expect(socket.session.manual.at(-1)?.trackId).toBe(track('riverside').id)
    expect(within(player).getByRole('button', { name: 'Undo' })).toBeInTheDocument()
  })

  it.each([
    { action: 'Play next', source: 'autoplayQueue', toIndex: 0 },
    { action: 'Add to queue', source: 'queue', toIndex: 1 },
  ] as const)('undoes $action from $source without losing the song or a later edit from another device', async ({ action, source, toIndex }) => {
    const { services, socket } = fakeServices()
    const before = [...entries('soft-signal'), ...entries('static-bloom'), ...entries('amber')]
    const manual = entries('riverside')
    socket.session.manual = manual
    socket.session.autoplay = true
    socket.session[source] = before
    renderWithApp(<AppRoutes />, '/', services)
    await userEvent.click(await screen.findByRole('button', { name: 'Queue' }))
    const panel = within(await screen.findByRole('dialog', { name: 'Now Playing' }))
    await userEvent.click(await panel.findByRole('button', { name: 'More options for Static Bloom' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: action }))
    await waitFor(() => expect(socket.session.manual[toIndex]?.trackId).toBe(before[1]!.trackId))
    expect(socket.session[source]).toEqual([before[0], before[2]])

    const other = entries('night-swimming')[0]!
    act(() => socket.serverApply({ type: 'enqueue', placement: 'last', tracks: [{ trackId: other.trackId, albumId: other.albumId, durationMs: other.durationMs }] }))
    const added = socket.session.manual.at(-1)
    await userEvent.click(await panel.findByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(socket.session.manual).toEqual([...manual, added]))
    expect(socket.session[source]).toEqual(before)
    expect(socket.commands).toEqual([
      { type: 'moveInQueue', entryId: before[1]!.id, toList: 'manual', toIndex },
      { type: 'undo', commandId: expect.any(String) },
    ])
  })

  it('allows Play next from the current list even when the queue is full', async () => {
    const { services, socket } = fakeServices()
    const [song] = entries('static-bloom')
    socket.session.manual = entries('riverside')
    socket.session.queue = [song!, ...entries('soft-signal', QUEUE_LIMIT - 2)]
    renderWithApp(<AppRoutes />, '/', services)
    await userEvent.click(await screen.findByRole('button', { name: 'Queue' }))
    const panel = within(await screen.findByRole('dialog', { name: 'Now Playing' }))
    await userEvent.click(await panel.findByRole('button', { name: 'More options for Static Bloom' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Play next' }))
    await waitFor(() => expect(socket.session.manual[0]).toEqual(song))
    expect(socket.session.queue).toHaveLength(QUEUE_LIMIT - 2)
    expect(panel.queryByText(/Not enough room in the queue/)).toBeNull()
  })

  it('does not move, remove or play other entries after a full queue refuses a drop, promotion or history replay', async () => {
    const { services, socket } = fakeServices()
    socket.session.manual = entries('riverside', 2)
    socket.session.queue = entries('soft-signal', QUEUE_LIMIT - 2)
    socket.session.history = entries('night-swimming')
    socket.session.autoplay = true
    socket.session.autoplayQueue = entries('static-bloom')
    renderWithApp(<AppRoutes />, '/', services)
    await userEvent.click(await screen.findByRole('button', { name: 'Queue' }))
    const panel = within(await screen.findByRole('dialog', { name: 'Now Playing' }))
    await drop(await panel.findByRole('region', { name: 'Next in queue' }), [track('amber')], 60)
    expect(await panel.findByText(/Not enough room in the queue/)).toBeInTheDocument()
    const autoplay = within(panel.getByRole('region', { name: 'Autoplay' }))
    await userEvent.click(autoplay.getByRole('button', { name: 'More options for Static Bloom' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Play next' }))
    expect(screen.queryByText('Playing next')).toBeNull()
    fireEvent.keyDown(autoplay.getByRole('button', { name: 'Play Static Bloom' }), { key: 'ArrowUp' })
    expect(autoplay.queryByText(/Static Bloom moved/)).toBeNull()
    await userEvent.click(panel.getByRole('button', { name: 'Play Night Swimming' }))
    expect(socket.session.current).toBeNull()
    expect(socket.commands).toEqual([])
    expect(panel.queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it('leaves a song in place when Autoplay is full', async () => {
    const { services, socket } = fakeServices()
    socket.session.manual = entries('amber')
    socket.session.autoplay = true
    socket.session.autoplayQueue = entries('static-bloom', QUEUE_LIMIT)
    renderWithApp(<AppRoutes />, '/', services)
    await userEvent.click(await screen.findByRole('button', { name: 'Queue' }))
    const panel = within(await screen.findByRole('dialog', { name: 'Now Playing' }))
    fireEvent.keyDown(await panel.findByRole('button', { name: 'Play Amber' }), { key: 'ArrowDown' })
    expect(await panel.findByText(/Not enough room in Autoplay/)).toBeInTheDocument()
    expect(panel.queryByText(/Amber moved/)).toBeNull()
    expect(socket.commands).toEqual([])
  })

  it('moves only the dropped songs when a manual entry has no summary', async () => {
    const { services, socket } = fakeServices()
    const hidden = { ...entries('static-bloom')[0]!, trackId: '00000000-0000-4000-8400-0000000000ff' }
    socket.session.manual = [...entries('riverside'), hidden, ...entries('soft-signal')]
    renderWithApp(<AppRoutes />, '/', services)
    await userEvent.click(await screen.findByRole('button', { name: 'Queue' }))
    const panel = within(await screen.findByRole('dialog', { name: 'Now Playing' }))
    await drop(await panel.findByRole('region', { name: 'Next in queue' }), [track('amber')], 60)
    await waitFor(() => expect(socket.session.manual.map(entry => entry.trackId)).toEqual([
      track('riverside').id, hidden.trackId, track('amber').id, track('soft-signal').id,
    ]))
    expect(socket.commands.map(command => command.type)).toEqual(['enqueue', 'moveInQueue'])
  })
})

describe('dragging music to the queue and the player', () => {
  afterEach(endTrackDrag)

  it('puts songs dropped on the queue where the line shows, between the songs under the pointer', async () => {
    const { services, socket } = fakeServices()
    renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
    await playAlbum()
    await userEvent.click(screen.getByRole('button', { name: 'Queue' }))
    const panel = await screen.findByRole('dialog', { name: 'Now Playing' })
    await waitFor(() => expect(socket.session.queue.length).toBeGreaterThan(2))
    const context = socket.session.queue.map(entry => entry.trackId)
    // Into an empty Next in queue, songs go at its top, ahead of the album.
    const first = [track('riverside'), track('static-bloom')]
    await drop(within(panel).getByRole('region', { name: 'Next from: Blue Hour' }), first, 60)
    await waitFor(() => expect(socket.session.manual.map(entry => entry.trackId)).toEqual(first.map(song => song.id)))
    const before = first.map(song => song.id)

    const amber = track('amber')
    // jsdom lays nothing out: the songs start at 0, so 60 px down is after the first one.
    await drop(within(panel).getByRole('region', { name: 'Next in queue' }), [amber], 60)
    await waitFor(() => expect(socket.session.manual.map(entry => entry.trackId)).toEqual([before[0], amber.id, ...before.slice(1)]))
    expect(socket.session.queue.map(entry => entry.trackId)).toEqual(context)

    // One Undo takes the drop back, moves and all.
    expect(within(panel).getByText(`Added “${amber.title}” to the queue`)).toBeInTheDocument()
    await userEvent.click(within(panel).getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(socket.session.manual.map(entry => entry.trackId)).toEqual(before))
    expect(socket.commands.filter(command => command.type === 'undo')).toHaveLength(1)
  })

  it('takes a drop of many songs back with Undo when its moves have pushed it off the server\'s stack', async () => {
    const { services, socket } = fakeServices()
    renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
    await playAlbum()
    await userEvent.click(screen.getByRole('button', { name: 'Queue' }))
    const panel = await screen.findByRole('dialog', { name: 'Now Playing' })
    await waitFor(() => expect(socket.session.queue.length).toBeGreaterThan(2))
    await drop(within(panel).getByRole('region', { name: 'Next from: Blue Hour' }), [track('riverside'), track('static-bloom')], 60)
    await waitFor(() => expect(socket.session.manual).toHaveLength(2))
    const before = socket.session.manual.map(entry => entry.trackId)
    const playable = allTracks.filter(song => song.availability === 'server')
    const songs = Array.from({ length: UNDO_LIMIT }, (_, index) => playable[index % playable.length]!)
    await drop(within(panel).getByRole('region', { name: 'Next in queue' }), songs, 60)
    await waitFor(() => expect(socket.session.manual).toHaveLength(before.length + UNDO_LIMIT))

    await userEvent.click(within(panel).getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(socket.session.manual.map(entry => entry.trackId)).toEqual(before))
    expect(socket.commands.some(command => command.type === 'undo')).toBe(false)
  })

  it('picks songs in Up next with Ctrl-click and takes them out from the bar', async () => {
    const { services, socket } = fakeServices()
    renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
    await playAlbum()
    await userEvent.click(screen.getByRole('button', { name: 'Queue' }))
    const panel = await screen.findByRole('dialog', { name: 'Now Playing' })
    const next = within(panel).getByRole('region', { name: 'Next from: Blue Hour' })
    const [first, second] = blueHour.discs[0].tracks.slice(1)
    fireEvent.click(await within(next).findByRole('button', { name: `Play ${first.title}` }), { ctrlKey: true })
    fireEvent.click(within(next).getByRole('button', { name: `Play ${second.title}` }), { ctrlKey: true })
    // Picked, not played.
    expect(socket.session.queue[0]?.trackId).toBe(first.id)
    const bar = within(panel).getByRole('toolbar', { name: 'Selected songs' })
    expect(bar).toHaveTextContent('2 songs')
    await userEvent.click(within(bar).getByRole('button', { name: 'Remove from queue' }))
    await waitFor(() => expect(socket.session.queue.map(entry => entry.trackId)).not.toContain(second.id))
    expect(socket.session.queue.map(entry => entry.trackId)).not.toContain(first.id)
    // One Undo restores every removed song in order.
    expect(await within(panel).findByText('Removed 2 songs')).toBeInTheDocument()
    await userEvent.click(within(panel).getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(socket.session.queue.slice(0, 2).map(entry => entry.trackId)).toEqual([first.id, second.id]))
  })

  it('clears queue selection on empty space, History, or another queue section, never showing two bars', async () => {
    const { services, socket } = fakeServices()
    renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
    await playAlbum()
    await userEvent.click(screen.getByRole('button', { name: 'Queue' }))
    const panel = await screen.findByRole('dialog', { name: 'Now Playing' })
    await waitFor(() => expect(socket.session.queue.length).toBeGreaterThan(1))
    await drop(within(panel).getByRole('region', { name: 'Next from: Blue Hour' }), [track('amber'), track('riverside')], 60)
    await waitFor(() => expect(socket.session.manual).toHaveLength(2))
    const manual = within(panel).getByRole('region', { name: 'Next in queue' })
    const next = within(panel).getByRole('region', { name: 'Next from: Blue Hour' })
    const nextFirst = blueHour.discs[0].tracks[1]!
    fireEvent.click(await within(manual).findByRole('button', { name: 'Play Amber' }), { ctrlKey: true })
    expect(within(panel).getAllByRole('toolbar', { name: 'Selected songs' })).toHaveLength(1)
    // Escape clears the selection first without closing Now Playing.
    await userEvent.keyboard('{Escape}')
    expect(within(panel).queryByRole('toolbar', { name: 'Selected songs' })).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Now Playing' })).toBeInTheDocument()
    fireEvent.click(within(manual).getByRole('button', { name: 'Play Amber' }), { ctrlKey: true })
    expect(within(panel).getAllByRole('toolbar', { name: 'Selected songs' })).toHaveLength(1)
    // Selecting in another queue section replaces the selection rather than showing two bars.
    fireEvent.pointerDown(within(next).getByRole('button', { name: `Play ${nextFirst.title}` }))
    fireEvent.click(within(next).getByRole('button', { name: `Play ${nextFirst.title}` }), { ctrlKey: true })
    expect(within(panel).getAllByRole('toolbar', { name: 'Selected songs' })).toHaveLength(1)
    // Clicking empty space inside the queue clears the selection.
    fireEvent.pointerDown(within(panel).getByRole('heading', { name: 'Next from: Blue Hour' }))
    expect(within(panel).queryByRole('toolbar', { name: 'Selected songs' })).toBeNull()
  })

  it('plays next what is dropped on the player with Undo, and stays silent when nothing is playable', async () => {
    const { services, socket } = fakeServices()
    renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
    await playAlbum()
    await waitFor(() => expect(socket.session.current).not.toBeNull())
    const songs = [track('amber'), track('riverside')]
    const transfer = dataTransfer()
    startTrackDrag({ dataTransfer: transfer }, { tracks: songs, list: null, index: 0 })
    const player = screen.getByRole('region', { name: 'Player' })
    fireEvent.dragOver(player, { dataTransfer: transfer })
    expect(within(player).getByText('Drop to play next')).toBeInTheDocument()
    fireEvent.drop(player, { dataTransfer: transfer })
    await waitFor(() => expect(socket.session.manual.map(entry => entry.trackId)).toEqual(songs.map(song => song.id)))
    expect(await within(player).findByText(/Playing next/)).toBeInTheDocument()
    await userEvent.click(within(player).getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(socket.session.manual).toEqual([]))

    // Dropping only unplayable songs does not falsely announce Playing next.
    const unplayable = { ...track('amber'), availability: 'none' as const }
    const badTransfer = dataTransfer()
    startTrackDrag({ dataTransfer: badTransfer }, { tracks: [unplayable], list: null, index: 0 })
    fireEvent.drop(player, { dataTransfer: badTransfer })
    await act(async () => {})
    expect(within(player).queryByText(/Playing next/)).toBeNull()
  })

  it('plays remaining selected tracks when the first selected track is unavailable', async () => {
    const { services, api, socket } = fakeServices({ user: { ...currentUser, role: 'member', canAcquire: false } })
    const unavailable = { ...blueHour.discs[0].tracks[0]!, availability: 'none' as const }
    const playable = { ...blueHour.discs[0].tracks[1]!, availability: 'server' as const }
    api.catalog.album.mockResolvedValue({
      ...blueHour,
      discs: [{ ...blueHour.discs[0], tracks: [unavailable, playable] }],
    })
    renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
    const list = await screen.findByRole('list', { name: `${blueHour.title} tracks` })
    const rows = within(list).getAllByRole('listitem')
    fireEvent.click(rows[0]!.querySelector('.grid')!)
    fireEvent.click(rows[1]!.querySelector('.grid')!, { ctrlKey: true })
    const bar = screen.getByRole('toolbar', { name: 'Selected songs' })
    await userEvent.click(within(bar).getByRole('button', { name: 'Play' }))
    await waitFor(() => expect(socket.session.current?.trackId).toBe(playable.id))
  })

  it('marks album tracks preparing when played from a card and albumNeedsPreparing is true', async () => {
    const { services, api, socket } = fakeServices()
    const version = {
      id: `${blueHour.id}:aac`,
      title: blueHour.title,
      disambiguation: null,
      releaseDate: '2024',
      country: null,
      label: null,
      catalogNumber: null,
      format: 'Digital Media',
      identified: true,
      trackCount: blueHour.discs[0].tracks.length,
      ownedTrackCount: blueHour.discs[0].tracks.length,
      quality: { tier: 'lossy' as const, codec: 'aac', sampleRate: 44_100, bitDepth: null, bitrate: 256_000 },
    }
    api.catalog.album.mockResolvedValue({
      ...blueHour,
      ownedVersions: [version],
      versionId: `${blueHour.id}:lossless`,
      canAcquireFormats: true,
    })
    renderWithApp(<AppRoutes />, '/library?filter=albums', services)
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1024)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(900)
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(220)
    const playButton = await screen.findByRole('button', { name: `Play ${blueHour.title}` })
    await userEvent.click(playButton)
    await waitFor(() => expect(socket.session.current?.state).toBe('preparing'))
    vi.restoreAllMocks()
  })

  async function playWithEngineErrors() {
    const { services, socket } = fakeServices()
    const listeners = new Set<(event: EngineEvent) => void>()
    const fakeEngine: BrowserEngine = {
      canBoost: false,
      limiter: false,
      load: vi.fn(),
      preload: vi.fn(),
      play: vi.fn(),
      pause: vi.fn(),
      seek: vi.fn(),
      setGain: vi.fn(),
      setRate: vi.fn(),
      setEqualizer: vi.fn(),
      setOutputDevice: vi.fn(async () => {}),
      stop: vi.fn(),
      unlock: vi.fn(),
      warm: vi.fn(),
      isBlocked: () => false,
      getStatus: () => ({ state: 'playing', entryId: socket.session.current?.id ?? null, positionMs: 0, durationMs: 0 }),
      playbackQuery: () => ({}),
      subscribe: listener => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      dispose: vi.fn(),
    }
    renderWithApp(<EngineContext value={{ engine: fakeEngine, replace: vi.fn() }}><AppRoutes /></EngineContext>, `/album/${blueHour.id}`, services)
    await playAlbum()
    await waitFor(() => expect(socket.session.current).not.toBeNull())
    const failedEntry = socket.session.current!
    const fail = () => {
      for (const listener of listeners) listener({ type: 'error', entryId: failedEntry.id, message: 'Decode failed.' })
    }
    return { socket, failedEntry, fail }
  }

  it('does not start the next song when decoding fails after a pause', async () => {
    const { socket, failedEntry, fail } = await playWithEngineErrors()
    act(() => socket.serverApply({ type: 'pause' }))
    await act(async () => fail())
    expect(socket.session.playing).toBe(false)
    expect(socket.session.current).toEqual(failedEntry)
    expect(socket.commands.map(command => command.type)).toEqual(['playTracks'])
  })

  it('reports and skips an active-device engine error even while offline', async () => {
    const { socket, fail } = await playWithEngineErrors()
    // Drop the socket connection so connection !== 'online'.
    act(() => socket.serverEmit('disconnect', 'transport close'))
    act(fail)
    const player = screen.getByRole('region', { name: 'Player' })
    expect(await within(player).findByText(/Decode failed\. Skipped\./)).toBeInTheDocument()
  })

  it('pauses the session when the browser or OS interrupts playback externally', async () => {
    const { services, socket } = fakeServices()
    const listeners = new Set<(event: EngineEvent) => void>()
    const interruptedListeners = new Set<(entryId: string) => void>()
    let status: { state: 'idle' | 'playing' | 'paused'; entryId: string | null; positionMs: number } = {
      state: 'idle',
      entryId: null,
      positionMs: 0,
    }
    const fakeEngine: BrowserEngine = {
      canBoost: false,
      limiter: false,
      load: vi.fn(request => {
        status = { state: request.autoplay ? 'playing' : 'paused', entryId: request.entryId, positionMs: request.startMs }
        for (const listener of listeners) listener({ type: 'status', status })
      }),
      preload: vi.fn(),
      play: vi.fn(() => {
        status = { ...status, state: 'playing' }
        for (const listener of listeners) listener({ type: 'status', status })
      }),
      pause: vi.fn(() => {
        status = { ...status, state: 'paused' }
        for (const listener of listeners) listener({ type: 'status', status })
      }),
      seek: vi.fn(),
      setGain: vi.fn(),
      setRate: vi.fn(),
      setEqualizer: vi.fn(),
      setOutputDevice: vi.fn(async () => {}),
      stop: vi.fn(),
      unlock: vi.fn(),
      warm: vi.fn(),
      isBlocked: () => false,
      getStatus: () => status,
      playbackQuery: () => ({}),
      subscribe: listener => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      onInterrupted: listener => {
        interruptedListeners.add(listener)
        return () => { interruptedListeners.delete(listener) }
      },
      dispose: vi.fn(),
    }
    renderWithApp(<EngineContext value={{ engine: fakeEngine, replace: vi.fn() }}><AppRoutes /></EngineContext>, `/album/${blueHour.id}`, services)
    await playAlbum()
    await waitFor(() => expect(socket.session.playing).toBe(true))
    const currentId = socket.session.current!.id

    act(() => {
      status = { ...status, state: 'paused' }
      for (const listener of listeners) listener({ type: 'status', status })
      for (const listener of interruptedListeners) listener(currentId)
    })

    await waitFor(() => expect(socket.session.playing).toBe(false))
    expect(socket.commands.at(-1)).toEqual({ type: 'pause' })
  })

  it('applies a saved parametric EQ profile to the engine and supports live preview override without mutating storage', async () => {
    const { services, api } = fakeServices()
    const filters = [
      { type: 'lowshelf' as const, frequencyHz: 105, gainDb: 5.5, q: 0.7 },
      { type: 'peaking' as const, frequencyHz: 1403, gainDb: -2.8, q: 1.83 },
    ]
    const parametricProfile = {
      id: '00000000-0000-4000-8000-000000000099',
      name: 'HD 650',
      mode: 'parametric' as const,
      filters,
      preampDb: -6.2,
      source: 'oratory1990',
    }
    api.userdata.settings.mockResolvedValue({ ...userSettings, equalizerProfiles: [parametricProfile] })
    const outputKey = readOutputKey(currentUser.id, '')
    setOutputEqualizer(outputKey, { local: DEFAULT_EQUALIZER, profileId: parametricProfile.id })
    const storedBefore = localStorage.getItem(AUDIO_STORAGE_KEY)

    const setEqualizer = vi.fn()
    const fakeEngine: BrowserEngine = {
      canBoost: false,
      limiter: false,
      load: vi.fn(),
      preload: vi.fn(),
      play: vi.fn(),
      pause: vi.fn(),
      seek: vi.fn(),
      setGain: vi.fn(),
      setRate: vi.fn(),
      setEqualizer,
      setOutputDevice: vi.fn(async () => {}),
      stop: vi.fn(),
      unlock: vi.fn(),
      warm: vi.fn(),
      isBlocked: () => false,
      getStatus: () => ({ state: 'idle', entryId: null, positionMs: 0 }),
      playbackQuery: () => ({}),
      subscribe: () => () => {},
      dispose: vi.fn(),
    }

    try {
      renderWithApp(<EngineContext value={{ engine: fakeEngine, replace: vi.fn() }}><AppRoutes /></EngineContext>, '/', services)
      await waitFor(() => expect(setEqualizer).toHaveBeenLastCalledWith({
        mode: 'parametric',
        filters,
        preampDb: -6.2,
      }))

      // Live preview overrides the active curve without touching localStorage.
      const auditionCurve: EqualizerCurve = {
        mode: 'parametric',
        filters: [{ type: 'highshelf', frequencyHz: 8000, gainDb: 3, q: 0.9 }],
        preampDb: -3.1,
      }
      act(() => setEqualizerPreview(auditionCurve))
      expect(setEqualizer).toHaveBeenLastCalledWith(auditionCurve)
      expect(localStorage.getItem(AUDIO_STORAGE_KEY)).toBe(storedBefore)

      // A/B bypass overrides the saved profile with a flat bypass curve, still without touching storage.
      act(() => setEqualizerPreview(BYPASS_EQUALIZER_CURVE))
      expect(setEqualizer).toHaveBeenLastCalledWith(BYPASS_EQUALIZER_CURVE)
      expect(localStorage.getItem(AUDIO_STORAGE_KEY)).toBe(storedBefore)

      // Clearing preview restores the saved parametric profile immediately.
      act(() => setEqualizerPreview(null))
      expect(setEqualizer).toHaveBeenLastCalledWith({
        mode: 'parametric',
        filters,
        preampDb: -6.2,
      })
      expect(localStorage.getItem(AUDIO_STORAGE_KEY)).toBe(storedBefore)
    } finally {
      setEqualizerPreview(null)
      localStorage.clear()
      reloadAudioSettings()
    }
  })
})

describe('playing a long list', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
  })

  it('plays a Liked Songs row beyond the first command and queues the following song', async () => {
    const { services, api, socket } = fakeServices()
    const earlier = Array<TrackSummary>(COMMAND_TRACK_LIMIT).fill(track('night-swimming'))
    api.userdata.likes.mockResolvedValue({ items: [...earlier, track('amber'), track('riverside')], nextCursor: null })
    renderWithApp(<AppRoutes />, '/liked', services)
    const list = await screen.findByRole('list', { name: 'Liked Songs tracks' })
    fireEvent.scroll(screen.getByRole('main'), { target: { scrollTop: COMMAND_TRACK_LIMIT * TRACK_ROW_HEIGHT.comfortable } })
    await userEvent.click(await within(list).findByRole('button', { name: 'Play Amber' }))
    await waitFor(() => expect(socket.session.current?.trackId).toBe(track('amber').id))
    expect(socket.session.context?.type).toBe('liked')
    expect(socket.session.queue[0]?.trackId).toBe(track('riverside').id)
  })

  it('plays the songs it loaded when a page of the rest fails, and says so', async () => {
    const { services, api, socket } = fakeServices()
    const liked = allTracks.filter(track => track.liked && track.availability !== 'none')
    api.userdata.likes
      .mockResolvedValueOnce({ items: liked.slice(0, 2), nextCursor: 'more' })
      .mockRejectedValueOnce(new ApiError(400, 'bad_cursor', 'That page is gone.'))
    // From Library's row: the Liked Songs page itself loads more as it scrolls.
    localStorage.setItem('squirmy.library.layout', 'list')
    // jsdom lays nothing out, so the virtual list would show no rows: every box is a screen's size.
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1024)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(900)
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(220)
    renderWithApp(<AppRoutes />, '/library?filter=all', services)
    const list = await screen.findByRole('list', { name: 'Library' })
    await userEvent.click(await within(list).findByRole('button', { name: 'Play Liked Songs' }))
    const player = screen.getByRole('region', { name: 'Player' })
    expect(await within(player).findByText(/^Couldn’t load the whole list\./)).toBeInTheDocument()
    expect(within(player).getByText(/Playing the songs loaded so far\./)).toBeInTheDocument()
    await waitFor(() => expect([socket.session.current, ...socket.session.queue].filter(Boolean).map(entry => entry!.trackId)).toEqual(liked.slice(0, 2).map(track => track.id)))
  })
})

describe('volume throttling and stable hydrated queues', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  async function volumeKeys() {
    const { device } = await claimTabDevice()
    const { services, socket } = fakeServices()
    renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
    await screen.findByRole('region', { name: 'Player' })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const press = (count: number, key = 'ArrowDown') => act(async () => {
      for (let i = 0; i < count; i++) fireEvent.keyDown(document.body, { key })
    })
    const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(61) })
    const sent = () => socket.commands.filter(c => c.type === 'setVolume').map(c => c.value)
    return { socket, deviceId: device.id, press, flush, sent }
  }

  it('counts every volume key in a burst while sending only the first and last values', async () => {
    const { press, flush, sent } = await volumeKeys()
    await press(16)
    expect(sent()).toEqual([0.95])
    await flush()
    expect(sent()).toEqual([0.95, 0.2])
    await press(4)
    expect(sent().at(-1)).toBe(0) // Mute immediately, even inside the window.
    await press(3, 'ArrowUp')
    await flush()
    expect(sent().slice(-2)).toEqual([0.05, 0.15])
  })

  it('lets a newer change from another controller supersede the pending volume', async () => {
    const { socket, deviceId, press, flush, sent } = await volumeKeys()
    await press(2)
    act(() => socket.serverApply({ type: 'setVolume', deviceId, value: 0.3 }))
    await flush()
    expect(sent()).toEqual([0.95])
    expect(socket.session.volumes[deviceId]).toBe(0.3)
    await press(1)
    expect(sent().at(-1)).toBe(0.25)
  })

  it('steps from the new output’s own volume when switching devices mid-burst', async () => {
    const { socket, deviceId, press, flush } = await volumeKeys()
    await press(2)
    act(() => socket.serverSet(s => ({ ...s, activeDeviceId: 'speaker', volumes: { ...s.volumes, speaker: 0.4 } })))
    await press(1)
    await flush()
    expect(socket.session.volumes[deviceId]).toBeCloseTo(0.9)
    expect(socket.session.volumes.speaker).toBeCloseTo(0.35)
  })

  async function playingWithGain() {
    await claimTabDevice()
    const { services, socket, api } = fakeServices()
    const descriptor: PlaybackDescriptor = {
      trackId: blueHour.discs[0]!.tracks[0]!.id,
      albumId: blueHour.id,
      fileId: '00000000-0000-7000-8000-000000000101',
      url: '/api/v1/stream/test',
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      profile: 'original',
      transcoded: false,
      mime: 'audio/flac',
      codec: 'flac',
      lossless: true,
      bitrate: 900_000,
      sampleRate: 44_100,
      bitDepth: 16,
      durationMs: 210_000,
      bytes: 20_000_000,
      normalization: { trackGainDb: -6, trackPeak: 0.9, albumGainDb: -6, albumPeak: 0.9 },
      source: { codec: 'flac', lossless: true, bitrate: 900_000, sampleRate: 44_100, bitDepth: 16, channels: 2, bytes: 20_000_000, versionId: null },
      transcodeReason: null,
      timing: null,
    }
    ;(api.streaming.playback as unknown as { mockResolvedValue: (value: PlaybackDescriptor) => void }).mockResolvedValue(descriptor)
    const gains: number[] = []
    let loaded: string | null = null
    const fakeEngine: BrowserEngine = {
      limiter: false,
      canBoost: false,
      load: vi.fn(req => { loaded = req.entryId; gains.push(req.gain) }),
      preload: vi.fn(),
      play: vi.fn(),
      pause: vi.fn(),
      seek: vi.fn(),
      stop: vi.fn(),
      setGain: vi.fn(gain => { gains.push(gain) }),
      setEqualizer: vi.fn(),
      setOutputDevice: vi.fn(async () => {}),
      warm: vi.fn(async () => true),
      unlock: vi.fn(),
      isBlocked: () => false,
      getStatus: () => ({ state: loaded ? 'playing' : 'idle', entryId: loaded, positionMs: 0 }),
      playbackQuery: () => ({}),
      subscribe: () => () => {},
      dispose: vi.fn(),
    }
    let playerRef!: Player
    function Capture() {
      const player = usePlayer()
      useEffect(() => { playerRef = player })
      return null
    }

    renderWithApp(
      <EngineContext value={{ engine: fakeEngine, replace: vi.fn() }}>
        <CurrentUserContext value={currentUser}>
          <RealtimeProvider>
            <OnDemandProvider>
              <LibraryProvider>
                <Suspense fallback={null}>
                  <PlayerProvider>
                    <Capture />
                  </PlayerProvider>
                </Suspense>
              </LibraryProvider>
            </OnDemandProvider>
          </RealtimeProvider>
        </CurrentUserContext>
      </EngineContext>,
      '/',
      services,
    )
    await waitFor(() => expect(playerRef).toBeDefined())
    act(() => playerRef.controls.playTracks(blueHour.discs[0]!.tracks, 0, { type: 'album', id: blueHour.id, title: blueHour.title }))
    await waitFor(() => expect(socket.session.current).not.toBeNull())
    await waitFor(() => expect(gains.length).toBeGreaterThan(0))
    return { socket, gains, player: () => playerRef }
  }

  it.each(['detach', 'return to the original volume'])('restores normalized gain when a preview is cancelled by %s', async reason => {
    const { socket, gains, player } = await playingWithGain()
    const { controls } = player()
    const initialGain = gains.at(-1)!
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const now = vi.spyOn(performance, 'now').mockReturnValue(100)
    await act(async () => {
      controls.setVolume(0.95)
      controls.setVolume(0.2)
    })
    expect(gains.at(-1)).toBeCloseTo(initialGain * 0.2, 4)
    if (reason === 'detach') {
      act(() => socket.serverEmit('session:moved', {
        serverTime: Date.now(), devices: player().state.devices,
        snapshot: {
          ...splitSession(socket.session), version: socket.version, queueVersion: socket.queueVersion,
          scope: { type: 'device', deviceId: player().state.thisDeviceId },
        },
      }))
      expect(player().state.detached).toBe(true)
    } else {
      // The throttle window elapsed, but the trailing callback has not run yet.
      now.mockReturnValue(161)
      act(() => controls.setVolume(0.95))
    }
    await act(async () => { await vi.advanceTimersByTimeAsync(61) })
    expect(player().state.volume).toBe(0.95)
    expect(gains.at(-1)).toBeCloseTo(initialGain * 0.95, 4)
    expect(socket.commands.filter(c => c.type === 'setVolume')).toHaveLength(1)
  })

  it('coalesces rapid setVolume drags over the network while updating local engine gain immediately, and preserves unchanged queue/volume references', async () => {
    const { socket, gains, player } = await playingWithGain()
    const playerRef = player()

    // Unrelated track patch preserves all unaffected hydrated queue array references.
    const before = {
      manual: playerRef.state.manual,
      history: playerRef.state.history,
      previous: playerRef.state.previous,
      autoplayQueue: playerRef.state.autoplayQueue,
      volumes: playerRef.state.volumes,
    }
    act(() => {
      socket.serverEmit('changes', {
        changes: [{ kind: 'patch', entity: 'track', id: blueHour.discs[0]!.tracks[1]!.id, fields: { liked: !blueHour.discs[0]!.tracks[1]!.liked } }],
      })
    })
    expect(player().state.manual).toBe(before.manual)
    expect(player().state.history).toBe(before.history)
    expect(player().state.previous).toBe(before.previous)
    expect(player().state.autoplayQueue).toBe(before.autoplayQueue)
    expect(player().state.volumes).toBe(before.volumes)

    // Rapid 10-step volume drag coalesces socket commands while updating local engine gain on intermediate steps.
    const baselineGain = gains.at(-1)!
    expect(baselineGain).toBeLessThan(0.7) // -6 dB normalization applied
    const cmdStart = socket.commands.length
    const gainStart = gains.length
    await act(async () => {
      for (let step = 1; step <= 10; step += 1) playerRef.controls.setVolume(step / 10)
      await Promise.resolve()
    })
    // Leading edge dispatched immediately; intermediate steps previewed locally with normalization preserved.
    const immediateCmds = socket.commands.slice(cmdStart).filter(c => c.type === 'setVolume')
    expect(immediateCmds).toHaveLength(1)
    expect(immediateCmds[0]).toMatchObject({ type: 'setVolume', value: 0.1 })
    expect(gains.length - gainStart).toBeGreaterThanOrEqual(9)
    expect(gains.at(-1)!).toBeCloseTo(baselineGain, 3)

    // Trailing timer flushes the final target value (1.0).
    await waitFor(() => {
      const sent = socket.commands.slice(cmdStart).filter(c => c.type === 'setVolume')
      expect(sent.at(-1)).toMatchObject({ type: 'setVolume', value: 1 })
    })
    const totalCmds = socket.commands.slice(cmdStart).filter(c => c.type === 'setVolume')
    expect(totalCmds).toHaveLength(2)

    // Mute (0) always dispatches immediately even inside the throttle window.
    const beforeMute = socket.commands.length
    await act(async () => {
      playerRef.controls.setVolume(0)
      await Promise.resolve()
    })
    expect(socket.commands.slice(beforeMute).filter(c => c.type === 'setVolume')).toHaveLength(1)
    expect(socket.commands.at(-1)).toMatchObject({ type: 'setVolume', value: 0 })
  })
})
