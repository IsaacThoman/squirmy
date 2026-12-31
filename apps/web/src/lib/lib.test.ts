import { describe, expect, it, vi } from 'vitest'
import { safeNext } from '@/auth/session'
import { keyIsTaken, letterIsTaken } from '@/player/shortcuts'
import { doubleSize, halfSize } from './artwork'
import { awaitsTrackList } from './catalog'
import { codecsFor } from './codecs'
import { claimTabDevice, deviceName } from './device'
import { formatDate, formatDuration, formatRelative, formatTotalDuration } from './format'
import { activeLine, parseLrc, playerLyrics } from './lyrics'
import { dropIndex, moveItem } from './reorder'

describe('format', () => {
  it('formats durations as the iOS app does', () => {
    expect(formatDuration(225_000)).toBe('3:45')
    expect(formatDuration(3_725_000)).toBe('62:05')
    expect(formatTotalDuration(34 * 60_000)).toBe('34 min')
    expect(formatTotalDuration(72 * 60_000)).toBe('1 hr 12 min')
    expect(formatTotalDuration(120 * 60_000)).toBe('2 hr')
  })

  // `npm test` runs this file again under other time zones (see the web package's test script).
  it('prints calendar dates as written in every time zone', () => {
    expect(formatDate('1994-01-01')).toBe('Jan 1, 1994')
    expect(formatDate('1995-02-06')).toBe('Feb 6, 1995')
    expect(formatDate('1985')).toBe('1985')
    expect(formatDate('1984-09')).toBe('Sep 1984')
  })

  it('prints a timestamp in the local time zone', () => {
    const local = new Date(2026, 10, 21, 23, 30)
    expect(formatDate(local.toISOString())).toBe('Nov 21, 2026')
  })

  it('formats relative times against a fixed now', () => {
    const now = Date.parse('2026-11-20T12:00:00Z')
    expect(formatRelative('2026-11-18T12:00:00Z', now)).toBe('2 days ago')
    expect(formatRelative('2026-11-20T11:59:50Z', now)).toBe('just now')
  })
})

describe('lyrics', () => {
  describe('playerLyrics', () => {
    const found = { trackId: 't', synced: null, plain: 'Kettle on the stove', instrumental: false, source: 'lrclib', lines: [] }
    const pending = { ...found, plain: null, pending: true as const }
    const base = { hasLyrics: null, answer: undefined, kept: undefined, offline: false, failed: false }

    it('loads rather than saying none while the lyrics were never looked up, or are being looked up', () => {
      expect(playerLyrics(base)).toEqual({ lyrics: null, status: 'loading' })
      expect(playerLyrics({ ...base, answer: pending })).toEqual({ lyrics: null, status: 'loading' })
      // The track's summary is not in yet.
      expect(playerLyrics({ ...base, hasLyrics: undefined })).toEqual({ lyrics: null, status: 'loading' })
    })

    it('says none once the server did, and offline without a downloaded copy', () => {
      expect(playerLyrics({ ...base, answer: null }).status).toBe('none')
      expect(playerLyrics({ ...base, answer: { ...found, plain: null, lines: [] } })).toEqual({ lyrics: null, status: 'none' })
      expect(playerLyrics({ ...base, hasLyrics: false }).status).toBe('none')
      expect(playerLyrics({ ...base, hasLyrics: true, offline: true }).status).toBe('none')
    })

    it('shows the answer or the downloaded copy, and a failure as one', () => {
      expect(playerLyrics({ ...base, answer: found })).toEqual({ lyrics: found, status: 'ready' })
      expect(playerLyrics({ ...base, offline: true, kept: found })).toEqual({ lyrics: found, status: 'ready' })
      expect(playerLyrics({ ...base, hasLyrics: true, failed: true }).status).toBe('failed')
    })
  })

  it('parses LRC and finds the line being sung', () => {
    const lines = parseLrc('[00:12.50] Second\n[00:01.00]First\nno stamp\n[01:00.00][01:30.00]Chorus')
    expect(lines.map(line => line.text)).toEqual(['First', 'Second', 'Chorus', 'Chorus'])
    expect(lines[1].startMs).toBe(12_500)
    expect(activeLine(lines, 500)).toBe(-1)
    expect(activeLine(lines, 13_000)).toBe(1)
    expect(activeLine(lines, 95_000)).toBe(3)
  })

  it('follows the offset tag, so a positive offset brings every line earlier', () => {
    const lines = parseLrc('[offset:+1500]\n[00:10.00]Kettle on the stove')
    expect(lines[0].startMs).toBe(8_500)
    expect(activeLine(lines, 9_000)).toBe(0)
  })

  it('uses the last line when several lines start at the playback position', () => {
    const lines = [1, 2, 2, 3].map(startMs => ({ startMs, text: 'Line' }))
    expect(activeLine(lines, 0)).toBe(-1)
    expect(activeLine(lines, 2)).toBe(2)
    expect(activeLine(lines, 4)).toBe(3)
  })
})

