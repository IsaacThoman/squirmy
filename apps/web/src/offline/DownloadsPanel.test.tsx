import type { TrackSummary } from '@squirmy/contracts'
import { onlineManager } from '@tanstack/react-query'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppRoutes } from '@/App'
import { albumDetail, playlistSummaries, summary, track } from '@/fixtures/catalog'
import { currentUser } from '@/fixtures/server'
import { downloadKey, emptyDownloads, offlineTrackKey, type DownloadIndex, type OfflineDownloadStore } from '@/lib/offline-downloads'
import { OnDemandContext } from '@/player/on-demand-context'
import { PlayerControlsContext, usePlayerControls } from '@/player/player-context'
import { fakeServices } from '@/test/fake-services'
import { renderWithApp } from '@/test/render'
import { OfflineDownloadsContext } from './context'
import { DownloadsPanel } from './DownloadsPanel'

// Use the in-memory index below in place of browser storage, even inside the signed-in routes.
vi.mock('./OfflineDownloadsProvider', () => ({ OfflineDownloadsProvider: ({ children }: { children: ReactNode }) => children }))

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
  onlineManager.setOnline(true)
})

function saved(song: TrackSummary) {
  const descriptor = {
    trackId: song.id, albumId: song.album?.id ?? null, fileId: song.id, url: '/stream',
    expiresAt: '2026-11-29T00:00:00Z', profile: 'original' as const, transcoded: false, mime: 'audio/flac',
    codec: 'flac', lossless: true, bitrate: 512, sampleRate: 44100, bitDepth: 16,
    durationMs: song.durationMs, bytes: 100, normalization: null,
    source: { codec: 'flac', lossless: true, bitrate: 512, sampleRate: 44100, bitDepth: 16, channels: 2, bytes: 100, versionId: null },
    transcodeReason: null, timing: null,
  }
  return { cacheKey: song.id, track: song, descriptor, lyrics: null, bytes: 100 }
}

function local(index: DownloadIndex) {
  const store = {
    getIndex: () => index,
    getProgress: () => null,
    subscribe: () => () => {},
    remove: vi.fn(async () => {}),
    removeTrack: vi.fn(async () => {}),
  } as unknown as OfflineDownloadStore
  return { store, canDownload: true, error: null, download: vi.fn(async () => true) }
}

const first = { ...track('night-swimming'), artistCredit: 'Míra Vale' }
const second = track('amber')
const firstKey = offlineTrackKey(first.id, first.album?.id)
const secondKey = offlineTrackKey(second.id, second.album?.id)
const playlist = { ...playlistSummaries[0]!, name: 'Night drives', trackCount: 4 }
const collection = { kind: 'playlist' as const, summary: playlist }
const index: DownloadIndex = {
  tracks: { [firstKey]: saved(first), [secondKey]: saved(second) },
  groups: { [downloadKey(collection)]: { target: collection, keys: [secondKey, 'evicted', firstKey, secondKey] } },
}

function Panel({ playTracks }: { playTracks: ReturnType<typeof usePlayerControls>['playTracks'] }) {
  const controls = usePlayerControls()
  return <PlayerControlsContext value={{ ...controls, playTracks }}><DownloadsPanel /></PlayerControlsContext>
}

function History() {
  const location = useLocation()
  const navigate = useNavigate()
  return <><output data-testid="location">{location.pathname + location.search}</output><button onClick={() => void navigate(-1)}>Go back</button></>
}

/** Hold the server's last search in view as a listener without acquisition rights goes offline. */
async function cachedResults(tracks: TrackSummary[], copies = index) {
  const { services, socket, api } = fakeServices({ user: { ...currentUser, role: 'member', canAcquire: false } })
  api.search.find.mockResolvedValue({
    library: {
      artists: [], albums: [], tracks, provider: null, top: null,
      ranked: tracks.map(({ id }, i) => ({ type: 'track', id, score: 1 - i / tracks.length })),
    },
    catalog: null, catalogStatus: 'ready',
  })
  const network = vi.spyOn(Navigator.prototype, 'onLine', 'get').mockReturnValue(true)
  renderWithApp(<OfflineDownloadsContext value={local(copies)}><AppRoutes /></OfflineDownloadsContext>, '/search?q=amber', services)
  const results = within(await screen.findByRole('list', { name: 'Results for amber' }))
  network.mockReturnValue(false)
  fireEvent(window, new Event('offline'))
  return { results, socket, network, api }
}

