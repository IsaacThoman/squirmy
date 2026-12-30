import { ApiError, recentSearchesStorageKey } from '@squirmy/client-core'
import type { HomeSection, SearchResponse, SearchResultKind, SearchResults } from '@squirmy/contracts'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useLocation } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppRoutes } from '@/App'
import { album, artists, playlistSummaries, searchFixtures, searchPage, summary, track } from '@/fixtures/catalog'
import { currentUser } from '@/fixtures/server'
import { fakeServices } from '@/test/fake-services'
import { renderWithApp } from '@/test/render'

function Where() {
  const location = useLocation()
  return <output data-testid="where">{location.pathname + location.search}</output>
}

const field = () => screen.getByRole('searchbox', { name: 'Search' })
const results = () => screen.findByRole('list', { name: /^Results for/ })
/** The results' rows, not the sidebar's. */
const resultRows = () => within(screen.getByRole('list', { name: /^Results for/ })).getAllByRole('listitem')
/** Each row's title and "Kind · Artist" line. */
const rows = () => resultRows().map(row => [...row.querySelectorAll('span[dir=auto]')].map(span => span.textContent).join(' — '))
const recentKey = recentSearchesStorageKey(currentUser.id)
type Params = { q: string; type?: SearchResultKind; offset?: number; limit?: number }
/** The server's ranking of `tracks`, in their order. */
const rankedTracks = (tracks: readonly { id: string }[]) => tracks.map((item, index) => ({ type: 'track' as const, id: item.id, score: 1 - index / 1000 }))
const none = { top: null, ranked: [] }

const libraryOnly = (library: SearchResults, catalogStatus: SearchResponse['catalogStatus'] = 'ready'): SearchResponse => ({ library, catalog: null, catalogStatus })

afterEach(() => localStorage.clear())

