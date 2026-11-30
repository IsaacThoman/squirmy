import { artworkText, backdropBand, backdropColor } from '@squirmy/client-core'
import { describe, expect, it } from 'vitest'
import { likedGradient } from '@/components/music/CollectionArt'
import {
  artworkVariables, backdropFlat, collectionBackdrop, gradientArtwork, likedGradientColors, MIX_GRADIENT, PLAYLIST_GRADIENT,
} from './backdrop'
import { contrastRatio, flattenHex } from './color'
import { COLOR_THEMES, NON_TEXT_CONTRAST, paletteVariables, resolvePalette, THEME_APPEARANCES, type ThemeAppearance } from './color-themes'

const READABLE = 4.5
/** What the artwork palette asks of its text, as on iOS (client-core's backdrop.test.ts). */
const TEXT = 7

const luminance = (color: string) => {
  const [r, g, b] = [1, 3, 5].map(at => Number.parseInt(color.slice(at, at + 2), 16) / 255).map(c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}
/** `color` at `alpha` over `behind`, as the browser blends one layer over another. */
const over = (color: string, alpha: number, behind: string) => flattenHex(`${color.slice(0, 7)}${Math.round(alpha * 255).toString(16).padStart(2, '0')}`, behind)

/** Cover colors from pale to vivid to dark, every 15° of hue, plus white, black and grays. */
const covers = ['#ffffff', '#000000', '#808080', '#404040', '#c0c0c0']
for (let hue = 0; hue < 360; hue += 15) {
  for (const saturation of [1, 0.6, 0.3]) {
    for (const value of [1, 0.8, 0.6, 0.4, 0.2]) {
      const f = (n: number) => { const k = (n + hue / 60) % 6; return value - value * saturation * Math.max(0, Math.min(k, 4 - k, 1)) }
      covers.push(`#${[5, 3, 1].map(n => Math.round(f(n) * 255).toString(16).padStart(2, '0')).join('')}`)
    }
  }
}

/**
 * Every color a backdrop can show in `appearance`: any cover's, the tiles of lists with no cover
 * (Liked Songs' in every theme), and Now Playing's turning layers, where one copy is drawn at 0.7
 * over another (`.backdrop-turn-back`), so any two of its colors blend.
 */
function backdrops(appearance: ThemeAppearance): string[] {
  const held = heldColors(appearance)
  const extremes = held.filter((_, index) => index % 7 === 0)
  const turned = extremes.flatMap(top => extremes.map(bottom => over(top, 0.7, bottom)))
  return [...held, ...turned]
}

/** A backdrop's own colors: any cover's, and the tiles of lists with no cover (Liked Songs' in every theme). */
function heldColors(appearance: ThemeAppearance): string[] {
  const liked = COLOR_THEMES.flatMap(theme => likedGradientColors(resolvePalette(theme[appearance]).action))
  return [...covers, ...liked, ...PLAYLIST_GRADIENT, ...MIX_GRADIENT].map(cover => backdropColor(cover, appearance))
}

describe('a page on a cover\'s colors', () => {
  it.each(THEME_APPEARANCES)('%s: is held in its band of brightness', appearance => {
    // Held colors are whole bytes, so they land within a rounding of the edge. Now Playing's blends
    // of two can dip out of a light band a little; the contrast checks below include them.
    for (const color of heldColors(appearance)) {
      if (appearance === 'dark') expect(luminance(color), color).toBeLessThanOrEqual(backdropBand.dark + 0.005)
      else expect(luminance(color), color).toBeGreaterThanOrEqual(backdropBand.light - 0.005)
    }
  })

  it.each(THEME_APPEARANCES)('%s: its text reads at 7:1, secondary text at 4.5:1 and a gray song at 3:1 over every color', appearance => {
    const palette = artworkText[appearance]
    for (const under of backdrops(appearance)) {
      expect(contrastRatio(palette.text, under), `text on ${under}`).toBeGreaterThanOrEqual(TEXT)
      expect(contrastRatio(flattenHex(palette.muted, under), under), `muted on ${under}`).toBeGreaterThanOrEqual(READABLE)
      expect(contrastRatio(flattenHex(palette.fadedTitle, under), under), `faded on ${under}`).toBeGreaterThanOrEqual(NON_TEXT_CONTRAST)
    }
  })

  it.each(THEME_APPEARANCES)('%s: a picked, hovered or playing row and a pressed button keep their words readable', appearance => {
    const palette = artworkText[appearance]
    for (const under of backdrops(appearance)) {
      // `bg-accent` (a picked row) is the fullest of the rows' fills. A fill lifts the backdrop toward
      // the text a little: the words keep WCAG's 4.5:1 there rather than the 7:1 they have on the backdrop.
      const row = flattenHex(palette.selection, under)
      expect(contrastRatio(palette.text, row), `text on a picked row over ${under}`).toBeGreaterThanOrEqual(READABLE)
      // iOS's secondary text is 4.5:1 right at the band's edge, so any fill takes a little off it there:
      // about 4:1 at worst, under a pale gray cover or Now Playing's blend of two.
      expect(contrastRatio(flattenHex(palette.muted, row), row), `muted on a picked row over ${under}`).toBeGreaterThanOrEqual(3.9)
      // A pressed button (lyrics, the queue) is its icon in the action color on `--pressed-fill`.
      expect(contrastRatio(palette.accent, flattenHex(palette.chip, under)), `pressed over ${under}`).toBeGreaterThanOrEqual(NON_TEXT_CONTRAST)
    }
  })

  it.each(THEME_APPEARANCES)('%s: the format pill keeps its label at 4.5:1 over every color', appearance => {
    // `FormatPill`: `--format-pill` under `--format-pill-foreground` (`artworkVariables`).
    const palette = artworkText[appearance]
    const variables = artworkVariables(appearance, backdropFlat(null, appearance))
    expect(variables['--format-pill']).toBe(palette.formatPill)
    expect(variables['--format-pill-foreground']).toBe(palette.formatPillLabel)
    for (const under of backdrops(appearance)) {
      const fill = flattenHex(palette.formatPill, under)
      expect(contrastRatio(flattenHex(palette.formatPillLabel, fill), fill), `pill over ${under}`).toBeGreaterThanOrEqual(READABLE)
    }
  })

  it.each(THEME_APPEARANCES)('%s: the explicit badge, the switch and the slider stand out', appearance => {
    const palette = artworkText[appearance]
    for (const under of backdrops(appearance)) {
      // The badge is the page's flat color on muted text, the cover's own color under both.
      expect(contrastRatio(under, flattenHex(palette.muted, under)), `badge on ${under}`).toBeGreaterThanOrEqual(READABLE)
      // A switch that is on, and a slider's fill, are the accent; its thumb the text on it.
      expect(contrastRatio(palette.accent, under), `accent on ${under}`).toBeGreaterThanOrEqual(NON_TEXT_CONTRAST)
      expect(contrastRatio(palette.onAccent, palette.accent)).toBeGreaterThanOrEqual(READABLE)
      // The rest of a slider's track and a field's edge (`--input`), as the theme's input is on its page.
      expect(contrastRatio(flattenHex(palette.quiet, under), under), `track on ${under}`).toBeGreaterThanOrEqual(NON_TEXT_CONTRAST)
    }
  })
})

describe('artworkVariables', () => {
  // Left to the theme: the error color, the sidebar's (outside the page), and menus' surfaces (in a portal).
  const kept = new Set(['--destructive', '--destructive-foreground', '--popover', '--sidebar', '--sidebar-foreground', '--sidebar-accent', '--sidebar-accent-foreground', '--sidebar-border'])

  it.each(COLOR_THEMES.flatMap(theme => THEME_APPEARANCES.map(appearance => [theme.name, theme, appearance] as const)))(
    '%s %s: replaces every color of the theme a page draws with', (_name, theme, appearance) => {
      const variables = artworkVariables(appearance, backdropFlat(null, appearance))
      for (const token of Object.keys(paletteVariables(resolvePalette(theme[appearance])))) {
        if (!kept.has(token)) expect(variables, token).toHaveProperty(token)
      }
    })

  it('writes in white over a dark backdrop and black over a light one, the action color with it', () => {
    expect(artworkVariables('dark', '#102030')).toMatchObject({ '--foreground': '#FFFFFF', '--primary': '#FFFFFF', '--primary-foreground': '#000000', '--background': '#102030' })
    expect(artworkVariables('light', '#d0e0f0')).toMatchObject({ '--foreground': '#000000', '--primary': '#000000', '--primary-foreground': '#FFFFFF' })
  })
})

describe('what a collection sits on', () => {
  const cover = { id: 'cover', color: '#aa3300', thumbhash: 'AAAA' }

  it('is its first cover, else its tile\'s gradient, made once', () => {
    expect(collectionBackdrop([cover], PLAYLIST_GRADIENT)).toBe(cover)
    const gradient = collectionBackdrop([], PLAYLIST_GRADIENT)
    expect(gradient.thumbhash).toBeTruthy()
    expect(gradient.color).toBe(PLAYLIST_GRADIENT[1])
    expect(gradientArtwork(PLAYLIST_GRADIENT)).toBe(gradient)
    expect(gradientArtwork(MIX_GRADIENT)).not.toBe(gradient)
  })

  it('draws Liked Songs\' from the colors of its tile', () => {
    expect(likedGradient).toContain('var(--theme-primary)_72%,white')
    expect(likedGradient).toContain('var(--theme-primary)_68%,black')
    expect(likedGradient).toContain('var(--theme-primary)_38%,black')
    const [top, middle, bottom] = likedGradientColors('#b5368f')
    expect(luminance(top!)).toBeGreaterThan(luminance('#b5368f'))
    expect(luminance(bottom!)).toBeLessThan(luminance(middle!))
  })

  it('has a flat color for a cover with none', () => {
    expect(backdropFlat({ id: 'x', color: null, thumbhash: null }, 'dark')).toMatch(/^#[0-9a-f]{6}$/)
    expect(backdropFlat(cover, 'light')).toBe(backdropColor('#aa3300', 'light'))
  })
})