describe('reorder', () => {
  it('moves items and clamps drops', () => {
    expect(moveItem(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a'])
    expect(dropIndex(1, 60, 56, 3)).toBe(2)
    expect(dropIndex(1, -500, 56, 3)).toBe(0)
    expect(dropIndex(0, 20, 56, 3)).toBe(0)
  })
})

describe('device', () => {
  it('names browsers after the user agent', () => {
    expect(deviceName('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36')).toBe('Chrome on macOS')
    expect(deviceName('Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0')).toBe('Firefox on Windows')
    expect(deviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1')).toBe('Safari on iPhone')
    expect(deviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/141.0 Mobile/15E148 Safari/604.1')).toBe('Chrome on iPhone')
    expect(deviceName('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36 Edg/141.0')).toBe('Edge on macOS')
  })
})

describe('tab devices', () => {
  it('gives every tab the browser\'s name, with no tab number', async () => {
    const tab = await claimTabDevice()
    expect(tab.device.name).not.toMatch(/\(\d+\)$/)
  })

  it('marks the claim settled, so the player can read it without suspending', async () => {
    const claim = claimTabDevice()
    const tab = await claim
    await Promise.resolve()
    expect(claim).toMatchObject({ status: 'fulfilled', value: tab })
  })

  it('stops looking for a free tab when the browser denies access to Web Locks', async () => {
    const previous = Object.getOwnPropertyDescriptor(navigator, 'locks')
    // Let the second request succeed so a regression fails without looping forever.
    const request = vi.fn(async (name: string, _options: LockOptions, callback: (lock: Lock) => unknown) =>
      callback({ name, mode: 'exclusive' })).mockRejectedValueOnce(new DOMException('Access denied', 'SecurityError'))
    Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true })
    try {
      vi.resetModules()
      const { claimTabDevice: freshClaim, webDevice } = await import('./device')
      const tab = await freshClaim()
      expect(request).toHaveBeenCalledOnce()
      expect(tab).toEqual({ device: webDevice(), slot: 1 })
      expect(await freshClaim()).toBe(tab)
    } finally {
      if (previous) Object.defineProperty(navigator, 'locks', previous)
      else Reflect.deleteProperty(navigator, 'locks')
    }
  })

  it('claims slot 2 immediately without waiting on new tabs, and only waits on reloads', async () => {
    const navSpy = vi.spyOn(performance, 'getEntriesByType')
    const seen: { name: string; options: LockOptions }[] = []
    const held = new Set<string>()
    const locks = {
      request: async (name: string, options: LockOptions, callback: (lock: Lock | null) => unknown) => {
        seen.push({ name, options })
        if (held.has(name)) {
          if (options.ifAvailable) return callback(null)
          throw new DOMException('Timed out', 'TimeoutError')
        }
        held.add(name)
        return callback({ name, mode: 'exclusive' })
      },
    }
    const prevLocks = Object.getOwnPropertyDescriptor(navigator, 'locks')
    Object.defineProperty(navigator, 'locks', { value: locks, configurable: true })
    try {
      // Simulate slot 1 already held by another tab.
      vi.resetModules()
      const { webDevice, claimTabDevice: freshClaim } = await import('./device')
      held.add(`squirmy.device.${webDevice().id}`)
      navSpy.mockReturnValue([{ type: 'navigate' }] as unknown as PerformanceEntryList)
      const secondTab = await freshClaim()
      expect(secondTab.slot).toBe(2)
      expect(seen[0]!.options).toEqual({ ifAvailable: true })

      // On reload, slot 1 requests with an abort signal instead of ifAvailable.
      seen.length = 0
      held.clear()
      held.add(`squirmy.device.${webDevice().id}`)
      vi.resetModules()
      const { claimTabDevice: reloadClaim } = await import('./device')
      navSpy.mockReturnValue([{ type: 'reload' }] as unknown as PerformanceEntryList)
      const reloaded = await reloadClaim()
      expect(reloaded.slot).toBe(2)
      expect(seen[0]!.options).toHaveProperty('signal')
    } finally {
      navSpy.mockRestore()
      if (prevLocks) Object.defineProperty(navigator, 'locks', prevLocks)
      else Reflect.deleteProperty(navigator, 'locks')
    }
  })
})

describe('artwork sizing', () => {
  it('steps up and down one bucket without skipping sizes', () => {
    expect(doubleSize(96)).toBe(160)
    expect(doubleSize(160)).toBe(300)
    expect(doubleSize(300)).toBe(600)
    expect(doubleSize(600)).toBe(1200)
    expect(doubleSize(1200)).toBe(1200)
    expect(halfSize(96)).toBe(96)
    expect(halfSize(160)).toBe(96)
    expect(halfSize(300)).toBe(160)
    expect(halfSize(600)).toBe(300)
    expect(halfSize(1200)).toBe(600)
  })
})

describe('codecs', () => {
  it('lists what the browser says it can play, and Opus only in Ogg', () => {
    const plays = (types: string[]) => ({ canPlayType: (type: string) => (types.includes(type) ? 'maybe' : '') as CanPlayTypeResult })
    expect(codecsFor(plays(['audio/flac', 'audio/mpeg', 'audio/mp4; codecs="mp4a.40.2"', 'audio/webm; codecs="opus"']))).toEqual(['flac', 'mp3', 'aac'])
    expect(codecsFor(plays(['audio/ogg; codecs="opus"', 'audio/ogg; codecs="vorbis"']))).toEqual(['opus', 'vorbis'])
  })
})

describe('keyboard shortcuts', () => {
  const press = (key: string, target: Element, modifiers: Partial<KeyboardEvent> = {}) =>
    keyIsTaken({ key, target, altKey: false, ctrlKey: false, metaKey: false, defaultPrevented: false, ...modifiers })

  it('leave keys to the element that uses them', () => {
    document.body.innerHTML = '<input id="text"><button id="button">Go</button><div role="slider" id="slider"></div><div id="page"><span id="plain">Text</span></div>'
    const element = (id: string) => document.getElementById(id)!
    expect(press(' ', element('plain'))).toBe(false)
    expect(press('ArrowLeft', element('plain'))).toBe(false)
    expect(press(' ', element('text'))).toBe(true)
    expect(press('ArrowLeft', element('text'))).toBe(true)
    expect(press(' ', element('button'))).toBe(true)
    expect(press('ArrowUp', element('button'))).toBe(false)
    expect(press('ArrowRight', element('slider'))).toBe(true)
    expect(press(' ', element('plain'), { metaKey: true })).toBe(true)
  })

  it('leave ↑ and ↓ to a list, and seek with ← and → from a song in it', () => {
    document.body.innerHTML = '<ol><li><button id="song">Play Lucky</button></li></ol><div role="list"><a href="/" id="link">Lucky</a></div>'
    for (const id of ['song', 'link']) {
      const target = document.getElementById(id)!
      for (const key of ['ArrowUp', 'ArrowDown', ' ']) expect(press(key, target), `${id} ${key}`).toBe(true)
      for (const key of ['ArrowLeft', 'ArrowRight']) expect(press(key, target), `${id} ${key}`).toBe(false)
    }
  })

  it('leave the arrows to listboxes, grids and regions with keys of their own', () => {
    document.body.innerHTML = [
      '<div role="listbox"><div role="option" tabindex="0" id="lyric">Line</div></div>',
      '<div role="grid"><div role="row"><div role="gridcell" tabindex="0" id="cell">1</div></div></div>',
      '<div data-own-keys><button id="own">Own</button></div>',
      '<button id="free">Free</button>',
    ].join('')
    const element = (id: string) => document.getElementById(id)!
    for (const id of ['lyric', 'cell', 'own']) {
      expect(press('ArrowDown', element(id)), id).toBe(true)
      expect(press('ArrowLeft', element(id)), id).toBe(true)
    }
    expect(press('ArrowDown', element('free'))).toBe(false)
  })

  it('leave every key to a dialog, but not to Now Playing', () => {
    document.body.innerHTML = '<div role="dialog"><button id="section">Playback</button></div><div role="dialog" data-player-keys><span id="art">Art</span></div>'
    const element = (id: string) => document.getElementById(id)!
    expect(press('ArrowDown', element('section'))).toBe(true)
    expect(press('ArrowDown', element('art'))).toBe(false)
    expect(press(' ', element('art'))).toBe(false)
  })

  it('leave the letter keys to fields, menus and dialogs, but not to full screen’s buttons', () => {
    document.body.innerHTML = [
      '<input id="text">',
      '<div role="menu"><div role="menuitem" id="item">Play next</div></div>',
      '<div role="dialog"><button id="info">Close</button></div>',
      '<div role="dialog" data-player-keys><div data-own-keys><button id="play">Play</button></div></div>',
    ].join('')
    const letter = (target: Element, modifiers: Partial<KeyboardEvent> = {}) =>
      letterIsTaken({ target, altKey: false, ctrlKey: false, metaKey: false, defaultPrevented: false, isComposing: false, ...modifiers })
    const element = (id: string) => document.getElementById(id)!
    for (const id of ['text', 'item', 'info']) expect(letter(element(id)), id).toBe(true)
    expect(letter(element('play'))).toBe(false)
    expect(letter(element('play'), { defaultPrevented: true })).toBe(true)
    expect(letter(element('play'), { ctrlKey: true })).toBe(true)
  })
})

describe('sign-in redirects', () => {
  it('only follow paths inside the app', () => {
    expect(safeNext('/admin/users?tab=1')).toBe('/admin/users?tab=1')
    expect(safeNext('//evil.example')).toBe('/')
    expect(safeNext('https://evil.example')).toBe('/')
    expect(safeNext(null)).toBe('/')
  })

  it('read the path as the browser would, so no trick reaches another origin', () => {
    // Browsers treat a backslash as a slash and drop tabs and newlines, which makes these `//evil.example`.
    for (const next of ['/\\evil.example', '/\\/evil.example', '\\\\evil.example', '/\t/evil.example', '/\n/evil.example', '\n//evil.example', 'javascript:alert(1)', 'https:evil.example']) {
      expect(safeNext(next), JSON.stringify(next)).toBe('/')
    }
    expect(safeNext('/library/albums?sort=title#top')).toBe('/library/albums?sort=title#top')
    expect(safeNext(`${window.location.origin}/search?q=a`)).toBe('/search?q=a')
    expect(safeNext('/a/../settings')).toBe('/settings')
  })
})

describe('catalog', () => {
  it('waits for a track list only while the server says it is looking', () => {
    expect(awaitsTrackList({ discs: [], detailPending: true })).toBe(true)
    expect(awaitsTrackList({ discs: [] })).toBe(false)
    expect(awaitsTrackList({ discs: [{ disc: 1, title: null, tracks: [] }], detailPending: true })).toBe(true)
  })
})
