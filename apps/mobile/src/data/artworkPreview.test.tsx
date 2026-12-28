// @vitest-environment jsdom
import { registerExternalArtwork } from '@squirmy/client-core';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gradientThumbhash } from '../backdrop';
import { ArtworkPreviewContext, ArtworkPreviews, useArtworkPreview, useGenrePreviews } from './artworkPreview';
import { KeptArtwork } from './keptArtwork';

const image = vi.hoisted(() => ({
  loadAsync: vi.fn(), generateThumbhashAsync: vi.fn(), getCachePathAsync: vi.fn(), release: vi.fn(),
}));
vi.mock('expo-image', () => ({ Image: image }));

const server = 'https://music.test';
const cover = { id: '11111111-1111-8111-9111-111111111111', color: null, thumbhash: null };
const other = { ...cover, id: '22222222-2222-8222-9222-222222222222' };
const blue = gradientThumbhash(['#11ffee', '#0000ff']);
const red = gradientThumbhash(['#ff2200', '#ffdd33']);
const resolveArt = vi.fn(() => server + '/cover?apiKey=private');
let release: () => void;

function setup(offline = false) {
  const kept = new KeptArtwork();
  const previews = new ArtworkPreviews(server, kept);
  function wrapper({ children }: PropsWithChildren) {
    return <ArtworkPreviewContext value={{ previews, offline }}>{children}</ArtworkPreviewContext>;
  }
  return { kept, previews, wrapper };
}

describe('external cover previews', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    release = registerExternalArtwork(server, { artwork: resolveArt });
    image.loadAsync.mockResolvedValue({ release: image.release });
    image.generateThumbhashAsync.mockResolvedValue(blue);
    image.getCachePathAsync.mockResolvedValue(null);
  });

  afterEach(() => {
    cleanup();
    release();
  });

  it('generates one small preview for the page, edge and player, with no credentials in the cache key', async () => {
    const { wrapper, previews } = setup();
    const { result } = renderHook(() => [useArtworkPreview(cover), useArtworkPreview(cover)], { wrapper });
    await waitFor(() => expect(result.current[1]?.thumbhash).toBe(blue));
    expect(result.current[0]?.color).toMatch(/^#[0-9a-f]{6}$/);
    expect(image.loadAsync).toHaveBeenCalledExactlyOnceWith(
      { uri: server + '/cover?apiKey=private', cacheKey: cover.id + ':160' }, { maxWidth: 100, maxHeight: 100 },
    );
    expect(image.release).toHaveBeenCalledTimes(1);
    expect(cover.thumbhash).toBeNull();
    await previews.load(cover.id, null, false);
    expect(image.loadAsync).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(previews.get(cover.id))).not.toContain('private');
  });

  it('shares the preview between genre tiles and details and keeps empty tiles untouched', async () => {
    const { wrapper } = setup();
    const { result, rerender } = renderHook(() => ({
      tiles: useGenrePreviews([{ artwork: cover }, { artwork: null }, { artwork: cover }]),
      detail: useArtworkPreview(cover),
    }), { wrapper });
    await waitFor(() => expect(result.current.tiles[0]?.artwork?.thumbhash).toBe(blue));
    rerender();
    expect(result.current.tiles[1]?.artwork).toBeNull();
    expect(result.current.tiles[2]?.artwork).toEqual(result.current.detail);
    expect(image.loadAsync).toHaveBeenCalledOnce();
  });

  it('uses downloaded artwork after an offline restart and never attempts the server', async () => {
    const { wrapper, kept } = setup(true);
    vi.spyOn(kept, 'uri').mockReturnValue('file:///downloads/cover.webp');
    const { result } = renderHook(() => useArtworkPreview(cover), { wrapper });
    await waitFor(() => expect(result.current?.thumbhash).toBe(blue));
    expect(image.loadAsync.mock.calls[0]![0].uri).toBe('file:///downloads/cover.webp');
    expect(resolveArt).not.toHaveBeenCalled();
  });

  it('does not reuse a previous cover if the song changes while decoding', async () => {
    const { wrapper } = setup();
    let finish!: (hash: string) => void;
    image.generateThumbhashAsync.mockReturnValueOnce(new Promise<string>(resolve => { finish = resolve; })).mockResolvedValueOnce(red);
    const { result, rerender } = renderHook((art: typeof cover | null) => useArtworkPreview(art), { initialProps: cover as typeof cover | null, wrapper });
    await waitFor(() => expect(image.generateThumbhashAsync).toHaveBeenCalledTimes(1));
    rerender(other);
    await waitFor(() => expect(result.current?.thumbhash).toBe(red));
    await act(async () => finish(blue));
    expect(result.current).toMatchObject({ id: other.id, thumbhash: red });
    rerender(null);
    expect(result.current).toBeNull();
  });

  it('samples lazy Squirmy covers without a ThumbHash using the shared webp cache key', async () => {
    const { wrapper } = setup();
    const native = { id: '00000000-0000-4000-9000-000000000000', color: null, thumbhash: null };
    const { result } = renderHook(() => useArtworkPreview(native), { wrapper });
    await waitFor(() => expect(result.current?.thumbhash).toBe(blue));
    expect(result.current?.color).toMatch(/^#[0-9a-f]{6}$/);
    expect(image.loadAsync).toHaveBeenCalledExactlyOnceWith(
      { uri: `${server}/api/v1/art/${native.id}/160.webp`, cacheKey: `${native.id}:160.webp` },
      { maxWidth: 100, maxHeight: 100 },
    );
  });

  it('falls back to larger cached webp renditions offline for Squirmy covers', async () => {
    const { wrapper } = setup(true);
    const native = { id: '00000000-0000-4000-9000-000000000001', color: null, thumbhash: null };
    image.getCachePathAsync.mockImplementation(async (key: string) => key === `${native.id}:600.webp` ? '/cache/600.webp' : null);
    const { result } = renderHook(() => useArtworkPreview(native), { wrapper });
    await waitFor(() => expect(result.current?.thumbhash).toBe(blue));
    expect(image.loadAsync).toHaveBeenCalledExactlyOnceWith(
      { uri: 'file:///cache/600.webp', cacheKey: `${native.id}:600.webp` },
      { maxWidth: 100, maxHeight: 100 },
    );
  });

  it('leaves covers with a ThumbHash and synthetic ids alone and retries after a failed decode', async () => {
    const { wrapper, previews } = setup();
    const special = { id: 'special-liked', color: '#7862B4', thumbhash: null };
    const made = { ...cover, thumbhash: red };
    const { result } = renderHook(() => [useArtworkPreview(special), useArtworkPreview(made)], { wrapper });
    expect(result.current).toEqual([special, made]);
    expect(image.loadAsync).not.toHaveBeenCalled();
    image.generateThumbhashAsync.mockRejectedValueOnce(new Error('Invalid image'));
    expect(await previews.load(cover.id, null, false)).toBeNull();
    expect(image.release).toHaveBeenCalledOnce();
    expect((await previews.load(cover.id, null, false))?.thumbhash).toBe(blue);
  });
});
