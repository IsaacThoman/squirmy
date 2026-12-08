/**
 * "Continue from here" on Android lives in the song's sheet, not on its row: the row of the song
 * playing from another list offers it as it opens the sheet (a route, which cannot take the
 * row's handler as a parameter), and the sheet takes the offer when it opens for that song. An
 * offer is taken once and only shortly after it was made, so a sheet opened another way (Now
 * Playing, the queue) for the same song never shows a stale one.
 */
let offer: { trackId: string; at: number; run: () => void } | null = null;

/** How long an offer waits for its sheet to open. */
const offerLifetimeMs = 3000;

/** The row of `trackId` is opening its sheet: offer `run` ("Continue from here") there, or nothing. */
export function offerContinue(trackId: string, run: (() => void) | null, now = Date.now()) {
  offer = run ? { trackId, at: now, run } : null;
}

/** The offer for `trackId`'s sheet, once: null when there is none or it is not for this song. */
export function takeContinueOffer(trackId: string, now = Date.now()): (() => void) | null {
  const taken = offer;
  offer = null;
  if (!taken || taken.trackId !== trackId || now - taken.at > offerLifetimeMs) return null;
  return taken.run;
}
