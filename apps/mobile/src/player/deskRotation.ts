export type Rotation = 0 | 90 | -90;

/** Gravity in m/s², in screen coordinates. Hold the current view between orientations and while flat. */
export function deskRotation(x: number, y: number): Rotation | null {
  'worklet';
  if (Math.abs(x) >= 6 && Math.abs(x) > Math.abs(y) * 1.6) return x > 0 ? -90 : 90;
  if (Math.abs(y) >= 6 && Math.abs(y) > Math.abs(x) * 1.6) return 0;
  return null;
}
