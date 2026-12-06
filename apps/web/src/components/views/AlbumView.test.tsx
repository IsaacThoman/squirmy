import { ApiError, songCountLabel } from '@squirmy/client-core'
import type { AcquirableFormat, AcquireResponse, AlbumAcquirableFormats, AlbumDetail } from '@squirmy/contracts'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { AppRoutes } from '@/App'
import { album, artistDetail, similarMixDetail, summary } from '@/fixtures/catalog'
import { users } from '@/fixtures/server'
import { fakeServices } from '@/test/fake-services'
import { renderWithApp } from '@/test/render'
import { TRACK_LIST_WAIT_MS } from './AlbumView'
import { AlbumPreview } from './Previews'

const lowTide = album('low-tide')
const blueHour = album('blue-hour')
const slowMotion = album('slow-motion')
/** A member who may not have the server fetch music. */
const robin = users[2]!
const machinery = /on demand|library yet|get this album|preparing|not on the server|in your library|fetch/i
/** What the heart says beside itself when the server refused it. */
const heartSays = async () => (await screen.findByRole('tooltip')).textContent
/** Opens the album's ⋯ menu, which plays and shuffles the album as a whole, and finds an entry in it. */
const albumMenuItem = async (name: string) => {
  await userEvent.click(await screen.findByRole('button', { name: 'More options' }))
  return screen.findByRole('menuitem', { name })
}

const lp = {
  id: '00000000-0000-4000-8000-000000000101:hi_res_lossless', title: 'Blue Hour', disambiguation: null, releaseDate: '2025-03-01',
  country: 'GB', label: 'Night Shift', catalogNumber: 'NS 001', format: '12" Vinyl', identified: true, trackCount: 5, ownedTrackCount: 5,
  quality: { tier: 'hi_res_lossless' as const, codec: 'flac', sampleRate: 96_000, bitDepth: 24, bitrate: 3_000_000 },
}
const remaster = {
  ...lp, id: '00000000-0000-4000-8000-000000000102:lossy', disambiguation: '2026 remaster', releaseDate: '2026-01-10', format: 'Digital Media',
  catalogNumber: null, ownedTrackCount: 4, quality: { tier: 'lossy' as const, codec: 'mp3', sampleRate: 44_100, bitDepth: null, bitrate: 320_000 },
}
const acquireAction = 'Get another format…'
const aac: AcquirableFormat = {
  tier: 'lossy', quality: { tier: 'lossy', codec: 'aac', sampleRate: 44_100, bitDepth: null, bitrate: 320_000 },
  trackCount: 5, ownedTrackCount: 0, missingTrackCount: 5, inFlight: false,
}
const atmos: AcquirableFormat = {
  ...aac, tier: 'dolby_atmos', quality: { tier: 'dolby_atmos', codec: 'eac3', sampleRate: 48_000, bitDepth: null, bitrate: null },
}
const openFormats = async () => {
  await userEvent.click(await albumMenuItem(acquireAction))
  return within(await screen.findByRole('dialog', { name: 'Get another format' }))
}

