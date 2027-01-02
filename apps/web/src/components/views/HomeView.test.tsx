import { ApiError } from '@squirmy/client-core'
import { queryKeys } from '@squirmy/contracts/runtime'
import type { HomeResponse, MixDetail } from '@squirmy/contracts'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { AppRoutes } from '@/App'
import { setSignedInUser } from '@/auth/session'
import { album, artists, home, libraryTracks, mixes, personalHome, similarMixDetail, summary, track } from '@/fixtures/catalog'
import { userSettings } from '@/fixtures/server'
import { fakeServices } from '@/test/fake-services'
import { dataTransfer } from '@/test/data-transfer'
import { renderWithApp } from '@/test/render'

function renderHome(response: HomeResponse) {
  const fake = fakeServices()
  fake.api.catalog.home.mockResolvedValue(response)
  renderWithApp(<AppRoutes />, '/', fake.services)
  return fake
}

describe('personal home', () => {
  it('asks for the personal layout in the device’s time zone', async () => {
    const fake = renderHome(personalHome)
    await screen.findByRole('region', { name: 'Jump back in' })
    expect(fake.api.catalog.home).toHaveBeenCalledWith({ tz: Intl.DateTimeFormat().resolvedOptions().timeZone })
  })

  it('jumps back into albums, mixes, playlists and Liked Songs, each with its own card', async () => {
    renderHome(personalHome)
    const rail = await screen.findByRole('region', { name: 'Jump back in' })
    expect(within(rail).getByText('Mira Vale')).toHaveClass('sr-only')
    const links = within(rail).getAllByRole('link')
    expect(links.map(link => [link.textContent, link.getAttribute('href')])).toEqual([
      ['Blue Hour', `/album/${album('blue-hour').id}`],
      [mixes[1]!.name, `/mix/${mixes[1]!.id}`],
      ['After Dark', expect.stringMatching(/^\/playlist\//)],
      ['Liked Songs', '/liked'],
    ])
  })

  it('reveals every recent item in server order and returns to the expanded grid on Back', async () => {
    const blue = summary(album('blue-hour'))
    const items = Array.from({ length: 10 }, (_, index) => ({
      kind: 'album' as const, album: { ...blue, id: String(index), title: `Album ${index}` },
    }))
    items.push({ kind: 'album', album: blue })
    renderHome({ sections: [{ kind: 'items', id: 'jump-back-in', title: 'Jump back in', items }] })
    const recent = within(await screen.findByRole('region', { name: 'Jump back in' }))
    const more = screen.getByRole('button', { name: 'All recents', expanded: false })
    expect(recent.getAllByRole('link')).toHaveLength(8)
    await userEvent.click(more)
    expect(recent.getAllByRole('link').map(link => link.textContent)).toEqual(items.map(item => item.album.title))
    await act(async () => { fireEvent.click(recent.getByRole('link', { name: blue.title })) })
    await screen.findByRole('heading', { name: blue.title })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Back to Home' })) })
    const restored = within(await screen.findByRole('region', { name: 'Jump back in' }))
    expect(restored.getByRole('link', { name: blue.title })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Show fewer', expanded: true }))
    expect(restored.getAllByRole('link')).toHaveLength(8)
  })

  it('leads with Jump back in under no visible title, still named for screen readers', async () => {
    renderHome(personalHome)
    const rail = await screen.findByRole('region', { name: 'Jump back in' })
    expect(within(rail).getByRole('heading', { name: 'Jump back in' })).toHaveClass('sr-only')
    const made = screen.getByRole('region', { name: 'Made for you' })
    expect(within(made).getByRole('heading', { name: 'Made for you' })).not.toHaveClass('sr-only')
  })

  it('plays a mix from its card as a whole, with the mix as its context', async () => {
    const fake = renderHome(personalHome)
    const rail = await screen.findByRole('region', { name: 'Made for you' })
    expect(within(rail).getAllByRole('link').map(link => link.textContent)).toEqual(['See all', ...mixes.map(mix => mix.name)])
    // The cover wears the mix's label as a title, as the phone's does ("Dream Pop, Electronic Mix").
    expect(within(rail).getByText('Dream Pop, Electronic Mix')).toBeInTheDocument()
    await userEvent.click(within(rail).getByRole('button', { name: `Play ${mixes[0]!.name}` }))
    await waitFor(() => expect(fake.socket.commands.find(command => command.type === 'playTracks')).toMatchObject({
      context: { type: 'mix', id: mixes[0]!.id, title: mixes[0]!.name },
      startedFrom: 'collection',
    }))
    expect(fake.api.radio.mix).toHaveBeenCalledWith(mixes[0]!.id)
  })

  it('drags a mix from Jump back in', async () => {
    renderHome(personalHome)
    const rail = await screen.findByRole('region', { name: 'Jump back in' })
    const transfer = dataTransfer()
    fireEvent.dragStart(within(rail).getByRole('link', { name: mixes[1]!.name }), { dataTransfer: transfer })
    expect(transfer.types).toContain('application/x-squirmy-collection')
  })

  it('shows artist rails without a See all, since no page holds more of them', async () => {
    renderHome(personalHome)
    const because = await screen.findByRole('region', { name: `Similar to ${artists[0]!.name}` })
    expect(within(because).queryByRole('link', { name: /see all/i })).toBeNull()
    expect(screen.getByRole('region', { name: 'Your top artists' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: 'Rediscover' })).toBeInTheDocument()
  })

  it('leaves out a kind of rail it does not know', async () => {
    renderHome({ sections: [
      { kind: 'shelves', id: 'future', title: 'From a newer server', shelves: [] } as never,
      ...personalHome.sections,
    ] })
    await screen.findByRole('region', { name: 'Jump back in' })
    expect(screen.queryByRole('heading', { name: 'From a newer server' })).toBeNull()
  })
})

describe('Home song rows', () => {
  const songs = libraryTracks.slice(0, 7)
  const mostPlayed = { kind: 'tracks', id: 'most-played', title: 'Most played', tracks: songs } as const
  const context = { type: 'other', id: 'most-played', title: 'Most played' }
  const seeds = songs.map(song => expect.objectContaining({ trackId: song.id }))

  it('shows the first five songs and plays the whole row from one, under the row’s name', async () => {
    const fake = renderHome({ sections: [mostPlayed] })
    const row = await screen.findByRole('region', { name: 'Most played' })
    expect(within(row).getAllByRole('listitem')).toHaveLength(5)
    expect(within(row).getByRole('link', { name: 'See all' })).toHaveAttribute('href', '/home/most-played')
    await userEvent.click(within(row).getByRole('button', { name: `Play ${songs[2]!.title}` }))
    await waitFor(() => expect(fake.socket.commands.find(command => command.type === 'playTracks')).toMatchObject({ tracks: seeds, startIndex: 2, context }))
  })

  it('has no See all when the row shows every song', async () => {
    renderHome({ sections: [{ ...mostPlayed, tracks: songs.slice(0, 5) }] })
    const row = await screen.findByRole('region', { name: 'Most played' })
    expect(within(row).getAllByRole('listitem')).toHaveLength(5)
    expect(within(row).queryByRole('link', { name: 'See all' })).toBeNull()
  })

  it('opens See all as a read-only playlist that plays under the row’s name, with a breadcrumb back to Home', async () => {
    const fake = renderHome({ sections: [mostPlayed] })
    await userEvent.click(within(await screen.findByRole('region', { name: 'Most played' })).getByRole('link', { name: 'See all' }))
    const heading = await screen.findByRole('heading', { level: 1, name: 'Most played' })
    expect(within(heading.closest('header')!).getByText('From Home')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Back to Home' })).toBeInTheDocument()
    const list = screen.getByRole('list', { name: 'Most played tracks' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(songs.length)
    expect(screen.queryByRole('button', { name: /^Move/ })).toBeNull()

    await userEvent.click(within(list).getByRole('button', { name: `Play ${songs[6]!.title}` }))
    await waitFor(() => expect(fake.socket.commands.findLast(command => command.type === 'playTracks')).toMatchObject({ tracks: seeds, startIndex: 6, context }))
    await userEvent.click(screen.getByRole('button', { name: 'Play & more' }))
    expect(await screen.findByRole('menuitem', { name: 'Add to queue' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('menuitem', { name: 'Shuffle' }))
    await waitFor(() => expect(fake.socket.commands.findLast(command => command.type === 'playTracks')).toMatchObject({ context, shuffle: true, startedFrom: 'collection' }))
  })

  it('names the row in the breadcrumb of a page opened from it', async () => {
    const fake = fakeServices()
    fake.api.catalog.home.mockResolvedValue({ sections: [mostPlayed] })
    renderWithApp(<AppRoutes />, '/home/most-played', fake.services)
    const list = await screen.findByRole('list', { name: 'Most played tracks' })
    // Directly opened, it has nowhere to go back to.
    expect(screen.queryByRole('navigation', { name: 'Back navigation' })).toBeNull()
    const albumLink = within(list).getAllByRole('link').find(link => link.getAttribute('href')?.startsWith('/album/'))!
    await userEvent.click(albumLink)
    expect(await screen.findByRole('button', { name: 'Back to Most played' })).toBeInTheDocument()
  })

  it('saves a Home song list backed by a live mix to the library', async () => {
    const fake = fakeServices()
    const homeMix = {
      id: '00000000-0000-5000-8000-000000000001',
      name: 'Most played',
      description: 'Mira Vale and North Index',
      artworks: [],
      trackCount: songs.length,
      durationMs: songs.reduce((sum, track) => sum + track.durationMs, 0),
      generatedAt: '2026-11-28T05:00:00.000Z',
      seed: null,
      liked: false,
      custom: false,
    }
    fake.api.catalog.home.mockResolvedValue({ sections: [{ ...mostPlayed, mix: homeMix }] })
    renderWithApp(<AppRoutes />, '/home/most-played', fake.services)
    expect(await screen.findByRole('heading', { level: 1, name: 'Most played' })).toBeInTheDocument()
    await userEvent.click(await screen.findByRole('button', { name: 'Save to library' }))
    await waitFor(() => expect(fake.api.userdata.like).toHaveBeenCalledWith('mix', homeMix.id))
    expect(await screen.findByRole('button', { name: 'Remove from library' })).toBeInTheDocument()
  })

  it('switches the Most played lookback window from the header menu and stays open when the chosen window is empty', async () => {
    const fake = fakeServices()
    const homeMix = {
      id: '00000000-0000-5000-8000-000000000001',
      name: 'Most played',
      description: 'Mira Vale and North Index',
      artworks: [],
      trackCount: songs.length,
      durationMs: songs.reduce((sum, track) => sum + track.durationMs, 0),
      generatedAt: '2026-11-28T05:00:00.000Z',
      seed: null,
      mostPlayedWindow: '90d' as const,
      liked: false,
      custom: false,
    }
    let activeWindow: '7d' | '30d' | '90d' | '365d' | 'all' = '90d'
    fake.api.catalog.home.mockImplementation(async () => ({
      sections: activeWindow === '7d' ? [] : [{ ...mostPlayed, mix: { ...homeMix, mostPlayedWindow: activeWindow } }],
    }))
    fake.api.radio.mix.mockImplementation(async () => ({
      ...homeMix,
      mostPlayedWindow: activeWindow,
      trackCount: activeWindow === '7d' ? 0 : songs.length,
      tracks: activeWindow === '7d' ? [] : songs,
    }))
    fake.api.userdata.updateSettings.mockImplementation(async patch => {
      if (patch.mostPlayedWindow) activeWindow = patch.mostPlayedWindow
      return { ...userSettings, mostPlayedWindow: activeWindow }
    })

    renderWithApp(<AppRoutes />, '/home/most-played', fake.services)
    const trigger = await screen.findByRole('button', { name: 'Time range, Last 90 days' })
    await userEvent.click(trigger)
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Last 7 days' }))

    await waitFor(() => expect(fake.api.userdata.updateSettings).toHaveBeenCalledWith({ mostPlayedWindow: '7d' }))
    expect(await screen.findByRole('button', { name: 'Time range, Last 7 days' })).toBeInTheDocument()
    expect(await screen.findByText(/haven’t played any songs in the last 7 days/i)).toBeInTheDocument()
  })

  it('says a row Home no longer has is not here', async () => {
    const fake = fakeServices()
    fake.api.catalog.home.mockResolvedValue({ sections: [mostPlayed] })
    renderWithApp(<AppRoutes />, '/home/rediscover', fake.services)
    expect(await screen.findByRole('heading', { name: 'Nothing here' })).toBeInTheDocument()
  })
})

describe('mix page', () => {
  it('shows the mix read-only and shuffles it from its menu', async () => {
    const fake = fakeServices()
    const mix = mixes[0]!
    renderWithApp(<AppRoutes />, `/mix/${mix.id}`, fake.services)
    const heading = await screen.findByRole('heading', { level: 1, name: mix.name })
    expect(screen.getByText('Mix', { selector: 'span' })).toBeInTheDocument()
    expect(screen.getByText(mix.description)).toBeInTheDocument()
    const list = screen.getByRole('list', { name: `${mix.name} tracks` })
    expect(within(list).getAllByRole('listitem')).toHaveLength(mix.tracks.length)
    // Read-only: no reordering or removing songs.
    expect(screen.queryByRole('button', { name: /^Move/ })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Play & more' }))
    expect(await screen.findByRole('menuitem', { name: 'Add to queue' })).toBeInTheDocument()
    expect(within(heading.closest('header')!).queryByRole('button', { name: 'Shuffle' })).toBeNull()
    await userEvent.click(screen.getByRole('menuitem', { name: 'Shuffle' }))
    await waitFor(() => expect(fake.socket.commands.find(command => command.type === 'playTracks')).toMatchObject({
      context: { type: 'mix', id: mix.id, title: mix.name },
      shuffle: true,
    }))
  })

  it('saves and removes a mix from the library with the heart', async () => {
    const fake = fakeServices()
    const mix = mixes[0]!
    renderWithApp(<AppRoutes />, `/mix/${mix.id}`, fake.services)
    const heart = await screen.findByRole('button', { name: 'Save to library' })
    await userEvent.click(heart)
    await waitFor(() => expect(fake.api.userdata.like).toHaveBeenCalledWith('mix', mix.id))
    expect(await screen.findByRole('button', { name: 'Remove from library' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Remove from library' }))
    await waitFor(() => expect(fake.api.userdata.unlike).toHaveBeenCalledWith('mix', mix.id))
    expect(await screen.findByRole('button', { name: 'Save to library' })).toBeInTheDocument()
  })

  it('says a mix that is gone is not here', async () => {
    renderWithApp(<AppRoutes />, '/mix/00000000-0000-4000-8600-0000000000ff', fakeServices().services)
    expect(await screen.findByRole('heading', { name: 'Nothing here' })).toBeInTheDocument()
  })

  it.each([
    { type: 'track', id: track('night-swimming').id, endpoint: 'trackMix' },
    { type: 'album', id: album('blue-hour').id, endpoint: 'albumMix' },
    { type: 'artist', id: artists[0]!.id, endpoint: 'artistMix' },
  ] as const)('loads and plays a $type mix by its stable mix id', async ({ type, id, endpoint }) => {
    const { api, services, socket } = fakeServices()
    const mix = similarMixDetail(type, id)!
    let finish!: (mix: MixDetail) => void
    api.radio[endpoint].mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const { queryClient } = renderWithApp(<AppRoutes />, `/similar/${type}/${id}`, services)

    const main = await screen.findByRole('main')
    expect(await within(main).findByRole('status', { name: 'Loading' })).toBeInTheDocument()
    await waitFor(() => expect(api.radio[endpoint]).toHaveBeenCalledWith(id))
    await act(async () => { finish(mix) })

    expect(await screen.findByRole('heading', { name: mix.name, level: 1 })).toBeInTheDocument()
    const list = screen.getByRole('list', { name: `${mix.name} tracks` })
    expect(within(list).getAllByRole('listitem')).toHaveLength(mix.tracks.length)
    expect(queryClient.getQueryData(queryKeys.similarMix(type, id))).toEqual(mix)
    expect(queryClient.getQueryData(queryKeys.mix(mix.id))).toEqual(mix)
    expect(api.radio.mix).not.toHaveBeenCalled()
    expect(socket.session.current).toBeNull()
    expect(socket.commands).not.toContainEqual(expect.objectContaining({ type: 'playTracks' }))

    await userEvent.click(screen.getByRole('button', { name: 'Play & more' }))
    expect(await screen.findByRole('menuitem', { name: 'Add to queue' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('menuitem', { name: 'Play' }))
    await waitFor(() => expect(socket.commands).toContainEqual(expect.objectContaining({
      type: 'playTracks', context: { type: 'mix', id: mix.id, title: mix.name }, startedFrom: 'collection',
    })))
    expect(socket.session.current?.trackId).toBe(mix.tracks[0]!.id)
  })

  it('shows Nothing here for an unknown similar mix seed', async () => {
    renderWithApp(<AppRoutes />, '/similar/track/00000000-0000-4000-8300-0000000000ff')
    expect(await screen.findByRole('heading', { name: 'Nothing here' })).toBeInTheDocument()
  })

  it('discards an in-flight mix when the listener signs out', async () => {
    const { api, services } = fakeServices()
    const id = track('night-swimming').id
    const mix = similarMixDetail('track', id)!
    let finish!: (mix: MixDetail) => void
    api.radio.trackMix.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const { queryClient } = renderWithApp(<AppRoutes />, `/similar/track/${id}`, services)
    await waitFor(() => expect(api.radio.trackMix).toHaveBeenCalledWith(id))

    await act(async () => { setSignedInUser(queryClient, null) })
    await act(async () => { finish(mix) })
    expect(queryClient.getQueryData(queryKeys.mix(mix.id))).toBeUndefined()
  })

  it('plays and drags a recently opened similar mix from Jump back in using its cached songs', async () => {
    const { api, services, socket } = fakeServices()
    const id = album('blue-hour').id
    const { tracks, ...mix } = similarMixDetail('album', id)!
    api.catalog.home.mockResolvedValue({
      sections: [{ kind: 'items', id: 'jump-back-in', title: 'Jump back in', items: [{ kind: 'mix', mix }] }],
    })
    renderWithApp(<AppRoutes />, `/similar/album/${id}`, services)
    await screen.findByRole('heading', { name: mix.name })
    await userEvent.click(screen.getByRole('link', { name: 'Home' }))

    const rail = await screen.findByRole('region', { name: 'Jump back in' })
    await userEvent.click(within(rail).getByRole('button', { name: `Play ${mix.name}` }))
    await waitFor(() => expect(socket.session.context).toEqual({ type: 'mix', id: mix.id, title: mix.name }))

    const card = within(rail).getByRole('link', { name: mix.name })
    const transfer = dataTransfer()
    fireEvent.dragStart(card, { dataTransfer: transfer })
    fireEvent.drop(screen.getByRole('region', { name: 'Player' }), { dataTransfer: transfer })
    fireEvent.dragEnd(card, { dataTransfer: transfer })
    await waitFor(() => expect(socket.commands.find(command => command.type === 'enqueue')?.tracks.map(seed => seed.trackId)).toEqual(tracks.map(track => track.id)))
    expect(api.radio.mix).not.toHaveBeenCalled()
  })

  it('shows a refused mix request on its page and lets the listener retry', async () => {
    const { api, services } = fakeServices()
    api.radio.albumMix.mockRejectedValueOnce(new ApiError(409, 'not_playable', 'No songs on this album are playable.'))
    renderWithApp(<AppRoutes />, `/similar/album/${album('blue-hour').id}`, services)
    expect(await screen.findByRole('heading', { name: 'This page did not load' })).toBeInTheDocument()
    expect(screen.getByText('No songs on this album are playable.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('heading', { name: 'Similar to Blue Hour' })).toBeInTheDocument()
  })
})

describe('home', () => {
  it('shows the sections in the order the server sends them', async () => {
    const reversed = { sections: [...home.sections].reverse() }
    renderHome(reversed)
    await screen.findByRole('heading', { level: 2, name: reversed.sections[0]!.title })
    const shown = screen.getAllByRole('heading', { level: 2 }).map(heading => heading.textContent).filter(title => reversed.sections.some(section => section.title === title))
    expect(shown).toEqual(reversed.sections.map(section => section.title))
  })

  it('shows every recently played album in its rail, in server order', async () => {
    renderHome(home)
    const played = home.sections[0]!
    if (played.kind !== 'albums') throw new Error('The fixture leads with recently played albums')
    const rail = await screen.findByRole('region', { name: played.title })
    const cards = within(rail).getAllByRole('link').map(link => link.textContent)
    expect(cards).toEqual(played.albums.map(item => item.title))
    expect(screen.queryByRole('region', { name: 'Featured' })).toBeNull()
  })

  it.each([
    ['recently-played', 'Recently played'],
    ['recently-added', 'Recently added'],
  ])('keeps %s visible when it has only one album', async (id, title) => {
    renderHome({ sections: [
      { kind: 'albums', id, title, albums: [summary(album('low-tide'))] },
      { kind: 'tracks', id: 'most-played', title: 'Most played', tracks: [track('amber')] },
    ] })
    const rail = await screen.findByRole('region', { name: title })
    expect(within(rail).getByRole('link', { name: 'Low Tide' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: 'Most played' })).toBeInTheDocument()
    expect(screen.queryByText('Start listening')).toBeNull()
  })

  it('points a requester at search when there is nothing yet', async () => {
    renderHome({ sections: [{ kind: 'albums', id: 'recently-added', title: 'Recently added', albums: [] }] })
    expect(await screen.findByRole('heading', { name: 'Start listening' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Find music' })).toHaveAttribute('href', '/search')
  })
})

describe('library', () => {
  it('says when no albums are saved yet', async () => {
    const fake = fakeServices()
    fake.api.catalog.albums.mockResolvedValue({ items: [], nextCursor: null })
    renderWithApp(<AppRoutes />, '/library/albums', fake.services)
    expect(await screen.findByRole('heading', { name: 'No albums yet' })).toBeInTheDocument()
  })

  it('lists artists with no sort the server would ignore, and no genre', async () => {
    renderWithApp(<AppRoutes />, '/library/artists')
    await screen.findByRole('list', { name: 'Artists' })
    expect(screen.queryByRole('combobox', { name: 'Sort by' })).toBeNull()
    expect(screen.queryByRole('combobox', { name: 'Genre' })).toBeNull()
  })

  it('links Recently added to all of the server’s albums', async () => {
    renderHome(home)
    await screen.findByRole('heading', { level: 2, name: 'Recently added' })
    expect(screen.getAllByRole('link').filter(link => link.getAttribute('href') === '/collection')).toHaveLength(1)
  })
})
