import { EqualizerProfileInput } from '@squirmy/contracts'
import { describe, expect, it } from 'vitest'
import {
  autoEqCount, autoEqSourceLabel, autoEqToProfileInput, getAutoEqEntry, searchAutoEq, suggestAutoEqForOutput,
} from './index.js'

describe('AutoEq catalog', () => {
  it('ships the full AutoEq parametric database and validates converted profile inputs', () => {
    expect(autoEqCount()).toBeGreaterThan(8000)
    const featured = searchAutoEq('')
    expect(featured.length).toBeGreaterThan(5)
    for (const entry of featured.slice(0, 10)) {
      const input = autoEqToProfileInput(entry)
      expect(EqualizerProfileInput.parse(input)).toEqual(input)
      expect(getAutoEqEntry(entry.id)).toEqual(entry)
    }
  })

  it('matches compact model names, filters by form factor and ranks trusted measurement rigs first', () => {
    const hd650 = searchAutoEq('hd650', { form: 'over-ear' })
    expect(hd650.length).toBeGreaterThan(0)
    expect(hd650[0]!.name).toMatch(/HD 650/i)
    expect(hd650[0]!.source).toBe('oratory1990')
    expect(hd650.every(entry => entry.form === 'over-ear')).toBe(true)

    const iems = searchAutoEq('airpods pro', { form: 'in-ear' })
    expect(iems.length).toBeGreaterThan(0)
    expect(iems[0]!.name).toMatch(/AirPods Pro/i)
    expect(autoEqSourceLabel(iems[0]!)).toContain('in-ear')
  })

  it('suggests matching headphones from OS Bluetooth and USB output labels', () => {
    const airpods = suggestAutoEqForOutput('Isaac’s AirPods Pro (Bluetooth)')
    expect(airpods.matches.length).toBeGreaterThan(0)
    expect(airpods.matches[0]!.name).toMatch(/AirPods Pro/i)

    const sony = suggestAutoEqForOutput('WH-1000XM5 Stereo')
    expect(sony.matches.length).toBeGreaterThan(0)
    expect(sony.matches[0]!.name).toMatch(/WH-1000XM5/i)

    expect(suggestAutoEqForOutput('MacBook Pro Speakers').matches).toEqual([])
    expect(suggestAutoEqForOutput('Headphones').matches).toEqual([])
  })
})