describe('album page', () => {
  it('opens a similar mix from the album menu without starting playback', async () => {
    const { services, api, socket } = fakeServices()
    renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
    await userEvent.click(await albumMenuItem('Similar songs'))
    expect(await screen.findByRole('heading', { name: 'Similar to Blue Hour' })).toBeInTheDocument()
    expect(api.radio.albumMix).toHaveBeenCalledWith(blueHour.id)
    expect(socket.session.current).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Back to album' }))
    expect(await screen.findByRole('heading', { name: 'Blue Hour' })).toBeInTheDocument()
  })

  it('opens a song mix as a Jam guest and applies the host’s rules when asked to play it', async () => {
    const { services, api, socket } = fakeServices()
    socket.serverSet(session => ({
      ...session, jam: { id: 'abcdefghijklmnopqrstuv', hostUserId: robin.id, queuePolicy: 'host', startedAt: 0, role: 'member', members: [] },
    }))
    renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
    const track = blueHour.discs[0]!.tracks[0]!
    await userEvent.click(await screen.findByRole('button', { name: `More options for ${track.title}` }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Similar songs' }))
    expect(await screen.findByRole('heading', { name: 'Similar to Night Swimming' })).toBeInTheDocument()
    expect(api.radio.trackMix).toHaveBeenCalledWith(track.id)
    expect(socket.session.current).toBeNull()

    await userEvent.click(await albumMenuItem('Play'))
    expect(await screen.findByText(/Only the host can choose what plays/)).toBeInTheDocument()
    expect(socket.commands).not.toContainEqual(expect.objectContaining({ type: 'playTracks' }))
  })

  it('disables similar mixes for songs and albums the listener cannot play', async () => {
    const { services } = fakeServices({ user: robin })
    renderWithApp(<AppRoutes />, `/album/${lowTide.id}`, services)
    expect(await albumMenuItem('Similar songs')).toHaveAttribute('aria-disabled', 'true')
    await userEvent.keyboard('{Escape}')
    const track = lowTide.discs[0]!.tracks[0]!
    await userEvent.click(await screen.findByRole('button', { name: `More options for ${track.title}` }))
    expect(await screen.findByRole('menuitem', { name: 'Similar songs' })).toHaveAttribute('aria-disabled', 'true')
  })

  it('shows track credits and shared work headings without changing playback order', async () => {
    const { services, api, socket } = fakeServices()
    const disc = blueHour.discs[0]
    const work = { id: blueHour.id, mbid: null, title: 'Nocturne in A minor' }
    const composer = { id: blueHour.artists[0]!.id, name: 'Mara Finch' }
    const tracks = disc.tracks.map((track, i) => i < 2 ? {
      ...track,
      works: [{ ...work, movementName: i === 0 ? 'Andante' : 'Allegro', movementNumber: i + 3 }],
      credits: [{ role: 'composer' as const, artist: composer }],
      explicit: i === 0,
    } : track)
    api.catalog.album.mockResolvedValue({ ...blueHour, discs: [{ ...disc, tracks }] })
    renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
    const list = await screen.findByRole('list', { name: 'Blue Hour tracks' })
    expect(within(list).getAllByRole('heading', { name: work.title })).toHaveLength(1)
    const first = within(list).getByText('Andante').closest('li')!
    expect(within(first).getByText('3')).toBeInTheDocument()
    expect(within(first).getByTitle('Explicit')).toBeInTheDocument()
    // Credits live in the row's menu only, not as a button beside the title.
    expect(within(first).queryByRole('button', { name: `Credits for ${tracks[0]!.title}` })).toBeNull()
    await userEvent.click(within(list).getByRole('button', { name: `More options for ${tracks[0]!.title}` }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Credits' }))
    expect(await screen.findByRole('menuitem', { name: composer.name })).toBeInTheDocument()
    expect(screen.getByText('Composer')).toBeInTheDocument()
    await userEvent.keyboard('{Escape}{Escape}')
    await userEvent.click(within(list).getByRole('button', { name: `Play ${tracks[1]!.title}` }))
    await waitFor(() => expect(socket.session.current?.trackId).toBe(tracks[1]!.id))
  })

  describe('additional album formats', () => {
    it('checks providers on demand and requests stereo for an Atmos-only album', async () => {
      const { services, api } = fakeServices()
      const atmosphere = { ...atmos, ownedTrackCount: 5, missingTrackCount: 0 }
      const lossless = {
        ...aac, tier: 'lossless' as const, label: 'CD-quality FLAC', ownedTrackCount: 1, missingTrackCount: 4, inFlight: true,
        quality: { tier: 'lossless' as const, codec: 'flac', sampleRate: 44_100, bitDepth: 16, bitrate: null },
      }
      api.catalog.album.mockResolvedValue({
        ...blueHour, ownedVersions: [{ ...lp, id: lp.id.replace('hi_res_lossless', 'dolby_atmos'), quality: atmos.quality }], canAcquireFormats: true,
      })
      let listFormats!: (response: AlbumAcquirableFormats) => void
      api.acquisition.albumFormats.mockReturnValueOnce(new Promise(resolve => { listFormats = resolve }))
      const items = [aac, atmosphere, lossless]
      api.acquisition.albumFormats.mockResolvedValue({ albumId: blueHour.id, items: [{ ...aac, inFlight: true }, atmosphere, lossless] })
      let finish!: (response: AcquireResponse) => void
      api.acquisition.acquireAlbum.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
      renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
      await screen.findByRole('list', { name: 'Blue Hour tracks' })
      expect(api.acquisition.albumFormats).not.toHaveBeenCalled()
      const dialog = await openFormats()
      expect(dialog.getByRole('status')).toHaveTextContent('Checking available formats…')
      expect(api.acquisition.albumFormats).toHaveBeenCalledWith(blueHour.id)
      listFormats({ albumId: blueHour.id, items })
      const stereo = await dialog.findByRole('button', { name: 'AAC · 320 kbps 5 songs' })
      expect(dialog.getByRole('button', { name: 'Dolby Atmos · E-AC-3 On server' })).toBeDisabled()
      expect(dialog.getByRole('button', { name: 'CD-quality FLAC Fetching…' })).toBeDisabled()
      expect(api.acquisition.acquireAlbum).not.toHaveBeenCalled()
      await userEvent.click(stereo)
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(api.acquisition.acquireAlbum).toHaveBeenCalledWith(blueHour.id, { origin: 'library', tier: 'lossy' })
      expect(await screen.findByText('Fetching AAC · 320 kbps…')).toHaveAttribute('role', 'status')

      const pending = await openFormats()
      expect(pending.getByRole('button', { name: 'AAC · 320 kbps 5 songs' })).toBeDisabled()
      finish({ items: [] })
      await waitFor(() => expect(api.catalog.album).toHaveBeenCalledTimes(2))
      expect(await pending.findByRole('button', { name: 'AAC · 320 kbps Fetching…' })).toBeDisabled()
      expect(api.acquisition.albumFormats).toHaveBeenCalledTimes(2)
      await userEvent.click(pending.getByRole('button', { name: 'Close' }))
      expect(await screen.findByText('AAC · 320 kbps requested.')).toHaveAttribute('role', 'status')
    })

    it('requests Dolby Atmos from the bottom of Versions', async () => {
      const { services, api } = fakeServices()
      api.catalog.album.mockResolvedValue({ ...blueHour, ownedVersions: [lp, remaster], canAcquireFormats: true })
      api.acquisition.albumFormats.mockResolvedValue({ albumId: blueHour.id, items: [{ ...atmos, ownedTrackCount: 1, missingTrackCount: 4 }] })
      renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
      await userEvent.click(await screen.findByRole('button', { name: 'Versions of Blue Hour' }))
      const action = screen.getByRole('menuitem', { name: acquireAction })
      expect(Array.from(screen.getByRole('menu').querySelectorAll('[role^="menuitem"]')).at(-1)).toBe(action)
      expect(api.acquisition.albumFormats).not.toHaveBeenCalled()
      await userEvent.click(action)
      await userEvent.click(await screen.findByRole('button', { name: 'Dolby Atmos · E-AC-3 4 songs to fetch' }))
      expect(api.acquisition.acquireAlbum).toHaveBeenCalledWith(blueHour.id, { origin: 'library', tier: 'dolby_atmos' })
      expect(await screen.findByText('Dolby Atmos · E-AC-3 requested.')).toHaveAttribute('role', 'status')
    })

    it('lets the user retry a failed lookup and explains when no formats are offered', async () => {
      const { services, api } = fakeServices()
      api.catalog.album.mockResolvedValue({ ...blueHour, canAcquireFormats: true })
      api.acquisition.albumFormats.mockRejectedValueOnce(new Error('Lookup failed'))
      renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
      const dialog = await openFormats()
      expect(await dialog.findByRole('alert')).toHaveTextContent('Couldn’t check available formats.')
      await userEvent.click(dialog.getByRole('button', { name: 'Retry' }))
      expect(await dialog.findByText('No additional formats are available from your providers for this album.')).toBeInTheDocument()
      expect(api.acquisition.albumFormats).toHaveBeenCalledTimes(2)
      expect(api.acquisition.acquireAlbum).not.toHaveBeenCalled()
    })

    it.each([
      [404, 'not_available', 'AAC · 320 kbps isn’t available for this album.'],
      [409, 'already_available', 'AAC · 320 kbps is already on the server.'],
      [500, 'acquisition_failed', 'Couldn’t fetch AAC · 320 kbps. Server response'],
    ])('reports %s %s after requesting a format', async (status, code, message) => {
      const { services, api } = fakeServices()
      api.catalog.album.mockResolvedValue({ ...blueHour, canAcquireFormats: true })
      api.acquisition.albumFormats.mockResolvedValue({ albumId: blueHour.id, items: [aac] })
      api.acquisition.acquireAlbum.mockRejectedValueOnce(new ApiError(status, code, 'Server response'))
      renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
      const dialog = await openFormats()
      await userEvent.click(await dialog.findByRole('button', { name: /AAC · 320 kbps/ }))
      expect(await screen.findByText(message)).toHaveAttribute('role', 'status')
    })

    it('hides the action in both menus for viewers who cannot fetch', async () => {
      const { services, api } = fakeServices({ user: robin })
      api.catalog.album.mockResolvedValue({ ...blueHour, ownedVersions: [lp, remaster], canAcquireFormats: true })
      renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
      await userEvent.click(await screen.findByRole('button', { name: 'Versions of Blue Hour' }))
      expect(screen.queryByRole('menuitem', { name: acquireAction })).not.toBeInTheDocument()
      await userEvent.keyboard('{Escape}')
      await userEvent.click(screen.getByRole('button', { name: 'More options' }))
      expect(screen.queryByRole('menuitem', { name: acquireAction })).not.toBeInTheDocument()
      expect(api.acquisition.albumFormats).not.toHaveBeenCalled()
    })

    it.each([false, undefined])('requires the format capability (%s)', async canAcquireFormats => {
      const { services, api } = fakeServices()
      api.catalog.album.mockResolvedValue({ ...blueHour, canAcquireFormats, dolbyAtmosAvailable: true })
      renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
      await userEvent.click(await screen.findByRole('button', { name: 'More options' }))
      expect(screen.queryByRole('menuitem', { name: acquireAction })).not.toBeInTheDocument()
      expect(api.acquisition.albumFormats).not.toHaveBeenCalled()
    })
  })

  describe('versions', () => {
    it('shows no Versions control for one copy', async () => {
      const { services, api } = fakeServices()
      api.catalog.album.mockResolvedValue({ ...blueHour, ownedVersions: [lp], versionId: null })
      renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
      await screen.findByRole('list', { name: 'Blue Hour tracks' })
      expect(screen.queryByRole('button', { name: 'Versions of Blue Hour' })).toBeNull()
    })

    it('lists the editions the server holds, and plays the one picked from the next song on', async () => {
      const { services, api } = fakeServices()
      api.catalog.album.mockResolvedValue({ ...blueHour, ownedVersions: [lp, remaster], versionId: null })
      renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
      const control = await screen.findByRole('button', { name: 'Versions of Blue Hour' })
      expect(control).toHaveTextContent('2 versions')
      await userEvent.click(control)
      const automatic = await screen.findByRole('menuitemradio', { name: /Automatic/ })
      expect(automatic).toHaveAttribute('aria-checked', 'true')
      const vinyl = screen.getByRole('menuitemradio', { name: /2025 · 12" Vinyl/ })
      expect(vinyl).toHaveTextContent('Hi-Res Lossless · FLAC 24-bit/96 kHz · 5 songs')
      expect(vinyl).toHaveTextContent('Night Shift · NS 001 · GB')
      const digital = screen.getByRole('menuitemradio', { name: /2026 remaster/ })
      expect(digital).toHaveTextContent('MP3 · 320 kbps · 4 of 5 songs')
      expect(digital).toHaveAttribute('aria-checked', 'false')

      api.catalog.album.mockResolvedValue({ ...blueHour, ownedVersions: [lp, remaster], versionId: remaster.id })
      await userEvent.click(digital)
      expect(api.catalog.pickVersion).toHaveBeenCalledWith('album', blueHour.id, remaster.id)
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
      await userEvent.click(screen.getByRole('button', { name: 'Versions of Blue Hour' }))
      expect(await screen.findByRole('menuitemradio', { name: /2026 remaster/ })).toHaveAttribute('aria-checked', 'true')
      await userEvent.click(screen.getByRole('menuitemradio', { name: /Automatic/ }))
      expect(api.catalog.clearVersion).toHaveBeenCalledWith('album', blueHour.id)
    })

    it('says on the entry when the server refused the pick', async () => {
      const { services, api } = fakeServices()
      api.catalog.album.mockResolvedValue({ ...blueHour, ownedVersions: [lp, remaster], versionId: null })
      api.catalog.pickVersion.mockRejectedValueOnce(new ApiError(404, 'version_not_found', 'The server holds no such version'))
      renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
      await userEvent.click(await screen.findByRole('button', { name: 'Versions of Blue Hour' }))
      const entry = await screen.findByRole('menuitemradio', { name: /2026 remaster/ })
      await userEvent.click(entry)
      await waitFor(() => expect(entry).toHaveTextContent('The server holds no such version'))
    })
  })

  describe('for someone the server fetches music for', () => {
    it('looks like any album, with nothing about where its music is', async () => {
      renderWithApp(<AppRoutes />, `/album/${lowTide.id}`)
      const tracks = await screen.findByRole('list', { name: 'Low Tide tracks' })
      expect(document.body.textContent).not.toMatch(machinery)
      expect(within(tracks).getAllByRole('listitem').filter(row => row.getAttribute('aria-disabled'))).toHaveLength(0)
      expect(screen.queryByRole('button', { name: /Wantlist/ })).toBeNull()
      expect(await albumMenuItem('Play')).not.toHaveAttribute('aria-disabled', 'true')
    })

    it('plays a song that is not on the server yet after the spinner any song shows while it loads', async () => {
      const { services, socket } = fakeServices()
      renderWithApp(<AppRoutes />, `/album/${lowTide.id}`, services)
      const edit = lowTide.discs[0].tracks[1]
      await userEvent.click(await screen.findByRole('button', { name: `Play ${edit.title}` }))
      await waitFor(() => expect(socket.session.current?.trackId).toBe(edit.id))
      const row = within(screen.getByRole('list', { name: 'Low Tide tracks' })).getAllByRole('listitem')[1]!
      expect(within(row).getByRole('status', { name: 'Loading' })).toBeInTheDocument()
      expect(document.body.textContent).not.toMatch(/preparing/i)
    })

    it('saves the album with the heart at once, and takes it out again', async () => {
      const { services, api } = fakeServices()
      renderWithApp(<AppRoutes />, `/album/${lowTide.id}`, services)
      await userEvent.click(await screen.findByRole('button', { name: 'Save to library' }))
      expect(screen.getByRole('button', { name: 'Remove from library' })).toBeInTheDocument()
      expect(api.userdata.like).toHaveBeenCalledWith('album', lowTide.id)
      await userEvent.click(screen.getByRole('button', { name: 'Remove from library' }))
      expect(await screen.findByRole('button', { name: 'Save to library' })).toBeInTheDocument()
      expect(api.userdata.unlike).toHaveBeenCalledWith('album', lowTide.id)
    })

    it('has one menu entry that mirrors the heart, and no separate library button', async () => {
      const { services, api } = fakeServices()
      renderWithApp(<AppRoutes />, `/album/${lowTide.id}`, services)
      await screen.findByRole('list', { name: 'Low Tide tracks' })
      expect(screen.queryByRole('button', { name: /Add to library|Like Low Tide/ })).toBeNull()
      await userEvent.click(screen.getByRole('button', { name: 'More options' }))
      const entries = (await screen.findAllByRole('menuitem')).map(item => item.textContent)
      expect(entries.filter(entry => /library|like/i.test(entry ?? ''))).toEqual(['Save to library'])
      await userEvent.click(screen.getByRole('menuitem', { name: 'Save to library' }))
      expect(api.userdata.like).toHaveBeenCalledWith('album', lowTide.id)
      // The entry waits for the server, says it worked, and the menu closes.
      expect(await screen.findByRole('menuitem', { name: 'Saved to library' })).toBeInTheDocument()
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
      expect(screen.getByRole('button', { name: 'Remove from library' })).toBeInTheDocument()
      await userEvent.click(screen.getByRole('button', { name: 'More options' }))
      expect(await screen.findByRole('menuitem', { name: 'Remove from library' })).toBeInTheDocument()
    })

    it('saves one song from its menu, worded like its heart', async () => {
      const { services, api } = fakeServices()
      renderWithApp(<AppRoutes />, `/album/${lowTide.id}`, services)
      const edit = lowTide.discs[0].tracks[1]
      await userEvent.click(await screen.findByRole('button', { name: `More options for ${edit.title}` }))
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Save to library' }))
      expect(api.userdata.like).toHaveBeenCalledWith('track', edit.id)
      expect(await screen.findByRole('menuitem', { name: 'Saved to library' })).toBeInTheDocument()
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
      expect(screen.getByRole('button', { name: `Remove ${edit.title} from library` })).toBeInTheDocument()
    })

    it('refetches nothing for a heart: the server patches it and brings the lists that move', async () => {
      const { services, api } = fakeServices()
      const { queryClient } = renderWithApp(<AppRoutes />, `/album/${lowTide.id}`, services)
      await screen.findByRole('list', { name: 'Low Tide tracks' })
      const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
      const searches = api.search.find.mock.calls.length + api.search.library.mock.calls.length
      await userEvent.click(await screen.findByRole('button', { name: 'Save to library' }))
      await waitFor(() => expect(api.userdata.like).toHaveBeenCalledWith('album', lowTide.id))
      expect(screen.getByRole('button', { name: 'Remove from library' })).toBeInTheDocument()
      expect(invalidate).not.toHaveBeenCalled()
      expect(api.search.find.mock.calls.length + api.search.library.mock.calls.length).toBe(searches)
    })

    it('saves without a word: the filled heart says it', async () => {
      const { services, api } = fakeServices()
      renderWithApp(<AppRoutes />, `/album/${lowTide.id}`, services)
      await userEvent.click(await screen.findByRole('button', { name: 'Save to library' }))
      await waitFor(() => expect(api.userdata.like).toHaveBeenCalledWith('album', lowTide.id))
      expect(screen.getByRole('button', { name: 'Remove from library' })).toBeInTheDocument()
      expect(screen.queryByText(/Saved to/)).toBeNull()
      expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    })

    // Regression: the optimistic save reached the heart through the query cache a timer later, so
    // a check right after the click (the providers e2e script) saw it empty, and the first frame
    // after a click showed the old heart. Only microtasks run between the click and the check:
    // what a browser finishes before it paints.
    it('fills the heart before any timer runs after the click', async () => {
      const { services, api } = fakeServices()
      renderWithApp(<AppRoutes />, `/album/${lowTide.id}`, services)
      fireEvent.click(await screen.findByRole('button', { name: 'Save to library' }))
      await act(() => Promise.resolve())
      expect(screen.getByRole('button', { name: 'Remove from library' })).toBeInTheDocument()
      // And it stays filled once the cache has the save.
      await waitFor(() => expect(api.userdata.like).toHaveBeenCalledWith('album', lowTide.id))
      expect(screen.getByRole('button', { name: 'Remove from library' })).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Remove from library' }))
      await act(() => Promise.resolve())
      expect(screen.getByRole('button', { name: 'Save to library' })).toBeInTheDocument()
    })

    // Regression: an album page re-reads itself while its songs arrive; an answer sent before the
    // click landed after the optimistic save and emptied the heart until the next refetch.
    it('keeps the heart filled when a read sent before the click answers after it', async () => {
      const { services, api } = fakeServices()
      const { queryClient } = renderWithApp(<AppRoutes />, `/album/${lowTide.id}`, services)
      const save = await screen.findByRole('button', { name: 'Save to library' })
      let answer: ((value: AlbumDetail) => void) | undefined
      api.catalog.album.mockImplementationOnce(() => new Promise<AlbumDetail>(resolve => { answer = resolve }))
      void queryClient.refetchQueries({ predicate: query => query.queryKey.includes(lowTide.id) })
      await waitFor(() => expect(answer).toBeDefined())
      fireEvent.click(save)
      await act(() => Promise.resolve())
      expect(screen.getByRole('button', { name: 'Remove from library' })).toBeInTheDocument()
      await act(async () => answer!({ ...lowTide, liked: false }))
      expect(screen.getByRole('button', { name: 'Remove from library' })).toBeInTheDocument()
    })

    it('empties a heart filled at once when the server refuses', async () => {
      const { services, api } = fakeServices()
      api.userdata.like.mockRejectedValueOnce(new Error('No'))
      renderWithApp(<AppRoutes />, `/album/${lowTide.id}`, services)
      fireEvent.click(await screen.findByRole('button', { name: 'Save to library' }))
      await act(() => Promise.resolve())
      expect(await heartSays()).toBe('Couldn’t save. Try again.')
      expect(screen.getByRole('button', { name: 'Save to library' })).toBeInTheDocument()
    })

    it('says beside the heart that the server refused, names the album to screen readers, and lets it be pressed again', async () => {
      const { services, api } = fakeServices()
      api.userdata.like.mockRejectedValueOnce(new Error('No'))
      renderWithApp(<AppRoutes />, `/album/${lowTide.id}`, services)
      const heart = await screen.findByRole('button', { name: 'Save to library' })
      await userEvent.click(heart)
      expect(await heartSays()).toBe('Couldn’t save. Try again.')
      // The tooltip belongs to the heart, which keeps focus.
      expect(screen.getByRole('button', { name: 'Save to library' })).toBe(heart)
      expect(heart).toHaveFocus()
      expect(screen.getAllByRole('status').map(status => status.textContent)).toContain('Couldn’t save “Low Tide” to your library. Try again.')

      await userEvent.click(heart)
      await waitFor(() => expect(api.userdata.like).toHaveBeenCalledTimes(2))
      expect(screen.getByRole('button', { name: 'Remove from library' })).toBeInTheDocument()
      await waitFor(() => expect(screen.queryByText('Couldn’t save. Try again.')).toBeNull())
    })

    it('says beside the heart that a refused removal did not happen', async () => {
      const { services, api } = fakeServices()
      api.userdata.unlike.mockRejectedValueOnce(new Error('No'))
      renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
      await userEvent.click(await screen.findByRole('button', { name: 'Remove from library' }))
      expect(await heartSays()).toBe('Couldn’t remove. Try again.')
      expect(screen.getByRole('button', { name: 'Remove from library' })).toBeInTheDocument()
    })

    it('saves the song playing from the heart in Now Playing, its only library control', async () => {
      const { services, api } = fakeServices()
      renderWithApp(<AppRoutes />, `/album/${lowTide.id}`, services)
      await userEvent.click((await screen.findAllByRole('button', { name: 'Play Low Tide' }))[0]!)
      await userEvent.click(await screen.findByRole('button', { name: 'Open Now Playing' }))
      const nowPlaying = await screen.findByRole('dialog', { name: 'Now Playing' })
      expect(within(nowPlaying).queryByRole('button', { name: /Add to library/ })).toBeNull()
      const song = lowTide.discs[0].tracks[0]
      await userEvent.click(within(nowPlaying).getByRole('button', { name: `Save ${song.title} to library` }))
      expect(api.userdata.like).toHaveBeenCalledWith('track', song.id)
      expect(within(nowPlaying).getByRole('button', { name: `Remove ${song.title} from library` })).toBeInTheDocument()
    })

    // Regression: the player bar's heart was also named "Save to library", so with a song playing
    // the album page had two of them, and the first (the song's) was taken for the album's: the
    // providers e2e script saved the song, and the album was never saved or fetched.
    it('has one Save to library while a song plays, the album\'s, and it saves the album', async () => {
      const { services, api } = fakeServices()
      renderWithApp(<AppRoutes />, `/album/${lowTide.id}`, services)
      await userEvent.click((await screen.findAllByRole('button', { name: 'Play Low Tide' }))[0]!)
      const player = await screen.findByRole('region', { name: 'Player' })
      const song = lowTide.discs[0].tracks[0]
      expect(await within(player).findByRole('button', { name: `Save ${song.title} to library` })).toBeInTheDocument()
      expect(screen.getAllByRole('button', { name: 'Save to library' })).toHaveLength(1)
      await userEvent.click(screen.getByRole('button', { name: 'Save to library' }))
      await waitFor(() => expect(api.userdata.like).toHaveBeenCalledWith('album', lowTide.id))
      expect(api.userdata.like).not.toHaveBeenCalledWith('track', expect.anything())
    })

    it('shows the viewer’s own save on music on this server, never hiding the heart', async () => {
      const { services, api } = fakeServices()
      renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
      // Blue Hour is the server's own and the viewer saved it too.
      await userEvent.click(await screen.findByRole('button', { name: 'Remove from library' }))
      expect(api.userdata.unlike).toHaveBeenCalledWith('album', blueHour.id)
      expect(screen.queryByRole('img', { name: 'On this server' })).toBeNull()
      expect(await screen.findByRole('button', { name: 'Save to library' })).toBeInTheDocument()
    })

    it('offers no playlist to add to before its songs are known', async () => {
      const { services, api } = fakeServices()
      api.catalog.album.mockResolvedValue({ ...lowTide, discs: [], trackCount: 0, ownedTrackCount: 0, durationMs: 0, detailPending: true })
      renderWithApp(<AppRoutes />, `/album/${lowTide.id}`, services)
      await screen.findByRole('status', { name: 'Loading songs' })
      await userEvent.click(screen.getByRole('button', { name: 'More options' }))
      expect(await screen.findByRole('menuitem', { name: 'Add to playlist' })).toHaveAttribute('aria-disabled', 'true')
    })

    it('cannot be played before its songs are known, and has no Play or Shuffle button', async () => {
      const { services, api } = fakeServices()
      api.catalog.album.mockResolvedValue({ ...lowTide, discs: [], trackCount: 0, ownedTrackCount: 0, durationMs: 0, detailPending: true })
      renderWithApp(<AppRoutes />, `/album/${lowTide.id}`, services)
      await screen.findByRole('status', { name: 'Loading songs' })
      expect(screen.queryByRole('button', { name: /^(Play|Shuffle) Low Tide$/ })).toBeNull()
      expect(await albumMenuItem('Play')).toHaveAttribute('aria-disabled', 'true')
      expect(screen.getByRole('menuitem', { name: 'Shuffle' })).toHaveAttribute('aria-disabled', 'true')
    })
  })

  describe('without a track list', () => {
    const bare: AlbumDetail = { ...lowTide, discs: [], trackCount: 0, ownedTrackCount: 0, durationMs: 0 }

    it('says no songs are listed when the server is not looking for them, and cannot be played', async () => {
      const { services, api } = fakeServices()
      api.catalog.album.mockResolvedValue(bare)
      renderWithApp(<AppRoutes />, `/album/${lowTide.id}`, services)
      expect(await screen.findByText('No songs listed')).toBeInTheDocument()
      expect(screen.queryByRole('status', { name: 'Loading songs' })).toBeNull()
      expect(screen.queryByText(/0 songs/)).toBeNull()
      expect(await albumMenuItem('Play')).toHaveAttribute('aria-disabled', 'true')
    })

    it('stops showing the list as loading after a minute, and can check again', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      try {
        const { services, api } = fakeServices()
        api.catalog.album.mockResolvedValue({ ...bare, detailPending: true })
        renderWithApp(<AppRoutes />, `/album/${lowTide.id}`, services)
        expect(await screen.findByRole('status', { name: 'Loading songs' })).toBeInTheDocument()
        await act(() => vi.advanceTimersByTimeAsync(TRACK_LIST_WAIT_MS))
        expect(await screen.findByText('Still looking for the songs')).toBeInTheDocument()
        expect(screen.queryByRole('status', { name: 'Loading songs' })).toBeNull()
        let answer: (album: typeof lowTide) => void = () => {}
        api.catalog.album.mockImplementation(() => new Promise(resolve => { answer = resolve }))
        fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
        // Busy until the server answers, so a press is seen to do something.
        await waitFor(() => expect(screen.getByRole('button', { name: 'Check again' })).toHaveAttribute('aria-busy', 'true'))
        answer(lowTide)
        expect(await screen.findByRole('list', { name: 'Low Tide tracks' })).toBeInTheDocument()
      } finally {
        vi.useRealTimers()
      }
    })
  })

  it('names a song\'s artists only where they are not the album\'s own, and has no artist column', async () => {
    const { services, api } = fakeServices()
    const tracks = blueHour.discs[0].tracks
    const guest = { id: '01a20236-8dd0-77ed-9c01-ab24582bf8cf', name: 'Guest Artist' }
    const featured = { ...tracks[1]!, artistCredit: `${blueHour.artistCredit} feat. ${guest.name}`, artists: [...tracks[1]!.artists, guest] }
    api.catalog.album.mockResolvedValue({ ...blueHour, discs: [{ ...blueHour.discs[0], tracks: [tracks[0]!, featured, ...tracks.slice(2)] }] })
    renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
    const list = await screen.findByRole('list', { name: 'Blue Hour tracks' })
    const rows = within(list).getAllByRole('listitem')
    expect(within(rows[0]!).queryByRole('link')).toBeNull()
    expect(within(rows[1]!).getByRole('link', { name: guest.name })).toBeInTheDocument()
    expect(screen.queryByText('Artist', { selector: 'span' })).toBeNull()
  })

  it('plays the album as a whole from its menu, and a song by name from its row', async () => {
    const { services, socket } = fakeServices()
    renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
    await screen.findByRole('list', { name: 'Blue Hour tracks' })
    const startedFrom = () => socket.commands.filter(command => command.type === 'playTracks').map(command => command.type === 'playTracks' && command.startedFrom)
    // A row: that song, which stays put if it cannot be had.
    await userEvent.click(screen.getByRole('button', { name: `Play ${blueHour.discs[0].tracks[2]!.title}` }))
    // The menu: past a first song that cannot be had, as streaming apps do.
    expect(screen.queryByRole('button', { name: /^(Play|Shuffle) Blue Hour$/ })).toBeNull()
    await userEvent.click(await albumMenuItem('Play'))
    await userEvent.click(await albumMenuItem('Shuffle'))
    await waitFor(() => expect(startedFrom()).toEqual(['song', 'collection', 'collection']))
  })

  describe('blocking a song', () => {
    const [first, second] = blueHour.discs[0].tracks
    /** Why the song's row is gray (its title), or null while it plays. */
    const grayed = (title: string) => {
      // Found by its label: an open menu hides the page from the accessibility tree.
      const rows = document.querySelectorAll('ol[aria-label="Blue Hour tracks"] [data-slot="track-row"]')
      const row = [...rows].find(item => within(item as HTMLElement).queryByText(title))!
      return row.getAttribute('title')
    }

    it('blocks a song from its menu, worded like the artist’s entry: it grays at once and stays listed', async () => {
      const { services, api } = fakeServices()
      renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
      await userEvent.click(await screen.findByRole('button', { name: `More options for ${second!.title}` }))
      expect(screen.getByRole('menuitem', { name: 'Block artist' })).toBeInTheDocument()
      await userEvent.click(screen.getByRole('menuitem', { name: 'Block song' }))
      expect(api.userdata.blockTrack).toHaveBeenCalledWith(second!.id)
      await waitFor(() => expect(grayed(second!.title)).toBe('Song blocked'))
      expect(grayed(first!.title)).toBeNull()
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
      await userEvent.click(screen.getByRole('button', { name: `More options for ${second!.title}` }))
      // Blocked by choice, not for want of a file: nothing offers to fetch it.
      expect(screen.queryByRole('menuitem', { name: /Wantlist/ })).toBeNull()
      await userEvent.click(screen.getByRole('menuitem', { name: 'Unblock song' }))
      expect(api.userdata.unblockTrack).toHaveBeenCalledWith(second!.id)
      await waitFor(() => expect(grayed(second!.title)).toBeNull())
    })

    it('lights the song up again when the server refuses the block', async () => {
      const { services, api } = fakeServices()
      api.userdata.blockTrack.mockRejectedValueOnce(new Error('No'))
      renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
      await userEvent.click(await screen.findByRole('button', { name: `More options for ${second!.title}` }))
      await userEvent.click(screen.getByRole('menuitem', { name: 'Block song' }))
      await waitFor(() => expect(api.userdata.blockTrack).toHaveBeenCalled())
      await waitFor(() => expect(grayed(second!.title)).toBeNull())
      expect(grayed(first!.title)).toBeNull()
    })

    it('keeps a blocked song in the album’s queue, marked blocked, plays past it, and offers no Play for it', async () => {
      const { services, api, socket } = fakeServices()
      api.catalog.album.mockResolvedValue({
        ...blueHour,
        discs: blueHour.discs.map(disc => ({ ...disc, tracks: disc.tracks.map(track => (track.id === first!.id ? { ...track, blocked: true } : track)) })),
      })
      renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
      await screen.findByRole('list', { name: 'Blue Hour tracks' })
      expect(grayed(first!.title)).toBe('Song blocked')
      // Its row offers no Play, and a double-click does nothing, as a blocked artist's song.
      expect(screen.queryByRole('button', { name: `Play ${first!.title}` })).toBeNull()
      expect(screen.getByRole('button', { name: `Play ${second!.title}` })).toBeInTheDocument()
      await userEvent.click(await albumMenuItem('Play'))
      await waitFor(() => expect(socket.session.current?.trackId).toBe(second!.id))
      const sent = socket.commands.findLast(command => command.type === 'playTracks')
      expect(sent?.type === 'playTracks' && sent.tracks[0]).toMatchObject({ trackId: first!.id, blocked: true })
    })
  })

  it('credits several artists as the credit reads, each a link', async () => {
    const { services, api } = fakeServices()
    const [mira, lune] = [blueHour.artists[0]!, slowMotion.artists[0]!]
    api.catalog.album.mockResolvedValue({ ...blueHour, artistCredit: `${mira.name} feat. ${lune.name}`, artists: [mira, lune] })
    renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
    const heading = await screen.findByRole('heading', { level: 1, name: 'Blue Hour' })
    const byline = heading.nextElementSibling as HTMLElement
    expect(byline.textContent).toBe(`${mira.name} feat. ${lune.name}`)
    expect(within(byline).getByRole('link', { name: lune.name })).toHaveAttribute('href', `/artist/${lune.id}`)
  })

  it('offers no “Go to album” on its own songs', async () => {
    renderWithApp(<AppRoutes />, `/album/${blueHour.id}`)
    const first = blueHour.discs[0].tracks[0]
    await userEvent.click(await screen.findByRole('button', { name: `More options for ${first.title}` }))
    const items = (await screen.findAllByRole('menuitem')).map(item => item.textContent)
    expect(items).not.toContain('Go to album')
    expect(items).toContain('Go to artist')
  })

  it('lists the songs first, then the release date and label, and the description last', async () => {
    const { services, api } = fakeServices()
    api.catalog.album.mockResolvedValue({ ...blueHour, releaseDate: '2025-03-14' })
    renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
    const songs = await screen.findByRole('list', { name: 'Blue Hour tracks' })
    const date = screen.getByText('Mar 14, 2025')
    const label = screen.getByText(`℗ ${blueHour.year} ${blueHour.label}`)
    const description = screen.getByText(blueHour.description!)
    const follows = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
    expect(follows(songs, date)).toBe(true)
    expect(follows(date, label)).toBe(true)
    expect(follows(label, description)).toBe(true)
  })

  it('prints the release date as written, at the precision it has', async () => {
    const { services, api } = fakeServices()
    api.catalog.album.mockResolvedValueOnce({ ...blueHour, releaseDate: '1994-01-01' }).mockResolvedValueOnce({ ...slowMotion, releaseDate: '1984-09' })
    const { unmount } = renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
    expect(await screen.findByText('Jan 1, 1994')).toBeInTheDocument()
    unmount()
    renderWithApp(<AppRoutes />, `/album/${slowMotion.id}`, services)
    expect(await screen.findByText('Sep 1984')).toBeInTheDocument()
  })

  it('ends with other versions of the album and more by its artist', async () => {
    const { services, api } = fakeServices()
    const mira = artistDetail(blueHour.artists[0]!.id)!
    const deluxe = { ...summary(blueHour), id: '00000000-0000-4000-8200-0000000000ee', title: 'Blue Hour (Deluxe Edition)' }
    api.catalog.artist.mockResolvedValue({ ...mira, sections: mira.sections.map(section => (section.key === 'album' ? { ...section, items: [deluxe, ...section.items] } : section)) })
    renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
    const versions = await screen.findByRole('region', { name: 'Other versions' })
    expect(within(versions).getByRole('link', { name: 'Blue Hour (Deluxe Edition)' })).toHaveAttribute('href', `/album/${deluxe.id}`)
    const more = screen.getByRole('region', { name: `More by ${mira.name}` })
    // The title attribute is the album's own: an unavailable one's link also says so to screen readers.
    const titles = within(more).getAllByRole('link').filter(link => link.textContent !== 'See all').map(link => link.getAttribute('title'))
    // Albums and EPs before live albums and singles; never the album itself or a version of it.
    expect(titles).toEqual(['Paper Moons', 'Live at the Glasshouse', 'Low Tide'])
    expect(within(more).getByRole('link', { name: 'See all' })).toHaveAttribute('href', `/artist/${mira.id}`)
  })

  it('lists the editions the server names among the other versions, though the artist page lists the album once', async () => {
    const { services, api } = fakeServices()
    const deluxe = { ...summary(blueHour), id: '00000000-0000-4000-8200-0000000000ef', title: 'BLUE HOUR???', trackCount: 12 }
    api.catalog.album.mockResolvedValue({ ...blueHour, versions: [deluxe] })
    renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
    const versions = await screen.findByRole('region', { name: 'Other versions' })
    expect(within(versions).getByRole('link', { name: 'BLUE HOUR???' })).toHaveAttribute('href', `/album/${deluxe.id}`)
    const more = screen.getByRole('region', { name: /^More by / })
    expect(within(more).queryByRole('link', { name: 'BLUE HOUR???' })).toBeNull()
  })

  it('sits the whole page on the cover\'s colors, with its genre, year, song count and format in the header', async () => {
    const { services, api } = fakeServices()
    api.catalog.album.mockResolvedValue({ ...blueHour, ownedVersions: [lp], versionId: null })
    renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
    const header = (await screen.findByRole('heading', { name: 'Blue Hour', level: 1 })).closest('header')!
    // The backdrop is the shell's, behind the scrolling page, and the page takes the artwork palette.
    const main = header.closest('main')!
    expect(main).toHaveAttribute('data-on-artwork')
    expect(['#FFFFFF', '#000000']).toContain(main.style.getPropertyValue('--foreground'))
    expect(main.parentElement!.querySelector(':scope > [data-slot="artwork-backdrop"] .backdrop-layer')).not.toBeNull()
    // "Album" goes without saying on an album's page.
    expect(within(header).queryByText('Album')).toBeNull()
    expect(within(header).getByText([blueHour.genres[0], blueHour.year].filter(Boolean).join(' · '))).toBeInTheDocument()
    const tracks = blueHour.discs.flatMap(disc => disc.tracks)
    const facts = within(header).getByText([blueHour.genres[0], blueHour.year].filter(Boolean).join(' · '))
    const count = within(header).getByText(songCountLabel(tracks.length, { durationMs: blueHour.durationMs }))
    expect(count).toHaveClass('uppercase')
    // The format is a plain line between the facts and the count, styled like the facts: the pill is Now Playing's.
    const format = within(header).getByRole('img', { name: 'FLAC, lossless' })
    expect(format).toHaveTextContent(/^FLAC$/)
    expect(format.className).toBe(facts.className)
    expect(facts.compareDocumentPosition(format) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(format.compareDocumentPosition(count) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('ends with its Similar songs, which play the mix from a song and open it in full', async () => {
    const { services, api, socket } = fakeServices()
    renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
    const similar = await screen.findByRole('region', { name: 'Similar songs' })
    expect(api.radio.albumMix).toHaveBeenCalledWith(blueHour.id)
    const mix = similarMixDetail('album', blueHour.id)!
    // The mix opens on the album's own best-known song, which the page has just listed.
    const others = mix.tracks.filter(track => track.album?.id !== blueHour.id)
    expect(within(similar).getAllByRole('button', { name: /^Play / }).map(button => button.getAttribute('aria-label'))).toEqual(others.map(track => `Play ${track.title}`))
    expect(within(similar).getByRole('link', { name: 'See all' })).toHaveAttribute('href', `/similar/album/${blueHour.id}`)
    await userEvent.click(within(similar).getByRole('button', { name: `Play ${others[1]!.title}` }))
    await waitFor(() => expect(socket.commands.findLast(command => command.type === 'playTracks')).toMatchObject({
      startIndex: mix.tracks.indexOf(others[1]!), context: { type: 'mix', id: mix.id },
    }))
  })

  it('asks for no Similar songs where none of the album plays', async () => {
    const { services, api } = fakeServices({ user: robin })
    renderWithApp(<AppRoutes />, `/album/${lowTide.id}`, services)
    await screen.findByRole('list', { name: 'Low Tide tracks' })
    expect(api.radio.albumMix).not.toHaveBeenCalled()
    expect(screen.queryByRole('region', { name: 'Similar songs' })).toBeNull()
  })

  it('shows no song count in the preview while it knows none', async () => {
    renderWithApp(<AlbumPreview album={{ ...summary(blueHour), trackCount: 0 }} />)
    expect(await screen.findByRole('status', { name: 'Loading Blue Hour' })).toBeInTheDocument()
    expect(screen.queryByText(/0 songs/)).toBeNull()
    expect(screen.getByText('2025')).toBeInTheDocument()
  })

  describe('for a member who may not fetch music', () => {
    it('grays out what does not play and says how much does, in one line', async () => {
      renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, fakeServices({ user: robin }).services)
      const tracks = await screen.findByRole('list', { name: 'Blue Hour tracks' })
      expect(screen.getByText(/5 of 7 songs available/)).toBeInTheDocument()
      expect(within(tracks).getAllByRole('listitem').filter(row => row.getAttribute('title') === 'Not available')).toHaveLength(2)
    })

    it('cannot play an album nothing of which plays, and offers it to the Wantlist', async () => {
      renderWithApp(<AppRoutes />, `/album/${lowTide.id}`, fakeServices({ user: robin }).services)
      await screen.findByRole('list', { name: 'Low Tide tracks' })
      expect(screen.getByRole('button', { name: /Wantlist/ })).toBeInTheDocument()
      expect(document.body.textContent).not.toMatch(machinery)
      expect(await albumMenuItem('Play')).toHaveAttribute('aria-disabled', 'true')
    })

    it('says nothing of the Wantlist while the server has it off', async () => {
      renderWithApp(<AppRoutes />, `/album/${lowTide.id}`, fakeServices({ user: robin, status: { wantlistEnabled: false } }).services)
      await screen.findByRole('list', { name: 'Low Tide tracks' })
      expect(screen.queryByText(/Wantlist/)).toBeNull()
      expect(screen.queryByRole('button', { name: /Wantlist/ })).toBeNull()
    })
  })

  it('opens Fix match from the menu for admins', async () => {
    renderWithApp(<AppRoutes />, `/album/${blueHour.id}`)
    await userEvent.click(await screen.findByRole('button', { name: 'More options' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Fix match…' }))
    expect(await screen.findByRole('heading', { name: 'Fix match' })).toBeInTheDocument()
  })

  it('has no Fix match for members', async () => {
    renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, fakeServices({ user: users[1] }).services)
    await userEvent.click(await screen.findByRole('button', { name: 'More options' }))
    expect(await screen.findByRole('menuitem', { name: 'Play next' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Fix match…' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'Keep in server cache' })).toBeNull()
  })

  it('offers Keep in server cache when cache pinning is enabled', async () => {
    const { services, api } = fakeServices({ status: { cachePinsEnabled: true } })
    renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, services)
    await userEvent.click(await screen.findByRole('button', { name: 'More options' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Keep in server cache' }))
    expect(api.userdata.pinCache).toHaveBeenCalledWith('album', blueHour.id)
  })

  it.each([
    ['off' as const, users[0], false],
    ['admins' as const, users[0], true],
    ['admins' as const, users[1], false],
    ['all' as const, users[1], true],
  ])('shows Download file on tracks according to fileDownloads=%s for %s', async (fileDownloads, user, shown) => {
    renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, fakeServices({ user, status: { fileDownloads } }).services)
    await screen.findByRole('list', { name: 'Blue Hour tracks' })
    await userEvent.click(screen.getByRole('button', { name: 'More options for Soft Signal' }))
    expect(await screen.findByRole('menuitem', { name: 'Play next' })).toBeInTheDocument()
    if (shown) expect(screen.getByRole('menuitem', { name: 'Download file' })).toBeInTheDocument()
    else expect(screen.queryByRole('menuitem', { name: 'Download file' })).toBeNull()
  })
})
