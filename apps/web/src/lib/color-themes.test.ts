import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AMBIENT_WASH, ambientBehind, ARTWORK_TEXT, BACKDROP_BAND, backdropColor, heldPixel } from './ambient'
import { contrastRatio, flattenHex, lightness, mixHex, normalizeHex } from './color'
import {
  COLOR_THEMES, colorThemeStylesheet, CONTROL_SURFACES, DEFAULT_COLOR_THEME_ID, findColorTheme, headerTints, NON_TEXT_CONTRAST, paletteVariables,
  resolvePalette, THEME_APPEARANCES, THEME_ROLES, type ColorTheme, type ThemeColors, type ThemePalette, type ThemeRole,
} from './color-themes'

const indexCss = readFileSync(join(import.meta.dirname, '../index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

/** The custom properties a CSS block declares. */
function declared(body: string): Record<string, string> {
  return Object.fromEntries([...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]))
}

/** The colors a top-level block of index.css declares; sizes and other settings are left out. */
function declaredColors(selector: string): Record<string, string> {
  const block = new RegExp(`(?:^|\\n)${selector.replace('.', '\\.')}\\s*\\{([^}]*)\\}`).exec(indexCss)
  if (!block) throw new Error(`index.css has no ${selector} block`)
  return Object.fromEntries(Object.entries(declared(block[1])).filter(([, value]) => normalizeHex(value) !== null))
}

/** What a theme's stylesheet declares for each appearance. */
function stylesheetColors(theme: ColorTheme) {
  const rules = /^:root:not\(\.dark\)\{([^{}]*)\}:root\.dark\{([^{}]*)\}$/.exec(colorThemeStylesheet(theme))
  if (!rules) throw new Error(`${theme.name} has no rule for light, for dark, or has more than those two`)
  return { light: declared(rules[1]), dark: declared(rules[2]) }
}

const defaultTheme = findColorTheme(DEFAULT_COLOR_THEME_ID)
const otherThemes = COLOR_THEMES.filter(theme => theme !== defaultTheme)

describe('the default theme', () => {
  it('is Squirmy, the first in the list', () => {
    expect(COLOR_THEMES[0]).toBe(defaultTheme)
    expect(defaultTheme.name).toBe('Squirmy')
  })

  it('has its light colors written out in the :root block of index.css', () => {
    expect(declaredColors(':root')).toEqual(paletteVariables(resolvePalette(defaultTheme.light)))
  })

  it('has its dark colors written out in the .dark block of index.css', () => {
    expect(declaredColors('.dark')).toEqual(paletteVariables(resolvePalette(defaultTheme.dark)))
  })

  it('needs no stylesheet of its own', () => {
    expect(colorThemeStylesheet(defaultTheme)).toBe('')
  })

  it('has every one of its colors offered to Tailwind by index.css', () => {
    for (const name of Object.keys(paletteVariables(resolvePalette(defaultTheme.light)))) {
      expect(indexCss).toContain(`--color-${name.slice(2)}: var(${name});`)
    }
  })
})

describe('findColorTheme', () => {
  it('finds each theme by its id', () => {
    expect(COLOR_THEMES.map(theme => theme.name)).toEqual(['Squirmy', 'Pulpo', 'Ocean', 'Forest', 'Ember'])
    for (const theme of COLOR_THEMES) expect(findColorTheme(theme.id)).toBe(theme)
  })

  it.each(['neon', '', 'Ocean', null, undefined])('falls back to the default theme for %j', id => {
    expect(findColorTheme(id)).toBe(defaultTheme)
  })
})

describe('colorThemeStylesheet', () => {
  it.each(otherThemes.map(theme => [theme.name, theme] as const))('%s sets its light colors on :root:not(.dark) and its dark colors on :root.dark', (_name, theme) => {
    const colors = stylesheetColors(theme)
    expect(colors.light).toEqual(paletteVariables(resolvePalette(theme.light)))
    expect(colors.dark).toEqual(paletteVariables(resolvePalette(theme.dark)))
    expect(colors.light).not.toEqual(colors.dark)
  })

  it.each(otherThemes.map(theme => [theme.name, theme] as const))('%s replaces every color of index.css, so nothing of the default theme shows through', (_name, theme) => {
    const colors = stylesheetColors(theme)
    expect(Object.keys(colors.light).sort()).toEqual(Object.keys(declaredColors(':root')).sort())
    expect(Object.keys(colors.dark).sort()).toEqual(Object.keys(declaredColors('.dark')).sort())
  })
})

describe('resolvePalette', () => {
  const light: ThemeColors = { background: '#f7fbfe', text: '#0f1d2b', action: '#0b6fbd' }
  const dark: ThemeColors = { background: '#0f1720', text: '#e6f1fa', action: '#4fb0ee' }

  it.each([['light', light], ['dark', dark]] as const)('gives a %s theme of three colors every role', (_name, colors) => {
    const palette = resolvePalette(colors)
    expect(Object.keys(palette).sort()).toEqual([...THEME_ROLES].sort())
    for (const role of THEME_ROLES) expect(normalizeHex(palette[role]), role).toBe(palette[role])
    expect(palette).toMatchObject(colors)
  })

  it('derives a light theme from a light background: surfaces and lines step toward the text', () => {
    const palette = resolvePalette(light)
    const step = (role: ThemeRole) => lightness(palette.background) - lightness(palette[role])
    expect(palette.surface).toBe(palette.background)
    expect(palette.error).toBe('#c81f2a')
    expect(step('sidebar')).toBeGreaterThan(0)
    expect(step('raisedSurface')).toBeGreaterThan(step('sidebar'))
    expect(step('hover')).toBeGreaterThan(step('raisedSurface'))
    expect(step('border')).toBeGreaterThan(step('hover'))
    expect(step('input')).toBeGreaterThan(step('border'))
    expect(lightness(palette.mutedText)).toBeGreaterThan(lightness(palette.text))
    expect(lightness(palette.mutedText)).toBeLessThan(lightness(palette.background))
  })

  it('derives a dark theme from a dark background: surfaces lift toward the text and the sidebar sinks', () => {
    const palette = resolvePalette(dark)
    const lift = (role: ThemeRole) => lightness(palette[role]) - lightness(palette.background)
    expect(palette.error).toBe('#fa5e5a')
    expect(lift('sidebar')).toBeLessThan(0)
    expect(lift('surface')).toBeGreaterThan(0)
    expect(lift('raisedSurface')).toBeGreaterThan(lift('surface'))
    expect(lift('hover')).toBeGreaterThan(lift('raisedSurface'))
    expect(lift('input')).toBeGreaterThan(lift('border'))
    expect(lightness(palette.mutedText)).toBeLessThan(lightness(palette.text))
    expect(lightness(palette.mutedText)).toBeGreaterThan(lightness(palette.background))
  })

  it('goes by the colors, not the slot: dark colors derive as dark wherever a theme puts them', () => {
    const colors = stylesheetColors({ id: 'night', name: 'Night', light: dark, dark })
    expect(colors.light).toEqual(colors.dark)
    expect(colors.light['--destructive']).toBe('#fa5e5a')
  })

  it('writes on the action color in whatever reads best, and focuses in the action color', () => {
    expect(resolvePalette(light).actionText).toBe('#ffffff')
    expect(resolvePalette(dark).actionText).toBe('#000000')
    expect(resolvePalette({ ...light, action: '#ffe45c' }).actionText).toBe('#000000')
    expect(resolvePalette(light).focus).toBe('#0b6fbd')
  })

  it('keeps the colors a theme sets itself', () => {
    const own = { mutedText: '#445566', sidebar: '#eef5fb', actionText: '#f7fbfe', error: '#aa0000' }
    expect(resolvePalette({ ...light, ...own })).toMatchObject(own)
  })

  it('flattens translucent fills and text onto the background, and leaves lines translucent', () => {
    const palette = resolvePalette({ background: '#000000', text: '#ffffff80', action: '#ffffffff', surface: '#ffffff80', border: '#ffffff17', sidebarBorder: '#ffffff14' })
    expect(palette).toMatchObject({ text: '#808080', surface: '#808080', action: '#ffffff', border: '#ffffff17', sidebarBorder: '#ffffff14' })
  })
})

describe('paletteVariables', () => {
  it('writes on the error color in black or white, whichever reads better', () => {
    expect(paletteVariables(resolvePalette(defaultTheme.light))['--destructive-foreground']).toBe('#ffffff')
    expect(paletteVariables(resolvePalette(defaultTheme.dark))['--destructive-foreground']).toBe('#000000')
  })
})

/** WCAG AA for body text. */
const READABLE = 4.5

describe('readability', () => {
  const cases = COLOR_THEMES.flatMap(theme => THEME_APPEARANCES.flatMap(appearance => {
    const palette = resolvePalette(theme[appearance])
    return [
      ['text on the background', palette.text, palette.background],
      ['text on cards', palette.text, palette.surface],
      ['text on the sidebar', palette.text, palette.sidebar],
      ['muted text on the background', flattenHex(palette.mutedText, palette.background), palette.background],
      ['action text on the action color', palette.actionText, palette.action],
    ].map(([pair, text, behind]) => [theme.name, appearance, pair, text, behind] as const)
  }))

  it.each(cases)('%s %s: %s has a contrast of 4.5:1 or more (%s on %s)', (_theme, _appearance, _pair, text, behind) => {
    expect(contrastRatio(text, behind)).toBeGreaterThanOrEqual(READABLE)
  })
})

describe('readability of muted text on the surfaces it sits on', () => {
  /** Where `text-muted-foreground` is drawn besides the page: quiet fills, the hovered or active row, the sidebar and its selected row. */
  const surfaces = { 'quiet fills': 'raisedSurface', 'the hovered row': 'hover', 'the sidebar': 'sidebar', 'the selected sidebar row': 'sidebarSelection' } as const
  const failing = new Set<string>([])
  const cases = COLOR_THEMES.flatMap(theme => THEME_APPEARANCES.flatMap(appearance => {
    const palette = resolvePalette(theme[appearance])
    return Object.entries(surfaces).map(([surface, role]) => {
      const behind = flattenHex(palette[role], palette.background)
      return [`${theme.name} ${appearance} ${surface}`, flattenHex(palette.mutedText, behind), behind] as const
    })
  }))
  const check = (_case: string, text: string, behind: string) => {
    expect(contrastRatio(text, behind)).toBeGreaterThanOrEqual(READABLE)
  }

  it.each(cases.filter(([name]) => !failing.has(name)))('%s: has a contrast of 4.5:1 or more (%s on %s)', check)
  it.fails.each(cases.filter(([name]) => failing.has(name)))('%s: has a contrast of 4.5:1 or more (%s on %s)', check)

  it('names only cases that exist', () => {
    for (const name of failing) expect(cases.map(([each]) => each)).toContain(name)
  })
})

/** Every theme in both appearances, as `[name, palette]`. */
const palettes = COLOR_THEMES.flatMap(theme => THEME_APPEARANCES.map(appearance => [`${theme.name} ${appearance}`, resolvePalette(theme[appearance]), appearance] as const))

/** How `index.css` mixes two colors `in srgb`: a straight blend of the encoded channels, like painting with alpha. */
function mixSrgb(color: string, behind: string, amount: number): string {
  return flattenHex(`${color.slice(0, 7)}${Math.round(amount * 255).toString(16).padStart(2, '0')}`, behind)
}

describe('contrast of what identifies a control (3:1, WCAG non-text contrast)', () => {
  const cases = palettes.flatMap(([name, palette]): [string, string, string][] => [
    // Empty text fields, selects and the resting seek and volume tracks are drawn in the input color.
    ...CONTROL_SURFACES.map((surface): [string, string, string] => [`${name}: the input edge on ${surface}`, flattenHex(palette.input, palette[surface]), palette[surface]]),
    ...(['background', 'surface'] as const).map((surface): [string, string, string] => [`${name}: the focus ring on ${surface}`, palette.focus, palette[surface]]),
    // The bar and icon that mark the sidebar's current page.
    [`${name}: the current page's marker on its selected row`, palette.action, flattenHex(palette.sidebarSelection, palette.sidebar)],
  ])

  it.each(cases)('%s (%s on %s)', (_case, color, behind) => {
    expect(contrastRatio(color, behind)).toBeGreaterThanOrEqual(NON_TEXT_CONTRAST)
  })
})

describe('contrast of text drawn in derived colors', () => {
  /** Cover colors from pale to vivid to dark, every 15° of hue, plus white, black and gray. */
  const covers = ['#ffffff', '#000000', '#808080']
  for (let hue = 0; hue < 360; hue += 15) {
    for (const saturation of [1, 0.6, 0.3]) {
      for (const value of [1, 0.8, 0.6, 0.4, 0.2]) {
        const f = (n: number) => { const k = (n + hue / 60) % 6; return value - value * saturation * Math.max(0, Math.min(k, 4 - k, 1)) }
        covers.push(`#${[5, 3, 1].map(n => Math.round(f(n) * 255).toString(16).padStart(2, '0')).join('')}`)
      }
    }
  }
  /** `--album-tint` in index.css: how much of the cover tints the top of a header. */
  const strength = { light: 0.16, dark: 0.42 }

  it.each(palettes)('%s: secondary words in a collection header read at 4.5:1 over any cover\'s tint', (_name, palette, appearance) => {
    // `--color-tint-muted-foreground`: the text, a fifth of the way to the page.
    const words = mixHex(palette.text, palette.background, 0.2)
    const worst = Math.min(...covers.map(cover => contrastRatio(words, mixSrgb(headerTints(cover)[appearance], palette.background, strength[appearance]))))
    expect(worst).toBeGreaterThanOrEqual(READABLE)
  })

  it.each(palettes)('%s: Now Playing\'s text and muted text read at 4.5:1 over any cover\'s ambient backdrop', (_name, palette, appearance) => {
    // The top of the backdrop, where its wash is thinnest, behind the context label and the lyrics.
    // Over it, muted text is `--color-tint-muted-foreground`'s mix, as over a collection header's tint.
    for (const [role, color] of [['text', palette.text], ['muted text', mixHex(palette.text, palette.background, 0.2)]] as const) {
      const worst = Math.min(...covers.map(cover => contrastRatio(color, ambientBehind(cover, palette.background, appearance, AMBIENT_WASH.top))))
      expect(worst, role).toBeGreaterThanOrEqual(READABLE)
    }
  })

  describe('an album page\'s backdrop', () => {
    const luminance = (color: string) => {
      const [r, g, b] = [1, 3, 5].map(at => Number.parseInt(color.slice(at, at + 2), 16) / 255).map(c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
    }
    const toHex = (rgb: number[]) => `#${rgb.map(channel => channel.toString(16).padStart(2, '0')).join('')}`
    // Every cover's color, and every gray, as the backdrop holds it: the band's edge is the worst case.
    // Held colors are whole bytes, so they land within a rounding of the edge.
    const backdrops = (appearance: 'light' | 'dark') => [
      ...covers.map(cover => backdropColor(cover, appearance)),
      ...Array.from({ length: 52 }, (_, step) => toHex(heldPixel([step * 5, step * 5, step * 5], appearance))),
    ]

    it.each(THEME_APPEARANCES)('%s: is held in its band of brightness', appearance => {
      for (const color of backdrops(appearance)) {
        if (appearance === 'dark') expect(luminance(color), color).toBeLessThanOrEqual(BACKDROP_BAND.dark + 0.005)
        else expect(luminance(color), color).toBeGreaterThanOrEqual(BACKDROP_BAND.light - 0.005)
      }
    })

    it.each(THEME_APPEARANCES)('%s: its text reads at 7:1 and its muted text at 4.5:1 over any cover', appearance => {
      const { text, muted } = ARTWORK_TEXT[appearance]
      const all = backdrops(appearance)
      expect(Math.min(...all.map(color => contrastRatio(text, color))), 'text').toBeGreaterThanOrEqual(7)
      expect(Math.min(...all.map(color => contrastRatio(flattenHex(muted, color), color))), 'muted text').toBeGreaterThanOrEqual(READABLE)
    })

    it.each(THEME_APPEARANCES)('%s: the format pill (`FormatPill`) reads at 4.5:1 over any cover', appearance => {
      // `bg-foreground/12` under `text-foreground/85`: the header's text color at those opacities.
      const { text } = ARTWORK_TEXT[appearance]
      const worst = Math.min(...backdrops(appearance).map(color => {
        const fill = flattenHex(`${text}1f`, color)
        return contrastRatio(flattenHex(`${text}d9`, fill), fill)
      }))
      expect(worst).toBeGreaterThanOrEqual(READABLE)
    })

    it.each(palettes)('%s: fades into a page inside its band, and its heart stands out at 3:1', (_name, palette, appearance) => {
      // The backdrop fades into the page under the header, so the page must keep the text readable too.
      const all = [...backdrops(appearance), palette.background]
      const { text, muted } = ARTWORK_TEXT[appearance]
      expect(Math.min(...all.map(color => contrastRatio(flattenHex(muted, color), color))), 'muted text').toBeGreaterThanOrEqual(READABLE)
      expect(Math.min(...all.map(color => contrastRatio(text, color))), 'text').toBeGreaterThanOrEqual(7)
      // A saved album's heart keeps the theme's action color.
      expect(Math.min(...all.map(color => contrastRatio(palette.action, color))), 'heart').toBeGreaterThanOrEqual(NON_TEXT_CONTRAST)
    })
  })

  it.each(palettes)('%s: the explicit badge, the page color on muted text, reads at 4.5:1', (_name, palette) => {
    expect(contrastRatio(palette.background, flattenHex(palette.mutedText, palette.background))).toBeGreaterThanOrEqual(READABLE)
  })

  it.each(palettes)('%s: the gray of music that does not play stays at 3:1 on the page, cards and the sidebar', (_name, palette) => {
    // `--color-faded-foreground`: muted text a quarter of the way to the page.
    const faded = mixHex(flattenHex(palette.mutedText, palette.background), palette.background, 0.25)
    for (const surface of ['background', 'surface', 'sidebar'] as const) expect(contrastRatio(faded, palette[surface]), surface).toBeGreaterThanOrEqual(NON_TEXT_CONTRAST)
  })

  it.each(palettes)('%s: the selected appearance mode, action text on the action color, reads at 4.5:1', (_name, palette) => {
    expect(contrastRatio(palette.actionText, palette.action)).toBeGreaterThanOrEqual(READABLE)
  })
})

describe('contrast of the player, the queue and Settings', () => {
  /** A fill of `role` at `alpha` over `behind`, as `bg-accent/40` draws it. */
  const fill = (palette: ThemePalette, role: ThemeRole, alpha: number, behind: string) => mixSrgb(palette[role], behind, alpha)

  it.each(palettes)('%s: "Play here" and other action fills, hovered (`bg-primary-hover`), keep their words at 4.5:1', (_name, palette) => {
    // `--color-primary-hover` in index.css: the action color 12 % of the way to the text.
    expect(contrastRatio(palette.actionText, mixSrgb(palette.text, palette.action, 0.12))).toBeGreaterThanOrEqual(READABLE)
  })

  it.each(palettes)('%s: the current song\'s title, in the text color, reads at 4.5:1 on its row\'s fill (`bg-accent/40`)', (_name, palette) => {
    expect(contrastRatio(palette.text, fill(palette, 'hover', 0.4, palette.background))).toBeGreaterThanOrEqual(READABLE)
  })

  it.each(palettes)('%s: queue titles, the current one too, in the text color, read at 4.5:1 on the queue and its hovered row', (_name, palette) => {
    // The action color fell under 4.5:1 on the hovered row in Forest and Ember light: the
    // current song is marked by its glyph over the artwork instead.
    for (const behind of [palette.background, fill(palette, 'hover', 0.6, palette.background)]) {
      expect(contrastRatio(palette.text, behind)).toBeGreaterThanOrEqual(READABLE)
    }
  })

  it.each(palettes)('%s: history and autoplay credits, unfaded muted text, read at 4.5:1 on the queue and its hovered row', (_name, palette) => {
    for (const behind of [palette.background, fill(palette, 'hover', 0.6, palette.background)]) {
      expect(contrastRatio(flattenHex(palette.mutedText, behind), behind)).toBeGreaterThanOrEqual(READABLE)
    }
  })

  it.each(palettes)('%s: the queue\'s reorder grip, in muted text, stands 3:1 off the queue and its hovered row', (_name, palette) => {
    for (const behind of [palette.background, fill(palette, 'hover', 0.6, palette.background)]) {
      expect(contrastRatio(flattenHex(palette.mutedText, behind), behind)).toBeGreaterThanOrEqual(NON_TEXT_CONTRAST)
    }
  })

  it.each(palettes)('%s: the selected Settings section\'s marker stands 3:1 off its fill', (_name, palette) => {
    // The section list is `bg-muted/30` on the dialog; the selected row is `bg-accent` on that.
    const panel = fill(palette, 'raisedSurface', 0.3, palette.surface)
    expect(contrastRatio(palette.action, flattenHex(palette.hover, panel))).toBeGreaterThanOrEqual(NON_TEXT_CONTRAST)
  })
})
