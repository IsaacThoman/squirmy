import { fireEvent, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Link } from 'react-router'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { AppRoutes } from '@/App'
import { renderWithApp } from '@/test/render'

vi.mock('./ShortcutsDialog', () => { throw new TypeError('Failed to fetch dynamically imported module') })
vi.mock('./PlaylistDialog', () => { throw new TypeError('Failed to fetch dynamically imported module') })
vi.mock('@/components/player/PopOutPlayer', () => { throw new TypeError('Failed to fetch dynamically imported module') })

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  onlineManager.setOnline(true)
})

async function shell() {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  renderWithApp(<><AppRoutes /><Link to="/downloads">Open downloads</Link></>)
  await screen.findByRole('heading', { name: 'Listen now' })
  return screen.getByRole('region', { name: 'Player' })
}

it('keeps the player mounted when the shortcuts chunk fails and can open Downloads offline', async () => {
  const player = await shell()
  vi.spyOn(Navigator.prototype, 'onLine', 'get').mockReturnValue(false)
  fireEvent(window, new Event('offline'))
  await userEvent.keyboard('?')
  const dialog = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })
  expect(within(dialog).getByRole('button', { name: 'Reload' })).toBeInTheDocument()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
  await userEvent.click(screen.getByRole('link', { name: 'Open downloads' }))

  expect(await screen.findByRole('heading', { name: 'Downloads' })).toBeInTheDocument()
  expect(screen.getByText(/Offline storage requires a supported browser/)).toBeInTheDocument()
  expect(screen.getByRole('region', { name: 'Player' })).toBe(player)
})

it('contains a failed playlist chunk inside the dialog opened by the library provider', async () => {
  const player = await shell()
  await userEvent.click(screen.getByRole('button', { name: 'New playlist or mix' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Playlist' }))
  const dialog = await screen.findByRole('dialog', { name: 'New playlist' })
  expect(within(dialog).getByRole('button', { name: 'Reload' })).toBeInTheDocument()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
  expect(screen.getByRole('region', { name: 'Player' })).toBe(player)
})

it('shows a failed pop-out chunk in the separate window without unmounting the main player', async () => {
  const frame = document.createElement('iframe')
  document.body.append(frame)
  onTestFinished(() => frame.remove())
  const target = frame.contentWindow!
  vi.stubGlobal('documentPictureInPicture', { window: null, requestWindow: async () => target })
  const player = await shell()
  await userEvent.keyboard('{Control>}k{/Control}')
  await userEvent.type(await screen.findByRole('combobox', { name: 'Search' }), 'pop out')
  await userEvent.click(await screen.findByRole('option', { name: 'Pop out player' }))

  expect(await within(target.document.body).findByRole('button', { name: 'Reload' })).toBeInTheDocument()
  expect(screen.getByRole('region', { name: 'Player' })).toBe(player)
})
import { onlineManager } from '@tanstack/react-query'
