/**
 * The colours that change over a cover's backdrop (`ArtworkBackdrop`: an album page, Now
 * Playing). Text there is white, or black in light appearance, at the opacities Apple's pages
 * use, rather than the app's tinted grays, which would read as a second colour against the
 * cover's. The backdrop is kept dark (or light) enough that each keeps its contrast over it
 * (`backdrop.test.ts`). `theme.ts` lays them over the plain palettes.
 */
export const artworkText = {
  dark: {
    text: '#FFFFFF',
    muted: '#FFFFFFBF',
    quiet: '#FFFFFF94',
    stroke: '#FFFFFF24',
    sliderTrack: '#FFFFFF5C',
    overlay: '#FFFFFF14',
    chip: '#FFFFFF29',
    selection: '#FFFFFF1F',
    surface: '#FFFFFF24',
    fadedTitle: '#FFFFFF99',
    fadedCredit: '#FFFFFF8F',
    nowPlaying: '#FFFFFF',
    // Links, the slider's fill and toggles that are on: white, as Apple's are over a cover, not the app's lavender.
    accent: '#FFFFFF',
    onAccent: '#000000',
  },
  light: {
    text: '#000000',
    muted: '#000000A3',
    quiet: '#00000085',
    stroke: '#0000001C',
    sliderTrack: '#00000047',
    overlay: '#0000000D',
    chip: '#0000001A',
    selection: '#00000012',
    surface: '#FFFFFF66',
    fadedTitle: '#00000080',
    fadedCredit: '#0000007A',
    nowPlaying: '#000000',
    accent: '#000000',
    onAccent: '#FFFFFF',
  },
} as const;

/**
 * The format pill's fill and label (`FormatPill`): the text colour at these opacities, as hex
 * alpha. The label is 85%, not the muted 75%, which on the lightest dark backdrop drops under
 * 4.5:1 over the fill (`backdrop.test.ts`).
 */
export const pillFill = '1F';
export const pillLabel = 'D9';
