import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useLocation } from 'react-router'
import { describe, expect, it } from 'vitest'
import { AppRoutes } from '@/App'
import { libraryAlbums } from '@/fixtures/catalog'
import { fakeServices } from '@/test/fake-services'
import { renderWithApp } from '@/test/render'

function Where() {
  const location = useLocation()
  return <div data-testid="where">{location.pathname + location.search}</div>
}

describe('genre page', () => {
  it('opens from a genre tile on Search, with albums recommended for the user above their own', async () => {
    const { services, api } = fakeServices()
    const pick = { ...libraryAlbums[0]!, id: '01900000-0000-7000-8000-00000000a1c0', title: 'Something New' }
    api.catalog.genreRecommendations.mockResolvedValue({ albums: [pick] })
    renderWithApp(<><AppRoutes /><Where /></>, '/search', services)
    const genres = await screen.findByRole('heading', { name: 'Browse by genre' })
    const tile = within(genres.closest('section')!).getAllByRole('button')[0]!
    const genre = tile.textContent!.trim()
    await userEvent.click(tile)

    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe(`/search/genre/${encodeURIComponent(genre)}`))
    expect(await screen.findByRole('heading', { level: 1, name: genre })).toBeInTheDocument()
    const rail = await screen.findByRole('region', { name: 'Recommended' })
    expect(within(rail).getByText('Something New')).toBeInTheDocument()
    expect(api.catalog.genreRecommendations).toHaveBeenCalledWith({ genre })
    expect(await screen.findByRole('region', { name: 'In your library' })).toBeInTheDocument()
    expect(api.catalog.albums).toHaveBeenLastCalledWith(expect.objectContaining({ genre, sort: 'artist' }))
  })

  it('shows the user’s albums alone when nothing is recommended, and says so when there is nothing at all', async () => {
    const { services, api } = fakeServices()
    const { unmount } = renderWithApp(<AppRoutes />, '/search/genre/Dream%20Pop', services)
    expect(await screen.findByRole('region', { name: 'In your library' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Recommended' })).toBeNull()
    unmount()

    api.catalog.albums.mockResolvedValue({ items: [], nextCursor: null })
    renderWithApp(<AppRoutes />, '/search/genre/Polka', services)
    expect(await screen.findByRole('heading', { name: 'No albums yet' })).toBeInTheDocument()
  })
})
