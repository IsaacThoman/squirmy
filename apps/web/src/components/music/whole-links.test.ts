import { expect, it, onTestFinished, vi } from 'vitest'
import { observeWholeLinks } from './whole-links'

it('skips artists below the second line until the credit fits again', () => {
  let resize!: (entries: ResizeObserverEntry[]) => void
  class LinkObserver extends ResizeObserver {
    constructor(callback: ResizeObserverCallback) {
      super(callback)
      resize = entries => callback(entries, this)
    }
  }
  vi.stubGlobal('ResizeObserver', LinkObserver)
  onTestFinished(() => { vi.unstubAllGlobals() })

  const credit = document.createElement('p')
  let height = 40
  Object.defineProperties(credit, {
    clientWidth: { value: 160 }, scrollWidth: { value: 160 },
    clientHeight: { get: () => height }, scrollHeight: { value: 80 },
  })
  credit.getBoundingClientRect = () => new DOMRect(0, 0, 160, height)
  // The third link crosses the clamp. WebKit can report a later, hidden link on line two.
  const links = [0, 20, 20, 20].map((top, index) => {
    const link = document.createElement('a')
    link.href = '/artist/' + index
    link.getBoundingClientRect = () => new DOMRect(0, top, 50, index === 2 ? 40 : 20)
    credit.append(link)
    return link
  })
  const stop = observeWholeLinks([credit], true)
  const measure = () => resize([{ target: credit, contentRect: credit.getBoundingClientRect(), borderBoxSize: [], contentBoxSize: [], devicePixelContentBoxSize: [] }])
  measure()
  expect(links.map(link => link.tabIndex)).toEqual([0, 0, -1, -1])
  height = 80
  measure()
  expect(links.map(link => link.tabIndex)).toEqual([0, 0, 0, 0])
  height = 40
  measure()
  stop?.()
  expect(links.map(link => link.tabIndex)).toEqual([0, 0, 0, 0])
})
