/**
 * How Now Playing's content and the mini-player's trade places as the player opens and closes,
 * by `lead` (0 in the mini-player, 1 open). The mini-player's title and timeline fade out as the
 * player's fade in, overlapping a little: with a gap between them the card held only the cover
 * for a couple of frames, a card with nothing on it. They never both show at more than a third,
 * so two titles or two progress bars are never read at once.
 */
export const bubbleFades = [0.08, 0.26] as const;
export const playerFades = [0.2, 0.48] as const;

function ramp(value: number, [from, to]: readonly [number, number]) {
  'worklet';
  return Math.min(1, Math.max(0, (value - from) / (to - from)));
}

/** How much of the mini-player's own content shows while the player grows out of it. */
export function bubbleShown(lead: number) {
  'worklet';
  return 1 - ramp(lead, bubbleFades);
}

/** How much of the player's own content shows (its title, transport and the rest). */
export function playerShown(lead: number) {
  'worklet';
  return ramp(lead, playerFades);
}
