import type { Palette, PaletteKey } from './theme';

/**
 * The accent colours to choose from (Settings → Interface → Accent Color, `accentColor.ts`), in
 * the order Settings shows them. Purple, the default, is the palettes' own (`theme.ts`).
 */
export const accentColors = ['purple', 'pink', 'rose', 'orange', 'green', 'blue'] as const;
export type AccentColor = (typeof accentColors)[number];

/**
 * One accent's shades. Most have the luminance of Purple's in the same place, so they keep the
 * contrast it was picked for, whatever the hue. The accent in Light is lighter than Purple's
 * (about 5:1 on white), as Orange's prominent button is: as deep as Purple, pink turns maroon
 * and orange brown. `theme.test.ts` holds every accent to the same contrasts.
 */
type Shades = {
  /** The accent and a liked heart in Dark. */
  dark: string;
  /** Dark's pale one: a liked heart over a cover, and what marks the song playing. */
  pale: string;
  /** Dark's prominent button, deep enough for its white label. */
  prominent: string;
  /** The accent and a liked heart in Light, and a heart there over a cover: 3:1 on the darkest backdrop. */
  light: string;
  lightCover: string;
  /** The same under Increase Contrast, a step further from the background. */
  highDark: string; highPale: string; highPaleCover: string; highLight: string; highLightCover: string;
};

const shades: Record<Exclude<AccentColor, 'purple'>, Shades> = {
  pink: {
    dark: '#E34FA0', pale: '#FEB3D6', prominent: '#B8217C', light: '#CA1D87', lightCover: '#9B0065',
    highDark: '#F375B6', highPale: '#FFC7E0', highPaleCover: '#FECEE3', highLight: '#810053', highLightCover: '#6D0045',
  },
  rose: {
    dark: '#EC4B7F', pale: '#FFB5C4', prominent: '#C1195C', light: '#D31064', lightCover: '#A00048',
    highDark: '#FC7399', highPale: '#FEC9D4', highPaleCover: '#FFCFD8', highLight: '#86003B', highLightCover: '#700030',
  },
  orange: {
    dark: '#D66901', pale: '#FEBA90', prominent: '#BD5801', light: '#BB5600', lightCover: '#823B00',
    highDark: '#F58129', highPale: '#FECDB0', highPaleCover: '#FED2B8', highLight: '#6C3000', highLightCover: '#5B2600',
  },
  green: {
    dark: '#009C4E', pale: '#93D8A5', prominent: '#007438', light: '#017E3E', lightCover: '#005C2C',
    highDark: '#25B763', highPale: '#ADE3BA', highPaleCover: '#B7E6C2', highLight: '#004C22', highLightCover: '#003F1B',
  },
  blue: {
    dark: '#1E86FE', pale: '#A6CBFE', prominent: '#0062C7', light: '#006AD7', lightCover: '#004DA1',
    highDark: '#5BA2FF', highPale: '#BED9FE', highPaleCover: '#C5DDFE', highLight: '#003F87', highLightCover: '#003372',
  },
};

/** What an accent changes in each palette: nothing for Purple, theirs already. */
export function accentOverrides(accent: AccentColor, high: boolean): Partial<Record<PaletteKey, Partial<Palette>>> {
  if (accent === 'purple') return {};
  const s = shades[accent];
  const dark = high ? s.highDark : s.dark;
  const light = high ? s.highLight : s.light;
  return {
    dark: {
      accent: dark, liked: dark, prominent: s.prominent,
      selection: high ? `${dark}33` : `${s.pale}1F`, nowPlaying: high ? s.highPale : s.pale,
    },
    light: { accent: light, liked: light, prominent: light, selection: `${light}${high ? '26' : '17'}`, nowPlaying: light },
    darkArtwork: { liked: high ? s.highPaleCover : s.pale, prominent: s.prominent },
    lightArtwork: { liked: high ? s.highLightCover : s.lightCover, prominent: light },
  };
}

/** Tonal shades of the accent for a custom mix's blend bar (up to 6 sources). */
export const blendShades: Record<AccentColor, readonly string[]> = {
  purple: ['#6A50C4', '#8B74F2', '#523C9E', '#7862C9', '#3F2D7A', '#9B87F5'],
  pink: ['#AF3379', '#DC579E', '#8B225F', '#B84B85', '#6C1948', '#E470AB'],
  rose: ['#B62F5D', '#E45480', '#921F48', '#BF496C', '#711636', '#EC6E90'],
  orange: ['#A14C00', '#D66902', '#7F3A00', '#B75700', '#632A00', '#E57A2C'],
  green: ['#027439', '#009C4E', '#005A2A', '#008442', '#00451E', '#2AAC5F'],
  blue: ['#0162C5', '#2F87F3', '#004B9D', '#2C72CB', '#00397B', '#5098F7'],
};
