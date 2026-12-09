import { describe, expect, it } from 'vitest';
import { frontScreen, keepsCollectionOrder } from './frontScreen';

describe('frontScreen', () => {
  const tabs = (stack?: unknown) => ({ routes: [{ key: 'home-tab', state: stack }, { key: 'library-tab' }] });

  it('names the page just pushed as the front of its tab', () => {
    expect(frontScreen(tabs({ index: 1, routes: [{ key: 'home' }, { key: 'album-1' }] }), 'home-tab')).toBe('album-1');
  });

  it('takes the last screen when the stack state has no index yet', () => {
    expect(frontScreen(tabs({ routes: [{ key: 'home' }, { key: 'album-1' }] }), 'home-tab')).toBe('album-1');
  });

  it('knows nothing of a tab whose stack has not rendered', () => {
    expect(frontScreen(tabs(), 'home-tab')).toBeUndefined();
    expect(frontScreen(tabs(), 'library-tab')).toBeUndefined();
  });

  it('keeps the roots that show play order ready to be revealed while a detail is the front screen', () => {
    expect(keepsCollectionOrder('(home)', 'index')).toBe(true);
    expect(keepsCollectionOrder('(library)', 'index')).toBe(true);
    expect(keepsCollectionOrder('(search)', 'index')).toBe(false);
    expect(keepsCollectionOrder('(library)', 'album/[id]')).toBe(false);
  });
});
