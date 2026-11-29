import { useEffect, useRef } from 'react'

/** A canvas of a cover's few dozen pixels (`useArtworkPixels`). The browser scales it up smoothly: that is the blur. */
export function ArtworkCanvas({ pixels, className }: { pixels: ImageData; className: string }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const element = canvas.current
    if (!element) return
    element.width = pixels.width
    element.height = pixels.height
    element.getContext('2d')?.putImageData(pixels, 0, 0)
  }, [pixels])
  return <canvas ref={canvas} aria-hidden className={className} />
}
