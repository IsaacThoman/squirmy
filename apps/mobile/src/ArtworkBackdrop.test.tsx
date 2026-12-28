// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backdropColor } from '@squirmy/client-core';
import { backdropImage, gradientThumbhash, pageBackdrop } from './backdrop';
import { ArtworkBackdrop } from './ArtworkBackdrop';

const state = {
  appearance: 'light' as 'dark' | 'light',
  contrast: false,
  reduceTransparency: false,
  reduceMotion: false,
  style: { artwork: 'blurred', vibrant: false } as import('./backdropStyle').BackdropStyle,
};

vi.mock('react-native', () => ({
  StyleSheet: { absoluteFill: {} },
  View: ({ children, style }: PropsWithChildren<{ style: { backgroundColor?: string }[] }>) =>
    <div data-color={style.find(part => part.backgroundColor)?.backgroundColor}>{children}</div>,
}));
vi.mock('expo-image', () => ({
  Image: ({ source, transition }: { source: { uri: string }; transition: number }) => <img src={source.uri} data-transition={transition} />,
}));
vi.mock('react-native-reanimated', () => ({ useReducedMotion: () => state.reduceMotion }));
vi.mock('./theme', () => ({
  useAppearance: () => state.appearance,
  useAccessibilityLook: () => ({ contrast: state.contrast, reduceTransparency: state.reduceTransparency }),
}));
vi.mock('./backdropStyle', () => ({ backdropStyleAvailable: () => true, useBackdropStyle: () => state.style }));

// Liked Songs' gradient, as its page takes it (`collectionBackdrop`).
const artwork = { id: 'cover', color: '#7862B4', thumbhash: gradientThumbhash(['#C6B4FA', '#7862B4', '#30274A']) };

function draw(dark?: boolean) {
  const root = document.createElement('div');
  root.innerHTML = renderToStaticMarkup(<ArtworkBackdrop artwork={artwork} {...dark === undefined ? {} : { dark }} />);
  const image = root.querySelector('img');
  return { color: root.querySelector('div')!.dataset.color, uri: image?.getAttribute('src') ?? null, transition: image?.dataset.transition };
}

describe('ArtworkBackdrop', () => {
  beforeEach(() => {
    Object.assign(state, { appearance: 'light', contrast: false, reduceTransparency: false, reduceMotion: false, style: { artwork: 'blurred', vibrant: false } });
  });

  it('draws the system appearance by default, and Dark with `dark` in Light Mode too, as Now Playing', () => {
    expect(draw()).toMatchObject({ color: backdropColor(artwork.color, 'light'), uri: backdropImage(artwork.thumbhash, 'light')!.uri });
    expect(draw(true)).toMatchObject({ color: backdropColor(artwork.color, 'dark'), uri: backdropImage(artwork.thumbhash, 'dark')!.uri });
  });

  it('follows Solid and Vibrant with `dark` as album pages do', () => {
    state.style = { artwork: 'blurred', vibrant: true };
    expect(draw(true)).toMatchObject({
      color: backdropColor(artwork.color, 'dark', { vibrant: true }),
      uri: backdropImage(artwork.thumbhash, 'dark', false, true)!.uri,
    });
    state.style = { artwork: 'solid', vibrant: true };
    const page = pageBackdrop(artwork, 'dark');
    expect(draw(true)).toMatchObject({ color: page, uri: null });
  });

  it('keeps the flat colour alone under Reduce Transparency', () => {
    state.reduceTransparency = true;
    expect(draw(true)).toEqual({ color: backdropColor(artwork.color, 'dark'), uri: null, transition: undefined });
    state.style = { artwork: 'solid', vibrant: false };
    expect(draw(true)).toEqual({ color: pageBackdrop(artwork, 'dark'), uri: null, transition: undefined });
  });

  afterEach(cleanup);

  it('fades between covers, at once under Reduce Motion', () => {
    expect(draw(true).transition).toBe('600');
    state.reduceMotion = true;
    expect(draw(true).transition).toBe('0');
  });

  it('clears the previous image when switched off, including on the dark player stage', () => {
    const view = render(<ArtworkBackdrop artwork={artwork} dark />);
    expect(view.container.querySelector('img')).toBeTruthy();
    state.style = { artwork: 'off', vibrant: true, backgrounds: { dark: '#101b33', light: '#fff0e9' } };
    view.rerender(<ArtworkBackdrop artwork={{ ...artwork }} dark />);
    expect(view.container.querySelector('img')).toBeNull();
    expect(view.container.querySelector('div')!.dataset.color).toBe('#101b33');
    expect(draw()).toMatchObject({ color: '#fff0e9', uri: null });
  });

  it('drops a previously held backdrop image when Reduce Transparency turns on', () => {
    const view = render(<ArtworkBackdrop artwork={artwork} dark />);
    expect(view.container.querySelector('img')?.getAttribute('src')).toBe(backdropImage(artwork.thumbhash, 'dark')!.uri);
    state.reduceTransparency = true;
    view.rerender(<ArtworkBackdrop artwork={{ ...artwork }} dark />);
    expect(view.container.querySelector('img')).toBeNull();
  });
});