describe('DownloadsPanel', () => {
  it('clears a download search on the first Escape in Settings and closes on the second', async () => {
    renderWithApp(<OfflineDownloadsContext value={local(index)}><AppRoutes /></OfflineDownloadsContext>, '/settings/downloads')
    const field = await screen.findByRole('searchbox', { name: 'Find in downloads' })
    await userEvent.type(field, 'amber')
    fireEvent.keyDown(field, { key: 'Escape', isComposing: true })
    expect(field).toHaveValue('amber')
    await userEvent.keyboard('{Escape}')
    expect(field).toHaveValue('')
    expect(field).toHaveFocus()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(field).not.toBeInTheDocument())
  })

  it('can return to cached All results after choosing an uncached filter offline', async () => {
    const { services, api } = fakeServices()
    const network = vi.spyOn(Navigator.prototype, 'onLine', 'get').mockReturnValue(true)
    renderWithApp(<OfflineDownloadsContext value={local(index)}><AppRoutes /></OfflineDownloadsContext>, '/search?q=blue', services)
    await screen.findByRole('list', { name: 'Results for blue' })
    network.mockReturnValue(false)
    fireEvent(window, new Event('offline'))
    const filters = within(screen.getByRole('group', { name: 'Show' }))
    await userEvent.click(filters.getByRole('button', { name: 'Lyrics' }))
    expect(await screen.findByRole('heading', { name: 'You’re offline' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'All' }))
    expect(await screen.findByRole('list', { name: 'Results for blue' })).toBeInTheDocument()
    expect(api.search.find).toHaveBeenCalledOnce()
  })

  it('sends an unavailable cached result to Downloads without playing another copy or the next match', async () => {
    const { services, socket } = fakeServices()
    const network = vi.spyOn(Navigator.prototype, 'onLine', 'get').mockReturnValue(true)
    const otherCopy = { ...first, album: second.album }
    const next = track('soft-signal')
    const downloads = local({ groups: {}, tracks: {
      [offlineTrackKey(first.id, otherCopy.album?.id)]: saved(otherCopy),
      [offlineTrackKey(next.id, next.album?.id)]: saved(next),
    } })
    renderWithApp(<OfflineDownloadsContext value={downloads}><AppRoutes /><History /></OfflineDownloadsContext>, '/search?q=blue+hour&type=track', services)
    const results = within(await screen.findByRole('list', { name: 'Results for blue hour' }))
    const row = results.getByRole('button', { name: 'Play Night Swimming' })
    network.mockReturnValue(false)
    fireEvent(window, new Event('offline'))
    expect(row).toHaveAccessibleName('Night Swimming, Not downloaded')
    expect(results.getByText('Night Swimming')).toHaveClass('text-muted-foreground')
    expect(results.getByRole('button', { name: 'Play Soft Signal' })).toBeEnabled()
    fireEvent.click(row, { ctrlKey: true })
    const selected = within(screen.getByRole('toolbar', { name: 'Selected songs' }))
    expect(selected.getByRole('button', { name: 'Play' })).toBeDisabled()
    expect(selected.getByRole('button', { name: 'Add to queue' })).toBeDisabled()
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search' }), '{Enter}')
    expect(await screen.findByRole('searchbox', { name: 'Find in downloads' })).toHaveValue('blue hour')
    expect(screen.getByText('Not downloaded · Night Swimming')).toBeVisible()
    expect(socket.session.current).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Go back' }))
    const cached = await screen.findByRole('button', { name: 'Night Swimming, Not downloaded' })
    network.mockReturnValue(true)
    fireEvent(window, new Event('online'))
    expect(cached).toHaveAccessibleName('Play Night Swimming')
  })

  it('plays the saved copy immediately even when the cached song would need preparing', async () => {
    const { results, socket } = await cachedResults([{ ...second, availability: 'on_demand' }])
    expect(results.getByRole('button', { name: 'Play Amber' })).toBeEnabled()
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search' }), '{Enter}')
    await waitFor(() => expect(socket.session.current).toMatchObject({ trackId: second.id, albumId: second.album?.id, state: 'ready' }))
    expect(socket.session.queue).toEqual([])
  })

  it.each(['Play', 'Play next', 'Add to queue'])('uses downloaded copies in result order for a mixed selection’s %s action', async action => {
    const blocked = track('soft-signal')
    const { results, socket } = await cachedResults([
      { ...second, availability: 'on_demand' }, blocked, track('tail-lights'), { ...first, availability: 'remote' },
    ], {
      ...index,
      tracks: { ...index.tracks, [offlineTrackKey(blocked.id, blocked.album?.id)]: saved({ ...blocked, blocked: true }) },
    })
    for (const name of ['Play Night Swimming', 'Tail Lights, Not downloaded', 'Soft Signal, Song blocked', 'Play Amber']) {
      fireEvent.click(results.getByRole('button', { name }), { ctrlKey: true })
    }
    await userEvent.click(within(screen.getByRole('toolbar', { name: 'Selected songs' })).getByRole('button', { name: action }))
    await waitFor(() => expect(socket.commands[0]).toMatchObject({
      type: action === 'Play' ? 'playTracks' : 'enqueue',
      ...(action !== 'Play' && { placement: action === 'Play next' ? 'next' : 'last' }),
      tracks: [second, first].map(song => ({ trackId: song.id, albumId: song.album?.id, state: 'ready' })),
    }))
  })

  it('queues a downloaded song from its own search menu without waiting for the server', async () => {
    const { results, socket } = await cachedResults([{ ...second, availability: 'on_demand' }])
    await userEvent.click(results.getByRole('button', { name: 'More options for Amber' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Play next' }))
    await waitFor(() => expect(socket.commands[0]).toMatchObject({
      type: 'enqueue', placement: 'next', tracks: [{ trackId: second.id, albumId: second.album?.id, state: 'ready' }],
    }))
  })

  it('keeps the search result’s current heart when editing a selected download', async () => {
    const { results, api, network } = await cachedResults([{ ...second, liked: true }], {
      tracks: { [secondKey]: saved({ ...second, liked: false }) }, groups: {},
    })
    fireEvent.click(results.getByRole('button', { name: 'Play Amber' }), { ctrlKey: true })
    const toolbar = within(screen.getByRole('toolbar', { name: 'Selected songs' }))
    await userEvent.click(toolbar.getByRole('button', { name: 'Remove from library' }))
    expect(await results.findByRole('button', { name: 'Save Amber to library' })).toBeInTheDocument()
    network.mockReturnValue(true)
    fireEvent(window, new Event('online'))
    await waitFor(() => expect(api.userdata.unlike).toHaveBeenCalledWith('track', second.id))
  })

  it('searches this browser’s downloads directly for a new offline quick search', async () => {
    const { services, socket, api } = fakeServices()
    const network = vi.spyOn(Navigator.prototype, 'onLine', 'get').mockReturnValue(true)
    renderWithApp(<OfflineDownloadsContext value={local(index)}><AppRoutes /></OfflineDownloadsContext>, '/search', services)
    await screen.findByRole('searchbox', { name: 'Search' })
    network.mockReturnValue(false)
    fireEvent(window, new Event('offline'))
    await userEvent.keyboard('{Control>}k{/Control}')
    await userEvent.type(await screen.findByRole('combobox', { name: 'Search' }), 'blue hour')
    const localSearch = screen.getByRole('option', { name: 'Search downloads' })
    expect(localSearch).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByRole('status', { name: 'Searching' })).toBeNull()
    await userEvent.keyboard('{Enter}')
    expect(await screen.findByRole('searchbox', { name: 'Find in downloads' })).toHaveValue('blue hour')
    expect(screen.getByRole('button', { name: 'Play Night Swimming' })).toBeEnabled()
    expect(api.search.find).not.toHaveBeenCalled()
    expect(socket.session.current).toBeNull()
  })

  it('updates an open quick search when the cached song becomes unavailable offline', async () => {
    const { services, socket } = fakeServices()
    const network = vi.spyOn(Navigator.prototype, 'onLine', 'get').mockReturnValue(true)
    renderWithApp(<OfflineDownloadsContext value={local(emptyDownloads)}><AppRoutes /></OfflineDownloadsContext>, '/search', services)
    await screen.findByRole('searchbox', { name: 'Search' })
    await userEvent.keyboard('{Control>}k{/Control}')
    await userEvent.type(await screen.findByRole('combobox', { name: 'Search' }), 'amber')
    const option = await screen.findByRole('option', { name: /^Amber Song/ })
    expect(within(option).getByText('Play')).toBeInTheDocument()
    network.mockReturnValue(false)
    fireEvent(window, new Event('offline'))
    expect(option).toHaveAccessibleDescription('Not downloaded')
    expect(within(option).getByText('Not downloaded ·')).toBeVisible()
    expect(within(option).queryByText('Play')).toBeNull()
    await userEvent.keyboard('{Enter}')
    expect(await screen.findByRole('searchbox', { name: 'Find in downloads' })).toHaveValue('amber')
    expect(screen.getByRole('heading', { level: 2, name: 'No downloads in this browser' })).toBeVisible()
    expect(screen.queryByText('0 matches')).toBeNull()
    expect(socket.session.current).toBeNull()
  })

  it('explains a cached result without leaving Search when offline storage is unavailable', async () => {
    const { services, socket } = fakeServices()
    const network = vi.spyOn(Navigator.prototype, 'onLine', 'get').mockReturnValue(true)
    renderWithApp(<AppRoutes />, '/search?q=amber', services)
    const song = await screen.findByRole('button', { name: 'Play Amber' })
    network.mockReturnValue(false)
    fireEvent(window, new Event('offline'))
    expect(song).toHaveAccessibleName('Amber, Not downloaded')
    await userEvent.click(song)
    expect(screen.getByText('Not downloaded · Amber')).toBeVisible()
    expect(screen.getByRole('searchbox', { name: 'Search' })).toHaveValue('amber')
    expect(socket.session.current).toBeNull()
  })

  it('respects a restriction on the downloaded copy even if the cached search says it can play', async () => {
    const { services, socket } = fakeServices()
    const network = vi.spyOn(Navigator.prototype, 'onLine', 'get').mockReturnValue(true)
    const downloads = local({ tracks: { [secondKey]: saved({ ...second, blocked: true }) }, groups: {} })
    renderWithApp(<OfflineDownloadsContext value={downloads}><AppRoutes /></OfflineDownloadsContext>, '/search?q=amber', services)
    const song = await screen.findByRole('button', { name: 'Play Amber' })
    network.mockReturnValue(false)
    fireEvent(window, new Event('offline'))
    expect(song).toHaveAccessibleName('Amber, Song blocked')
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search' }), '{Enter}')
    expect(screen.getByText('Song blocked')).toBeVisible()
    expect(screen.getByRole('searchbox', { name: 'Search' })).toHaveValue('amber')
    expect(socket.session.current).toBeNull()
  })

  it('finds songs by title, album and accent-insensitive artist, with keyboard playback of the exact local copy', async () => {
    const playTracks = vi.fn()
    renderWithApp(<OfflineDownloadsContext value={local(index)}><Panel playTracks={playTracks} /></OfflineDownloadsContext>)
    const field = screen.getByRole('searchbox', { name: 'Find in downloads' })
    await userEvent.type(field, 'mira swim')
    const song = screen.getByRole('button', { name: 'Play Night Swimming' })
    expect(song).toHaveAccessibleDescription('Míra Vale · Blue Hour')
    expect(screen.queryByRole('button', { name: 'Play Amber' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Clear all downloads' })).toBeNull()
    await userEvent.keyboard('{ArrowDown}')
    expect(song).toHaveFocus()
    await userEvent.keyboard('{ArrowUp}')
    expect(field).toHaveFocus()
    await userEvent.keyboard('{Escape}blue hour{Enter}')
    expect(playTracks).toHaveBeenCalledWith([first], 0, undefined, { collection: false })
    await userEvent.keyboard('{Escape}missing')
    expect(screen.getByRole('heading', { name: 'No downloads match “missing”' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Show all downloads' }))
    expect(field).toHaveValue('')
    expect(field).toHaveFocus()
    expect(within(screen.getByRole('region', { name: 'Downloaded songs' })).getAllByRole('listitem')).toHaveLength(2)
  })

  it('preserves repeated tracks, skips evicted tracks and keeps the original playlist context', async () => {
    const playTracks = vi.fn()
    const downloads = local(index)
    renderWithApp(<OfflineDownloadsContext value={downloads}><Panel playTracks={playTracks} /></OfflineDownloadsContext>)
    await userEvent.type(screen.getByRole('searchbox'), 'drives')
    expect(screen.getByRole('button', { name: 'Play Night drives' })).toHaveAccessibleDescription('Playlist · 3 of 4 songs')
    await userEvent.keyboard('{Enter}')
    expect(playTracks).toHaveBeenCalledWith([second, first, second], 0, { type: 'playlist', id: playlist.id, title: playlist.name }, { collection: true })
    await userEvent.click(screen.getByRole('button', { name: 'Remove download for Night drives' }))
    expect(downloads.store.remove).toHaveBeenCalledWith(downloadKey(collection))
    expect(downloads.store.removeTrack).not.toHaveBeenCalled()
  })

  it('distinguishes an empty browser from a search without matches', () => {
    renderWithApp(<OfflineDownloadsContext value={local(emptyDownloads)}><DownloadsPanel /></OfflineDownloadsContext>)
    expect(screen.getByRole('heading', { name: 'No downloads in this browser' })).toBeInTheDocument()
    expect(screen.getByText(/Open that app or browser/)).toBeVisible()
    expect(screen.queryByRole('searchbox')).toBeNull()
  })

  it('explains an empty library when the server denies new downloads', () => {
    const downloads = { ...local(emptyDownloads), canDownload: false }
    renderWithApp(<OfflineDownloadsContext value={downloads}><DownloadsPanel /></OfflineDownloadsContext>)
    expect(screen.getByRole('heading', { name: 'No downloads in this browser' })).toBeInTheDocument()
    expect(screen.getByText(/does not have permission to download/)).toBeVisible()
    expect(screen.queryByText(/Download for offline/)).toBeNull()
  })

  it('never plays a filtered explicit download when explicit music is disabled', async () => {
    const playTracks = vi.fn()
    const downloads = local({ tracks: { [firstKey]: saved({ ...first, explicit: true }) }, groups: {} })
    renderWithApp(
      <OnDemandContext value={{ viewer: { role: 'member', canAcquire: false, allowsExplicit: false } }}>
        <OfflineDownloadsContext value={downloads}><Panel playTracks={playTracks} /></OfflineDownloadsContext>
      </OnDemandContext>,
    )
    await userEvent.type(screen.getByRole('searchbox'), 'night{ArrowDown}{Enter}')
    expect(screen.getByRole('button', { name: 'Play Night Swimming' })).toBeDisabled()
    expect(playTracks).not.toHaveBeenCalled()
  })

  it('offers the local copy when server search fails while the browser is online', async () => {
    const { services, api } = fakeServices()
    api.search.find.mockRejectedValue(new Error('Unreachable'))
    renderWithApp(<OfflineDownloadsContext value={local(index)}><AppRoutes /></OfflineDownloadsContext>, '/search?q=amber', services)
    await userEvent.click(await screen.findByRole('link', { name: 'Search downloads' }))
    expect(await screen.findByRole('searchbox', { name: 'Find in downloads' })).toHaveValue('amber')
    expect(screen.getByRole('button', { name: 'Play Amber' })).toBeEnabled()
  })

  it('takes an offline query to Downloads and back without adding an entry for every key', async () => {
    const { services, api } = fakeServices()
    const network = vi.spyOn(Navigator.prototype, 'onLine', 'get').mockReturnValue(true)
    renderWithApp(<OfflineDownloadsContext value={local(index)}><AppRoutes /><History /></OfflineDownloadsContext>, '/search?type=track', services)
    const field = await screen.findByRole('searchbox', { name: 'Search' })
    network.mockReturnValue(false)
    fireEvent(window, new Event('offline'))
    await userEvent.type(field, 'blue hour')
    const link = screen.getByRole('link', { name: 'Search downloads' })
    expect(link).toHaveAttribute('href', '/downloads?q=blue+hour')
    await userEvent.keyboard('{Enter}')
    const filter = await screen.findByRole('searchbox', { name: 'Find in downloads' })
    expect(filter).toHaveValue('blue hour')
    expect(screen.getByRole('button', { name: 'Play Night Swimming' })).toBeEnabled()
    await userEvent.clear(filter)
    await userEvent.type(filter, 'amber')
    expect(screen.getByTestId('location')).toHaveTextContent('/downloads?q=amber')
    expect(screen.getByRole('button', { name: 'Play Amber' })).toBeEnabled()
    await userEvent.click(screen.getByRole('button', { name: 'Go back' }))
    expect(await screen.findByRole('searchbox', { name: 'Search' })).toHaveValue('blue hour')
    expect(screen.getByTestId('location')).toHaveTextContent('/search?q=blue+hour&type=track')
    expect(api.search.find).not.toHaveBeenCalled()
    network.mockReturnValue(true)
    fireEvent(window, new Event('online'))
    await waitFor(() => expect(api.search.find).toHaveBeenCalledWith(expect.objectContaining({ q: 'blue hour', type: 'track' }), expect.anything()))
    expect(screen.queryByRole('link', { name: 'Search downloads' })).toBeNull()
  })

  it('disables Play for track-blocked and artist-blocked downloaded songs and collections', () => {
    const blockedSong = { ...track('night-swimming'), blocked: true }
    const artistBlockedSong = track('amber')
    const album = summary(albumDetail(blockedSong.album!.id)!)
    const blockedKey = offlineTrackKey(blockedSong.id, blockedSong.album?.id)
    const artistKey = offlineTrackKey(artistBlockedSong.id, artistBlockedSong.album?.id)
    const index: DownloadIndex = {
      ...emptyDownloads,
      tracks: {
        [blockedKey]: saved(blockedSong),
        [artistKey]: saved(artistBlockedSong),
      },
      groups: {
        [downloadKey({ kind: 'album', summary: album })]: { target: { kind: 'album', summary: album }, keys: [blockedKey] },
      },
    }

    renderWithApp(
      <OnDemandContext value={{ viewer: { role: 'member', canAcquire: false, blockedArtistIds: [artistBlockedSong.artists[0]!.id] } }}>
        <OfflineDownloadsContext value={local(index)}>
          <DownloadsPanel />
        </OfflineDownloadsContext>
      </OnDemandContext>,
    )

    expect(screen.getByRole('button', { name: `Play ${album.title}` })).toBeDisabled()
    expect(screen.getByRole('button', { name: `Play ${blockedSong.title}` })).toBeDisabled()
    expect(screen.getByRole('button', { name: `Play ${artistBlockedSong.title}` })).toBeDisabled()
  })

  it('virtualizes large offline libraries into a bounded DOM window and filters accurately', async () => {
    const tracks: DownloadIndex['tracks'] = {}
    for (let i = 0; i < 500; i++) {
      const copy: TrackSummary = {
        ...first,
        id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        title: i === 420 ? 'Unique Target Café Song' : `Downloaded Track ${i}`,
      }
      tracks[offlineTrackKey(copy.id, copy.album?.id)] = saved(copy)
    }
    renderWithApp(
      <OfflineDownloadsContext value={local({ tracks, groups: {} })}>
        <DownloadsPanel />
      </OfflineDownloadsContext>,
    )
    const list = within(screen.getByRole('region', { name: 'Downloaded songs' }))
    const rows = list.getAllByRole('listitem')
    expect(rows.length).toBeLessThan(50)
    expect(rows[0]).toHaveAttribute('aria-setsize', '500')
    expect(rows[0]).toHaveAttribute('aria-posinset', '1')

    await userEvent.type(screen.getByRole('searchbox', { name: 'Find in downloads' }), 'target cafe')
    expect(list.getAllByRole('listitem')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Play Unique Target Café Song' })).toBeEnabled()
  })
})
