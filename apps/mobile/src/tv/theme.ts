import { StyleSheet } from 'react-native';

/** Dimensions in points on the 1920 × 1080 tvOS canvas. */
export const radii = { row: 10, tile: 14, card: 18, cover: 20, panel: 36, pill: 999 } as const;

export const springs = {
  focusLift: { stiffness: 240, damping: 22, mass: 1 },
  focusPress: { stiffness: 340, damping: 24, mass: 0.8 },
  chrome: { stiffness: 180, damping: 26, mass: 1, overshootClamping: true },
} as const;

export const tv = {
  /** Left and right page margin; content starts here and shelves scroll from here. */
  gutter: 80,
  /** Where a tab's first page begins, below the floating controls. */
  top: 140,
  /** Where a page pushed over a tab's first page begins; it has no pill. */
  pushedTop: 80,
  /** Space between shelves. */
  shelfGap: 64,
  /** Space between tiles on a shelf. */
  tileGap: 40,
  /** A shelf's cover. */
  tile: 260,
  /** Corner radius of a cover; the focus effect keeps it. */
  radius: radii.tile,
  /** How much a focused control (a button, a row) grows. Covers use the system's own lift. */
  focusScale: 1.06,
} as const;

export const colors = {
  background: '#000000',
  surfaceElevated: '#161619',
  /** A resting control or row: frosted white over the page. */
  platter: 'rgba(255, 255, 255, 0.11)',
  platterBorder: 'rgba(255, 255, 255, 0.14)',
  focusRing: 'rgba(255, 255, 255, 0.28)',
  platterStrong: 'rgba(255,255,255,0.18)',
  /** A focused control is white with dark ink, as across tvOS. */
  focused: '#FFFFFF',
  onFocused: '#111113',
  /** Quieter ink on a focused (white) control, such as a setting's value. */
  onFocusedSecondary: 'rgba(17,17,19,0.62)',
  onFocusedTertiary: 'rgba(17,17,19,0.45)',
  text: '#FFFFFF',
  secondary: 'rgba(235,235,245,0.62)',
  tertiary: 'rgba(235,235,245,0.38)',
  /** Section titles: quieter than a page title, as the system's shelves are. */
  sectionTitle: 'rgba(255,255,255,0.82)',
  hairline: 'rgba(255,255,255,0.12)',
  accent: '#8B74F2',
  liked: '#CBC1FF',
  accentStrong: '#9C8CF2',
  danger: '#FF8F87',
  placeholder: '#242426',
  shadow: '#000000',
} as const;

/**
 * Type on the TV, after the tvOS text styles (Title 1 76, Title 2 57, Title 3 48, Headline 38,
 * Body 29, Callout 31, Subhead 29, Footnote 23, Caption 25), with the system font.
 */
export const type = StyleSheet.create({
  largeTitle: { fontSize: 76, fontWeight: '700', color: colors.text, letterSpacing: -0.5 },
  title1: { fontSize: 57, fontWeight: '700', color: colors.text, letterSpacing: -0.3 },
  title2: { fontSize: 48, fontWeight: '700', color: colors.text },
  title3: { fontSize: 38, fontWeight: '600', color: colors.text },
  headline: { fontSize: 38, fontWeight: '600', color: colors.text },
  collectionTitle: { fontSize: 60, lineHeight: 68, fontWeight: '700', color: colors.text },
  playingTitle: { fontSize: 42, fontWeight: '700', color: colors.text, letterSpacing: -0.4 },
  tileTitle: { fontSize: 28, lineHeight: 34, fontWeight: '600', color: colors.text },
  tileSubtitle: { fontSize: 26, lineHeight: 32, fontWeight: '400', color: colors.secondary },
  section: { fontSize: 36, lineHeight: 44, fontWeight: '700', color: colors.sectionTitle },
  body: { fontSize: 29, fontWeight: '400', color: colors.text },
  bodyStrong: { fontSize: 29, fontWeight: '600', color: colors.text },
  callout: { fontSize: 31, fontWeight: '500', color: colors.text },
  subhead: { fontSize: 29, fontWeight: '400', color: colors.secondary },
  caption: { fontSize: 25, fontWeight: '500', color: colors.secondary },
  footnote: { fontSize: 23, fontWeight: '500', color: colors.tertiary },
});

/** The shadow under a lifted control. */
export const liftShadow = {
  shadowColor: colors.shadow,
  shadowOpacity: 0.45,
  shadowRadius: 24,
  shadowOffset: { width: 0, height: 16 },
} as const;
