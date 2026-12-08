import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes, useLocation } from 'react-router'
import { describe, expect, it } from 'vitest'
import { renderWithApp } from '@/test/render'
import { AdminLayout } from './AdminLayout'

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>
}

function renderAdmin(route: string, props: Partial<Parameters<typeof AdminLayout>[0]> = {}) {
  return renderWithApp(
    <Routes>
      <Route path="/admin" element={<AdminLayout counts={{ '/admin/reviews': 3 }} version="1.2.3" {...props} />}>
        <Route path="*" element={<Where />} />
      </Route>
    </Routes>,
    route,
  )
}

describe('admin navigation', () => {
  it('renders the 3 core groups and 14 links when unsupervised, hiding Desktop Host', () => {
    renderAdmin('/admin/library', { supervised: false })
    const nav = screen.getByRole('navigation', { name: 'Admin sections' })

    expect(within(nav).getByRole('heading', { name: 'Music & Library' })).toBeInTheDocument()
    expect(within(nav).getByRole('heading', { name: 'People & Access' })).toBeInTheDocument()
    expect(within(nav).getByRole('heading', { name: 'Server' })).toBeInTheDocument()
    expect(within(nav).queryByRole('heading', { name: 'Desktop Host' })).toBeNull()

    expect(within(nav).getAllByRole('link')).toHaveLength(14)
    expect(within(nav).getByRole('link', { name: 'Connect & Remote' })).toHaveAttribute('href', '/admin/connect')
    expect(within(nav).queryByRole('link', { name: 'Host & runtime' })).toBeNull()
    expect(within(nav).queryByRole('link', { name: 'Backups' })).toBeNull()
    expect(within(nav).queryByRole('link', { name: 'Logs' })).toBeNull()
    expect(within(nav).getByRole('link', { name: 'Library' })).toHaveAttribute('aria-current', 'page')
  })

  it('renders all 4 groups and 17 links when supervised', () => {
    renderAdmin('/admin/host', { supervised: true })
    const nav = screen.getByRole('navigation', { name: 'Admin sections' })

    expect(within(nav).getByRole('heading', { name: 'Music & Library' })).toBeInTheDocument()
    expect(within(nav).getByRole('heading', { name: 'People & Access' })).toBeInTheDocument()
    expect(within(nav).getByRole('heading', { name: 'Server' })).toBeInTheDocument()
    expect(within(nav).getByRole('heading', { name: 'Desktop Host' })).toBeInTheDocument()

    expect(within(nav).getAllByRole('link')).toHaveLength(17)
    expect(within(nav).getByRole('link', { name: 'Host & runtime' })).toHaveAttribute('aria-current', 'page')
    expect(within(nav).getByRole('link', { name: 'Backups' })).toHaveAttribute('href', '/admin/backups')
    expect(within(nav).getByRole('link', { name: 'Logs' })).toHaveAttribute('href', '/admin/logs')
    expect(screen.getAllByText('Squirmy 1.2.3').length).toBeGreaterThan(0)
  })

  it('shows the review queue badge count accurately', () => {
    renderAdmin('/admin/library', { counts: { '/admin/reviews': 7 } })
    const nav = screen.getByRole('navigation', { name: 'Admin sections' })
    const reviewsLink = within(nav).getByRole('link', { name: /Review queue/ })
    expect(reviewsLink).toHaveTextContent('Review queue7, 7 open')
  })

  it('lets the mobile section switcher navigate between sections', async () => {
    renderAdmin('/admin/library', { supervised: true })
    const switcher = screen.getByRole('button', { name: 'Admin section: Library' })
    expect(switcher).toHaveTextContent('3')

    await userEvent.click(switcher)
    const menu = await screen.findByRole('menu')
    expect(within(menu).getByText('Desktop Host')).toBeInTheDocument()
    expect(within(menu).getByRole('menuitemradio', { name: 'Review queue (3)' })).toBeInTheDocument()

    await userEvent.click(within(menu).getByRole('menuitemradio', { name: 'Backups' }))
    expect(screen.getByTestId('where')).toHaveTextContent('/admin/backups')
    expect(screen.getByRole('button', { name: 'Admin section: Backups' })).toBeInTheDocument()
  })
})
