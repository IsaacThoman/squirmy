/**
 * Material 3 Expressive tokens for the Android app, from the Compose Material 3 token files
 * (androidx-main, December 2026). Plain data: no React Native imports, so tests read them too.
 * The rulebook that says which to use where is docs/android-design.md.
 */

/** The bundled faces (assets/fonts, registered by the expo-font config plugin on Android only). */
export const fonts = {
  /** Google Sans Flex (SIL OFL 1.1), the variable file as released, at weights 400, 500, 600, 700 and 800. */
  text: 'GoogleSansFlex',
  /** Material Symbols Rounded (Apache 2.0) at weight 400, optical size 24, grade 0: outlined. */
  symbols: 'MaterialSymbolsRounded',
  /** The same font with FILL 1: selected and active states. */
  symbolsFilled: 'MaterialSymbolsRoundedFilled',
} as const;

type Weight = '400' | '500' | '600' | '700' | '800';
export type TypeStyle = { fontFamily: string; fontSize: number; lineHeight: number; letterSpacing: number; fontWeight: Weight };

const style = (fontSize: number, lineHeight: number, letterSpacing: number, fontWeight: Weight): TypeStyle =>
  ({ fontFamily: fonts.text, fontSize, lineHeight, letterSpacing, fontWeight });

/**
 * The type scale. `…Emphasized` keeps the size and line height and steps the weight up, as
 * Expressive's emphasized styles do: display, headline, titleLarge and the medium-weight titles
 * and labels to bold (700), body to medium. Compose's tokens say medium (500) for the large
 * roles, but Google Sans Flex at 500 reads as regular beside its 400 at these sizes, and at 600
 * (measured on a Pixel 7 screenshot: the expo-font plugin instances the variable font's `wght`
 * at each declared weight, so 600 really draws 600) page titles still read as regular next to
 * iOS's bold large titles. The page and hero titles (display, headlineLarge and headlineMedium
 * emphasized: a tab's title, an artist's name, an album's, Now Playing's song) go a step further,
 * to extra bold (800) with tracking a little tighter, as Expressive's emphasized display type and
 * iOS's heavy large titles are: at 700 they read timid beside iOS. React Native scales size and
 * line height with the system font size, as `sp` does.
 */
export const type = {
  displayLarge: style(57, 64, -0.25, '400'),
  displayMedium: style(45, 52, 0, '400'),
  displaySmall: style(36, 44, 0, '400'),
  headlineLarge: style(32, 40, 0, '400'),
  headlineMedium: style(28, 36, 0, '400'),
  headlineSmall: style(24, 32, 0, '400'),
  titleLarge: style(22, 28, 0, '400'),
  titleMedium: style(16, 24, 0.15, '500'),
  titleSmall: style(14, 20, 0.1, '500'),
  bodyLarge: style(16, 24, 0.5, '400'),
  bodyMedium: style(14, 20, 0.25, '400'),
  bodySmall: style(12, 16, 0.4, '400'),
  labelLarge: style(14, 20, 0.1, '500'),
  labelMedium: style(12, 16, 0.5, '500'),
  labelSmall: style(11, 16, 0.5, '500'),

  displayLargeEmphasized: style(57, 64, -1, '800'),
  displayMediumEmphasized: style(45, 52, -0.75, '800'),
  displaySmallEmphasized: style(36, 44, -0.5, '800'),
  headlineLargeEmphasized: style(32, 40, -0.4, '800'),
  headlineMediumEmphasized: style(28, 36, -0.3, '800'),
  headlineSmallEmphasized: style(24, 32, 0, '700'),
  titleLargeEmphasized: style(22, 28, 0, '700'),
  titleMediumEmphasized: style(16, 24, 0.15, '700'),
  titleSmallEmphasized: style(14, 20, 0.1, '700'),
  bodyLargeEmphasized: style(16, 24, 0.5, '500'),
  bodyMediumEmphasized: style(14, 20, 0.25, '500'),
  bodySmallEmphasized: style(12, 16, 0.4, '500'),
  labelLargeEmphasized: style(14, 20, 0.1, '700'),
  labelMediumEmphasized: style(12, 16, 0.5, '700'),
  labelSmallEmphasized: style(11, 16, 0.5, '700'),
} as const;

export type TypeRole = keyof typeof type;

/** The corner scale, in dp. `full` is a pill or circle (any radius past half the height). */
export const shape = {
  none: 0,
  extraSmall: 4,
  small: 8,
  medium: 12,
  large: 16,
  largeIncreased: 20,
  extraLarge: 28,
  extraLargeIncreased: 32,
  extraExtraLarge: 48,
  full: 999,
} as const;

/**
 * Springs for Reanimated's `withSpring`, from the Expressive motion scheme. `spatial` moves
 * position, size and shape and may overshoot; `effects` changes colour and opacity and never
 * bounces. Reanimated's default mass is 4: these set 1, as Compose's springs have.
 */
const spring = (dampingRatio: number, stiffness: number) =>
  ({ damping: Math.round(2 * dampingRatio * Math.sqrt(stiffness) * 100) / 100, stiffness, mass: 1 }) as const;

