import type { Artwork } from '@squirmy/contracts'
import { act, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Cover } from './Cover'
import { PlaylistCover } from './CollectionArt'

const first: Artwork = { id: '00000000-0000-4000-8900-000000000101', color: '#344763', thumbhash: null }
const second: Artwork = { id: '00000000-0000-4000-8900-000000000102', color: '#5a342a', thumbhash: null }
const warm2x: Artwork = { id: '00000000-0000-4000-8900-000000000103', color: '#2a4a3c', thumbhash: null }
const alternating: Artwork = { id: '00000000-0000-4000-8900-000000000104', color: '#4a3c2a', thumbhash: null }
const failing: Artwork = { id: '00000000-0000-4000-8900-000000000105', color: '#3c2a4a', thumbhash: null }
const url = (artwork: Artwork, size: number) => `/art/${artwork.id}/${size}`
const images = (container: HTMLElement) => [...container.querySelectorAll('img')].map(image => image.getAttribute('src'))

function loadAs(image: HTMLImageElement, currentSrc: string) {
  Object.defineProperty(image, 'currentSrc', { value: currentSrc, configurable: true })
  fireEvent.load(image)
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('Cover with crossfade', () => {
  it('requests anonymous external art and retries display-only art once without ever sending a referrer', () => {
    const { container } = render(<Cover artwork={first} artUrl={() => 'https://music.example.com/cover'} />)
    const initial = container.querySelector('img')!
    expect(initial).toHaveAttribute('crossorigin', 'anonymous')
    expect(initial).toHaveAttribute('referrerpolicy', 'no-referrer')
    fireEvent.error(initial)
    const alternate = container.querySelector('img')!
    expect(alternate).not.toHaveAttribute('crossorigin')
    expect(alternate).toHaveAttribute('referrerpolicy', 'no-referrer')
    fireEvent.error(alternate)
    expect(images(container)).toEqual([])
  })

  it('releases the previous cover when the next song has no artwork', () => {
    const { container, rerender } = render(<Cover artwork={first} artUrl={url} size={96} crossfade />)
    fireEvent.load(container.querySelector('img')!)
    rerender(<Cover artwork={null} artUrl={url} size={96} crossfade />)
    act(() => vi.advanceTimersByTime(360))
    expect(images(container)).toEqual([])
  })

  it('keeps the cover before until the new one has loaded and faded up over it', () => {
    const { container, rerender } = render(<Cover artwork={first} artUrl={url} size={96} crossfade />)
    fireEvent.load(container.querySelector('img')!)
    rerender(<Cover artwork={second} artUrl={url} size={96} crossfade />)
    // The new cover loads over the old one, which stays on screen meanwhile.
    expect(images(container)).toEqual([url(first, 96), url(second, 96)])
    act(() => vi.advanceTimersByTime(2000))
    expect(images(container)).toEqual([url(first, 96), url(second, 96)])
    fireEvent.load(container.querySelectorAll('img')[1]!)
    act(() => vi.advanceTimersByTime(359))
    expect(images(container)).toHaveLength(2)
    act(() => vi.advanceTimersByTime(1))
    expect(images(container)).toEqual([url(second, 96)])
  })

  it('swaps at once without it, over the new cover\'s placeholder', () => {
    const { container, rerender } = render(<Cover artwork={first} artUrl={url} size={96} />)
    fireEvent.load(container.querySelector('img')!)
    rerender(<Cover artwork={second} artUrl={url} size={96} />)
    expect(images(container)).toEqual([url(second, 96)])
  })

  it('still crossfades over the previous cover when the incoming artwork is already warm', () => {
    // Pre-warm `second` at 2x.
    const warmup = render(<Cover artwork={second} artUrl={url} size={96} />)
    loadAs(warmup.container.querySelector('img')!, `${window.location.origin}${url(second, 160)}`)
    warmup.unmount()

    const { container, rerender } = render(<Cover artwork={first} artUrl={url} size={96} crossfade />)
    fireEvent.load(container.querySelector('img')!)
    rerender(<Cover artwork={second} artUrl={url} size={96} crossfade />)
    const imgs = container.querySelectorAll('img')
    expect(imgs).toHaveLength(2)
    expect(imgs[1]).toHaveClass('opacity-0')
    loadAs(imgs[1]!, `${window.location.origin}${url(second, 160)}`)
    expect(imgs[1]).toHaveClass('opacity-100')
    act(() => vi.advanceTimersByTime(360))
    expect(images(container)).toEqual([url(second, 96)])
  })
})

describe('Cover HiDPI sizing', () => {
  it('steps up one bucket for 2x srcset instead of jumping thumbnails to 300px', () => {
    const thumb = render(<Cover artwork={first} artUrl={url} size={96} />)
    expect(thumb.container.querySelector('img')).toHaveAttribute('srcset', `${url(first, 96)} 1x, ${url(first, 160)} 2x`)
    thumb.unmount()

    const card = render(<Cover artwork={first} artUrl={url} size={160} />)
    expect(card.container.querySelector('img')).toHaveAttribute('srcset', `${url(first, 160)} 1x, ${url(first, 300)} 2x`)
    card.unmount()

    const header = render(<Cover artwork={first} artUrl={url} size={300} />)
    expect(header.container.querySelector('img')).toHaveAttribute('srcset', `${url(first, 300)} 1x, ${url(first, 600)} 2x`)
    header.unmount()
  })

  it('requests halved artwork buckets for 4-tile PlaylistCover mosaics', () => {
    const mosaic = render(<PlaylistCover artworks={[first, second, warm2x, alternating]} name="Mix" size={160} />)
    const imgs = [...mosaic.container.querySelectorAll('img')]
    expect(imgs).toHaveLength(4)
    for (const img of imgs) {
      expect(img.getAttribute('src')).toContain('/96.webp')
      expect(img.getAttribute('srcset')).toContain('/160.webp 2x')
    }
    mosaic.unmount()
  })
})

describe('Cover warm rendition reuse', () => {
  it('paints immediately on a warm 2x srcset without replaying the fade, while keeping cold overlapping sizes loading', () => {
    const firstMount = render(<Cover artwork={warm2x} artUrl={url} size={96} />)
    const firstImg = firstMount.container.querySelector('img')!
    expect(firstImg).toHaveClass('opacity-0')
    // Browser selected the 2x candidate (160) for size=96.
    loadAs(firstImg, `${window.location.origin}${url(warm2x, 160)}`)
    expect(firstImg).toHaveClass('opacity-100')
    firstMount.unmount()

    // Remounting size=96 starts immediately loaded without waiting for onLoad.
    const secondMount = render(<Cover artwork={warm2x} artUrl={url} size={96} />)
    expect(secondMount.container.querySelector('img')).toHaveClass('opacity-100')
    secondMount.unmount()

    // Mounting size=160 (srcSet: 160 1x, 300 2x) must NOT falsely assume loaded just because 160 loaded for size=96.
    const overlapMount = render(<Cover artwork={warm2x} artUrl={url} size={160} />)
    expect(overlapMount.container.querySelector('img')).toHaveClass('opacity-0')
    overlapMount.unmount()
  })

  it('does not replay the fade when alternating between warm thumbnail and large sizes', () => {
    const view = render(<Cover artwork={alternating} artUrl={url} size={96} />)
    loadAs(view.container.querySelector('img')!, `${window.location.origin}${url(alternating, 160)}`)
    expect(view.container.querySelector('img')).toHaveClass('opacity-100')

    // First time at large size (600) is cold and fades in over the thumbnail placeholder.
    view.rerender(<Cover artwork={alternating} artUrl={url} size={600} />)
    const largeImg = view.container.querySelector('img')!
    expect(largeImg).toHaveClass('opacity-0')
    loadAs(largeImg, `${window.location.origin}${url(alternating, 1200)}`)
    expect(largeImg).toHaveClass('opacity-100')

    // Alternating back to 96 and 600 paints immediately both ways.
    view.rerender(<Cover artwork={alternating} artUrl={url} size={96} />)
    expect(view.container.querySelector('img')).toHaveClass('opacity-100')

    view.rerender(<Cover artwork={alternating} artUrl={url} size={600} />)
    expect(view.container.querySelector('img')).toHaveClass('opacity-100')
    view.unmount()
  })

  it('falls back on error and clears the warm cache for that failed rendition', () => {
    const firstMount = render(<Cover artwork={failing} artUrl={url} size={96} />)
    loadAs(firstMount.container.querySelector('img')!, `${window.location.origin}${url(failing, 160)}`)
    firstMount.unmount()

    const secondMount = render(<Cover artwork={failing} artUrl={url} size={96} />)
    const img = secondMount.container.querySelector('img')!
    expect(img).toHaveClass('opacity-100')
    fireEvent.error(img)
    expect(secondMount.container.querySelector('img')).toBeNull()
    secondMount.unmount()

    // Subsequent mount retries in loading state instead of staying falsely warm.
    const thirdMount = render(<Cover artwork={failing} artUrl={url} size={96} />)
    expect(thirdMount.container.querySelector('img')).toHaveClass('opacity-0')
    thirdMount.unmount()
  })
})
