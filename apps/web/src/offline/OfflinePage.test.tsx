import { onlineManager } from '@tanstack/react-query'
import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Suspense, useState } from 'react'
import { Link, MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AppRoutes } from '@/App'
import { ErrorBoundary } from '@/components/layout/ErrorBoundary'
import { LazyDialog } from '@/components/layout/LazyDialog'
import { track } from '@/fixtures/catalog'
import { lazy } from '@/lib/lazy'
import { RealtimeContext, type Realtime } from '@/realtime/realtime-context'
import { renderWithApp } from '@/test/render'
import { PageFailure } from './OfflinePage'

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })
afterEach(() => {
  vi.restoreAllMocks()
  onlineManager.setOnline(true)
})

function connection(online: boolean) {
  vi.spyOn(Navigator.prototype, 'onLine', 'get').mockReturnValue(online)
  act(() => { fireEvent(window, new Event(online ? 'online' : 'offline')) })
}

const missing = () => Promise.reject(new TypeError('Failed to fetch dynamically imported module: /assets/library.js'))
const Shown = () => <h1>Library</h1>
const realtime = (connected: boolean): Realtime => ({ socket: null, connected, down: !connected, subscribe: () => () => {} })

/** Two pages over one boundary, as in the shell. */
function app(load: () => Promise<{ default: typeof Shown }>) {
  const Part = lazy(load)
  function App({ connected = true }: { connected?: boolean }) {
    const [page, setPage] = useState('library')
    return (
      <MemoryRouter>
        <RealtimeContext value={realtime(connected)}>
          <button onClick={() => setPage(page === 'library' ? 'other' : 'library')}>Move</button>
          <ErrorBoundary resetKey={page} fallback={props => <PageFailure {...props} />}>
            <Suspense fallback="Loading">{page === 'library' ? <Part /> : <h1>Other</h1>}</Suspense>
          </ErrorBoundary>
        </RealtimeContext>
      </MemoryRouter>
    )
  }
  return App
}

it('says the page needs a connection, and opens it when the browser is back online', async () => {
  const load = vi.fn<() => Promise<{ default: typeof Shown }>>().mockImplementation(missing)
  const App = app(load)
  connection(false)
  render(<App />)
  expect(await screen.findByRole('heading', { level: 1, name: 'This page needs a connection' })).toBeInTheDocument()
  load.mockResolvedValue({ default: Shown })
  connection(true)
  expect(await screen.findByRole('heading', { name: 'Library' })).toBeInTheDocument()
})

it('opens the page when the server is back, though the browser never went offline', async () => {
  const load = vi.fn<() => Promise<{ default: typeof Shown }>>().mockImplementation(missing)
  const App = app(load)
  const { rerender } = render(<App connected={false} />)
  expect(await screen.findByRole('heading', { name: 'This page needs a connection' })).toBeInTheDocument()
  load.mockResolvedValue({ default: Shown })
  rerender(<App connected />)
  expect(await screen.findByRole('heading', { name: 'Library' })).toBeInTheDocument()
})

it('asks for a page that failed again when it is opened again', async () => {
  const load = vi.fn<() => Promise<{ default: typeof Shown }>>().mockImplementationOnce(missing).mockResolvedValue({ default: Shown })
  const App = app(load)
  render(<App />)
  // Connected, so a file that is gone means a new version.
  expect(await screen.findByRole('button', { name: 'Reload' })).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Move' }))
  expect(screen.getByRole('heading', { name: 'Other' })).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Move' }))
  expect(await screen.findByRole('heading', { name: 'Library' })).toBeInTheDocument()
})

it('says an album never loaded needs a connection instead of loading forever', async () => {
  renderWithApp(<><AppRoutes /><Link to={`/album/${track('amber').album!.id}`}>Open album</Link></>, '/downloads')
  await screen.findByRole('heading', { name: 'Downloads' })
  connection(false)
  await userEvent.click(screen.getByRole('link', { name: 'Open album' }))
  expect(await screen.findByRole('heading', { level: 1, name: 'This page needs a connection' })).toBeInTheDocument()
})

it('retries a failed LazyDialog only when reopened, not when closed', async () => {
  const load = vi.fn<() => Promise<{ default: typeof Shown }>>().mockImplementationOnce(missing).mockResolvedValue({ default: Shown })
  const Part = lazy(load)
  function Host({ open }: { open: boolean }) {
    return (
      <LazyDialog open={open} onClose={() => {}} title="Dialog">
        <Part />
      </LazyDialog>
    )
  }
  const { rerender } = render(<Host open />)
  expect(await screen.findByRole('button', { name: 'Reload' })).toBeInTheDocument()
  expect(load).toHaveBeenCalledTimes(1)
  rerender(<Host open={false} />)
  expect(load).toHaveBeenCalledTimes(1)
  rerender(<Host open />)
  expect(await screen.findByRole('heading', { name: 'Library' })).toBeInTheDocument()
  expect(load).toHaveBeenCalledTimes(2)
})
