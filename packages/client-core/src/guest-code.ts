import { encode } from 'uqr'
import { backdropColor } from './backdrop.js'

/**
 * The QR code guests scan from a big screen, drawn alike on the web and Apple TV. It has a
 * subpath of its own, so the encoder loads only where a code can show.
 */

/** Clear modules on every side, inside the code's own square. A scanner needs them to find it. */
const quietZone = 4

/** `size` modules square, quiet zone included; `path` fills by the even-odd rule. */
export type GuestCodeShape = { size: number; path: string }

/** The link as one SVG path: modules joined to their neighbours, with the corners rounded where they end. */
export function guestCodeShape(url: string, ecc: 'M' | 'Q' = 'M'): GuestCodeShape {
  const { size, data } = encode(url, { ecc, border: 0 })
  const inFinder = (x: number, y: number) => (y < 7 && (x < 7 || x >= size - 7)) || (y >= size - 7 && x < 7)
  const dark = (x: number, y: number) => Boolean(data[y]?.[x]) && !inFinder(x, y)
  let path = ''
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const left = x + quietZone
      const top = y + quietZone
      const above = dark(x, y - 1)
      const below = dark(x, y + 1)
      const before = dark(x - 1, y)
      const after = dark(x + 1, y)
      if (dark(x, y)) {
        path += roundedSquare(left, top, 1, [
          above || before ? 0 : 0.5, above || after ? 0 : 0.5, below || after ? 0 : 0.5, below || before ? 0 : 0.5,
        ])
      } else if (!inFinder(x, y)) {
        // Fill the inner corner where two dark modules meet around a light one.
        if (above && before) path += innerCorner(left, top, 1, 1)
        if (above && after) path += innerCorner(left + 1, top, -1, 1)
        if (below && after) path += innerCorner(left + 1, top + 1, -1, -1)
        if (below && before) path += innerCorner(left, top + 1, 1, -1)
      }
    }
  }
  for (const [x, y] of [[0, 0], [size - 7, 0], [0, size - 7]] as const) {
    path += [[7, 2.1], [5, 1.1], [3, 1]].map(([side, radius], ring) =>
      roundedSquare(x + quietZone + ring, y + quietZone + ring, side!, [radius!, radius!, radius!, radius!])).join('')
  }
  return { size: size + quietZone * 2, path }
}

/** Clockwise from the top left, as are its radii. */
function roundedSquare(x: number, y: number, side: number, [a, b, c, d]: readonly [number, number, number, number]): string {
  const corner = (radius: number, dx: number, dy: number) => (radius ? `a${radius} ${radius} 0 0 1 ${dx * radius} ${dy * radius}` : '')
  return `M${x + a} ${y}H${x + side - b}${corner(b, 1, 1)}V${y + side - c}${corner(c, -1, 1)}H${x + d}${corner(d, -1, -1)}V${y + a}${corner(a, 1, -1)}z`
}

function innerCorner(x: number, y: number, right: 1 | -1, down: 1 | -1): string {
  const reach = 0.28
  return `M${x} ${y}h${right * reach}a${reach} ${reach} 0 0 ${right === down ? 0 : 1} ${-right * reach} ${down * reach}z`
}

/**
 * The code in the playing cover's colour: its dark backdrop's (`backdropColor`) as ink, on paper
 * with a trace of it. That backdrop is held dark enough that the two keep 9:1 for any cover.
 */
export function guestCodeColors(color: string | null | undefined): { ink: string; paper: string } {
  const ink = backdropColor(color ?? '', 'dark')
  const paper = [1, 3, 5].map(at => Math.round(255 - (255 - parseInt(ink.slice(at, at + 2), 16)) * 0.07))
  return { ink, paper: `#${paper.map(channel => channel.toString(16).padStart(2, '0')).join('')}` }
}
