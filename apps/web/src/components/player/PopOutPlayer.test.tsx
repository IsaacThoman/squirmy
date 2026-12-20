import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apiArtUrl, ArtUrlContext } from '@/lib/artwork'
import { renderWithApp } from '@/test/render'
import { canPopOut, usePopOut } from './pop-out'
import { PopOutPlayer } from './PopOutPlayer'

vi.mock('./visualizers/Visualizer', () => ({
  Visualizer: ({ mode }: { mode: number }) => <canvas data-mode={mode} />,
}))

/** A window to draw into, as the browser's Picture-in-Picture window would be: an iframe's. */
function pictureInPicture() {
  const frame = document.createElement('iframe')
  document.body.append(frame)
  const target = frame.contentWindow!
  const requestWindow = vi.fn(async () => target)
  Object.defineProperty(window, 'documentPictureInPicture', { configurable: true, value: { requestWindow, window: null } })
  return { target, requestWindow, frame }
}

function Harness() {
  const popOut = usePopOut()
  return (
    <>
      <button type="button" onClick={popOut.toggle}>{popOut.popped ? 'Close pop-out player' : 'Pop out player'}</button>
      {popOut.popped && <PopOutPlayer target={popOut.popped} />}
    </>
  )
}

afterEach(() => {
  localStorage.removeItem('squirmy.visualizer.scope')
  Reflect.deleteProperty(window, 'documentPictureInPicture')
  Reflect.deleteProperty(navigator, 'serviceWorker')
  document.head.querySelector('#test-theme')?.remove()
  document.documentElement.className = ''
})

describe('the pop-out player', () => {
  it('is offered only where the browser has Document Picture-in-Picture', () => {
    expect(canPopOut()).toBe(false)
    pictureInPicture()
    expect(canPopOut()).toBe(true)
  })

  it('draws the song and its controls in its own window, with the page’s styles and appearance', async () => {
    const { target, requestWindow } = pictureInPicture()
    const theme = document.createElement('style')
    theme.id = 'test-theme'
    theme.textContent = ':root { --primary: red; }'
    document.head.append(theme)
    document.documentElement.className = 'dark'
    renderWithApp(<Harness />)
    await userEvent.click(screen.getByRole('button', { name: 'Pop out player' }))
    expect(requestWindow).toHaveBeenCalledOnce()
    const popped = within(target.document.body)
    // The fixture session plays Night Swimming.
    expect(await popped.findByText('Night Swimming')).toBeInTheDocument()
    expect(target.document.title).toMatch(/^Night Swimming · /)
    expect(target.document.head.querySelector('style')?.textContent).toContain('--primary: red')
    expect(target.document.documentElement).toHaveClass('dark')

    // It follows a change of appearance made in the page.
    act(() => { document.documentElement.className = '' })
    await waitFor(() => expect(target.document.documentElement).not.toHaveClass('dark'))

    // Its controls are the player's.
    await userEvent.click(popped.getByRole('button', { name: 'Pause' }))
    expect(await popped.findByRole('button', { name: 'Play' })).toBeInTheDocument()
  })

  it('fetches its cover from the server’s route, which the service worker does not need to answer', async () => {
    const { target } = pictureInPicture()
    // The page is under the service worker, so its own covers use the worker's `/art/…` path.
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { controller: {} } })
    renderWithApp(<ArtUrlContext value={apiArtUrl}><Harness /></ArtUrlContext>)
    await userEvent.click(screen.getByRole('button', { name: 'Pop out player' }))
    await within(target.document.body).findByText('Night Swimming')
    const cover = target.document.body.querySelector('img')
    expect(cover?.getAttribute('src')).toMatch(/^\/api\/v1\/art\//)
  })

  it('can replace the cover with Studio Scope in the pop-out window alone', async () => {
    const { target } = pictureInPicture()
    renderWithApp(<Harness />)
    await userEvent.click(screen.getByRole('button', { name: 'Pop out player' }))
    const popped = within(target.document.body)
    fireEvent.click(await popped.findByRole('button', { name: 'Show Studio Scope' }))
    expect(target.document.querySelector('canvas')).toHaveAttribute('data-mode', '2')
    expect(document.querySelector('canvas')).toBeNull()
    expect(target.document.querySelector('img')).toBeNull()
    fireEvent.click(popped.getByRole('button', { name: 'Show album artwork' }))
    expect(target.document.querySelector('canvas')).toBeNull()
    expect(target.document.querySelector('img')).not.toBeNull()
  })

  it('goes when the listener closes its window', async () => {
    const { target } = pictureInPicture()
    renderWithApp(<Harness />)
    await userEvent.click(screen.getByRole('button', { name: 'Pop out player' }))
    expect(await within(target.document.body).findByText('Night Swimming')).toBeInTheDocument()
    act(() => { fireEvent(target, new Event('pagehide')) })
    expect(await screen.findByRole('button', { name: 'Pop out player' })).toBeInTheDocument()
    expect(target.document.body).toBeEmptyDOMElement()
  })
})
