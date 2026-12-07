import type { Href } from 'expo-router';
import { describe, expect, it } from 'vitest';
import { hrefKey, markZoom, takeZoom, zoomPageId, zoomSourceId, zoomTargetId, zoomWaitMs } from './zoomHandoff';

const album = (id: string) => ({ pathname: '/(tabs)/(home)/album/[id]', params: { id } }) as Href;

describe('zoom handoff', () => {
  it('hands the pressed tile’s key to the page it pushed, once', () => {
    markZoom('k1', album('a1'), 1000);
    expect(takeZoom(album('a1'), 1100)).toBe('k1');
    expect(takeZoom(album('a1'), 1100)).toBeNull();
  });

  it('gives nothing to another page, or to one pushed long after the press', () => {
    markZoom('k1', album('a1'), 1000);
    expect(takeZoom(album('a2'), 1100)).toBeNull();
    expect(takeZoom(album('a1'), 1000 + zoomWaitMs + 1)).toBeNull();
  });

  it('matches routes by path and params whatever their order', () => {
    expect(hrefKey({ pathname: '/x', params: { b: '2', a: '1' } } as Href)).toBe(hrefKey({ pathname: '/x', params: { a: '1', b: '2' } } as Href));
    expect(hrefKey('/(tabs)/(home)/collection' as Href)).toBe('/(tabs)/(home)/collection');
  });

  it('names the views as the native transition reads them', () => {
    expect(zoomSourceId('k1', 12)).toBe('squirmy.zoom|12|k1');
    expect(zoomSourceId('k1', 27.999)).toBe('squirmy.zoom|28|k1');
    expect(zoomPageId('k1')).toBe('squirmy.zoom-page|k1');
    expect(zoomTargetId('k1')).toBe('squirmy.zoom-target|k1');
  });
});
