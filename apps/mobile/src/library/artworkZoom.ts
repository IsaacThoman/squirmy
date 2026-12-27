/** A rectangle in window coordinates. */
export type Rect = { x: number; y: number; width: number; height: number };

/** Where the viewer draws the artwork: a square `size` wide with its top left corner at `left`, `top`. */
export type ViewerLayout = { size: number; left: number; top: number };

/** Room kept between the artwork and the screen's sides. */
const sideMargin = 20;
/** Room kept above and below the artwork for the close button and the edges. */
const endMargin = 64;
/** Wider than this the artwork stops growing, as on an iPad in landscape. */
const largest = 760;
/** The most a pinch zooms in. */
export const maxZoom = 5;
/** How far a double tap zooms in. */
export const doubleTapZoom = 2.5;
export const artworkTapDistance = 10;

type TouchPosition = { pageX: number; pageY: number };

/** A cancelled navigation drag may end inside the cover. Remember the
 * entire stroke, including a drag that comes back to its starting point. */
export function artworkTap() {
  let start: TouchPosition | null = null;
  function move({ pageX, pageY }: TouchPosition) {
    if (start && Math.hypot(pageX - start.pageX, pageY - start.pageY) > artworkTapDistance) start = null;
  }
  return {
    begin({ pageX, pageY }: TouchPosition) { start = { pageX, pageY }; },
    move,
    accepts(release?: TouchPosition) {
      // Accessibility activation has no touch sequence.
      if (!release) return true;
      move(release);
      return start !== null;
    },
  };
}

/**
 * The artwork's square, as large as the screen allows: inside the sides, and with the room for
 * `caption` under it, centered between the safe area's top and bottom.
 */
export function viewerLayout(screen: { width: number; height: number }, insets: { top: number; bottom: number }, caption: number): ViewerLayout {
  const room = screen.height - insets.top - insets.bottom;
  const size = Math.floor(Math.max(120, Math.min(screen.width - sideMargin * 2, room - endMargin * 2 - caption, largest)));
  return { size, left: (screen.width - size) / 2, top: insets.top + (room - size - caption) / 2 };
}

/**
 * How the artwork's square starts out, and ends up when it closes: over `origin`, the cover it
 * grew out of. Offsets are from the square's place in `layout` to the origin's center; the
 * scale fits the square to the origin's shorter side (an artist's banner is taller than wide).
 */
export function originTransform(origin: Rect, layout: ViewerLayout): { x: number; y: number; scale: number } {
  'worklet';
  const half = layout.size / 2;
  return {
    x: origin.x + origin.width / 2 - (layout.left + half),
    y: origin.y + origin.height / 2 - (layout.top + half),
    scale: Math.min(origin.width, origin.height) / layout.size,
  };
}

/** Keeps zoom strictly within `[1, maxZoom]` with no rubber-band overshoot. */
export function clampZoom(scale: number): number {
  'worklet';
  return Math.min(maxZoom, Math.max(1, scale));
}

type ArtworkTransform = { scale: number; x: number; y: number };
export const fit: ArtworkTransform = { scale: 1, x: 0, y: 0 };

type Point = { x: number; y: number };
type Touch = Point & { id: number };
export type Contact = Point & { span: number };

/** Gesture Handler includes the fingers that just lifted in allTouches on both platforms. */
export function remainingTouches(allTouches: readonly Touch[], lifted: readonly Touch[]): Touch[] {
  'worklet';
  return allTouches.filter(touch => !lifted.some(up => up.id === touch.id));
}

/** Measure in the stationary viewer, never in the picture being transformed. */
export function contact(touches: readonly Point[]): Contact | null {
  'worklet';
  const [a, b] = touches;
  if (!a || touches.length > 2) return null;
  if (!b) return { x: a.x, y: a.y, span: 0 };
  // A minimum separation keeps nearly coincident fingers from multiplying tiny movements.
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, span: Math.max(16, Math.hypot(b.x - a.x, b.y - a.y)) };
}

/** Outside an edge, dragging can bring that edge back but cannot push the picture out of reach. */
function panOffset(offset: number, from: number, to: number, half: number): number {
  'worklet';
  if ((from > offset + half && to < from) || (from < offset - half && to > from)) return offset;
  return offset + to - from;
}

/**
 * Carry the detail under the previous midpoint to the new one, even when that exposes
 * the backdrop. Clamping either axis to the screen would move a corner out of the pinch.
 */
export function moveArtwork(current: ArtworkTransform, from: Contact, to: Contact, layout: ViewerLayout): ArtworkTransform {
  'worklet';
  if (current.scale === 1 && !from.span) return current;
  const scale = from.span && to.span ? clampZoom(current.scale * to.span / from.span) : current.scale;
  const ratio = scale / current.scale;
  const cx = layout.left + layout.size / 2;
  const cy = layout.top + layout.size / 2;
  if (!from.span) {
    const half = layout.size * scale / 2;
    return {
      scale,
      x: panOffset(current.x, from.x - cx, to.x - cx, half),
      y: panOffset(current.y, from.y - cy, to.y - cy, half),
    };
  }
  return {
    scale,
    x: to.x - cx - (from.x - cx - current.x) * ratio,
    y: to.y - cy - (from.y - cy - current.y) * ratio,
  };
}

/** On release let any corner rest at the viewer's center, but never leave the picture off screen. */
export function restingArtwork(current: ArtworkTransform, size: number): ArtworkTransform {
  'worklet';
  const { scale, x, y } = current;
  if (scale <= 1.01) return fit;
  const half = size * scale / 2;
  if (Math.abs(x) <= half && Math.abs(y) <= half) return current;
  return { scale, x: Math.max(-half, Math.min(half, x)), y: Math.max(-half, Math.min(half, y)) };
}

/** Only a fresh one-finger drag of the fitted cover can start a dismissal. */
export function startsDismissal(scale: number, from: Contact, to: Contact): boolean {
  'worklet';
  return scale === 1 && from.span === 0 && to.span === 0 && to.y - from.y > Math.abs(to.x - from.x);
}

/** Match Now Playing's 88-point pull or quick downward flick, ignoring small movements. */
export function dismissesArtwork(distance: number, elapsedMs: number): boolean {
  'worklet';
  return distance >= 88 || (distance >= 28 && distance * 1000 > 760 * elapsedMs);
}