export const motion = {
  spatial: { fast: spring(0.6, 800), default: spring(0.8, 380), slow: spring(0.8, 200) },
  effects: { fast: spring(1, 3800), default: spring(1, 1600), slow: spring(1, 800) },
  /** For the rare tween: the emphasized curves (cubic-bezier control points) and durations in ms. */
  easing: {
    emphasized: [0.2, 0, 0, 1],
    emphasizedDecelerate: [0.05, 0.7, 0.1, 1],
    emphasizedAccelerate: [0.3, 0, 0.8, 0.15],
    standard: [0.2, 0, 0, 1],
    standardDecelerate: [0, 0, 0, 1],
    standardAccelerate: [0.3, 0, 1, 1],
  },
  duration: { short2: 100, short4: 200, medium2: 300, medium4: 400, long2: 500, long4: 600 },
} as const;

export type Spring = (typeof motion.spatial)['fast'];

/** Elevation levels in dp, for the few things that still cast a shadow (FAB, menus, elevated cards). */
export const elevation = { level0: 0, level1: 1, level2: 3, level3: 6, level4: 8, level5: 12 } as const;

/** State layer and disabled opacities. */
export const state = { hover: 0.08, focus: 0.1, pressed: 0.1, dragged: 0.16, disabledContent: 0.38, disabledContainer: 0.1 } as const;

/**
 * How long a row in a scrolling list waits before it shows as pressed, in ms: Android's tap
 * timeout, which its own scrolling containers hold a child's pressed state for. A scroll that
 * starts inside it never lights the row the finger landed on; a tap still ripples.
 */
export const listPressDelay = 100;

/** The smallest a touchable gets, in dp; smaller controls extend their hit area to it. */
export const minTouchTarget = 48;

/** The gutter between a screen's edge and its content, in dp (compact width). */
export const gutter = 16;

export type ButtonSize = 'xs' | 's' | 'm' | 'l' | 'xl';

/** Buttons by size (Expressive): height, icon, side padding, icon gap, label style, outline, and the corner radii it morphs between. */
export const buttonSizes = {
  xs: { height: 32, icon: 20, padding: 12, gap: 4, label: 'labelLarge', outline: 1, pressed: 8, square: 12 },
  s: { height: 40, icon: 20, padding: 16, gap: 8, label: 'labelLarge', outline: 1, pressed: 8, square: 12 },
  m: { height: 56, icon: 24, padding: 24, gap: 8, label: 'titleMedium', outline: 1, pressed: 12, square: 16 },
  l: { height: 96, icon: 32, padding: 48, gap: 12, label: 'headlineSmall', outline: 2, pressed: 16, square: 28 },
  xl: { height: 136, icon: 40, padding: 64, gap: 16, label: 'headlineLarge', outline: 3, pressed: 16, square: 28 },
} as const satisfies Record<ButtonSize, { label: TypeRole } & Record<string, unknown>>;

export type IconButtonWidth = 'narrow' | 'default' | 'wide';

/** Icon buttons by size: height, icon and the three widths, and the radii it morphs between. */
export const iconButtonSizes = {
  xs: { height: 32, icon: 20, widths: { narrow: 28, default: 32, wide: 40 }, outline: 1, pressed: 8, square: 12 },
  s: { height: 40, icon: 24, widths: { narrow: 32, default: 40, wide: 52 }, outline: 1, pressed: 8, square: 12 },
  m: { height: 56, icon: 24, widths: { narrow: 48, default: 56, wide: 72 }, outline: 1, pressed: 12, square: 16 },
  l: { height: 96, icon: 32, widths: { narrow: 64, default: 96, wide: 128 }, outline: 2, pressed: 16, square: 28 },
  xl: { height: 136, icon: 40, widths: { narrow: 104, default: 136, wide: 184 }, outline: 3, pressed: 16, square: 28 },
} as const satisfies Record<ButtonSize, unknown>;

/** FABs: the container, its icon and its corner. */
export const fabSizes = {
  fab: { size: 56, icon: 24, radius: 16, padding: 16, gap: 8, label: 'labelLarge' },
  medium: { size: 80, icon: 28, radius: 20, padding: 26, gap: 12, label: 'titleLarge' },
  large: { size: 96, icon: 36, radius: 28, padding: 28, gap: 16, label: 'headlineSmall' },
} as const satisfies Record<string, { label: TypeRole } & Record<string, unknown>>;

/** List items: the heights by line count and the leading sizes. */
export const list = {
  height: { one: 56, two: 72, three: 88 },
  padding: 16,
  verticalPadding: 10,
  gap: 16,
  avatar: 40,
  image: 56,
  icon: 24,
  /** Expressive segmented lists: the gap between items and the corners of a group and its inner items. */
  segmentGap: 2,
  segmentOuter: 16,
  segmentInner: 4,
} as const;

/** Navigation bar (the Expressive short bar). */
export const navigationBar = { height: 64, indicatorWidth: 56, indicatorHeight: 32, icon: 24, indicatorToLabel: 4 } as const;

/**
 * Android's mini-player: a card floating over the page above the navigation bar, `gap` over the
 * bar and `margin` in from the sides, with full corners and level-2 elevation, the page fading
 * under it over `fade` (see `MaterialTabs`). Its cover is `coverInset` from its start edge, and
 * its progress runs along the straight part of its foot. 56 dp, as Material's other compact rows
 * over a bar. Now Playing grows out of exactly this shape.
 */
export const floatingMiniPlayer = { height: 56, margin: 12, gap: 8, radius: 28, coverSize: 40, coverInset: 8, coverRadius: 8, progress: 3, progressInset: { side: 20, bottom: 3 }, fade: 56 } as const;

/** Top app bars: collapsed height and the flexible bars' expanded heights. */
export const appBar = { small: 64, medium: 112, mediumWithSubtitle: 136, large: 120, largeWithSubtitle: 152, padding: 4 } as const;
