import { ApiError } from '@squirmy/client-core'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readLibraryShow, writeLibraryShow } from '@/api/queries'
import { AppRoutes } from '@/App'
import { album, albumDetail, libraryAlbums, libraryArtists, libraryTracks, mixSummaries, personalHome, playlistSummaries, searchFixtures, summary } from '@/fixtures/catalog'
import { currentUser } from '@/fixtures/server'
import { draggedMusic, endTrackDrag } from '@/lib/drag'
import { dataTransfer } from '@/test/data-transfer'
import { fakeServices } from '@/test/fake-services'
import { renderWithApp } from '@/test/render'

function Where() {
  const location = useLocation()
  return <output data-testid="where">{location.pathname + location.search}</output>
}
const where = () => new URL(screen.getByTestId('where').textContent!, 'http://squirmy.test')

/** The app at `route`, once the shell is up. */
async function renderLibrary(route: string, fake = fakeServices()) {
  renderWithApp(<><AppRoutes /><Where /></>, route, fake.services)
  await screen.findByRole('main', { hidden: true })
  return fake
}

const main = () => within(screen.getByRole('main'))
const filters = () => within(screen.getByRole('navigation', { name: 'Library filters' }))
const chosenFilter = () => filters().getAllByRole('link').filter(link => link.getAttribute('aria-current') === 'page').map(link => link.textContent)
/** The title of each tile or row, in order. */
const titles = (list: HTMLElement) => within(list).getAllByRole('listitem').map(item => within(item).getAllByRole('link')[0]!.textContent)
/** The same for rows, whose link also holds the subtitle. */
const rowTitles = (list: HTMLElement) => within(list).getAllByRole('listitem').map(item => within(item).getAllByRole('link')[0]!.getAttribute('title')!)

beforeEach(() => {
  localStorage.clear()
  // Chosen already, so a page asks only for its own lists.
  writeLibraryShow(currentUser.id, 'saved')
  // jsdom lays nothing out, so the virtual lists would show no rows: every box is a screen's size.
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1024)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(900)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(220)
})
afterEach(() => {
  vi.restoreAllMocks()
})

/**
 * A failure the client does not retry, so the page shows it at once. A 503 ends the same way,
 * after the query's retries, which would only make these tests slower.
 */
const refused = (message: string) => new ApiError(400, 'invalid_request', message)
const search = () => screen.getByRole('searchbox', { name: 'Find in your library' })
const ownPlaylists = { items: playlistSummaries.map(playlist => ({ ...playlist, ownerId: currentUser.id })), nextCursor: null }

