/**
 * Apple Music's playing indicator, shared by the phone's SwiftUI bars (`native/PlayingBars.tsx`)
 * and the TV's (`tv/PlayingBars.tsx`): four bars, each bouncing between its own two heights at
 * its own pace, so together they never line up into a visible loop. Heights are in points at
 * the phone's body size; `seconds` is one way, from low to high.
 */
export const playingBars = [
  { rest: 6, low: 3, high: 12, seconds: 0.47 },
  { rest: 10, low: 7, high: 14, seconds: 0.39 },
  { rest: 5, low: 4, high: 11, seconds: 0.61 },
  { rest: 8, low: 5, high: 13, seconds: 0.53 },
] as const;

export type PlayingBar = (typeof playingBars)[number];

/** Each bar's width, the space between bars, and the tallest bar, at the phone's body size. */
export const playingBarsSize = { barWidth: 3, gap: 2, height: 14 } as const;
