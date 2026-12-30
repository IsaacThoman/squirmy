import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { AppRoutes } from '@/App'
import { libraryAlbums } from '@/fixtures/catalog'
import { fakeServices } from '@/test/fake-services'
import { renderWithApp } from '@/test/render'

const main = () => within(screen.getByRole('main'))

describe('Your listening', () => {
  it('ranks artists, albums and songs, and names what the server does not have without a link', async () => {
    const fake = fakeServices()
    renderWithApp(<AppRoutes />, '/listening', fake.services)
    const albums = await screen.findByRole('list', { name: 'Albums' })
    expect(within(albums).getAllByRole('listitem')).toHaveLength(2)
    expect(within(albums).getAllByRole('link')[0]).toHaveAttribute('href', `/album/${libraryAlbums[0]!.id}`)
    const lost = within(screen.getByRole('list', { name: 'Songs' })).getByText('Lost Song').closest('li')!
    expect(within(lost).queryByRole('link')).toBeNull()
    expect(fake.api.userdata.listening).toHaveBeenCalledWith({ period: 'month', tz: expect.any(String) })
  })

  it('reads out the day pointed at, and the whole period again after', async () => {
    const { container } = renderWithApp(<AppRoutes />, '/listening', fakeServices().services)
    const chart = await screen.findByRole('region', { name: 'Listening over time' })
    const headline = () => chart.querySelector('p')!.textContent
    expect(headline()).toBe('40 min9 plays')
    const bar = container.querySelector('[data-date="2026-12-29"]')!
    fireEvent.pointerEnter(bar)
    expect(headline()).toBe('25 min5 plays · Tue, Dec 29')
    fireEvent.pointerLeave(bar.parentElement!)
    expect(headline()).toBe('40 min9 plays')
    expect(within(chart).getByRole('row', { name: 'Mon, Dec 28 0 min 0' })).toBeInTheDocument()
  })

  it('changes the period, and says when nothing was played in it', async () => {
    const fake = fakeServices()
    renderWithApp(<AppRoutes />, '/listening', fake.services)
    await screen.findByRole('list', { name: 'Albums' })
    fake.api.userdata.listening.mockResolvedValue({ plays: 0, msPlayed: 0, unit: 'day', timeline: [], artists: [], albums: [], tracks: [] })
    await userEvent.click(screen.getByRole('link', { name: 'Last 7 days' }))
    await waitFor(() => expect(fake.api.userdata.listening).toHaveBeenLastCalledWith(expect.objectContaining({ period: 'week' })))
    expect(await main().findByText('Nothing played in this time')).toBeInTheDocument()
  })
})
