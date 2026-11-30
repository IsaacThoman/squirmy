import { artworkText, backdropColor, gradientPixels } from '@squirmy/client-core'
import type { Artwork } from '@squirmy/contracts'
import { rgbaToThumbHash } from 'thumbhash'
import { mixHex } from './color'
import type { ThemeAppearance } from './color-themes'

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
    '--faded-foreground': palette.fadedTitle,
    // The action color is the text's here, so a pressed toggle (lyrics, the queue) is filled as well.
    '--pressed-fill': palette.chip,
    // The format pill (`FormatPill`): its fill and label, from the shared palette.
    '--format-pill': palette.formatPill,
    '--format-pill-foreground': palette.formatPillLabel,
  }
}

/** The colours of the tiles of lists with no covers of their own, which their backdrops are made from. */
export const PLAYLIST_GRADIENT = ['#49665F', '#324747', '#212F3B'] as const
export const MIX_GRADIENT = ['#5E5A7A', '#3D3A56', '#252338'] as const

/** Liked Songs' tile (`likedGradient` in CollectionArt.tsx) for a theme's action color. */
export function likedGradientColors(action: string): string[] {
  return [mixHex(action, '#ffffff', 0.28), mixHex(action, '#000000', 0.32), mixHex(action, '#000000', 0.62)]
}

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

/** The artwork a collection's page sits on: its first cover, else its tile's gradient. */
export function collectionBackdrop(artworks: readonly Artwork[], gradient: readonly string[]): Artwork {
  return artworks[0] ?? gradientArtwork(gradient)
}
