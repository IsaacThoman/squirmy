/**
 * The queue clips its current song to the list's bounds. When that row has
 * scrolled away, bringing back its unmasked copy would draw over the grabber
 * or the transport. Reveal it at the compact header as the list fades instead.
 */
export function queueHandoff(shift: number, height: number, top: number, size: number, shown: number, player: number) {
  'worklet';
  const bottom = height - top - size;
  if (shift >= -top && shift <= bottom) return { shift: shift * shown, opacity: 1 };
  // A partly visible row gives up just the part outside the list. Once clear of
  // the list the cover must still reach the mini-player, even with Queue selected.
  const clipped = Math.min(1, Math.max(-top - shift, shift - bottom) / size);
  const list = Math.min(shown, player);
  // Keep the visible part at its edge. Scaling the offset by its visibility would
  // move a half-clipped bottom row halfway up the queue on the first frame.
  const edge = clipped === 1 ? 0 : Math.min(bottom, Math.max(-top, shift));
  return { shift: edge * shown, opacity: 1 - clipped * list };
}
