import type { Artwork } from '@squirmy/contracts'
import { render } from '@testing-library/react'
import { useState, type ReactNode } from 'react'
import { describe, expect, it } from 'vitest'
import { PageBackdropContext, usePageBackdrop, type BackdropClaim } from './page-backdrop'

const blue: Artwork = { id: 'blue', color: '#203040', thumbhash: null }
const orange: Artwork = { id: 'orange', color: '#c06020', thumbhash: null }

/** The shell's side: every backdrop it was asked to draw, one per render. */
function Shell({ seen, children }: { seen: (string | null)[]; children: ReactNode }) {
  const [claim, setClaim] = useState<BackdropClaim | null>(null)
  seen.push(claim?.artwork.id ?? null)
  return <PageBackdropContext value={setClaim}>{children}</PageBackdropContext>
}

function Page({ artwork }: { artwork: Artwork | null }) {
  usePageBackdrop(artwork)
  return null
}

describe('usePageBackdrop', () => {
  it('gives the shell the page\'s artwork, and nothing once the page goes', () => {
    const seen: (string | null)[] = []
    const { rerender } = render(<Shell seen={seen}><Page key="album" artwork={blue} /></Shell>)
    expect(seen.at(-1)).toBe('blue')
    rerender(<Shell seen={seen}><Page key="home" artwork={null} /></Shell>)
    expect(seen.at(-1)).toBeNull()
  })

  it('goes from one page\'s cover to the next\'s without the plain page between them', () => {
    const seen: (string | null)[] = []
    const { rerender } = render(<Shell seen={seen}><Page key="one" artwork={blue} /></Shell>)
    const from = seen.length
    // A new page replaces the old one: the old one lets go in the same commit as the new one claims.
    rerender(<Shell seen={seen}><Page key="two" artwork={orange} /></Shell>)
    expect(seen.at(-1)).toBe('orange')
    expect(seen.slice(from)).not.toContain(null)
  })

  it('does nothing outside the shell', () => {
    expect(() => render(<Page artwork={blue} />)).not.toThrow()
  })
})
