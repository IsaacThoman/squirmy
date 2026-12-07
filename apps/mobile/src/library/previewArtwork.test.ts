import type { Artwork } from '@squirmy/contracts';
import { describe, expect, it } from 'vitest';
import {
  clampPan, clampZoom, hasPreviewArtwork, MAX_PREVIEW_ZOOM, previewArtworks, previewFrame, previewSubtitle, rubberBandZoom, shouldDismissPreview,
} from './previewArtwork';

const art = (id: string): Artwork => ({ id, color: '#112233', thumbhash: null });

describe('previewArtworks', () => {
  it('returns the single cover for an album or artist', () => {
    const cover = art('a1');
    expect(previewArtworks({ artwork: cover })).toEqual([cover]);
    expect(hasPreviewArtwork({ artwork: cover })).toBe(true);
  });

  it('returns four unique covers for a mosaic playlist or mix', () => {
    const covers = [art('a1'), art('a2'), art('a1'), art('a3'), art('a4'), art('a5')];
    expect(previewArtworks({ artworks: covers })).toEqual([art('a1'), art('a2'), art('a3'), art('a4')]);
    expect(hasPreviewArtwork({ artworks: covers })).toBe(true);
  });

  it('returns the first cover when a playlist has fewer than four distinct covers', () => {
    expect(previewArtworks({ artworks: [art('a1'), art('a2'), art('a1')] })).toEqual([art('a1')]);
  });

  it('returns empty for collections without real artwork', () => {
    expect(previewArtworks({})).toEqual([]);
    expect(previewArtworks({ artwork: null, artworks: [] })).toEqual([]);
    expect(hasPreviewArtwork({ artwork: null })).toBe(false);
  });
});

describe('previewFrame', () => {
  it('fits a square preview cleanly on an iPhone portrait screen', () => {
    const frame = previewFrame({ width: 393, height: 852 }, { top: 59, bottom: 34 });
    expect(frame.size).toBe(353);
    expect(frame.x).toBe(20);
    expect(frame.y).toBeGreaterThanOrEqual(59 + 64);
    expect(frame.y + frame.size).toBeLessThanOrEqual(852 - 34 - 92);
  });

  it('caps the preview size on wide iPad windows', () => {
    const frame = previewFrame({ width: 1032, height: 1376 }, { top: 24, bottom: 20 });
    expect(frame.size).toBe(600);
    expect(frame.x).toBe(216);
  });

  it('respects horizontal safe areas in landscape', () => {
    const frame = previewFrame({ width: 852, height: 393 }, { top: 0, bottom: 21, left: 59, right: 59 });
    expect(frame.size).toBe(393 - 64 - (21 + 92));
    expect(frame.x).toBe(Math.round((852 - frame.size) / 2));
  });
});

describe('zoom and dismiss helpers', () => {
  it('clamps zoom and applies soft resistance past the bounds', () => {
    expect(clampZoom(0.5)).toBe(1);
    expect(clampZoom(2)).toBe(2);
    expect(clampZoom(5)).toBe(MAX_PREVIEW_ZOOM);
    expect(rubberBandZoom(0.5)).toBeGreaterThan(0.75);
    expect(rubberBandZoom(0.5)).toBeLessThan(1);
    expect(rubberBandZoom(MAX_PREVIEW_ZOOM + 1)).toBeGreaterThan(MAX_PREVIEW_ZOOM);
    expect(rubberBandZoom(MAX_PREVIEW_ZOOM + 1)).toBeLessThan(MAX_PREVIEW_ZOOM + 0.6);
  });

  it('clamps pan offsets to the zoomed artwork bounds', () => {
    expect(clampPan(50, 350, 1)).toBe(0);
    expect(clampPan(100, 350, 2)).toBe(100);
    expect(clampPan(300, 350, 2)).toBe(175);
    expect(clampPan(-300, 350, 2)).toBe(-175);
  });

  it('dismisses on a long drag or a fast vertical flick', () => {
    expect(shouldDismissPreview(110, 0)).toBe(true);
    expect(shouldDismissPreview(-110, 0)).toBe(true);
    expect(shouldDismissPreview(30, 800)).toBe(true);
    expect(shouldDismissPreview(-30, -800)).toBe(true);
    expect(shouldDismissPreview(40, 200)).toBe(false);
    expect(shouldDismissPreview(10, 900)).toBe(false);
  });

  it('chooses artist before info for the preview subtitle', () => {
    expect(previewSubtitle('Radiohead', 'Rock · 2007')).toBe('Radiohead');
    expect(previewSubtitle(undefined, 'Playlist')).toBe('Playlist');
    expect(previewSubtitle('', '   ')).toBeUndefined();
  });
});
