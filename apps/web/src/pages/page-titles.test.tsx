import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppRoutes } from '@/App'
import { album } from '@/fixtures/catalog'
import { fakeServices } from '@/test/fake-services'
import { renderWithApp } from '@/test/render'

const blueHour = album('blue-hour')

describe('the browser tab', () => {
  afterEach(() => vi.unstubAllGlobals())

  it.each([
    ['/', 'Home'],
    ['/library', 'Library'],
    ['/collection', 'On this server'],
    [`/album/${blueHour.id}`, 'Blue Hour'],
    ['/liked', 'Liked Songs'],
    ['/search', 'Search'],
    ['/downloads', 'Downloads'],
    ['/uploads', 'Your uploads'],
    ['/admin/users', 'Users · Admin'],
  ])('names %s “%s” with nothing playing', async (path, name) => {
    renderWithApp(<AppRoutes />, path)
    await waitFor(() => expect(document.title).toBe(`${name} · Squirmy`))
  })

  it('names a page below the phone width too', async () => {
    const matchMedia = window.matchMedia
    vi.stubGlobal('matchMedia', (query: string) => ({ ...matchMedia(query), matches: query.includes('max-width') }))
    renderWithApp(<AppRoutes />, '/library')
    await waitFor(() => expect(document.title).toBe('Library · Squirmy'))
  })

  it('keeps the playing song from page to page, and names the page once paused', async () => {
    renderWithApp(<AppRoutes />, `/album/${blueHour.id}`, fakeServices().services)
    await userEvent.click(await screen.findByRole('button', { name: 'Play & more' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Play' }))
    await waitFor(() => expect(document.title).toBe('Night Swimming · Mira Vale'))
    await userEvent.click(screen.getByRole('link', { name: 'Library' }))
    await screen.findByRole('heading', { level: 1, name: 'Library' })
    expect(document.title).toBe('Night Swimming · Mira Vale')
    await userEvent.click(screen.getAllByRole('button', { name: 'Pause' })[0]!)
    await waitFor(() => expect(document.title).toBe('Library · Squirmy'))
  })
})
