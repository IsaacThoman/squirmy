import { encode } from 'uqr'
import { describe, expect, it } from 'vitest'
import { srgbLinearLut } from './cover-art.js'
import { guestCodeColors, guestCodeShape } from './guest-code.js'

const links = [
  'http://192.168.1.20:4747/jam/q7Vf2KxW9bTnR4mZc8LpYd3HsJ6gAe1U',
  'https://jam.squirmy.fm/s/a-rather-long-name.music.example.com:8443/q7Vf2KxW9bTnR4mZc8LpYd3HsJ6gAe1U',
]

/** The path's outlines, with each quarter turn as two straight cuts. */
function outlines(path: string): [number, number][][] {
  const shapes: [number, number][][] = []
  let x = 0
  let y = 0
  for (const [, command, rest] of path.matchAll(/([MHVhaz])([^MHVhaz]*)/g)) {
    const values = rest!.trim().split(/\s+/).map(Number)
    if (command === 'z') continue
    if (command === 'M') {
      [x, y] = values as [number, number]
      shapes.push([])
    } else if (command === 'H') x = values[0]!
    else if (command === 'V') y = values[0]!
    else if (command === 'h') x += values[0]!
    else {
      const [radius, , , , sweep, right, down] = values as [number, number, number, number, number, number, number]
      const [cx, cy] = (sweep === 1) === (right * down > 0) ? [x, y + down] : [x + right, y]
      const middle = (from: number, by: number, center: number) => center + (2 * from + by - 2 * center) * Math.SQRT1_2
      shapes.at(-1)!.push([middle(x, right, cx), middle(y, down, cy)])
      expect(Math.abs(right)).toBeCloseTo(radius)
      x += right
      y += down
    }
    shapes.at(-1)!.push([x, y])
  }
  return shapes
}

const filled = (shapes: [number, number][][], x: number, y: number) => shapes.reduce((inside, shape) =>
  shape.reduce((odd, [bx, by], at) => {
    const [ax, ay] = shape.at(at - 1)!
    return (ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax ? !odd : odd
  }, inside), false)

describe.each(['M', 'Q'] as const)('guestCodeShape with %s correction', ecc => {
  it.each(links)('fills the middle of every dark module and no light one: %s', link => {
    const { size, data } = encode(link, { ecc, border: 0 })
    const shape = guestCodeShape(link, ecc)
    expect(shape.size).toBe(size + 8)
    const shapes = outlines(shape.path)
    const wrong: string[] = []
    for (let y = -4; y < size + 4; y++) {
      for (let x = -4; x < size + 4; x++) {
        // The three finders' outermost corners are rounded away.
        const corner = [[0, 0], [size - 7, 0], [0, size - 7]].some(([left, top]) => (x === left || x === left! + 6) && (y === top || y === top! + 6))
        if (!corner && filled(shapes, x + 4.5, y + 4.5) !== Boolean(data[y]?.[x])) wrong.push(`${x},${y}`)
      }
    }
    expect(wrong).toEqual([])
  })
})

describe('guestCodeColors', () => {
  const luminance = (hex: string) => [0.2126, 0.7152, 0.0722].reduce((sum, weight, at) => sum + weight * srgbLinearLut[parseInt(hex.slice(1 + at * 2, 3 + at * 2), 16)]!, 0)

  it('keeps 9:1 between ink and paper for every cover', () => {
    const steps = ['00', '40', '80', 'c0', 'ff']
    for (const r of steps) for (const g of steps) for (const b of steps) {
      const { ink, paper } = guestCodeColors(`#${r}${g}${b}`)
      expect((luminance(paper) + 0.05) / (luminance(ink) + 0.05), `#${r}${g}${b}`).toBeGreaterThan(9)
    }
  })

  it('has colours for a song without a cover', () => {
    expect(guestCodeColors(null)).toEqual({ ink: expect.stringMatching(/^#[0-9a-f]{6}$/), paper: expect.stringMatching(/^#[0-9a-f]{6}$/) })
  })
})