describe('Library', () => {
  it('updates an unavailable album’s bookmark in the grid', async () => {
    const unavailable = summary(album('live-glasshouse'))
    const fake = fakeServices()
    fake.api.catalog.albums.mockResolvedValue({ items: [unavailable], nextCursor: null })
    fake.api.userdata.wants.mockResolvedValue({ items: [], nextCursor: null })
    await renderLibrary('/library?filter=albums', fake)

    const bookmark = await main().findByRole('button', { name: `Add ${unavailable.title} to Wantlist` })
    await userEvent.click(bookmark)
    expect(await main().findByRole('button', { name: `Remove ${unavailable.title} from Wantlist` })).toBe(bookmark)
    expect(bookmark).toHaveAttribute('aria-pressed', 'true')
  })

  it('has one set of filter chips and no genre menu', async () => {
    await renderLibrary('/library?filter=all')
    await main().findByRole('list', { name: 'Library' })
    expect(filters().getAllByRole('link').map(link => link.textContent)).toEqual(['All', 'Playlists', 'Mixes', 'Albums', 'Artists', 'Songs'])
    expect(chosenFilter()).toEqual(['All'])
    expect(screen.queryByRole('combobox', { name: 'Genre' })).toBeNull()
  })

  it('is All at its bare address, which it keeps, and its chips link there', async () => {
    await renderLibrary('/library')
    await main().findByRole('list', { name: 'Library' })
    expect(chosenFilter()).toEqual(['All'])
    expect(`${where().pathname}${where().search}`).toBe('/library')
    expect(filters().getByRole('link', { name: 'All' })).toHaveAttribute('href', '/library')
    expect(filters().getByRole('link', { name: 'Albums' })).toHaveAttribute('href', '/library?filter=albums')
  })

  it('keeps all filters together in one scrollable row below the phone header', async () => {
    vi.stubGlobal('matchMedia', (media: string) => ({
      media, matches: media === '(width < 768px)', addEventListener() {}, removeEventListener() {},
    }))
    try {
      await renderLibrary('/library?filter=all')
      await main().findByRole('list', { name: 'Library' })
      const nav = screen.getByRole('navigation', { name: 'Library filters' })
      expect(nav.closest('header')).toBeNull()
      expect(nav).toHaveClass('overflow-x-auto')
      expect(filters().getAllByRole('link').map(link => link.textContent)).toEqual(['All', 'Playlists', 'Mixes', 'Albums', 'Artists', 'Songs'])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('lists Liked Songs, the playlists, the albums and the artists in one grid under All, in the server’s order', async () => {
    const fake = fakeServices()
    const [first, second] = libraryAlbums
    const artist = libraryArtists[0]!
    // Recently played: an artist and an album before Liked Songs.
    fake.api.catalog.items.mockResolvedValue({ nextCursor: null, items: [
      { kind: 'artist', artist, playedAt: '2026-11-20T10:00:00.000Z', pinned: false },
      { kind: 'album', album: second!, playedAt: '2026-11-19T10:00:00.000Z', pinned: false },
      { kind: 'liked', playedAt: null, pinned: false },
      { kind: 'playlist', playlist: ownPlaylists.items[0]!, playedAt: null, pinned: false },
      { kind: 'album', album: first!, playedAt: null, pinned: false },
    ] })
    await renderLibrary('/library?filter=all', fake)
    const list = await main().findByRole('list', { name: 'Library' })
    await waitFor(() => expect(titles(list)).toEqual([artist.name, second!.title, 'Liked Songs', ownPlaylists.items[0]!.name, first!.title]))
    // No Artists section: the artist is a tile among the rest.
    expect(main().queryByRole('heading', { name: 'Artists' })).toBeNull()
    expect(fake.api.catalog.items).toHaveBeenLastCalledWith(expect.objectContaining({ sort: 'played' }))
    expect(fake.api.catalog.albums).not.toHaveBeenCalled()
  })

  it('marks pinned items, which the server lists first, and pins and unpins from their menus', async () => {
    const fake = fakeServices()
    const [first] = libraryAlbums
    const playlist = ownPlaylists.items[0]!
    fake.api.catalog.items.mockResolvedValue({ nextCursor: null, items: [
      { kind: 'album', album: first!, playedAt: null, pinned: true },
      { kind: 'liked', playedAt: null, pinned: false },
      { kind: 'playlist', playlist, playedAt: null, pinned: false },
    ] })
    await renderLibrary('/library?filter=all', fake)
    const list = await main().findByRole('list', { name: 'Library' })
    await waitFor(() => expect(titles(list)).toEqual([first!.title, 'Liked Songs', playlist.name]))
    const [album, liked] = within(list).getAllByRole('listitem')
    expect(within(album!).getByText('Pinned,')).toBeInTheDocument()
    expect(within(liked!).queryByText('Pinned,')).toBeNull()

    await userEvent.click(within(list).getByRole('button', { name: `More options for ${first!.title}` }))
    expect((await screen.findAllByRole('menuitem')).at(-1)).toHaveTextContent('Unpin')
    const listed = fake.api.catalog.items.mock.calls.length
    await userEvent.click(screen.getByRole('menuitem', { name: 'Unpin' }))
    expect(fake.api.userdata.unpin).toHaveBeenCalledWith('album', first!.id)
    // The list is asked for again, in its new order.
    await waitFor(() => expect(fake.api.catalog.items.mock.calls.length).toBeGreaterThan(listed))

    // A playlist's menu plays, queues, shares and opens it, then pins it; Liked Songs is pinned by its own id.
    fireEvent.contextMenu(within(list).getByRole('link', { name: playlist.name }))
    expect((await screen.findAllByRole('menuitem')).map(item => item.textContent)).toEqual(['Play', 'Play next', 'Add to queue', 'Add to playlist', 'Share…', 'Go to playlist', 'Pin to top'])
    await userEvent.click(screen.getByRole('menuitem', { name: 'Pin to top' }))
    expect(fake.api.userdata.pin).toHaveBeenCalledWith('playlist', playlist.id)
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    fireEvent.contextMenu(within(list).getByRole('link', { name: 'Liked Songs' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Pin to top' }))
    expect(fake.api.userdata.pin).toHaveBeenCalledWith('liked', '00000000-0000-0000-0000-000000000000')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    fireEvent.contextMenu(within(list).getByRole('link', { name: playlist.name }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Share…' }))
    expect(await screen.findByRole('dialog', { name: 'Share playlist' })).toBeInTheDocument()
  })

  it('offers no pin where it is not known: other filters and searches', async () => {
    await renderLibrary('/library?filter=playlists')
    const list = await main().findByRole('list', { name: 'Playlists' })
    fireEvent.contextMenu(within(list).getByRole('link', { name: 'Liked Songs' }))
    expect(screen.queryByRole('menuitem', { name: 'Pin to top' })).toBeNull()
  })

  describe('old addresses', () => {
    it.each([
      ['/library/albums', 'albums', 'Albums'],
      ['/library/artists', 'artists', 'Artists'],
      ['/library/songs', 'songs', 'Songs'],
      ['/library/playlists', 'playlists', 'Playlists'],
    ])('%s lands on the combined view with its filter chosen', async (route, filter, chip) => {
      await renderLibrary(route)
      await waitFor(() => expect(where().pathname).toBe('/library'))
      expect(where().searchParams.get('filter')).toBe(filter)
      expect(await screen.findByRole('heading', { level: 1, name: 'Library' })).toBeInTheDocument()
      expect(chosenFilter()).toEqual([chip])
    })

    it('keeps the sort and genre an old address carried', async () => {
      await renderLibrary('/library/albums?sort=title&genre=Dream%20Pop')
      await waitFor(() => expect(where().searchParams.get('filter')).toBe('albums'))
      expect(where().searchParams.get('sort')).toBe('title')
      expect(await screen.findByText('Dream Pop')).toBeInTheDocument()
    })

    it('keeps the genre between Albums and Songs, and lists the songs in it', async () => {
      const { api } = await renderLibrary('/library?filter=albums&genre=Dream%20Pop')
      await main().findByRole('list', { name: 'Albums' })
      expect(filters().getByRole('link', { name: 'Songs' })).toHaveAttribute('href', '/library?filter=songs&genre=Dream+Pop')
      expect(filters().getByRole('link', { name: 'All' })).toHaveAttribute('href', '/library?genre=Dream+Pop')
      // Playlists and artists take no genre: a chip there would change nothing.
      expect(filters().getByRole('link', { name: 'Playlists' })).toHaveAttribute('href', '/library?filter=playlists')
      expect(filters().getByRole('link', { name: 'Artists' })).toHaveAttribute('href', '/library?filter=artists')

      await userEvent.click(filters().getByRole('link', { name: 'Songs' }))
      await main().findByRole('list', { name: 'Songs' })
      expect(where().searchParams.get('genre')).toBe('Dream Pop')
      expect(api.catalog.tracks).toHaveBeenLastCalledWith(expect.objectContaining({ genre: 'Dream Pop' }))
      expect(screen.getByRole('button', { name: 'Show every genre' })).toBeInTheDocument()
    })

    it('keeps Liked Songs on its own page', async () => {
      await renderLibrary('/liked')
      expect(await screen.findByRole('heading', { level: 1, name: 'Liked Songs' })).toBeInTheDocument()
      expect(where().pathname).toBe('/liked')
    })
  })

  describe('the filter', () => {
    it('puts a chosen filter in the address, and All back at the bare address', async () => {
      await renderLibrary('/library')
      await main().findByRole('list', { name: 'Library' })
      await userEvent.click(filters().getByRole('link', { name: 'Artists' }))
      expect(await main().findByRole('list', { name: 'Artists' })).toBeInTheDocument()
      expect(where().searchParams.get('filter')).toBe('artists')
      await userEvent.click(filters().getByRole('link', { name: 'All' }))
      expect(await main().findByRole('list', { name: 'Library' })).toBeInTheDocument()
      expect(`${where().pathname}${where().search}`).toBe('/library')
    })

    it('opens /library on All, and keeps working when the browser refuses storage', async () => {
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied') })
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied') })
      await renderLibrary('/library')
      expect(await main().findByRole('list', { name: 'Library' })).toBeInTheDocument()
      expect(where().searchParams.get('filter')).toBeNull()
      await userEvent.click(screen.getByRole('button', { name: 'Show list view' }))
      expect(screen.getByRole('button', { name: 'Show grid view' })).toBeInTheDocument()
    })

    it('loads only the lists the filter shows', async () => {
      const { api } = await renderLibrary('/library?filter=playlists')
      const list = await main().findByRole('list', { name: 'Playlists' })
      expect(titles(list)).toEqual(['Liked Songs', ...playlistSummaries.map(playlist => playlist.name)])
      expect(api.catalog.albums).not.toHaveBeenCalled()
      expect(api.catalog.artists).not.toHaveBeenCalled()
      expect(api.catalog.tracks).not.toHaveBeenCalled()
    })

    it('counts Liked Songs among the playlists, as it is listed and labeled', async () => {
      await renderLibrary('/library?filter=playlists')
      await main().findByRole('list', { name: 'Playlists' })
      expect(await screen.findByText(`${playlistSummaries.length + 1} playlists`)).toBeInTheDocument()
    })

    it('lists songs as songs, with no grid', async () => {
      await renderLibrary('/library?filter=songs')
      const list = await main().findByRole('list', { name: 'Songs' })
      expect(within(list).getAllByRole('listitem').length).toBeGreaterThan(0)
      expect(within(list).getByText(libraryTracks[0]!.title)).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /Show (list|grid) view/ })).toBeNull()
    })
  })

  describe('sort', () => {
    const sortOptions = async () => {
      await userEvent.click(screen.getByRole('combobox', { name: 'Sort by' }))
      const options = (await screen.findAllByRole('option')).map(option => option.textContent)
      await userEvent.keyboard('{Escape}')
      return options
    }

    it('offers every order for albums and no year for songs', async () => {
      await renderLibrary('/library?filter=albums')
      await main().findByRole('list', { name: 'Albums' })
      expect(await sortOptions()).toEqual(['Recently added', 'Title', 'Artist', 'Year'])
      await userEvent.click(filters().getByRole('link', { name: 'Songs' }))
      await main().findByRole('list', { name: 'Songs' })
      expect(await sortOptions()).toEqual(['Recently added', 'Title', 'Artist'])
    })

    it.each(['artists', 'playlists'])('has no sort for %s', async filter => {
      await renderLibrary(`/library?filter=${filter}`)
      await main().findByRole('list', { name: filter === 'artists' ? 'Artists' : 'Playlists' })
      expect(screen.queryByRole('combobox', { name: 'Sort by' })).toBeNull()
    })

    // Two tests, each waiting on one state: choosing an order changes the address, and the
    // address is what the list asks the server for. Checked in one go, the request after a
    // choice in the menu depended on when React ran the list's effects, and failed under load.
    it('keeps the order chosen in the address and across the chips', async () => {
      await renderLibrary('/library?filter=albums')
      await main().findByRole('list', { name: 'Albums' })
      await userEvent.click(screen.getByRole('combobox', { name: 'Sort by' }))
      await userEvent.click(await screen.findByRole('option', { name: 'Title' }))
      await waitFor(() => expect(where().searchParams.get('sort')).toBe('title'))
      expect(filters().getByRole('link', { name: 'Songs' })).toHaveAttribute('href', '/library?filter=songs&sort=title')
    })

    it('asks the server for the order in the address', async () => {
      const { api } = await renderLibrary('/library?filter=albums&sort=title')
      await main().findByRole('list', { name: 'Albums' })
      expect(api.catalog.albums).toHaveBeenCalledTimes(1)
      expect(api.catalog.albums).toHaveBeenLastCalledWith(expect.objectContaining({ sort: 'title' }))
      expect(screen.getByRole('combobox', { name: 'Sort by' })).toHaveTextContent('Title')
    })

    it('opens All in recently played, and offers every other order too', async () => {
      await renderLibrary('/library?filter=all')
      await main().findByRole('list', { name: 'Library' })
      expect(screen.getByRole('combobox', { name: 'Sort by' })).toHaveTextContent('Sort:Recently played')
      expect(await sortOptions()).toEqual(['Recently played', 'Recently added', 'Title', 'Artist', 'Year'])
      expect(where().searchParams.get('sort')).toBeNull()
    })

    it('keeps recently added in the address under All, where it is not the default', async () => {
      await renderLibrary('/library?filter=all')
      await main().findByRole('list', { name: 'Library' })
      await userEvent.click(screen.getByRole('combobox', { name: 'Sort by' }))
      await userEvent.click(await screen.findByRole('option', { name: 'Recently added' }))
      await waitFor(() => expect(where().searchParams.get('sort')).toBe('recent'))
      // Albums open in recently added anyway, so the chip carries no sort.
      expect(filters().getByRole('link', { name: 'Albums' })).toHaveAttribute('href', '/library?filter=albums')
    })

    it('asks the server for All in the order in the address', async () => {
      const { api } = await renderLibrary('/library?filter=all&sort=title')
      await main().findByRole('list', { name: 'Library' })
      expect(api.catalog.items).toHaveBeenCalledWith(expect.objectContaining({ sort: 'title' }))
      expect(screen.getByRole('combobox', { name: 'Sort by' })).toHaveTextContent('Title')
    })

    it('falls back to Recently added where the order chosen does not apply', async () => {
      const { api } = await renderLibrary('/library?filter=songs&sort=year')
      await main().findByRole('list', { name: 'Songs' })
      expect(api.catalog.tracks).toHaveBeenLastCalledWith(expect.objectContaining({ sort: 'recent' }))
      expect(screen.getByRole('combobox', { name: 'Sort by' })).toHaveTextContent('Recently added')
    })
  })

  describe('grid and list', () => {
    it('switches to rows and remembers it in this browser', async () => {
      await renderLibrary('/library?filter=albums')
      const grid = await main().findByRole('list', { name: 'Albums' })
      expect(within(grid).getAllByRole('button', { name: /^Play / }).length).toBeGreaterThan(0)
      await userEvent.click(screen.getByRole('button', { name: 'Show list view' }))
      const list = main().getByRole('list', { name: 'Albums' })
      // Every row the virtual list shows plays from its own button.
      expect(within(list).getAllByRole('button', { name: /^Play / }).map(button => button.getAttribute('aria-label'))).toEqual(rowTitles(list).map(title => `Play ${title}`))
      expect(within(list).getAllByRole('link')[0]).toHaveTextContent(`${libraryAlbums[0]!.title}Album · ${libraryAlbums[0]!.artistCredit}`)
      expect(localStorage.getItem('squirmy.library.layout')).toBe('list')
    })

    it('keeps one-click play on every row that plays, from the pointer or the keyboard', async () => {
      localStorage.setItem('squirmy.library.layout', 'list')
      const fake = await renderLibrary('/library?filter=all')
      const list = await main().findByRole('list', { name: 'Library' })
      await waitFor(() => expect(rowTitles(list)).toContain('Blue Hour'))
      // An empty playlist has nothing to play, on a row as on a card.
      const empty = playlistSummaries.filter(playlist => !playlist.trackCount).map(playlist => playlist.name)
      const playing = within(list).getAllByRole('button', { name: /^Play / }).map(button => button.getAttribute('aria-label'))
      expect(playing).toEqual(rowTitles(list).filter(title => !empty.includes(title)).map(title => `Play ${title}`))
      expect(playing).toContain('Play Liked Songs')
      // The button is a stop of its own before the row's link, as on a card.
      const blueHour = within(list).getByRole('button', { name: 'Play Blue Hour' })
      blueHour.focus()
      await userEvent.keyboard('{Enter}')
      await waitFor(() => expect(fake.socket.session.current?.trackId).toBe(albumDetail(libraryAlbums[0]!.id)!.discs[0]!.tracks[0]!.id))
    })

    it('gives album rows the card’s menu', async () => {
      localStorage.setItem('squirmy.library.layout', 'list')
      await renderLibrary('/library?filter=albums')
      const list = await main().findByRole('list', { name: 'Albums' })
      await userEvent.click(within(list).getByRole('button', { name: 'More options for Glass City' }))
      expect(await screen.findByRole('menuitem', { name: 'Save to library' })).toBeEnabled()
      expect(screen.getByRole('menuitem', { name: 'Go to North Index' })).toBeInTheDocument()
    })

    it('opens in the layout chosen last', async () => {
      localStorage.setItem('squirmy.library.layout', 'list')
      await renderLibrary('/library?filter=artists')
      await main().findByRole('list', { name: 'Artists' })
      expect(screen.getByRole('button', { name: 'Show grid view' })).toBeInTheDocument()
    })
  })

  describe('search', () => {
    it('keeps the server’s matches separate from personal saves, including after going Back', async () => {
      const fake = fakeServices()
      fake.api.search.library.mockImplementation(async params =>
        searchFixtures('scope' in params && params.scope === 'server' ? params.q : 'zzzz').library)
      const { api } = await renderLibrary('/collection?q=blue', fake)
      const serverField = await screen.findByRole('searchbox', { name: 'Find on this server' })
      expect(serverField).toHaveValue('blue')
      await userEvent.click(await main().findByRole('link', { name: 'Blue Hour' }))
      expect(api.search.library).toHaveBeenCalledWith({ q: 'blue', limit: 50, scope: 'server', type: 'album' }, expect.anything())
      await screen.findByRole('heading', { name: 'Blue Hour' })
      await userEvent.click(await screen.findByRole('button', { name: 'Back to On this server' }))
      expect(await screen.findByRole('searchbox', { name: 'Find on this server' })).toHaveValue('blue')
      expect(titles(await main().findByRole('list', { name: 'Albums' }))).toEqual(['Blue Hour'])
      await userEvent.click(screen.getByRole('link', { name: 'Library' }))
      await userEvent.click(filters().getByRole('link', { name: 'Albums' }))
      await userEvent.type(search(), 'blue')
      expect(await screen.findByRole('heading', { name: 'Nothing found' })).toBeInTheDocument()
      expect(api.search.library).toHaveBeenLastCalledWith({ q: 'blue', limit: 50, show: 'saved' }, expect.anything())
      expect(api.search.find).not.toHaveBeenCalled()
    })

    it('keeps a typed query across filter changes and a trip to an album, then clears it from the address', async () => {
      await renderLibrary('/library?genre=Dream+Pop&sort=title')
      await userEvent.type(await screen.findByRole('searchbox', { name: 'Find in your library' }), 'blue hour')
      await userEvent.click(filters().getByRole('link', { name: 'Albums' }))
      expect(where().searchParams.get('q')).toBe('blue hour')
      await userEvent.click(await main().findByRole('link', { name: 'Blue Hour' }))
      await screen.findByRole('heading', { name: 'Blue Hour' })
      await userEvent.click(await screen.findByRole('button', { name: 'Back to Library' }))
      expect(await screen.findByRole('searchbox', { name: 'Find in your library' })).toHaveValue('blue hour')
      expect(chosenFilter()).toEqual(['Albums'])
      expect(where().searchParams.get('sort')).toBe('title')
      expect(where().searchParams.get('genre')).toBe('Dream Pop')
      await userEvent.click(screen.getByRole('button', { name: 'Clear search' }))
      expect(where().searchParams.has('q')).toBe(false)
    })

    it('makes old results inert until the server answers a new query', async () => {
      const { api } = await renderLibrary('/library?filter=albums&q=blue')
      const previous = await main().findByRole('link', { name: 'Blue Hour' })
      api.search.library.mockReturnValue(new Promise<never>(() => {}))
      await userEvent.type(search(), 'z')
      expect(previous.closest('[inert]')).not.toBeNull()
      await waitFor(() => expect(api.search.library).toHaveBeenLastCalledWith({ q: 'bluez', limit: 50, show: 'saved' }, expect.anything()))
      expect(previous.closest('[inert]')).not.toBeNull()
      await userEvent.keyboard('{Backspace}')
      await waitFor(() => expect(main().getByRole('link', { name: 'Blue Hour' }).closest('[inert]')).toBeNull())
    })

    it('filters what is loaded on one character, without asking the server', async () => {
      const { api } = await renderLibrary('/library?filter=artists')
      await main().findByRole('list', { name: 'Artists' })
      await userEvent.type(screen.getByRole('searchbox', { name: 'Find in your library' }), 'm')
      const list = main().getByRole('list', { name: 'Artists' })
      expect(titles(list)).toEqual(libraryArtists.filter(artist => artist.name.toLowerCase().includes('m')).map(artist => artist.name))
      expect(api.search.library).not.toHaveBeenCalled()
    })

    it('searches the whole library on the server from two characters', async () => {
      const { api } = await renderLibrary('/library?filter=albums')
      await main().findByRole('list', { name: 'Albums' })
      await userEvent.type(screen.getByRole('searchbox', { name: 'Find in your library' }), 'blue')
      await waitFor(() => expect(api.search.library).toHaveBeenLastCalledWith({ q: 'blue', limit: 50, show: 'saved' }, expect.anything()))
      await waitFor(() => expect(titles(main().getByRole('list', { name: 'Albums' }))).toEqual(['Blue Hour']))
      // Matches come best first, whatever the sort.
      expect(screen.queryByRole('combobox', { name: 'Sort by' })).toBeNull()
    })

    it('keeps a search to the genre chosen', async () => {
      const { api } = await renderLibrary('/library?filter=albums&genre=Dream%20Pop')
      await main().findByRole('list', { name: 'Albums' })
      await userEvent.type(search(), 'blue')
      await waitFor(() => expect(api.search.library).toHaveBeenLastCalledWith({ q: 'blue', limit: 50, genre: 'Dream Pop', show: 'saved' }, expect.anything()))
      expect(screen.getByText('Dream Pop')).toBeInTheDocument()
    })

    it('lists the songs a search matches under All, so a song is never “Nothing found”', async () => {
      const fake = await renderLibrary('/library?filter=all')
      await main().findByRole('list', { name: 'Library' })
      await userEvent.type(search(), 'riverside')
      const songs = await screen.findByRole('region', { name: 'Songs' })
      expect(within(songs).getByText('Riverside')).toBeInTheDocument()
      expect(screen.queryByRole('heading', { name: 'Nothing found' })).toBeNull()
      // No collection matched, so there is no grid above the songs.
      expect(main().queryByRole('list', { name: 'Library' })).toBeNull()
      await userEvent.click(within(songs).getByRole('button', { name: 'Play Riverside' }))
      const riverside = libraryTracks.find(track => track.title === 'Riverside')!
      await waitFor(() => expect(fake.socket.session.current?.trackId).toBe(riverside.id))
    })

    it('lists matching songs after the collections under All', async () => {
      await renderLibrary('/library?filter=all')
      await main().findByRole('list', { name: 'Library' })
      await userEvent.type(search(), 'blue')
      const songs = await screen.findByRole('region', { name: 'Songs' })
      expect(within(songs).getByText('Blue in the Dark')).toBeInTheDocument()
      expect(titles(main().getByRole('list', { name: 'Library' }))).toEqual(['Blue Hour'])
    })

    it('says when nothing matches', async () => {
      await renderLibrary('/library?filter=all')
      await main().findByRole('list', { name: 'Library' })
      await userEvent.type(screen.getByRole('searchbox', { name: 'Find in your library' }), 'zzzz')
      expect(await screen.findByRole('heading', { name: 'Nothing found' })).toBeInTheDocument()
      await userEvent.click(screen.getByRole('button', { name: 'Clear search' }))
      expect(await main().findByRole('list', { name: 'Library' })).toBeInTheDocument()
    })

    it('only filters playlists here, never searching the server', async () => {
      const { api } = await renderLibrary('/library?filter=playlists')
      await main().findByRole('list', { name: 'Playlists' })
      await userEvent.type(screen.getByRole('searchbox', { name: 'Find in your library' }), 'liked')
      expect(titles(main().getByRole('list', { name: 'Playlists' }))).toEqual(['Liked Songs'])
      expect(api.search.library).not.toHaveBeenCalled()
    })

    it('clears the query when entering and leaving a playlist folder', async () => {
      const fake = fakeServices()
      const folder = { id: '00000000-0000-4000-8900-000000000001', name: 'Road trips' }
      Object.assign(fake.api.userdata, { playlistFolders: async () => [folder] })
      await renderLibrary('/library?filter=playlists&q=liked', fake)
      await userEvent.click(await main().findByRole('button', { name: folder.name }))
      expect(search()).toHaveValue('')
      expect(where().searchParams.has('q')).toBe(false)
      expect(where().searchParams.get('folder')).toBe(folder.id)
      await userEvent.type(search(), 'after')
      await userEvent.click(main().getByRole('button', { name: 'All folders' }))
      expect(search()).toHaveValue('')
      expect(where().search).toBe('?filter=playlists')
    })
  })

  describe('album cards', () => {
    it('offer the album page’s menu from ⋯ and from a right-click', async () => {
      await renderLibrary('/library?filter=albums')
      const grid = await main().findByRole('list', { name: 'Albums' })
      await userEvent.click(within(grid).getByRole('button', { name: 'More options for Blue Hour' }))
      // The one library entry waits for the album, which says it is saved.
      expect(await screen.findByRole('menuitem', { name: 'Remove from library' })).toBeEnabled()
      expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Play', 'Shuffle', 'Similar songs', 'Play next', 'Add to queue', 'Add to playlist', 'Remove from library', 'Share…', 'Go to Mira Vale', 'Block artist'])
      await userEvent.keyboard('{Escape}')
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())

      fireEvent.contextMenu(within(grid).getByRole('link', { name: 'Glass City' }))
      expect(await screen.findByRole('menuitem', { name: 'Save to library' })).toBeEnabled()
      expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Play', 'Shuffle', 'Similar songs', 'Play next', 'Add to queue', 'Add to playlist', 'Save to library', 'Share…', 'Go to North Index', 'Block artist'])
    })

    it('opens a similar mix from an album card', async () => {
      await renderLibrary('/library?filter=albums')
      const grid = await main().findByRole('list', { name: 'Albums' })
      fireEvent.contextMenu(within(grid).getByRole('link', { name: 'Blue Hour' }))
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Similar songs' }))
      expect(await screen.findByRole('heading', { name: 'Similar to Blue Hour' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Back to Library' })).toBeInTheDocument()
    })

    it('queue an album and save it from the menu', async () => {
      const fake = await renderLibrary('/library?filter=albums')
      const grid = await main().findByRole('list', { name: 'Albums' })
      await userEvent.click(within(grid).getByRole('button', { name: 'More options for Glass City' }))
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Add to queue' }))
      // The entry says it worked, the queue being out of sight, then the menu closes.
      expect(await screen.findByRole('menuitem', { name: 'Added to queue' })).toBeInTheDocument()
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
      const glassCity = albumDetail(libraryAlbums[2]!.id)!
      await waitFor(() => expect(fake.socket.session.manual.map(entry => entry.trackId)).toEqual(glassCity.discs.flatMap(disc => disc.tracks).map(track => track.id)))

      await userEvent.click(within(grid).getByRole('button', { name: 'More options for Glass City' }))
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Save to library' }))
      expect(fake.api.userdata.like).toHaveBeenCalledWith('album', glassCity.id)
      expect(await screen.findByRole('menuitem', { name: 'Saved to library' })).toBeInTheDocument()
    })
  })

  describe('when a request fails', () => {
    it('keeps Liked Songs under Playlists, says the playlists failed, and asks again', async () => {
      const fake = fakeServices()
      fake.api.userdata.playlists.mockRejectedValue(refused('Playlists are resting'))
      await renderLibrary('/library?filter=playlists', fake)
      expect(await screen.findByText('Your playlists didn’t load.')).toBeInTheDocument()
      expect(titles(main().getByRole('list', { name: 'Playlists' }))).toEqual(['Liked Songs'])
      expect(screen.getByText('Playlists are resting')).toBeInTheDocument()

      fake.api.userdata.playlists.mockResolvedValue(ownPlaylists)
      await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
      await waitFor(() => expect(titles(main().getByRole('list', { name: 'Playlists' }))).toEqual(['Liked Songs', ...playlistSummaries.map(playlist => playlist.name)]))
      expect(screen.queryByText('Your playlists didn’t load.')).toBeNull()
    })

    it('keeps the chips and the toolbar under All when it fails, and asks again', async () => {
      const fake = fakeServices()
      fake.api.catalog.items.mockRejectedValue(refused('The library is resting'))
      await renderLibrary('/library?filter=all', fake)
      const failed = await screen.findByRole('alert')
      expect(failed).toHaveTextContent('Your library didn’t load')
      expect(failed).toHaveTextContent('The library is resting')
      expect(filters().getAllByRole('link')).toHaveLength(6)
      expect(screen.queryByRole('heading', { name: 'This page did not load' })).toBeNull()

      fake.api.catalog.items.mockResolvedValue({ items: [{ kind: 'liked', playedAt: null, pinned: false }, ...libraryAlbums.map(album => ({ kind: 'album' as const, album, playedAt: null, pinned: false }))], nextCursor: null })
      await userEvent.click(within(failed).getByRole('button', { name: 'Try again' }))
      await waitFor(() => expect(titles(main().getByRole('list', { name: 'Library' }))).toEqual(['Liked Songs', ...libraryAlbums.map(album => album.title)]))
      expect(screen.queryByText('Your library didn’t load')).toBeNull()
    })

    it.each([
      ['albums', 'albums'],
      ['songs', 'songs'],
      ['artists', 'artists'],
    ] as const)('keeps the chips and the toolbar when the %s fail', async (filter, what) => {
      const fake = fakeServices()
      const call = { albums: fake.api.catalog.albums, songs: fake.api.catalog.tracks, artists: fake.api.catalog.artists }[filter]
      call.mockRejectedValue(refused('Resting'))
      await renderLibrary(`/library?filter=${filter}`, fake)
      expect(await screen.findByRole('alert')).toHaveTextContent(`Your ${what} didn’t load`)
      expect(chosenFilter()).toEqual([filter[0]!.toUpperCase() + filter.slice(1)])
      expect(search()).toBeInTheDocument()
    })

    it('lists All whole when only the playlists’ own list fails, the server listing them there', async () => {
      const fake = fakeServices()
      fake.api.userdata.playlists.mockRejectedValue(refused('Playlists are resting'))
      await renderLibrary('/library?filter=all', fake)
      await waitFor(() => expect(titles(main().getByRole('list', { name: 'Library' }))).toContain(playlistSummaries[0]!.name))
      expect(screen.queryByText('Your playlists didn’t load.')).toBeNull()
    })

    it('says a failed search failed, even with the list loaded, and asks again', async () => {
      const fake = await renderLibrary('/library?filter=albums')
      await main().findByRole('list', { name: 'Albums' })
      fake.api.search.library.mockRejectedValue(refused('Search is resting'))
      await userEvent.type(search(), 'blue')
      expect(await screen.findByRole('heading', { name: 'Couldn’t search your library' })).toBeInTheDocument()
      expect(screen.getByText('Search is resting')).toBeInTheDocument()

      fake.api.search.library.mockImplementation(async ({ q }) => searchFixtures(q).library)
      await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
      await waitFor(() => expect(titles(main().getByRole('list', { name: 'Albums' }))).toEqual(['Blue Hour']))
      expect(screen.queryByRole('heading', { name: 'Couldn’t search your library' })).toBeNull()
    })

    it('comes back to the list when the failed search is cleared', async () => {
      const fake = await renderLibrary('/library?filter=albums')
      await main().findByRole('list', { name: 'Albums' })
      fake.api.search.library.mockRejectedValue(refused('Search is resting'))
      await userEvent.type(search(), 'blue')
      expect(await screen.findByRole('heading', { name: 'Couldn’t search your library' })).toBeInTheDocument()
      await userEvent.click(screen.getByRole('button', { name: 'Clear search' }))
      expect(titles(await main().findByRole('list', { name: 'Albums' }))).toEqual(libraryAlbums.map(album => album.title))
      expect(screen.queryByRole('heading', { name: 'Couldn’t search your library' })).toBeNull()
    })
  })

  describe('empty', () => {
    it('explains how to save an artist independently of albums', async () => {
      const fake = fakeServices()
      fake.api.catalog.artists.mockResolvedValue({ items: [], nextCursor: null })
      await renderLibrary('/library?filter=artists', fake)
      expect(await screen.findByText('Save an artist from their page to see them here.')).toBeInTheDocument()
    })

    it('says no albums are saved yet, with no invitation', async () => {
      const fake = fakeServices()
      fake.api.catalog.albums.mockResolvedValue({ items: [], nextCursor: null })
      await renderLibrary('/library?filter=albums', fake)
      expect(await screen.findByRole('heading', { name: 'No albums yet' })).toBeInTheDocument()
      expect(screen.queryByRole('link', { name: /Browse this server|Find music/ })).toBeNull()
    })

    it('shows only Liked Songs under All', async () => {
      const fake = fakeServices()
      fake.api.catalog.items.mockResolvedValue({ items: [{ kind: 'liked', playedAt: null, pinned: false }], nextCursor: null })
      await renderLibrary('/library?filter=all', fake)
      const list = await main().findByRole('list', { name: 'Library' })
      expect(titles(list)).toEqual(['Liked Songs'])
      expect(screen.queryByRole('heading', { level: 3 })).toBeNull()
      expect(screen.queryByRole('link', { name: /Browse this server|Find music/ })).toBeNull()
    })

    it('offers every genre again when a genre matched nothing', async () => {
      const fake = fakeServices()
      fake.api.catalog.albums.mockResolvedValue({ items: [], nextCursor: null })
      await renderLibrary('/library?filter=albums&genre=Polka', fake)
      expect(await screen.findByRole('heading', { name: 'Nothing tagged “Polka”' })).toBeInTheDocument()
      await userEvent.click(screen.getAllByRole('button', { name: 'Show every genre' })[0]!)
      await waitFor(() => expect(where().searchParams.get('genre')).toBeNull())
    })
  })
})

describe('loading more', () => {
  it('stops at a page that failed and offers to try again, rather than asking for it without end', async () => {
    const fake = fakeServices()
    const [first, ...rest] = libraryTracks
    fake.api.catalog.tracks.mockImplementation((async ({ cursor }: { cursor?: string }) => {
      if (!cursor) return { items: [first!], nextCursor: 'more' }
      // Asked again and again, the list ends, so the test fails on the count rather than hanging.
      if (fake.api.catalog.tracks.mock.calls.length > 5) return { items: [], nextCursor: null }
      throw refused('That page is gone.')
    }) as never)
    await renderLibrary('/library?filter=songs', fake)
    const failure = await main().findByRole('alert')
    expect(failure).toHaveTextContent('More songs didn’t load')
    expect(failure).toHaveTextContent('That page is gone.')
    // Re-rendering with the end still in view does not ask again.
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(fake.api.catalog.tracks).toHaveBeenCalledTimes(2)

    fake.api.catalog.tracks.mockImplementation((async ({ cursor }: { cursor?: string }) => (cursor ? { items: rest, nextCursor: null } : { items: [first!], nextCursor: 'more' })) as never)
    await userEvent.click(within(failure).getByRole('button', { name: 'Try again' }))
    const list = main().getByRole('list', { name: 'Songs' })
    expect(await within(list).findByText(rest[0]!.title)).toBeInTheDocument()
    expect(main().queryByText('More songs didn’t load')).toBeNull()
    expect(fake.api.catalog.tracks).toHaveBeenCalledTimes(3)
  })
})

describe('saved mixes in Library', () => {
  it.each([false, true])('retries failed suggestions without reporting an empty library or hiding personal mixes (saved: %s)', async saved => {
    const fake = fakeServices()
    const mine = { ...mixSummaries[0]!, id: 'my-mix', name: 'Sunday coffee', liked: true }
    fake.api.userdata.likes.mockImplementation(async (type = 'track') => (
      { items: saved && type === 'mix' ? [mine] : [], nextCursor: null } as never
    ))
    fake.api.catalog.home.mockRejectedValue(refused('Suggestions unavailable'))
    await renderLibrary('/library?filter=mixes', fake)
    const failure = await main().findByRole('alert')
    expect(failure).toHaveTextContent('Made for you didn’t load')
    expect(main().queryByText('No mixes yet')).toBeNull()
    if (saved) expect(titles(main().getByRole('list', { name: 'Mixes' }))).toEqual([mine.name])
    fake.api.catalog.home.mockResolvedValue(personalHome)
    await userEvent.click(within(failure).getByRole('button', { name: 'Try again' }))
    expect(titles(await main().findByRole('list', { name: 'Made for you' }))).toEqual(mixSummaries.map(mix => mix.name))
    expect(main().queryByRole('alert')).toBeNull()
  })

  it('groups daily mixes beside personal ones, showing a saved recommendation only once', async () => {
    const fake = fakeServices()
    fake.api.catalog.home.mockResolvedValue(personalHome)
    const saved = { ...mixSummaries[0]!, liked: true }
    const mine = { ...saved, id: 'my-mix', name: 'Sunday coffee' }
    fake.api.userdata.likes.mockImplementation(async (type = 'track') => (
      (type === 'mix' ? { items: [mine, saved], nextCursor: null } : { items: [], nextCursor: null }) as never
    ))
    await renderLibrary('/library?filter=mixes', fake)
    const made = await main().findByRole('list', { name: 'Made for you' })
    expect(titles(made)).toEqual(mixSummaries.map(mix => mix.name))
    expect(titles(main().getByRole('list', { name: 'Mixes' }))).toEqual([mine.name])
    expect(main().getByRole('heading', { name: 'Your mixes' })).toBeInTheDocument()
    await userEvent.type(search(), 'coffee')
    expect(main().queryByRole('list', { name: 'Made for you' })).toBeNull()
    expect(titles(main().getByRole('list', { name: 'Mixes' }))).toEqual([mine.name])
  })

  it('offers daily mixes even when none are saved, without including them in All', async () => {
    const fake = fakeServices()
    fake.api.catalog.home.mockResolvedValue(personalHome)
    await renderLibrary('/library?filter=mixes', fake)
    expect(titles(await main().findByRole('list', { name: 'Made for you' }))).toEqual(mixSummaries.map(mix => mix.name))
    expect(main().queryByText('No mixes yet')).toBeNull()
    await userEvent.click(filters().getByRole('link', { name: 'All' }))
    expect(titles(await main().findByRole('list', { name: 'Library' }))).not.toContain(mixSummaries[0]!.name)
    expect(main().queryByRole('heading', { name: 'Made for you' })).toBeNull()
  })

  it('lists saved mixes in All and under the Mixes filter, and pins them', async () => {
    const fake = fakeServices()
    const savedMix = { ...mixSummaries[0]!, liked: true }
    fake.api.catalog.items.mockResolvedValue({
      items: [
        { kind: 'mix', mix: savedMix, playedAt: null, pinned: false },
        { kind: 'liked', playedAt: null, pinned: false },
      ],
      nextCursor: null,
    })
    fake.api.userdata.likes.mockImplementation(async (type = 'track') => (
      (type === 'mix' ? { items: [savedMix], nextCursor: null } : { items: [], nextCursor: null }) as never
    ))
    await renderLibrary('/library', fake)
    const grid = await main().findByRole('list', { name: 'Library' })
    expect(titles(grid)).toEqual([savedMix.name, 'Liked Songs'])

    await userEvent.click(within(grid).getByRole('button', { name: `More options for ${savedMix.name}` }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Pin to top' }))
    await waitFor(() => expect(fake.api.userdata.pin).toHaveBeenCalledWith('mix', savedMix.id))

    await userEvent.click(filters().getByRole('link', { name: 'Mixes' }))
    const mixGrid = await main().findByRole('list', { name: 'Mixes' })
    expect(titles(mixGrid)).toEqual([savedMix.name])
  })

  it('supports dragging AlbumRow, menus on PlaylistRow and ArtistRow, and blocked artist dimming in list view and Cmd+K', async () => {
    localStorage.setItem('squirmy.library.layout', 'list')
    const [firstAlbum] = libraryAlbums
    const [firstArtist] = libraryArtists
    const playlist = ownPlaylists.items[0]!
    const fake = fakeServices({ user: { ...currentUser, blockedArtistIds: [firstArtist!.id] } })
    fake.api.catalog.items.mockResolvedValue({
      nextCursor: null,
      items: [
        { kind: 'album', album: firstAlbum!, playedAt: null, pinned: false },
        { kind: 'playlist', playlist, playedAt: null, pinned: false },
        { kind: 'artist', artist: firstArtist!, playedAt: null, pinned: false },
      ],
    })
    fake.api.search.find.mockResolvedValue({
      library: { artists: [firstArtist!], albums: [], tracks: [], playlists: [], provider: null, top: null, ranked: [{ type: 'artist', id: firstArtist!.id, score: 1 }] },
      catalog: null,
      catalogStatus: 'ready',
    })
    await renderLibrary('/library?filter=all', fake)
    const list = await main().findByRole('list', { name: 'Library' })
    await waitFor(() => expect(rowTitles(list)).toEqual([firstAlbum!.title, playlist.name, firstArtist!.name]))

    // AlbumRow is draggable as a collection.
    const albumLink = within(list).getByRole('link', { name: new RegExp(firstAlbum!.title) })
    const transfer = dataTransfer()
    fireEvent.dragStart(albumLink, { dataTransfer: transfer })
    expect(draggedMusic({ dataTransfer: transfer })).toEqual({ kind: 'collection', collection: { kind: 'album', id: firstAlbum!.id, title: firstAlbum!.title } })
    endTrackDrag()

    // PlaylistRow exposes PlaylistAnchoredMenu.
    await userEvent.click(within(list).getByRole('button', { name: `More options for ${playlist.name}` }))
    expect(await screen.findByRole('menuitem', { name: 'Go to playlist' })).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')

    // ArtistRow dims blocked artist, labels it Blocked, and exposes ArtistAnchoredMenu.
    expect(within(list).getByText('Artist · Blocked')).toBeInTheDocument()
    expect(within(list).getByText(firstArtist!.name)).toHaveClass('text-muted-foreground')
    await userEvent.click(within(list).getByRole('button', { name: `More options for ${firstArtist!.name}` }))
    expect(await screen.findByRole('menuitem', { name: 'Unblock artist' })).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')

    // Cmd+K (SearchDialogHost) also dims the blocked artist.
    await userEvent.keyboard('{Control>}k{/Control}')
    const dialog = await screen.findByRole('dialog', { name: 'Search' })
    await userEvent.type(within(dialog).getByRole('combobox', { name: 'Search' }), firstArtist!.name)
    const option = await within(dialog).findByRole('option', { name: `${firstArtist!.name} Artist` })
    expect(within(option).getByText(firstArtist!.name)).toHaveClass('text-muted-foreground')
  })

  describe('Everything and Saved', () => {
    beforeEach(() => localStorage.clear())
    const shows = () => within(main().getByRole('radiogroup', { name: 'Show' }))
    const chosen = () => shows().getAllByRole('radio').filter(radio => radio.getAttribute('aria-checked') === 'true').map(radio => radio.textContent)
    const nothingSaved = (fake: ReturnType<typeof fakeServices>) => {
      const none = async (query?: { show?: string }) => ({ items: query?.show === 'saved' ? [] : libraryAlbums, nextCursor: null })
      fake.api.catalog.albums.mockImplementation(none as never)
      fake.api.catalog.artists.mockResolvedValue({ items: [], nextCursor: null })
      fake.api.catalog.tracks.mockResolvedValue({ items: [], nextCursor: null })
      return fake
    }

    it('opens on what the user saved, and switches to everything on the server without touching the setting', async () => {
      const fake = await renderLibrary('/library')
      await main().findByRole('list', { name: 'Library' })
      expect(chosen()).toEqual(['Saved'])
      expect(fake.api.catalog.items).toHaveBeenLastCalledWith(expect.objectContaining({ show: 'saved' }))

      await userEvent.click(shows().getByRole('radio', { name: 'Everything' }))
      expect(chosen()).toEqual(['Everything'])
      await waitFor(() => expect(fake.api.catalog.items).toHaveBeenLastCalledWith(expect.objectContaining({ show: 'everything' })))
      await userEvent.type(search(), 'glass')
      await waitFor(() => expect(fake.api.search.library).toHaveBeenLastCalledWith(expect.objectContaining({ show: 'everything' }), expect.anything()))
      expect(fake.api.userdata.updateSettings).not.toHaveBeenCalled()
    })

    it('opens an account that has saved nothing on everything, and stays there after its first save', async () => {
      const fake = nothingSaved(fakeServices())
      await renderLibrary('/library?filter=albums', fake)
      await main().findByRole('list', { name: 'Albums' })
      expect(chosen()).toEqual(['Everything'])
      expect(readLibraryShow(currentUser.id)).toBe('everything')
    })

    it('keeps the choice made here over the default', async () => {
      writeLibraryShow(currentUser.id, 'saved')
      const fake = nothingSaved(fakeServices())
      await renderLibrary('/library?filter=albums', fake)
      expect(await main().findByText('No albums yet')).toBeInTheDocument()
      expect(chosen()).toEqual(['Saved'])

      const note = await main().findByRole('note')
      expect(note).toHaveTextContent('This server has music you haven’t saved.')
      await userEvent.click(within(note).getByRole('button', { name: 'Show everything' }))
      expect(await main().findByRole('list', { name: 'Albums' })).toBeInTheDocument()
      expect(readLibraryShow(currentUser.id)).toBe('everything')
    })

    it('has no switch where it changes nothing: playlists, mixes and the server’s own page', async () => {
      await renderLibrary('/library?filter=playlists')
      await main().findByRole('list', { name: 'Playlists' })
      expect(main().queryByRole('radiogroup', { name: 'Show' })).toBeNull()
      await userEvent.click(filters().getByRole('link', { name: 'Albums' }))
      expect(await main().findByRole('radiogroup', { name: 'Show' })).toBeInTheDocument()
    })
  })

  it('hides the server music hint when the server collection itself has no music', async () => {
    const fake = fakeServices()
    fake.api.catalog.items.mockResolvedValue({ items: [{ kind: 'liked', playedAt: null, pinned: false }], nextCursor: null })
    fake.api.userdata.likes.mockResolvedValue({ items: [], nextCursor: null })
    fake.api.catalog.collectionAlbums.mockResolvedValue({ items: [], nextCursor: null })

    await renderLibrary('/library', fake)
    await main().findByRole('list', { name: 'Library' })
    await waitFor(() => expect(fake.api.catalog.collectionAlbums).toHaveBeenCalled())
    expect(main().queryByRole('note')).toBeNull()
  })

  it('discovers categorized preset mixes under Library → Mixes with category filtering and lazy preset links', async () => {
    const fake = fakeServices()
    const chillPreset = {
      id: '00000000-0000-5000-8000-000000000101', name: 'Chill Mix', description: 'Laid-back tracks',
      artworks: [], trackCount: 0, durationMs: 0, generatedAt: '1970-01-01T00:00:00.000Z',
      seed: null, liked: false, custom: false, presetSlug: 'mood:chill', presetCategory: 'mood' as const,
    }
    const shoegazePreset = {
      id: '00000000-0000-5000-8000-000000000102', name: 'Shoegaze Mix', description: 'Shoegaze favorites',
      artworks: [], trackCount: 0, durationMs: 0, generatedAt: '1970-01-01T00:00:00.000Z',
      seed: null, liked: false, custom: false, presetSlug: 'genre:shoegaze', presetCategory: 'genre' as const,
    }
    fake.api.radio.discoverMixes.mockResolvedValue({
      sections: [
        { category: 'mood', title: 'Moods & vibes', items: [chillPreset] },
        { category: 'genre', title: 'Genres', items: [shoegazePreset] },
      ],
      totalCount: 2,
    })

    await renderLibrary('/library?filter=mixes', fake)
    expect(await main().findByRole('heading', { name: 'Explore mixes' })).toBeInTheDocument()
    const chillLink = await main().findByRole('link', { name: /Chill Mix/ })
    expect(chillLink).toHaveAttribute('href', '/mix/preset/mood%3Achill')
    expect(main().getByRole('link', { name: /Shoegaze Mix/ })).toHaveAttribute('href', '/mix/preset/genre%3Ashoegaze')

    // Filtering by category narrows the visible shelves.
    const chips = main().getByRole('group', { name: 'Mix categories' })
    await userEvent.click(within(chips).getByRole('button', { name: /Genres/ }))
    expect(main().queryByRole('link', { name: /Chill Mix/ })).toBeNull()
    expect(main().getByRole('link', { name: /Shoegaze Mix/ })).toBeInTheDocument()
  })

  it('skips text matching when the library search query is empty or whitespace', async () => {
    const fake = fakeServices()
    const accented = libraryTracks.map((song, i) => ({
      ...song,
      title: `Éclair ${i}`,
      artistCredit: `Björk ${i}`,
    }))
    fake.api.catalog.tracks.mockResolvedValue({ items: accented, nextCursor: null })
    const normalizeSpy = vi.spyOn(String.prototype, 'normalize')
    try {
      await renderLibrary('/library?filter=songs', fake)
      await main().findByRole('list', { name: 'Songs' })
      expect(normalizeSpy).not.toHaveBeenCalled()

      // Whitespace-only query also bypasses per-item matches() normalization.
      await userEvent.type(search(), '   ')
      expect(normalizeSpy).not.toHaveBeenCalled()
    } finally {
      normalizeSpy.mockRestore()
    }
  })
})
