import { registerExternalArtwork } from '@squirmy/client-core'
import { act, render, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setArtworkBackground } from '@/lib/appearance'
import { AmbientArtwork } from '@/components/player/AmbientArtwork'
import { usePreloadNextArtwork } from '@/components/player/use-next-artwork'
import { ArtistHeader } from '@/components/views/ArtistView'
import { ArtworkBackdrop } from './ArtworkBackdrop'
import { Cover } from './Cover'

const artwork = { id: '00000000-0000-8000-a000-000000000001', color: null, thumbhash: null }
let release: (() => void) | undefined
const requests: { url: string; cors?: string; referrer?: string; image: ImageStub }[] = []
class ImageStub {
  crossOrigin?: string
  referrerPolicy?: string
  onload: (() => void) | null = null
  set src(url: string) {
    // The mode is fixed at request time. Setting crossOrigin after src is too late.
    requests.push({ url, cors: this.crossOrigin, referrer: this.referrerPolicy, image: this })
  }
}

const paint = vi.fn()
beforeEach(() => {
  requests.length = 0
  paint.mockClear()
  vi.stubGlobal('Image', ImageStub)
  vi.stubGlobal('ImageData', class {
    data: Uint8ClampedArray
    width: number
    height: number
    constructor(data: Uint8ClampedArray, width: number, height: number) {
      this.data = data
      this.width = width
      this.height = height
    }
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
    let readable = false
    return {
      drawImage: (image: ImageStub) => { readable = requests.some(r => r.image === image && r.cors === 'anonymous') },
      getImageData: (_x: number, _y: number, width: number, height: number) => {
        if (!readable) throw new DOMException('Tainted canvas', 'SecurityError')
        const data = new Uint8ClampedArray(width * height * 4)
        for (let i = 0; i < width * height; i++) {
          data.set(i % width < width / 2 ? [250, 10, 30, 255] : [10, 25, 240, 255], i * 4)
        }
        return { width, height, data }
      },
      putImageData: paint,
    } as unknown as CanvasRenderingContext2D
  })
})

afterEach(() => {
  release?.()
  release = undefined
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('external artwork without a ThumbHash', () => {
  it('samples just one color in Solid and removes the page and player layers in Off', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    release = registerExternalArtwork('', { artwork: () => 'https://music.test/cover' })
    setArtworkBackground('solid')
    try {
      const view = render(<>
        <ArtworkBackdrop artwork={artwork} appearance="dark" />
        <AmbientArtwork artwork={{ ...artwork, color: '#6688ff' }} appearance="dark" playing />
      </>)
      expect(requests).toHaveLength(1)
      const layer = view.container.querySelector<HTMLElement>('.backdrop-layer')!
      const fallback = layer.style.backgroundColor
      act(() => requests[0]!.image.onload!())
      expect(layer.style.backgroundColor).not.toBe(fallback)
      expect(view.container.querySelectorAll('.backdrop-layer')).toHaveLength(2)
      expect(view.container.querySelector('canvas')).toBeNull()
      act(() => setArtworkBackground('off'))
      expect(view.container.querySelector('.backdrop')).toBeNull()
      expect(requests).toHaveLength(1)
      view.unmount()
    } finally {
      act(() => setArtworkBackground('blurred'))
    }
  })

  it.each([
    'https://music.test/rest/getCoverArt.view?apiKey=fixture&id=record&size=',
    'https://music.test/Items/record/Images/Primary?tag=cover&maxWidth=',
  ])('draws both page and Now Playing backgrounds from a readable image at %s', url => {
    release = registerExternalArtwork('', { artwork: (_, size) => url + size })
    const page = render(<><Cover artwork={artwork} /><ArtworkBackdrop artwork={artwork} appearance="dark" /></>)
    expect(page.container.querySelector('img')?.src).toBe(url + '300')
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ url: url + '96', cors: 'anonymous', referrer: 'no-referrer' })
    act(() => requests[0]!.image.onload!())
    expect(page.container.querySelector('.backdrop-still')).toBeInTheDocument()
    const pixels = paint.mock.calls[0]![0].data as Uint8ClampedArray
    expect(pixels[0]).toBeGreaterThan(pixels[2]!)
    expect(pixels.at(-4)!).toBeLessThan(pixels.at(-2)!)
    expect(pixels[0]).toBeLessThan(250)
    const player = render(<AmbientArtwork artwork={artwork} appearance="dark" playing />)
    player.rerender(<AmbientArtwork artwork={{ ...artwork }} appearance="dark" playing={false} />)
    expect(requests).toHaveLength(2)
    act(() => requests[1]!.image.onload!())
    expect(player.container.querySelectorAll('.backdrop-turn')).toHaveLength(2)
    expect(paint).toHaveBeenCalledTimes(3)
    player.rerender(<AmbientArtwork artwork={artwork} appearance="light" playing />)
    expect(requests).toHaveLength(2)
    expect(paint.mock.calls[3]![0].data[1]).toBeGreaterThan(pixels[1]!)
  })

  it('tints an artist header from its portrait only when the server omitted the color', () => {
    const artist = { id: 'artist', name: 'Test', mbid: null, image: artwork, inLibrary: true, blocked: false }
    release = registerExternalArtwork('', { artwork: () => 'https://music.test/portrait' })
    const page = render(<ArtistHeader artist={{ ...artist, image: { ...artwork, color: '#0000ff' } }} />)
    expect(requests).toHaveLength(0)
    page.rerender(<ArtistHeader artist={artist} />)
    expect(requests).toHaveLength(1)
    act(() => requests[0]!.image.onload!())
    const header = page.container.querySelector('header')!
    expect(header).toHaveClass('album-tint')
    expect(header.style.getPropertyValue('--tint')).toMatch(/^#[a-f0-9]{6}$/)
    page.rerender(<ArtistHeader artist={{ ...artist, image: null }} />)
    expect(header).not.toHaveClass('album-tint')
  })

  it('preloads both player sizes with the same request policy as a visible external cover', () => {
    release = registerExternalArtwork('', { artwork: (_, size) => 'https://music.test/' + size })
    renderHook(() => usePreloadNextArtwork({
      current: null, manual: [], queue: [{ track: { album: { artwork } } } as never], autoplayQueue: [],
    }, true))
    expect(requests).toMatchObject([
      { url: 'https://music.test/96', cors: 'anonymous', referrer: 'no-referrer' },
      { url: 'https://music.test/1200', cors: 'anonymous', referrer: 'no-referrer' },
    ])
  })

  it('drops late image loads and skips unresolved artwork in the player and preloader', () => {
    release = registerExternalArtwork('', { artwork: () => 'https://music.test/cover' })
    const page = render(<ArtworkBackdrop artwork={artwork} appearance="light" />)
    expect(requests).toHaveLength(1)
    release()
    page.rerender(<ArtworkBackdrop artwork={{ ...artwork }} appearance="light" />)
    expect(requests[0]!.image.onload).toBeNull()
    renderHook(() => usePreloadNextArtwork({
      current: null, manual: [], queue: [{ track: { album: { artwork } } } as never], autoplayQueue: [],
    }, true))
    expect(requests).toHaveLength(1)
    expect(page.container.querySelector('canvas')).toBeNull()
  })
})
