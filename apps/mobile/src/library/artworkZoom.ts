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
 * Critically damped spring for settling zoom, pan and cancelled drags without bounce.
 * Reanimated 4 defaults `mass` to 4, so `mass: 1` is explicit alongside `overshootClamping`.
 */
export const settleSpring = {
  mass: 1,
  stiffness: 320,
  damping: 2 * Math.sqrt(320),
  overshootClamping: true,
} as const;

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

/**
 * The offset that keeps the point under the fingers (`focal`, from the square's center) still
 * while the zoom goes from `startZoom` to `zoom`, starting from `startOffset`.
 */
export function zoomOffset(focal: number, startOffset: number, startZoom: number, zoom: number): number {
  'worklet';
  return focal - (focal - startOffset) * (zoom / startZoom);
}

/** How far the zoomed artwork may move along one axis before its edge leaves the screen's (`extent` wide). */
export function panLimit(size: number, zoom: number, extent: number): number {
  'worklet';
  return Math.max(0, (size * zoom - extent) / 2);
}

export function clamp(value: number, limit: number): number {
  'worklet';
  return Math.min(limit, Math.max(-limit, value));
}

/**
 * Soft resistance past `[min, max]`, as a scroll view gives at its edges. Values inside the
 * range pass through unchanged; values past it approach `min - minGive` or `max + maxGive`.
 */
export function rubberBand(value: number, min: number, max: number, minGive: number, maxGive = minGive): number {
  'worklet';
  if (value < min) {
    const over = min - value;
    return min - (over * minGive) / (over + minGive);
  }
  if (value > max) {
    const over = value - max;
    return max + (over * maxGive) / (over + maxGive);
  }
  return value;
}

/** Whether a drag of the unzoomed artwork, let go with `velocity`, closes the viewer. */
export function dismisses(translation: number, velocity: number): boolean {
  'worklet';
  return Math.abs(translation) > 110 || (Math.abs(velocity) > 900 && Math.sign(velocity) === Math.sign(translation));
}
