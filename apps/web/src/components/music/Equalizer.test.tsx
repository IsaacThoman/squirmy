import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Equalizer } from './Equalizer'

const bars = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('[data-slot="equalizer-bar"]')]

describe('Equalizer', () => {
  it('bounces four bars out of step while playing, only where motion is welcome', () => {
    const { container } = render(<Equalizer playing />)
    expect(screen.getByRole('img', { name: 'Playing' })).toBeInTheDocument()
    expect(bars(container)).toHaveLength(4)
    for (const bar of bars(container)) expect(bar).toHaveClass('motion-safe:equalizer-bar')
    expect(new Set(bars(container).map(bar => bar.style.animationDuration)).size).toBe(4)
  })

  it('stands still at uneven heights while paused', () => {
    const { container } = render(<Equalizer playing={false} />)
    expect(screen.getByRole('img', { name: 'Paused' })).toBeInTheDocument()
    for (const bar of bars(container)) expect(bar).not.toHaveClass('motion-safe:equalizer-bar')
    expect(new Set(bars(container).map(bar => bar.style.transform)).size).toBe(4)
  })
})
