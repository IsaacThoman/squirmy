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

/**
 * As the picture grows, move its center from the captioned layout to the screen center.
 * Once it fills this axis, either edge can reach the screen edge and no farther.
 */
function boundedOffset(offset: number, center: number, size: number, scaled: number, extent: number): number {
  'worklet';
  const middle = extent / 2 - center;
  if (scaled < extent) return middle * (scaled - size) / (extent - size);
  const limit = (scaled - extent) / 2;
  return Math.min(middle + limit, Math.max(middle - limit, offset));
}

/**
 * Carry the point under the previous midpoint to the new one. Each step starts from what is
 * actually on screen, so reversing at a pan or scale limit takes effect on the first move.
 */
export function moveArtwork(
  current: ArtworkTransform, from: Contact, to: Contact, layout: ViewerLayout, screen: { width: number; height: number },
): ArtworkTransform {
  'worklet';
  const scale = from.span && to.span ? clampZoom(current.scale * to.span / from.span) : current.scale;
  if (scale === 1) return fit;
  const ratio = scale / current.scale;
  const { size, left, top } = layout;
  const cx = left + size / 2;
  const cy = top + size / 2;
  const x = to.x - cx - (from.x - cx - current.x) * ratio;
  const y = to.y - cy - (from.y - cy - current.y) * ratio;
  return {
    scale,
    x: boundedOffset(x, cx, size, size * scale, screen.width),
    y: boundedOffset(y, cy, size, size * scale, screen.height),
  };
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
