import { describe, expect, it, vi } from 'vitest';

vi.mock('@expo/ui/swift-ui', () => ({}));
vi.mock('@expo/ui/swift-ui/modifiers', () => ({
  contentShape: () => ({}),
  shapes: { rectangle: () => ({}) },
}));
vi.mock('expo-glass-effect', () => ({ isLiquidGlassAvailable: () => true }));
vi.mock('react-native', () => ({ View: () => null }));
vi.mock('../downloads/DownloadMarkIcon', () => ({ ProgressRing: () => null }));
vi.mock('../native/menuEntries', () => ({ isChoiceEntry: () => false, rowMenuEntries: () => [], runRowEntry: () => undefined }));
vi.mock('../SheetStack', () => ({ prominentTint: () => '#8B74F2' }));
vi.mock('../theme', () => ({ useAccessibilityLook: () => ({ contrast: false, reduceTransparency: false }), useAppearance: () => 'dark', useColors: () => ({}) }));

const { navButtonKey } = await import('./NavGroup');

describe('navButtonKey', () => {
  it('keeps the heart button key stable across save, remove and failure transitions', () => {
    const unliked = navButtonKey({ id: 'heart', icon: 'heart' }, 0);
    const liked = navButtonKey({ id: 'heart', icon: 'heart.fill' }, 0);
    const failed = navButtonKey({ id: 'heart', icon: 'exclamationmark.circle' }, 0);
    expect(unliked).toBe('heart');
    expect(liked).toBe('heart');
    expect(failed).toBe('heart');
    expect(navButtonKey({ icon: 'heart' }, 0)).toBe(navButtonKey({ icon: 'heart.fill' }, 0));
  });

  it('keeps menu and positional slot keys stable when their labels change', () => {
    expect(navButtonKey({ icon: 'ellipsis', menu: [] }, 2)).toBe('menu');
    expect(navButtonKey({ icon: 'arrow.down.circle' }, 1)).toBe(navButtonKey({ icon: 'checkmark.circle.fill' }, 1));
  });
});
