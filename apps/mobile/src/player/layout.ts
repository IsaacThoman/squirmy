import { displayFontScale, isAccessibilitySize } from '../fontScale';

/**
 * From xxLarge on (font scale 1.235) Now Playing's title wraps onto a second line rather than
 * truncate, and the artist with it; below that each is one line, as in Apple Music. At the
 * accessibility sizes it takes three.
 */
export const titleWrapFontScale = 1.2;

/**
 * How far Now Playing's title and artist grow at the accessibility sizes: on past the display
 * cap, as far as the second of them, the artwork shrinking to give them the room.
 */
export const accessibilityTitleScale = 2;

/** How many lines Now Playing's title (and artist) take at this text size. */
export function titleLines(fontScale: number): number {
  return isAccessibilitySize(fontScale) ? 3 : fontScale >= titleWrapFontScale ? 2 : 1;
}

/** The most Now Playing's title and artist grow at this text size (their `maxFontSizeMultiplier`). */
export function titleScaleCap(fontScale: number): number {
  return isAccessibilitySize(fontScale) ? accessibilityTitleScale : displayFontScale;
}

/**
 * The height of Now Playing's title and artist at the system text size: the title's lines in
 * Title 3 (25 pt each) and two of the artist line, the same size (25 pt each), which a playback status
 * ("Skipped …" and why) takes, all growing up to their cap (`titleScaleCap`). The artwork is
 * sized to leave this free whatever lines they take, so it stays put from one song to the next,
 * and gets smaller at the accessibility sizes, where the words need the room.
 */
export function metadataHeight(fontScale: number) {
  const scale = Math.min(fontScale, titleScaleCap(fontScale));
  return Math.ceil(titleLines(fontScale) * 25 * scale + 1 + 2 * 25 * scale);
}

/** The screen heights Now Playing's spacing is drawn for: an iPhone SE's, and a 6.1-inch iPhone's (as Apple Music's). */
const shortScreen = 667;
const tallScreen = 852;

export type Rhythm = {
  /** Between the artwork and the title's room. */
  artworkGap: number;
  /** Above the play button's row, below the time labels. */
  buttonsTop: number;
  /** Below the play button's row, above the volume. */
  buttonsBottom: number;
  /** Above the lyrics, device and queue buttons. */
  footerTop: number;
};

/**
 * Now Playing's vertical spacing for a screen this tall, in points: close to Apple Music's
 * on a 6.1-inch iPhone and taller ones, tighter in step with the height on shorter ones, down
 * to an iPhone SE's. The artwork takes whatever height is left, so it grows on a Pro Max.
 */
export function rhythm(screenHeight: number): Rhythm {
  const t = Math.min(1, Math.max(0, (screenHeight - shortScreen) / (tallScreen - shortScreen)));
  const step = (short: number, tall: number) => Math.round(short + (tall - short) * t);
  return { artworkGap: step(8, 16), buttonsTop: step(8, 22), buttonsBottom: step(8, 32), footerTop: step(4, 12) };
}

/** The pane needs room for lyrics and queue actions alongside the playback controls. */
export function tabletPaneWidth(width: number, height: number, fontScale: number): number {
  const playerMinimum = 400;
  const paneMinimum = Math.round(320 + 70 * Math.min(1, Math.max(0, fontScale - 1)));
  if (height < 480 || width < playerMinimum + paneMinimum) return 0;
  return Math.min(680, width - playerMinimum, Math.max(paneMinimum, Math.round(width * 0.46)));
}

/**
 * How many text sizes above the reader's the docked queue's rows are set: two, as the player's own
 * type is larger beside it, but one in a pane too narrow for that (an iPad mini held upright), where
 * two would cut most titles short.
 */
export function tabletPaneTextStep(paneWidth: number): number {
  return paneWidth >= 400 ? 2 : 1;
}

/** The largest artwork image the iPad fetches, in points: its largest cover with room to spare. */
export const tabletArtworkLimit = 1000;
/**
 * The largest the iPad's artwork gets on screen. The title and the controls are as wide as the
 * cover, so a 13-inch iPad's portrait window doesn't get a scrubber 900 points long under it.
 */
export const tabletArtworkMax = 640;

/** The iPad's artwork: as wide as its column allows, and short enough to leave the title room under it. */
export function tabletArtworkSize(width: number, deckHeight: number, metadata: number): number {
  return Math.max(1, Math.min(tabletArtworkMax, width - 48, deckHeight - metadata));
}

/**
 * Whether Now Playing puts the artwork and the controls side by side, as Apple Music does in a
 * landscape iPad window: a window clearly wider than tall, with room for two columns.
 */
export function tabletSideBySide(width: number, height: number): boolean {
  return width >= 900 && width >= height * 1.2;
}

/** The artwork beside the controls: centred in the leading half, as tall as the stage allows. */
export function sideBySideArtworkSize(width: number, stageHeight: number): number {
  return Math.max(1, Math.min(tabletArtworkMax, Math.floor(width / 2) - 72, stageHeight - 48));
}
