/**
 * How a collection page's title sits in its header on Android (`PageChrome.tsx`): beside the
 * cover while it fits there in three lines, or stacked under the cover across the full width,
 * so a long title is never cut and its artist keeps to one line.
 */
export type HeaderTitleLayout = {
  stacked: boolean;
  variant: 'headlineMediumEmphasized' | 'headlineSmallEmphasized' | 'titleLargeEmphasized';
  /**
   * Under a stacked title, the artist's size in sp when titleMedium would not fit on its one line
   * (shrunk to fit, no smaller than 12 sp, past which it ends in an ellipsis); null at titleMedium.
   */
  artistSize: number | null;
};

/** The type sizes the title steps through, in sp. */
const sizes = { headlineMediumEmphasized: 28, headlineSmallEmphasized: 24, titleLargeEmphasized: 22 } as const;
/** The emphasized face's average advance, as a share of its size (Google Sans Flex bold, mixed case). */
const advance = 0.56;
/** The artist line's size beside the cover (titleMedium) and how many lines it may take there. */
const artistSize = 16;

/** The smallest the artist line shrinks to under a stacked title, in sp. */
const minArtistSize = 12;

/**
 * About how wide `text` runs on one line at 1 sp. A line that must not run over takes a wider
 * advance than `wrappedLines`: measured on device, the bold face at titleMedium's tracking runs
 * nearer 0.6 em a character than 0.56.
 */
function lineWidth(text: string): number {
  const words = text.split(/\s+/).filter(Boolean);
  return 0.62 * (words.join('').length + (words.length - 1) * 0.5);
}

/**
 * About how many lines `text` wraps to at `size` sp in `width` dp: words packed greedily, as
 * Android breaks lines, each character at the face's average advance. An estimate, kept a
 * little generous so a title that might not fit beside the cover stacks rather than gets cut.
 */
export function wrappedLines(text: string, size: number, width: number): number {
  const perChar = size * advance;
  const space = perChar * 0.5;
  let lines = 1;
  let used = 0;
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const w = word.length * perChar;
    if (used > 0 && used + space + w > width) {
      lines += 1;
      used = 0;
    }
    // A word wider than the line breaks inside itself.
    if (w > width) {
      lines += Math.floor(w / width);
      used = w % width;
    } else {
      used += (used > 0 ? space : 0) + w;
    }
  }
  return lines;
}

/**
 * Beside the cover: headlineMedium, a step down past 18 characters and another past 40, as long
 * as the title fits in three lines and the artist in two at the user's text size. Otherwise the
 * title goes under the cover across the full width at headlineSmall (titleLarge when that would
 * still take more than four lines), wrapping as far as it needs, and the artist keeps to one line
 * under it, shrunk when titleMedium would not fit (an ellipsis past 12 sp).
 */
export function headerTitleLayout({ title, artist, column, full, titleScale, artistScale }: {
  title: string;
  artist?: string | null;
  /** The text column beside the cover, in dp. */
  column: number;
  /** The header's full width inside its margins, in dp. */
  full: number;
  /** The font scale the title grows by (capped at the display scale) and the artist's (the secondary scale). */
  titleScale: number;
  artistScale: number;
}): HeaderTitleLayout {
  const variant = title.length > 40 ? 'titleLargeEmphasized' : title.length > 18 ? 'headlineSmallEmphasized' : 'headlineMediumEmphasized';
  const titleFits = wrappedLines(title, sizes[variant] * titleScale, column) <= 3;
  const artistFits = !artist || wrappedLines(artist, artistSize * artistScale, column) <= 2;
  if (titleFits && artistFits) return { stacked: false, variant, artistSize: null };
  const stackedFits = wrappedLines(title, sizes.headlineSmallEmphasized * titleScale, full) <= 4;
  return {
    stacked: true,
    variant: stackedFits ? 'headlineSmallEmphasized' : 'titleLargeEmphasized',
    artistSize: artist ? stackedArtistSize(artist, full, artistScale) : null,
  };
}

function stackedArtistSize(artist: string, full: number, scale: number): number | null {
  const fits = Math.floor(full / (lineWidth(artist) * scale) * 2) / 2;
  return fits >= artistSize ? null : Math.max(minArtistSize, fits);
}
