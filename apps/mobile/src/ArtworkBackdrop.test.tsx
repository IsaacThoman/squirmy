// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backdropColor } from '@squirmy/client-core';
import { backdropImage, gradientThumbhash, pageBackdrop } from './backdrop';
import { ArtworkBackdrop } from './ArtworkBackdrop';
import { ArtworkBackdrop as TvArtworkBackdrop } from './tv/ArtworkBackdrop';

const state = {
  appearance: 'light' as 'dark' | 'light',
  contrast: false,
  reduceTransparency: false,
  reduceMotion: false,
  style: { blur: true, vibrant: false },
};

vi.mock('react-native', () => ({
  StyleSheet: { absoluteFill: {} },
  View: ({ children, style }: PropsWithChildren<{ style: { backgroundColor?: string }[] }>) =>
    <div data-color={style.find(part => part.backgroundColor)?.backgroundColor}>{children}</div>,
}));
vi.mock('expo-image', () => ({
  Image: ({ source, transition, cachePolicy }: { source: { uri: string }; transition: number; cachePolicy?: string }) =>
    <img src={source.uri} data-transition={transition} data-cache-policy={cachePolicy} />,
}));
vi.mock('react-native-reanimated', () => ({ useReducedMotion: () => state.reduceMotion }));
vi.mock('./theme', () => ({
  useAppearance: () => state.appearance,
  useAccessibilityLook: () => ({ contrast: state.contrast, reduceTransparency: state.reduceTransparency }),
}));
vi.mock('./backdropStyle', () => ({ backdropStyleAvailable: () => true, useBackdropStyle: () => state.style }));

// Liked Songs' gradient, as its page takes it (`collectionBackdrop`).
const artwork = { id: 'cover', color: '#7862B4', thumbhash: gradientThumbhash(['#C6B4FA', '#7862B4', '#30274A']) };
const secondArtwork = { id: 'cover-2', color: '#2F6F8F', thumbhash: gradientThumbhash(['#9CD9F0', '#2F6F8F', '#102733']) };

function draw(dark?: boolean) {
  const root = document.createElement('div');
  root.innerHTML = renderToStaticMarkup(<ArtworkBackdrop artwork={artwork} {...dark === undefined ? {} : { dark }} />);
  const image = root.querySelector('img');
  return {
    color: root.querySelector('div')!.dataset.color,
    uri: image?.getAttribute('src') ?? null,
    transition: image?.dataset.transition,
    cachePolicy: image?.dataset.cachePolicy,
  };
}

describe('ArtworkBackdrop', () => {
  beforeEach(() => {
    Object.assign(state, { appearance: 'light', contrast: false, reduceTransparency: false, reduceMotion: false, style: { blur: true, vibrant: false } });
  });

  it('draws the system appearance by default, and Dark with `dark` in Light Mode too, as Now Playing', () => {
    expect(draw()).toMatchObject({ color: backdropColor(artwork.color, 'light'), uri: backdropImage(artwork.thumbhash, 'light')!.uri });
    expect(draw(true)).toMatchObject({ color: backdropColor(artwork.color, 'dark'), uri: backdropImage(artwork.thumbhash, 'dark')!.uri });
  });

  it('follows Background Blur and Vibrant with `dark` as album pages do', () => {
    state.style = { blur: true, vibrant: true };
    expect(draw(true)).toMatchObject({
      color: backdropColor(artwork.color, 'dark', { vibrant: true }),
      uri: backdropImage(artwork.thumbhash, 'dark', false, true)!.uri,
    });
    state.style = { blur: false, vibrant: true };
    const page = pageBackdrop(artwork, 'dark');
    expect(draw(true)).toMatchObject({ color: page.color, uri: page.uri });
  });

  it('keeps the flat colour alone under Reduce Transparency', () => {
    state.reduceTransparency = true;
    expect(draw(true)).toEqual({ color: backdropColor(artwork.color, 'dark'), uri: null, transition: undefined, cachePolicy: undefined });
    state.style = { blur: false, vibrant: false };
    expect(draw(true)).toEqual({ color: pageBackdrop(artwork, 'dark').color, uri: null, transition: undefined, cachePolicy: undefined });
  });

  afterEach(cleanup);

  it('draws the initial backdrop immediately from memory and only crossfades when the cover changes', () => {
    const view = render(<ArtworkBackdrop artwork={artwork} dark />);
    const initial = view.container.querySelector('img');
    expect(initial?.dataset.transition).toBe('0');
    expect(initial?.dataset.cachePolicy).toBe('memory');

    // Rerendering with the same cover keeps transition at 0.
    view.rerender(<ArtworkBackdrop artwork={{ ...artwork }} dark />);
    expect(view.container.querySelector('img')?.dataset.transition).toBe('0');

    // Moving to a different cover crossfades over 600 ms.
    view.rerender(<ArtworkBackdrop artwork={secondArtwork} dark />);
    expect(view.container.querySelector('img')?.dataset.transition).toBe('600');

    // Returning to the first cover still crossfades.
    view.rerender(<ArtworkBackdrop artwork={artwork} dark />);
    expect(view.container.querySelector('img')?.dataset.transition).toBe('600');

    // Under Reduce Motion, transitions stay at 0 even when covers change.
    state.reduceMotion = true;
    view.rerender(<ArtworkBackdrop artwork={secondArtwork} dark />);
    expect(view.container.querySelector('img')?.dataset.transition).toBe('0');
  });

  it('fades in when a cover without a ThumbHash resolves later', () => {
    const view = render(<ArtworkBackdrop artwork={{ id: 'cover', color: artwork.color, thumbhash: null }} dark />);
    expect(view.container.querySelector('img')).toBeNull();
    view.rerender(<ArtworkBackdrop artwork={artwork} dark />);
    expect(view.container.querySelector('img')?.dataset.transition).toBe('600');
  });

  it('drops a previously held backdrop image when Reduce Transparency turns on', () => {
    const view = render(<ArtworkBackdrop artwork={artwork} dark />);
    expect(view.container.querySelector('img')?.getAttribute('src')).toBe(backdropImage(artwork.thumbhash, 'dark')!.uri);
    state.reduceTransparency = true;
    view.rerender(<ArtworkBackdrop artwork={{ ...artwork }} dark />);
    expect(view.container.querySelector('img')).toBeNull();
  });
});

describe('tv ArtworkBackdrop', () => {
  beforeEach(() => {
    state.reduceMotion = false;
  });

  afterEach(cleanup);

  it('draws the initial backdrop immediately from memory and only fades when the cover changes', () => {
    const view = render(<TvArtworkBackdrop artwork={artwork} />);
    const initial = view.container.querySelector('img');
    expect(initial?.dataset.transition).toBe('0');
    expect(initial?.dataset.cachePolicy).toBe('memory');

    view.rerender(<TvArtworkBackdrop artwork={secondArtwork} />);
    expect(view.container.querySelector('img')?.dataset.transition).toBe('300');

    state.reduceMotion = true;
    view.rerender(<TvArtworkBackdrop artwork={artwork} />);
    expect(view.container.querySelector('img')?.dataset.transition).toBe('0');
  });
});
