import type { Artwork } from '@squirmy/contracts';
import type { Collection } from './collections';
import { mosaicCovers } from './mosaic';

/** The largest square preview on wide screens (iPad) so the artwork stays balanced in the viewport. */
const maxPreviewSize = 600;
/** Horizontal margin between the enlarged artwork and the screen edge. */
const sideMargin = 20;
/** Room kept above the artwork for the floating close button. */
const topChrome = 64;
/** Room kept below the artwork for the title and subtitle caption. */
const bottomChrome = 92;

export const MAX_PREVIEW_ZOOM = 3;
export const DOUBLE_TAP_ZOOM = 2;

export type PreviewFrame = { x: number; y: number; size: number };

/**
 * The artwork(s) a collection page can preview in full: a 4-cover mosaic for playlists and mixes
 * with four or more distinct covers, the single cover otherwise, or an empty list for built-in
 * placeholders that have no real artwork.
 */
export function previewArtworks(item: Pick<Collection, 'artwork' | 'artworks'>): readonly Artwork[] {
  const covers = mosaicCovers(item.artworks ?? []);
  if (covers.length >= 4) return covers.slice(0, 4);
  if (covers[0]) return [covers[0]];
  if (item.artwork) return [item.artwork];
  return [];
}

/** Whether a collection's cover has real artwork that opens a larger preview on tap. */
export function hasPreviewArtwork(item: Pick<Collection, 'artwork' | 'artworks'>): boolean {
  return previewArtworks(item).length > 0;
}

/** The centered square frame of the enlarged artwork inside `window`, clear of safe areas and chrome. */
export function previewFrame(
  window: { width: number; height: number },
  insets: { top: number; bottom: number; left?: number; right?: number },
): PreviewFrame {
  const sideInset = Math.max(insets.left ?? 0, insets.right ?? 0) + sideMargin;
  const top = insets.top + topChrome;
  const bottom = insets.bottom + bottomChrome;
  const availableWidth = Math.max(120, window.width - sideInset * 2);
  const availableHeight = Math.max(120, window.height - top - bottom);
  const size = Math.floor(Math.min(availableWidth, availableHeight, maxPreviewSize));
  return {
    x: Math.round((window.width - size) / 2),
    y: Math.round(top + (availableHeight - size) / 2),
    size,
  };
}

/** Clamps a settled zoom scale to the supported range. */
export function clampZoom(scale: number): number {
  'worklet';
  return Math.min(MAX_PREVIEW_ZOOM, Math.max(1, scale));
}

/** Soft resistance past the zoom limits while a pinch is active. */
export function rubberBandZoom(scale: number): number {
  'worklet';
  if (scale < 1) return Math.max(0.75, 1 - (1 - scale) * 0.35);
  if (scale > MAX_PREVIEW_ZOOM) return Math.min(MAX_PREVIEW_ZOOM + 0.6, MAX_PREVIEW_ZOOM + (scale - MAX_PREVIEW_ZOOM) * 0.25);
  return scale;
}

/** Keeps a zoomed preview panned within its own edges so the artwork cannot be dragged off screen. */
export function clampPan(offset: number, size: number, scale: number): number {
  'worklet';
  const limit = Math.max(0, (size * (scale - 1)) / 2);
  return Math.min(limit, Math.max(-limit, offset));
}

/** Whether a vertical drag at 1× zoom travelled far or fast enough to dismiss the preview. */
export function shouldDismissPreview(translationY: number, velocityY: number): boolean {
  'worklet';
  const distance = Math.abs(translationY);
  return distance >= 100 || (Math.abs(velocityY) >= 700 && distance >= 24);
}

/** Secondary caption line beneath the title: artist credit first, else the page's info line. */
export function previewSubtitle(artist?: string, info?: string): string | undefined {
  const text = (artist?.trim() || info?.trim()) ?? '';
  return text || undefined;
}
