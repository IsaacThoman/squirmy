import { artworkText, backdropColor, gradientPixels } from '@squirmy/client-core'
import type { Artwork } from '@squirmy/contracts'
import { rgbaToThumbHash } from 'thumbhash'
import { COLOR_THEMES, type ThemeAppearance } from './color-themes'
import { mixHex } from './color'

/**
 * A page over a cover's colours, as on iOS: an album, a playlist, a mix, Liked Songs, and Now
 * Playing. The backdrop is client-core's (`backdropPixels`: the cover's ThumbHash twice as
 * colourful, held in a band of brightness), and what is drawn over it takes the artwork palette
 * (`artworkText`): white text at Apple's opacities, black in light appearance, and white (or
 * black) where the theme has its action color.
 */

/** A backdrop's colours fade from one cover's to the next's, and in and out, over this long, in ms. */
export const BACKDROP_FADE_MS = 600

/**
 * The flat colour of a cover's backdrop: what shows before its picture is drawn, what the page's
 * own surfaces (a bar over the page, a switch's thumb) are made of, and the backdrop of a cover
 * with no color. Client-core's fallback stands in for that.
 */
export function backdropFlat(artwork: Artwork | null, appearance: ThemeAppearance): string {
  return backdropColor(artwork?.color ?? '', appearance)
}

// Keep the full strength of the cover for Now Playing. Long lists use a single quieter tone.
export function collectionTint(color: string, appearance: ThemeAppearance): string {
  return mixHex(backdropColor(color, appearance), COLOR_THEMES[0][appearance].background, 0.55)
}

/**
 * The tokens (`index.css`) as they are over a backdrop of `flat`'s colour: the theme's text,
 * grays, action color, hover fills and hairlines give way to the artwork palette, so everything
 * styled with the tokens follows. Destructive red, the sidebar's colors and menus (which open in
 * a portal, on the theme's own surfaces) are left as they are.
 */
export function artworkVariables(appearance: ThemeAppearance, flat: string): Record<string, string> {
  const palette = artworkText[appearance]
  return {
    '--background': flat,
    '--foreground': palette.text,
    '--card': palette.surface,
    '--card-foreground': palette.text,
    '--popover-foreground': palette.text,
    '--primary': palette.accent,
    '--primary-foreground': palette.onAccent,
    '--secondary': palette.chip,
    '--secondary-foreground': palette.text,
    '--muted': palette.chip,
    '--muted-foreground': palette.muted,
    // A row's selection; its hover (`bg-accent/60`) and the playing row's fill (`/40`) are lighter.
    '--accent': palette.selection,
    '--accent-foreground': palette.text,
    '--border': palette.stroke,
    // A slider's track and a field's edge: the quieter text, 3:1 over any backdrop as the theme's input is on its page.
    '--input': palette.quiet,
    '--ring': palette.text,
    // The action color is the text's here, so a pressed toggle (lyrics, the queue) is filled as well.
    '--pressed-fill': palette.chip,
    // The format pill (`FormatPill`): its fill and label, from the shared palette.
    '--format-pill': palette.formatPill,
    '--format-pill-foreground': palette.formatPillLabel,
  }
}

/**
 * The colours the page of a list with no covers sits on, around its cover's (client-core's
 * `cover-art`): Liked Songs' flat purple (`likedCoverTone`), and a made cover's deep neutral
 * (`blankTone`) for a playlist or mix with none. Fixed, as the covers are, in every theme.
 */
export const LIKED_GRADIENT = ['#C6B4FA', '#7862B4', '#30274A'] as const
export const BLANK_GRADIENT = ['#4A4850', '#2E2C33', '#1C1B20'] as const

const gradients = new Map<string, Artwork>()

/**
 * An artwork made of a tile's gradient, for a list with no cover (as iOS's `collectionBackdrop`):
 * a ThumbHash of it, so it draws, blurred, as a cover would.
 */
export function gradientArtwork(colors: readonly string[]): Artwork {
  const key = colors.join(',')
  let artwork = gradients.get(key)
  if (!artwork) {
    const size = 16
    const bytes = rgbaToThumbHash(size, size, gradientPixels(colors, size))
    artwork = { id: `gradient:${key}`, color: colors[1] ?? colors[0] ?? null, thumbhash: btoa(String.fromCharCode(...bytes)) }
    gradients.set(key, artwork)
  }
  return artwork
}

/** The artwork a collection's page sits on: its first cover, else the neutral of a made cover without covers. */
export function collectionBackdrop(artworks: readonly Artwork[]): Artwork {
  return artworks[0] ?? gradientArtwork(BLANK_GRADIENT)
}