describe('search page', () => {
  it.each([true, false])('keeps discovery visible until a touch user taps the field (coarse pointer: %s)', async touch => {
    vi.stubGlobal('matchMedia', (media: string) => ({
      media, matches: touch && media === '(pointer: coarse)', addEventListener() {}, removeEventListener() {},
    }))
    try {
      renderWithApp(<AppRoutes />, '/search')
      const search = await screen.findByRole('searchbox', { name: 'Search' })
      if (touch) expect(search).not.toHaveFocus()
      else expect(search).toHaveFocus()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('does not move focus, open a result or clear the field during input composition', async () => {
    renderWithApp(<><AppRoutes /><Where /></>, '/search?q=mira')
    await results()
    field().focus()
    for (const key of ['ArrowDown', 'Enter', 'Escape']) fireEvent.keyDown(field(), { key, isComposing: true })
    fireEvent.keyDown(field(), { key: 'Enter', keyCode: 229, isComposing: false })
    expect(field()).toHaveFocus()
    expect(field()).toHaveValue('mira')
    expect(screen.getByTestId('where')).toHaveTextContent('/search?q=mira')
  })

  it('lists every kind in one ranked list, each row saying what it is, with no sections', async () => {
    renderWithApp(<AppRoutes />, '/search?q=mira%20vale')
    await results()
    await waitFor(() => expect(rows()[0]).toBe('Mira Vale — Artist'))
    expect(resultRows()[0]).toHaveClass('[-webkit-touch-callout:none]')
    expect(rows().some(row => row.includes('Album · Mira Vale'))).toBe(true)
    expect(rows().some(row => row.includes('Song · Mira Vale'))).toBe(true)
    expect(screen.queryByRole('heading', { name: /Top result|Artists|Albums|Songs/ })).toBeNull()
    expect(document.body.textContent).not.toMatch(/in your library|more to discover|deezer/i)
    expect(within(screen.getByRole('group', { name: 'Show' })).getAllByRole('button').map(button => button.textContent))
      .toEqual(['All', 'Songs', 'Albums', 'Artists', 'Playlists', 'Mixes', 'Lyrics', 'Credits'])
  })

  it('shows a visible playlist, and lyric snippets on the Lyrics filter', async () => {
    const { services, api } = fakeServices()
    const shared = { ...playlistSummaries[0]!, name: 'Harbor Songs', ownerName: 'Another listener', isPublic: true }
    const lyrics = [{ track: track('amber'), snippet: 'A lantern in the harbor' }]
    // Lyric snippets come only with the Lyrics filter's own pages.
    api.search.find.mockImplementation(async ({ type }) => libraryOnly({ artists: [], albums: [], tracks: [], playlists: [shared], ...(type === 'lyrics' ? { lyrics } : {}), provider: null, ...none }))
    const { unmount } = renderWithApp(<AppRoutes />, '/search?q=harbor', services)
    expect(await screen.findByRole('link', { name: 'Harbor Songs, Playlist · Another listener' })).toBeInTheDocument()
    // Songs whose lyrics match strongly come ranked among the results; All has no section of lyric matches.
    expect(screen.queryByRole('list', { name: 'Matching lyrics' })).toBeNull()
    unmount()
    renderWithApp(<AppRoutes />, '/search?q=harbor&type=lyrics', services)
    expect(await screen.findByText('A lantern in the harbor')).toBeInTheDocument()
    expect(api.search.find).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'lyrics', offset: 0 }), expect.anything())
  })

  it('picks songs across the list and its credit matches, a song found twice once', async () => {
    const { services, api, socket } = fakeServices()
    const [nightSwimming, amber, staticBloom, tailLights] = ['night-swimming', 'amber', 'static-bloom', 'tail-lights'].map(track)
    const credit = { artist: { id: artists[0]!.id, name: 'Harbor Hale' }, role: 'composer' as const }
    api.search.find.mockResolvedValue(libraryOnly({
      artists: [], albums: [], tracks: [nightSwimming!, amber!, staticBloom!], playlists: [],
      credits: [{ track: tailLights!, matched: [credit] }, { track: amber!, matched: [credit] }],
      provider: null, top: null, ranked: rankedTracks([nightSwimming!, amber!, staticBloom!]),
    }))
    renderWithApp(<AppRoutes />, '/search?q=line', services)
    const credits = within(await screen.findByRole('list', { name: 'Matching credits' }))
    const ctrlClick = (element: HTMLElement) => fireEvent.click(element, { ctrlKey: true })
    ctrlClick(within(await results()).getByRole('button', { name: 'Play Night Swimming' }))
    ctrlClick(within(await results()).getByRole('button', { name: 'Play Static Bloom' }))
    ctrlClick(credits.getByRole('button', { name: 'Play Tail Lights' }))
    // Amber, matched by name and by its credits, is one song: picked in one place, it is picked in both.
    ctrlClick(credits.getByRole('button', { name: 'Play Amber' }))
    const bar = screen.getByRole('toolbar', { name: 'Selected songs' })
    expect(bar).toHaveTextContent('4 songs selected')
    const amberRows = screen.getAllByRole('button', { name: 'Play Amber' }).map(button => button.closest('li'))
    expect(amberRows.every(row => row?.hasAttribute('data-selected'))).toBe(true)
    // Nothing played: a click with Ctrl picks.
    expect(socket.session.current).toBeNull()
    await userEvent.click(within(bar).getByRole('button', { name: 'Add to queue' }))
    // In the page's order: the list, then the credit matches.
    await waitFor(() => expect(socket.session.manual.map(entry => entry.trackId)).toEqual([nightSwimming, amber, staticBloom, tailLights].map(item => item!.id)))
  })

  it('shows the matched composer on the Credits filter', async () => {
    const { services, api } = fakeServices()
    const credits = [{ track: track('amber'), matched: [{ artist: { id: artists[0]!.id, name: 'Harbor Hale' }, role: 'composer' as const }] }]
    api.search.find.mockResolvedValue(libraryOnly({ artists: [], albums: [], tracks: [], credits, provider: null, ...none }))
    renderWithApp(<AppRoutes />, '/search?q=harbor&type=credits', services)
    expect(await screen.findByText('Composer · Harbor Hale')).toBeInTheDocument()
    expect(api.search.find).toHaveBeenCalledWith(expect.objectContaining({ type: 'credits' }), expect.anything())
  })

  it('sends audio quality, decade and liked filters to the library search', async () => {
    const { api, services } = fakeServices()
    renderWithApp(<AppRoutes />, '/search?q=mira&quality=hi-res&decade=1990', services)
    await results()
    expect(api.search.find).toHaveBeenCalledOnce()
    expect(api.search.find).toHaveBeenCalledWith(expect.objectContaining({ quality: 'hi-res', decade: 1990 }), expect.anything())
    await userEvent.click(screen.getByRole('button', { name: 'Liked only' }))
    await waitFor(() => expect(api.search.find).toHaveBeenLastCalledWith(
      expect.objectContaining({ quality: 'hi-res', decade: 1990, liked: true }), expect.anything(),
    ))
  })

  it('shows the current scope and a count of active filters on a narrow screen', async () => {
    vi.stubGlobal('matchMedia', (media: string) => ({
      media, matches: media === '(width < 768px)', addEventListener() {}, removeEventListener() {},
    }))
    try {
      renderWithApp(<><AppRoutes /><Where /></>, '/search?q=blue&type=credits&quality=lossless&decade=1990')
      const scope = await screen.findByRole('combobox', { name: 'Show' })
      expect(scope).toHaveTextContent('Credits')
      const toggle = screen.getByRole('button', { name: 'Filters (2)' })
      expect(toggle).toHaveAttribute('aria-expanded', 'false')
      expect(screen.queryByRole('combobox', { name: 'Audio quality' })).toBeNull()
      await userEvent.click(toggle)
      expect(screen.getByRole('combobox', { name: 'Audio quality' })).toHaveTextContent('Lossless')
      expect(screen.getByRole('combobox', { name: 'Release decade' })).toHaveTextContent('1990s')
      await userEvent.click(screen.getByRole('button', { name: 'Liked only' }))
      expect(toggle).toHaveAccessibleName('Filters (3)')
      await userEvent.click(toggle)
      await userEvent.click(scope)
      await userEvent.click(await screen.findByRole('option', { name: 'Lyrics' }))
      expect(scope).toHaveTextContent('Lyrics')
      expect(screen.getByTestId('where')).toHaveTextContent('/search?q=blue&type=lyrics&quality=lossless&decade=1990&liked=true')
      await userEvent.click(toggle)
      await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
      expect(toggle).toHaveAccessibleName('Filters')
      expect(screen.getByTestId('where')).toHaveTextContent(/^\/search\?q=blue&type=lyrics$/)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('clears both the scope and the facets without losing the query when nothing matches', async () => {
    renderWithApp(<><AppRoutes /><Where /></>, '/search?q=blue+hour&type=lyrics&liked=true')
    await userEvent.click(await screen.findByRole('link', { name: 'Search all music' }))
    expect(screen.getByTestId('where')).toHaveTextContent(/^\/search\?q=blue\+hour$/)
    expect(await results()).toBeInTheDocument()
    expect(field()).toHaveValue('blue hour')
  })

  it('opens an artist or an album from its row', async () => {
    renderWithApp(<AppRoutes />, '/search?q=mira%20vale')
    await results()
    await userEvent.click(await screen.findByRole('link', { name: 'Mira Vale, Artist' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Mira Vale' })).toBeInTheDocument()
  })

  it('plays a song on its own, for autoplay to follow, and pauses it once it is the current track', async () => {
    const { services, socket } = fakeServices()
    renderWithApp(<AppRoutes />, '/search?q=blue', services)
    await results()
    const songs = rows().filter(row => row.includes('Song ·')).map(row => row.split(' — ')[0])
    // Other songs were found; none of them is queued after the one played.
    expect(songs.length).toBeGreaterThan(1)
    await userEvent.click(screen.getByRole('button', { name: `Play ${songs[0]}` }))
    await waitFor(() => expect(socket.session.current).not.toBeNull())
    expect(socket.session.queue).toEqual([])
    expect(socket.session.playedInCycle).toEqual([])
    expect(socket.session.context).toMatchObject({ type: 'search', title: 'blue' })
    await userEvent.click(await screen.findByRole('button', { name: `Pause ${songs[0]}` }))
    expect(await screen.findByRole('button', { name: `Play ${songs[0]}` })).toBeInTheDocument()
  })

  it('saves an album or an artist to the library from its row\'s menu, as the heart does', async () => {
    const { services, api } = fakeServices()
    renderWithApp(<AppRoutes />, '/search?q=blue%20hour', services)
    await results()
    const row = resultRows().find(option => option.textContent?.startsWith('Blue Hour'))!
    await userEvent.click(within(row).getByRole('button', { name: 'More options for Blue Hour' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Save to library' }))
    await waitFor(() => expect(api.userdata.like).toHaveBeenCalled())
    // No heart on an album's row: the entry says it worked, then the menu closes.
    expect(await screen.findByRole('menuitem', { name: 'Saved to library' })).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    await userEvent.click(within(row).getByRole('button', { name: 'More options for Blue Hour' }))
    expect(await screen.findByRole('menuitem', { name: 'Remove from library' })).toBeInTheDocument()
  })

  it('opens an album mix from its search result menu', async () => {
    renderWithApp(<AppRoutes />, '/search?q=blue%20hour')
    await userEvent.click(await screen.findByRole('button', { name: 'More options for Blue Hour' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Similar songs' }))
    expect(await screen.findByRole('heading', { name: 'Similar to Blue Hour' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Back to Search' })).toBeInTheDocument()
  })

  it('opens the best match with Enter from the field', async () => {
    renderWithApp(<><AppRoutes /><Where /></>, '/search?q=mira%20vale')
    await results()
    await waitFor(() => expect(rows()[0]).toBe('Mira Vale — Artist'))
    await userEvent.type(field(), '{Enter}')
    expect(screen.getByTestId('where').textContent).toMatch(/^\/artist\//)
  })

  it('moves through the rows with the arrow keys, from the field and back up to it', async () => {
    renderWithApp(<><AppRoutes /><Where /></>, '/search?q=mira%20vale')
    await results()
    await waitFor(() => expect(rows()[0]).toBe('Mira Vale — Artist'))
    field().focus()
    await userEvent.keyboard('{ArrowDown}')
    expect(screen.getByRole('link', { name: 'Mira Vale, Artist' })).toHaveFocus()
    await userEvent.keyboard('{ArrowDown}')
    const second = document.activeElement as HTMLElement
    expect(second).toHaveAttribute('data-search-row')
    expect(resultRows()[1]).toContainElement(second)
    await userEvent.keyboard('{ArrowUp}{ArrowUp}')
    expect(field()).toHaveFocus()
    await userEvent.keyboard('{ArrowDown}{Enter}')
    expect(screen.getByTestId('where').textContent).toMatch(/^\/artist\//)
  })

  it('gives each row one control of its own, its heart and menu beside it rather than inside it', async () => {
    renderWithApp(<AppRoutes />, '/search?q=blue')
    await results()
    expect(field()).not.toHaveAttribute('aria-activedescendant')
    expect(screen.queryAllByRole('option')).toHaveLength(0)
    for (const row of resultRows()) {
      const controls = row.querySelectorAll('[data-search-row]')
      expect(controls).toHaveLength(1)
      expect(within(row).getByRole('button', { name: /^More options for / })).toBeInTheDocument()
    }
    // Every song keeps its heart, whatever the width; its play button is named for what it does and described by its row.
    const song = resultRows().find(row => row.textContent?.includes('Song ·'))!
    expect(within(song).getByRole('button', { name: /^Save .* to library$|^Remove .* from library$/ })).toBeInTheDocument()
    expect(within(song).getByRole('button', { name: /^Play / })).toHaveAccessibleDescription(/^Song · /)
  })

  it('narrows to one kind with a filter, kept in the address, and pages through it', async () => {
    const { services, api } = fakeServices()
    // Thirty songs: a full page, so there may be another.
    const many = Array.from({ length: 30 }, (_, n) => ({ ...track('amber'), id: `00000000-0000-4000-8f00-${String(n).padStart(12, '0')}`, title: `Blue ${n}` }))
    const complete = api.search.find.getMockImplementation()!
    api.search.find.mockImplementation(async (params: Params) => {
      const answer = await complete(params)
      if (params.type !== 'track') return answer
      return {
        ...answer,
        library: { artists: [], albums: [], tracks: params.offset ? [] : many, provider: null, top: null, ranked: params.offset ? [] : rankedTracks(many) },
      }
    })
    renderWithApp(<><AppRoutes /><Where /></>, '/search?q=blue', services)
    await results()
    await userEvent.click(screen.getByRole('button', { name: 'Songs' }))
    expect(screen.getByTestId('where').textContent).toBe('/search?q=blue&type=track')
    expect(screen.getByRole('button', { name: 'Songs' })).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => expect(rows()).toHaveLength(30 + searchFixtures('blue').catalog.tracks.length))
    expect(rows().every(row => row.includes('Song ·'))).toBe(true)
    expect(api.search.find).toHaveBeenCalledWith({ q: 'blue', limit: 30, type: 'track', offset: 0, scope: 'server' }, expect.anything())
    await userEvent.click(await screen.findByRole('button', { name: 'Show more' }))
    await waitFor(() => expect(api.search.find).toHaveBeenCalledWith({ q: 'blue', limit: 30, type: 'track', offset: 30, scope: 'server' }, expect.anything()))
    await userEvent.click(screen.getByRole('button', { name: 'All' }))
    expect(screen.getByTestId('where').textContent).toBe('/search?q=blue')
  }, 15_000)

  it('lists the user’s playlists whose name matches under Playlists', async () => {
    renderWithApp(<AppRoutes />, '/search?type=playlist&q=late')
    await results()
    expect(rows()).toEqual(['Late Train — Playlist · alex'])
  })

  it('shows a small fast batch immediately and appends the pending catalog underneath without moving shown rows', async () => {
    const { services, api } = fakeServices()
    const owned = Array.from({ length: 7 }, (_, n) => ({
      ...track('amber'), id: `00000000-0000-4000-8a00-${String(n).padStart(12, '0')}`, title: `Owned ${n + 1}`,
    }))
    const catalogHit = { ...track('amber'), id: '00000000-0000-4000-8b00-000000000001', title: 'Catalog Top Hit' }
    let released = false
    api.search.find.mockImplementation(async () => {
      const library: SearchResults = {
        artists: [], albums: [], tracks: owned, playlists: [], provider: null, top: null,
        ranked: owned.map((item, i) => ({ type: 'track', id: item.id, score: 0.7 - i * 0.01 })),
      }
      if (!released) return libraryOnly(library, 'pending')
      return {
        library,
        catalog: {
          artists: [], albums: [], tracks: [catalogHit], provider: 'deezer', top: { type: 'track', id: catalogHit.id, score: 3 },
          ranked: [{ type: 'track', id: catalogHit.id, score: 0.99 }],
        },
        catalogStatus: 'ready',
      }
    })
    renderWithApp(<AppRoutes />, '/search?q=owned', services)
    await results()
    const first = rows()
    expect(first).toHaveLength(5)
    expect(screen.getByText('Searching for more…')).toBeInTheDocument()
    expect(api.search.find).toHaveBeenCalledOnce()
    released = true
    await waitFor(() => expect(rows().length).toBe(8))
    expect(screen.queryByText('Searching for more…')).toBeNull()
    // The 5 fast rows stay locked at the top; the higher-scoring catalog hit and remaining library hits follow underneath.
    expect(rows().slice(0, 5)).toEqual(first)
    expect(rows()[5]).toContain('Catalog Top Hit')
    expect(api.search.find).toHaveBeenCalledTimes(2)
  })

  it('shows the loading skeleton while waiting on a pending catalog when the library has no matches', async () => {
    const { services, api } = fakeServices()
    let released = false
    const hit = track('amber')
    api.search.find.mockImplementation(async () => released
      ? {
          library: { artists: [], albums: [], tracks: [], playlists: [], provider: null, ...none },
          catalog: { artists: [], albums: [], tracks: [hit], provider: 'deezer', top: null, ranked: rankedTracks([hit]) },
          catalogStatus: 'ready',
        }
      : libraryOnly({ artists: [], albums: [], tracks: [], playlists: [], provider: null, ...none }, 'pending'))
    renderWithApp(<AppRoutes />, '/search?q=amber', services)
    expect(await screen.findByRole('status', { name: 'Searching' })).toBeInTheDocument()
    expect(screen.queryByText('Searching for more…')).toBeNull()
    released = true
    await results()
    expect(rows()[0]).toContain(hit.title)
  })

  it('keeps the results faded while what is typed on is answered, and never opens one of them with Enter', async () => {
    const { services, api } = fakeServices()
    renderWithApp(<AppRoutes />, '/search?q=blue', services)
    await results()
    const before = rows()
    api.search.find.mockReturnValue(new Promise<never>(() => {}))
    await userEvent.type(field(), ' hour')
    await waitFor(() => expect(api.search.find).toHaveBeenLastCalledWith({ q: 'blue hour', limit: 20, scope: 'server' }, expect.anything()))
    expect(rows()).toEqual(before)
    expect(resultRows()[0]).toHaveClass('opacity-60')
    // Faded rows are not there to be opened: the list is inert until this query's answer comes.
    expect(screen.getByRole('list', { name: /^Results for/ })).toHaveAttribute('inert')
    await userEvent.type(field(), '{Enter}')
    expect(screen.getByRole('heading', { level: 1, name: 'Search' })).toBeInTheDocument()
  })

  it('never shows one search’s results under an unrelated one', async () => {
    const { services, api } = fakeServices()
    renderWithApp(<AppRoutes />, '/search?q=blue%20hour', services)
    await results()
    api.search.find.mockReturnValue(new Promise<never>(() => {}))
    await userEvent.clear(field())
    await userEvent.type(field(), 'amber')
    await waitFor(() => expect(api.search.find).toHaveBeenLastCalledWith({ q: 'amber', limit: 20, scope: 'server' }, expect.anything()))
    expect(screen.queryByRole('list', { name: /^Results for/ })).toBeNull()
    expect(screen.getByRole('status', { name: 'Searching' })).toBeInTheDocument()
  })

  it('keeps rows where they were when the same search is answered again', async () => {
    const { services, api } = fakeServices()
    const { queryClient } = renderWithApp(<AppRoutes />, '/search?q=mira%20vale', services)
    await results()
    await waitFor(() => expect(screen.queryByText('Searching for more…')).toBeNull())
    const before = rows()
    // The server ranks the songs the other way round now (a play moved one up).
    const reversed = (answer: SearchResults) => ({ ...answer, ranked: answer.ranked.map((entry, index, all) => ({ ...entry, score: all[all.length - 1 - index]!.score })) })
    api.search.find.mockImplementation(async (params: Params) => ({
      library: reversed(searchPage(searchFixtures(params.q).library, params)),
      catalog: reversed(searchPage(searchFixtures(params.q).catalog, params)),
      catalogStatus: 'ready',
    }))
    await act(() => queryClient.invalidateQueries({ queryKey: ['search'] }))
    await waitFor(() => expect(api.search.find).toHaveBeenCalledTimes(2))
    expect(rows()).toEqual(before)
  })

  it('wraps a long query in the no-results message rather than widening the page', async () => {
    const long = 'a'.repeat(110)
    renderWithApp(<AppRoutes />, `/search?q=${long}`)
    const title = await screen.findByRole('heading', { name: `No results for “${long}”` })
    expect(title).toHaveClass('[overflow-wrap:anywhere]', 'max-w-full')
  })

  it('says a single letter is too short to search', async () => {
    renderWithApp(<AppRoutes />, '/search?q=a')
    expect(await screen.findByText(/Keep typing/)).toBeInTheDocument()
  })

  it('says when nothing matches', async () => {
    renderWithApp(<AppRoutes />, '/search?q=zzzz')
    expect(await screen.findByText('No results for “zzzz”')).toBeInTheDocument()
  })

  it('says when search failed, and tries again', async () => {
    const { services, api } = fakeServices()
    const complete = api.search.find.getMockImplementation()!
    api.search.find.mockRejectedValue(new ApiError(500, 'internal', 'Down'))
    renderWithApp(<AppRoutes />, '/search?q=amber', services)
    expect(await screen.findByText('Search didn’t work')).toBeInTheDocument()
    api.search.find.mockImplementation(complete)
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await results()).toBeInTheDocument()
  })

  it('lists the server’s music alone when the catalog cannot be searched', async () => {
    const { services, api } = fakeServices()
    const complete = api.search.find.getMockImplementation()!
    api.search.find.mockImplementation(async params => libraryOnly((await complete(params)).library, 'failed'))
    renderWithApp(<AppRoutes />, '/search?q=mira%20vale', services)
    expect(await screen.findByText('Couldn’t search the catalog')).toBeInTheDocument()
    expect(screen.getByText('Only music on this server is listed.')).toBeInTheDocument()
    expect(rows()[0]).toBe('Mira Vale — Artist')
    api.search.find.mockImplementation(complete)
    await userEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.queryByText('Couldn’t search the catalog')).toBeNull())
  })

  it.each([['all', ''], ['a filter', '&type=artist']])('says the catalog could not be searched, not "No results", when the server has nothing either, in %s', async (_where, filter) => {
    const { services, api } = fakeServices()
    api.search.find.mockImplementation(async params => libraryOnly(searchPage(searchFixtures(params.q).library, params), 'failed'))
    renderWithApp(<AppRoutes />, `/search?q=pale%20meridian${filter}`, services)
    expect(await screen.findByText('Couldn’t search the catalog')).toBeInTheDocument()
    expect(screen.getByText('Nothing on this server matches “pale meridian”.')).toBeInTheDocument()
    expect(screen.queryByText(/^No (results|artists) for/)).toBeNull()
    expect(within(screen.getByRole('alert')).getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })

  it('ends a filter’s list with the failure and Try again when its next page fails, instead of asking again and again', async () => {
    const { services, api } = fakeServices()
    const many = Array.from({ length: 30 }, (_, n) => ({ ...track('amber'), id: `00000000-0000-4000-8f00-${String(n).padStart(12, '0')}`, title: `Blue ${n}` }))
    const down = new ApiError(503, 'unavailable', 'The server is busy.')
    const complete = api.search.find.getMockImplementation()!
    api.search.find.mockImplementation(async params => {
      if (params.offset) throw down
      return {
        ...await complete(params),
        library: { artists: [], albums: [], tracks: many, provider: null, top: null, ranked: rankedTracks(many) },
      }
    })
    renderWithApp(<AppRoutes />, '/search?q=blue&type=track', services)
    await waitFor(() => expect(rows().length).toBeGreaterThan(29))
    await userEvent.click(await screen.findByRole('button', { name: 'Show more' }))
    const failure = await screen.findByRole('alert')
    expect(within(failure).getByText('More results didn’t load')).toBeInTheDocument()
    expect(within(failure).getByText('The server is busy.')).toBeInTheDocument()
    const asked = api.search.find.mock.calls.length
    // The rows already found stay, and nothing asks for the page again on its own.
    await new Promise(resolve => setTimeout(resolve, 1500))
    expect(api.search.find.mock.calls.length).toBe(asked)
    expect(rows().length).toBeGreaterThan(29)
    expect(screen.queryByText('Searching for more…')).toBeNull()
    await userEvent.click(within(failure).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(api.search.find.mock.calls.length).toBeGreaterThan(asked))
  }, 15_000)

  it('never lets a filter’s results for an unrelated search stand in, and never opens faded ones', async () => {
    const { services, api } = fakeServices()
    renderWithApp(<><AppRoutes /><Where /></>, '/search?q=mira%20vale&type=artist', services)
    await results()
    await waitFor(() => expect(rows()).toContain('Mira Vale — Artist'))
    expect(api.search.find).toHaveBeenCalledOnce()
    api.search.find.mockReturnValue(new Promise<never>(() => {}))
    // Typed on: the same search, so its rows stay, faded and inert.
    await userEvent.type(field(), ' x')
    expect(screen.getByRole('list', { name: /^Results for/ })).toHaveAttribute('inert')
    // Something else: none of the earlier rows show.
    await userEvent.clear(field())
    await userEvent.type(field(), 'lune park')
    await waitFor(() => expect(api.search.find).toHaveBeenLastCalledWith(expect.objectContaining({ q: 'lune park', type: 'artist' }), expect.anything()))
    expect(screen.queryByRole('link', { name: 'Mira Vale, Artist' })).toBeNull()
    expect(screen.getByTestId('where').textContent).toMatch(/^\/search/)
  })

  it('says what the page is for when there is nothing searched and nothing to browse', async () => {
    const { services, api } = fakeServices()
    api.catalog.home.mockResolvedValue({ sections: [] })
    api.catalog.genres.mockResolvedValue({ items: [], nextCursor: null })
    renderWithApp(<AppRoutes />, '/search', services)
    expect(await screen.findByRole('heading', { level: 2, name: 'Search your music' })).toBeInTheDocument()
    expect(screen.getByText('Find songs, albums, artists and playlists by name.')).toBeInTheDocument()
  })

  it('leaves the guidance out while genres load, and once there are genres to browse', async () => {
    renderWithApp(<AppRoutes />, '/search')
    expect(screen.queryByRole('heading', { name: 'Search your music' })).toBeNull()
    expect(await screen.findByRole('heading', { name: 'Genres' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Search your music' })).toBeNull()
  })

  describe('before anything is typed', () => {
    const preset = (slug: string, name: string, category: 'mood' | 'decade' | 'genre') => ({
      id: `00000000-0000-5000-8000-${[...slug].reduce((sum, char) => sum * 31 % 1e9 + char.charCodeAt(0), 7).toFixed(0).padStart(12, '0')}`, name, description: '', artworks: [], trackCount: 0, durationMs: 0, generatedAt: '1970-01-01T00:00:00.000Z',
      seed: null, liked: false, custom: false, presetSlug: slug, presetCategory: category,
    })
    const discovery = {
      totalCount: 4,
      sections: [
        { category: 'mood' as const, title: 'Moods & vibes', items: [preset('mood:mellow', 'Mellow Mix', 'mood'), preset('mood:chill', 'Chill Mix', 'mood')] },
        { category: 'decade' as const, title: 'Decades & eras', items: [preset('decade:1990s', '1990s Mix', 'decade')] },
        { category: 'genre' as const, title: 'Genres', items: [preset('genre:jazz', 'Jazz Mix', 'genre')] },
      ],
    }
    const links = (name: string) => within(screen.getByRole('list', { name })).getAllByRole('link').map(link => [link.textContent, link.getAttribute('href')])
    const release = { ...summary(album('glass-city')), releaseDate: '2026-12-05' }
    const homeWith = (...sections: HomeSection[]) => ({ sections })
    const releases = { kind: 'albums' as const, id: 'new-releases', title: 'New releases', albums: [release] }

    it('offers dated new releases, moods, decades and artists the user does not have', async () => {
      const { services, api } = fakeServices()
      api.catalog.home.mockResolvedValue(homeWith(releases))
      api.radio.discoverMixes.mockResolvedValue(discovery)
      api.catalog.artistRecommendations.mockResolvedValue({ artists: [artists.at(-1)!] })
      renderWithApp(<AppRoutes />, '/search', services)
      const region = await screen.findByRole('region', { name: 'New releases' })
      expect(within(region).getByText(`Dec 5 · ${release.artistCredit}`)).toBeInTheDocument()
      expect(await screen.findByRole('list', { name: 'Moods' })).toBeInTheDocument()
      expect(links('Moods')).toEqual([['Chill', '/mix/preset/mood%3Achill'], ['Mellow', '/mix/preset/mood%3Amellow']])
      expect(links('Decades')).toEqual([['1990s', '/mix/preset/decade%3A1990s']])
      expect(links('Genres').every(([name, href]) => href === `/search/genre/${encodeURIComponent(name!)}`)).toBe(true)
      expect(within(await screen.findByRole('region', { name: 'Artists not in your library' })).getByText(artists.at(-1)!.name)).toBeInTheDocument()
    })

    it('shows the rest while similar artists are slow and mixes fail', async () => {
      const { services, api } = fakeServices()
      api.catalog.home.mockResolvedValue(homeWith(releases))
      api.radio.discoverMixes.mockRejectedValue(new ApiError(503, 'unavailable', 'Busy.'))
      api.catalog.artistRecommendations.mockReturnValue(new Promise<never>(() => {}))
      renderWithApp(<AppRoutes />, '/search', services)
      expect(await screen.findByRole('region', { name: 'New releases' })).toBeInTheDocument()
      expect(await screen.findByRole('list', { name: 'Genres' })).toBeInTheDocument()
      expect(screen.queryByRole('heading', { name: 'Moods' })).toBeNull()
      expect(screen.queryByRole('heading', { name: 'Artists not in your library' })).toBeNull()
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('lists the server’s genres as mixes for someone who saved nothing', async () => {
      const { services, api } = fakeServices()
      api.catalog.home.mockResolvedValue(homeWith(releases))
      api.catalog.genres.mockResolvedValue({ items: [], nextCursor: null })
      api.radio.discoverMixes.mockResolvedValue(discovery)
      renderWithApp(<AppRoutes />, '/search', services)
      await screen.findByRole('list', { name: 'Genres' })
      expect(links('Genres')).toEqual([['Jazz', '/mix/preset/genre%3Ajazz']])
    })

    it('offers no mixes on a server without music', async () => {
      const { services, api } = fakeServices()
      api.catalog.home.mockResolvedValue(homeWith())
      api.catalog.genres.mockResolvedValue({ items: [], nextCursor: null })
      api.radio.discoverMixes.mockResolvedValue(discovery)
      renderWithApp(<AppRoutes />, '/search', services)
      expect(await screen.findByRole('heading', { level: 2, name: 'Search your music' })).toBeInTheDocument()
      expect(screen.queryByRole('heading', { name: 'Moods' })).toBeNull()
    })

    it('shortens a long list of genres to the ones with most albums', async () => {
      const { services, api } = fakeServices()
      const name = (n: number) => `Genre ${String(n).padStart(2, '0')}`
      api.catalog.genres.mockResolvedValue({ items: Array.from({ length: 40 }, (_, n) => ({ name: name(n), albumCount: n })), nextCursor: null })
      renderWithApp(<AppRoutes />, '/search', services)
      await screen.findByRole('list', { name: 'Genres' })
      expect(links('Genres').map(([text]) => text)).toEqual(Array.from({ length: 30 }, (_, n) => name(n + 10)))
      await userEvent.click(screen.getByRole('button', { name: 'Show all' }))
      expect(links('Genres')).toHaveLength(40)
    })

    it('asks for none of it while something is typed', async () => {
      const { services, api } = fakeServices()
      renderWithApp(<AppRoutes />, '/search?q=mira', services)
      await results()
      expect(api.radio.discoverMixes).not.toHaveBeenCalled()
      expect(api.catalog.genres).not.toHaveBeenCalled()
      expect(api.catalog.artistRecommendations).not.toHaveBeenCalled()
    })
  })

  it('records an opened result without saving its query', async () => {
    renderWithApp(<><AppRoutes /><Where /></>, '/search?q=mira%20vale')
    await results()
    await userEvent.click(await screen.findByRole('link', { name: 'Mira Vale, Artist' }))
    await screen.findByRole('heading', { level: 1, name: 'Mira Vale' })
    expect(JSON.parse(localStorage.getItem(recentKey)!)).toEqual([{ type: 'artist', artist: { ...artists[0], liked: false } }])
  })

  it('shows and clears recently viewed results while ignoring older query history', async () => {
    localStorage.setItem(recentKey, JSON.stringify([{ type: 'query', query: 'obsolete text query' }, ...artists.slice(0, 2).map(artist => ({ type: 'artist', artist }))]))
    renderWithApp(<AppRoutes />, '/search')
    const recent = await screen.findByRole('list', { name: 'Recently viewed' })
    expect(within(recent).getAllByRole('listitem')).toHaveLength(2)
    expect(screen.queryByText('obsolete text query')).not.toBeInTheDocument()
    expect(screen.queryByText('Recent searches')).not.toBeInTheDocument()
    await userEvent.click(within(recent).getByRole('button', { name: `Remove ${artists[0]!.name} from recently viewed` }))
    expect(within(recent).getAllByRole('listitem')).toHaveLength(1)
    await userEvent.click(screen.getByRole('button', { name: 'Clear all recently viewed' }))
    expect(screen.queryByRole('list', { name: 'Recently viewed' })).not.toBeInTheDocument()
    expect(localStorage.getItem(recentKey)).toBeNull()
  })

  it('filters stand-in rows to the chosen kind while the filtered page loads', async () => {
    const { services, api } = fakeServices()
    const complete = api.search.find.getMockImplementation()!
    api.search.find.mockImplementation(async (params: Params) => {
      if (params.type === 'track') return new Promise<never>(() => {})
      return complete(params)
    })
    renderWithApp(<AppRoutes />, '/search?q=mira%20vale', services)
    await results()
    await waitFor(() => expect(rows()[0]).toBe('Mira Vale — Artist'))
    await userEvent.click(screen.getByRole('button', { name: 'Songs' }))
    await waitFor(() => expect(rows().length).toBeGreaterThan(0))
    expect(rows().every(row => row.includes('Song ·'))).toBe(true)
  })

  it('dims blocked artists in search results and recently viewed, and marks failed playback rows unavailable', async () => {
    const blockedArtist = artists[0]!
    const song = track('amber')
    const { services, api, socket } = fakeServices({ user: { ...currentUser, blockedArtistIds: [blockedArtist.id] } })
    api.search.find.mockResolvedValue(libraryOnly({
      artists: [blockedArtist],
      albums: [],
      tracks: [song],
      playlists: [],
      provider: null,
      top: null,
      ranked: [{ type: 'artist', id: blockedArtist.id, score: 1 }, { type: 'track', id: song.id, score: 0.9 }],
    }))
    localStorage.setItem(recentKey, JSON.stringify([{ type: 'artist', artist: blockedArtist }]))
    const { unmount } = renderWithApp(<AppRoutes />, '/search', services)
    const recent = await screen.findByRole('list', { name: 'Recently viewed' })
    expect(within(recent).getByText(blockedArtist.name)).toHaveClass('text-muted-foreground')
    expect(within(recent).getByText('Artist blocked ·')).toBeVisible()
    unmount()

    renderWithApp(<AppRoutes />, '/search?q=mira', services)
    await results()
    expect(within(screen.getByRole('list', { name: /^Results for/ })).getByText(blockedArtist.name)).toHaveClass('text-muted-foreground')
    // A track whose current entry failed is shown as unavailable, not as playing/current.
    act(() => socket.serverSet(session => ({
      ...session,
      current: { id: 'e-fail', trackId: song.id, albumId: song.album?.id ?? null, durationMs: song.durationMs, state: 'failed' },
      playing: false,
    })))
    await waitFor(() => expect(screen.getByRole('button', { name: `${song.title}, Not available` })).toBeInTheDocument())
    expect(within(screen.getByRole('list', { name: /^Results for/ })).getByText(song.title)).not.toHaveClass('text-primary')
    expect(within(screen.getByRole('list', { name: /^Results for/ })).getByText('Not available ·')).toBeVisible()
  })

  it('shows preset mixes and artist mixes in Search and opens their lazy routes', async () => {
    const { services, api } = fakeServices()
    const presetMix = {
      id: '00000000-0000-5000-8000-000000000201', name: 'Shoegaze Mix', description: 'Shoegaze favorites',
      artworks: [], trackCount: 0, durationMs: 0, generatedAt: '1970-01-01T00:00:00.000Z',
      seed: null, liked: false, custom: false, presetSlug: 'genre:shoegaze', presetCategory: 'genre' as const,
    }
    const artistMix = {
      id: '00000000-0000-5000-8000-000000000202', name: `${artists[0]!.name} Mix`, description: `Songs by ${artists[0]!.name}`,
      artworks: [], trackCount: 0, durationMs: 0, generatedAt: '1970-01-01T00:00:00.000Z',
      seed: { type: 'artist' as const, id: artists[0]!.id }, liked: false, custom: false,
    }
    api.search.find.mockResolvedValue({
      library: {
        artists: [artists[0]!], albums: [], tracks: [], playlists: [],
        mixes: [presetMix, artistMix],
        mixRank: [{ id: presetMix.id, score: 0.92 }, { id: artistMix.id, score: 0.5 }],
        provider: null, top: null,
        ranked: [{ type: 'artist', id: artists[0]!.id, score: 0.8 }],
      },
      catalog: null,
      catalogStatus: 'ready',
    })

    renderWithApp(<><AppRoutes /><Where /></>, '/search?q=shoegaze', services)
    await results()
    const links = within(screen.getByRole('list', { name: /^Results for/ })).getAllByRole('link')
    expect(links.map(link => link.getAttribute('href'))).toEqual([
      '/mix/preset/genre%3Ashoegaze',
      `/artist/${artists[0]!.id}`,
      `/similar/artist/${artists[0]!.id}`,
    ])
  })

  it('virtualizes large search result lists while preserving multi-select, keyboard navigation, and Show more', async () => {
    const { services, api } = fakeServices()
    const base = track('amber')
    const many = Array.from({ length: 150 }, (_, n) => ({
      ...base,
      id: `00000000-0000-4000-8e00-${String(n).padStart(12, '0')}`,
      title: `Nocturne ${n + 1}`,
    }))
    api.search.find.mockResolvedValue(libraryOnly({
      artists: [], albums: [], tracks: many, playlists: [], provider: null, top: null, ranked: rankedTracks(many),
    }))

    renderWithApp(<AppRoutes />, '/search?q=nocturne&type=track', services)
    const list = await results()
    const rendered = within(list).getAllByRole('listitem')
    expect(rendered.length).toBeGreaterThan(0)
    expect(rendered.length).toBeLessThan(60)
    expect(rendered[0]).toHaveAttribute('aria-setsize', '150')

    // Multi-select works on virtualized rows.
    fireEvent.click(within(list).getByRole('button', { name: 'Play Nocturne 1' }), { ctrlKey: true })
    fireEvent.click(within(list).getByRole('button', { name: 'Play Nocturne 2' }), { ctrlKey: true })
    expect(screen.getByRole('toolbar', { name: 'Selected songs' })).toHaveTextContent('2 songs selected')

    // Arrow key navigation moves from the search field into the virtualized rows.
    field().focus()
    await userEvent.keyboard('{ArrowDown}')
    expect(within(list).getByRole('button', { name: 'Play Nocturne 1' })).toHaveFocus()
    await userEvent.keyboard('{ArrowDown}')
    expect(within(list).getByRole('button', { name: 'Play Nocturne 2' })).toHaveFocus()

    // Pagination sentinel remains available below the virtualized list.
    expect(await screen.findByRole('button', { name: 'Show more' })).toBeInTheDocument()
  })
})
