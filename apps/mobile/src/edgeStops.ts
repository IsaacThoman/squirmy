/** How long a scroll edge is, past the status bar, as it fades out. */
export const scrollEdgeFade = 14;

/** The blur fills the status bar, or two thirds of the fade under a pinned header. */
export function scrollEdgeBlur(solid: number, fade: number): number {
  return solid > 0 ? solid : fade * 2 / 3;
}

/** Keep the clock and status symbols over full blur, then taper to clear at the safe area's edge. */
export function scrollEdgeMask(solid: number, blurHeight: number): string[] {
  const fadeStart = solid * 0.68;
  return edgeStops(fadeStart, blurHeight - fadeStart);
}

/**
 * The scroll offsets over which a scroll edge shows (iOS): from where the content first reaches
 * the bottom of its blur, 12 points on. Before that the content stands clear of it. Content that
 * starts inside the safe area (a negative gap: a title row beside the iPad's tabs) would be under
 * the blur at rest, so there the edge comes in as soon as the page scrolls.
 */
export function scrollEdgeReveal(solid: number, fade: number, contentGap = 0): [number, number] {
  const reachesEdge = contentGap < 0 ? 0 : solid - scrollEdgeBlur(solid, fade) + contentGap;
  return [reachesEdge, reachesEdge + 12];
}

/**
 * Alpha stops, evenly spaced from the top of an edge `solid + fade` tall: fully on over `solid`,
 * then easing out to nothing. Evenly spaced because SwiftUI's gradient takes colors only.
 */
export function edgeStops(solid: number, fade: number, count = 16): string[] {
  const height = solid + fade;
  return Array.from({ length: count }, (_, index) => {
    const at = height * index / (count - 1);
    const t = fade > 0 ? Math.min(Math.max((at - solid) / fade, 0), 1) : at > solid ? 1 : 0;
    const alpha = 1 - t * t * (3 - 2 * t);
    return `#FFFFFF${Math.round(alpha * 255).toString(16).padStart(2, '0').toUpperCase()}`;
  });
}

/**
 * What a scroll edge draws besides its blur (iOS): nothing under the status bar, where every page
 * shows the same plain blur whatever colour is behind it; the page colour's fade under a pinned
 * header (`underHeader`); and only the fade, with no blur, for Reduce Transparency (`plain`).
 */
export function scrollEdgeFadeKind(statusBar: boolean, reduceTransparency: boolean): 'plain' | 'underHeader' | null {
  if (reduceTransparency) return 'plain';
  return statusBar ? null : 'underHeader';
}
