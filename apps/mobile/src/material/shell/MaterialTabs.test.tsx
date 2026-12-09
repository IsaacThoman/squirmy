// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { MaterialTabs } from './MaterialTabs';

const state = vi.hoisted(() => ({ focused: true, playerShown: false }));
vi.mock('expo-router', () => ({ useIsFocused: () => state.focused }));
vi.mock('expo-router/tabs', () => ({ Tabs: () => <><span>Home</span><span>Mini-player</span></> }));
vi.mock('expo-linear-gradient', () => ({ LinearGradient: 'div' }));
vi.mock('react-native', () => ({ View: 'div', Animated: {}, Easing: { bezier: vi.fn() }, StyleSheet: { create: (styles: unknown) => styles } }));
vi.mock('react-native-reanimated', () => ({ default: {} }));
vi.mock('../../Player', () => ({ default: () => <span>Now Playing</span> }));
vi.mock('../../MiniPlayer', () => ({ MiniPlayer: () => null }));
vi.mock('../../player/PlayerError', () => ({ PlayerErrorBoundary: ({ children }: React.PropsWithChildren) => children }));
vi.mock('../../player/visibility', () => ({ usePlayerShown: () => state.playerShown }));
vi.mock('../components/NavigationBar', () => ({ NavigationBar: () => null }));
vi.mock('../MaterialTheme', () => ({ useM3Colors: () => ({ surface: '#fff' }) }));
vi.mock('../easedColor', () => ({}));
vi.mock('../scheme', () => ({}));
vi.mock('../tokens', () => ({
  floatingMiniPlayer: {}, elevation: {}, motion: { easing: { emphasized: [0, 0, 1, 1] }, duration: { medium2: 300 } },
}));
vi.mock('./bottomChrome', () => ({}));

function accessibleLabels(focused: boolean, playerShown: boolean) {
  state.focused = focused;
  state.playerShown = playerShown;
  const root = document.createElement('div');
  root.innerHTML = renderToStaticMarkup(<MaterialTabs tabs={[]} />);
  return [...root.querySelectorAll('span')].filter(node => !node.closest('[aria-hidden="true"]')).map(node => node.textContent);
}

describe('Android tab shell accessibility', () => {
  it('hides the page and mini-player together, then exposes them again on collapse', () => {
    expect(accessibleLabels(true, true)).toEqual(['Now Playing']);
    expect(accessibleLabels(true, false)).toContain('Mini-player');
    expect(accessibleLabels(true, false)).toContain('Home');
  });
  it('hides both layers beneath a sheet from the root stack', () => {
    expect(accessibleLabels(false, true)).toEqual([]);
    expect(accessibleLabels(false, false)).toEqual([]);
  });
});
