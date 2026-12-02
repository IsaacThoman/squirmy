/** What `coversScreen` reads of the player's transition (`Motion`), as shared values. */
type CoverMotion = {
  active: { value: boolean };
  expanding: { value: boolean };
  dragging: { value: boolean };
  lead: { value: number };
};

/**
 * Now Playing is open over the whole screen and not on its way back: nothing under it shows.
 * A worklet. It stops covering as soon as it starts to close or a finger drags it, so what is
 * under it can move again before it shows.
 */
export function coversScreen(motion: CoverMotion): boolean {
  'worklet';
  return motion.active.value && motion.expanding.value && !motion.dragging.value && motion.lead.value > 0.985;
}
