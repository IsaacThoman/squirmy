import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { documentTitle, useDocumentTitle, usePageTitle } from './document-title'

const song = { title: 'Low Tide', artistCredit: 'Lune Park' }

describe('the tab title', () => {
  afterEach(() => vi.restoreAllMocks())

  it('names the song while it plays, whatever the page', () => {
    expect(documentTitle('Nothing here', song, true)).toBe('Low Tide · Lune Park')
    expect(documentTitle(null, song, true)).toBe('Low Tide · Lune Park')
  })

  it('names the page over a paused song, when the page has a name of its own', () => {
    expect(documentTitle('Nothing here', song, false)).toBe('Nothing here · Squirmy')
    expect(documentTitle(null, song, false)).toBe('Low Tide · Lune Park')
  })

  it('is Squirmy with nothing else to say', () => {
    expect(documentTitle(null, null, false)).toBe('Squirmy')
    expect(documentTitle('Page did not load', null, true)).toBe('Page did not load · Squirmy')
  })

  it('refreshes only the latest title on history traversal and stops on unmount', () => {
    const { rerender, unmount } = renderHook((playing: boolean) => {
      usePageTitle('On this server')
      useDocumentTitle(song, playing)
    }, { initialProps: true })
    // Chromium ignores a same-value write even if the tab label went stale.
    const write = vi.spyOn(Document.prototype, 'title', 'set')
    window.dispatchEvent(new PopStateEvent('popstate'))
    expect(write.mock.calls).toEqual([[''], ['Low Tide · Lune Park']])

    rerender(false)
    write.mockClear()
    window.dispatchEvent(new PopStateEvent('popstate'))
    expect(write.mock.calls).toEqual([[''], ['On this server · Squirmy']])

    unmount()
    write.mockClear()
    window.dispatchEvent(new PopStateEvent('popstate'))
    expect(write).not.toHaveBeenCalled()
  })
})
