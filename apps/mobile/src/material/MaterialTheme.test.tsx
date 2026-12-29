// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  dynamicColor: true,
  appearance: 'dark' as 'dark' | 'light',
  getMaterialColors: vi.fn(({ scheme }: { scheme: 'light' | 'dark' }) => ({
    primary: scheme === 'dark' ? '#D0BCFFFF' : '#6750A4FF',
    surface: scheme === 'dark' ? '#141218FF' : '#FEF7FFFF',
    tertiary: scheme === 'dark' ? '#EFB8C8FF' : '#7D5260FF',
  })),
  schemeFromSeedCalls: [] as Array<{ seed: string; dark: boolean; variant?: string }>,
  fromSystemCalls: [] as Array<{ dark: boolean }>,
  cachedMeshCalls: [] as Array<{ thumbhash: string | null | undefined; dark: boolean }>,
}));

vi.mock('../accentColor', () => ({ useAccentColor: () => 'purple' }));
vi.mock('@expo/ui/jetpack-compose', () => ({
  get isDynamicColorAvailable() { return state.dynamicColor; },
  getMaterialColors: state.getMaterialColors,
}));

vi.mock('react-native', () => ({
  AppState: { addEventListener: vi.fn(() => ({ remove: vi.fn() })) },
  Appearance: { getColorScheme: () => state.appearance },
  Platform: { OS: 'android', isTV: false },
  AccessibilityInfo: {
    isDarkerSystemColorsEnabled: vi.fn(async () => false),
    isReduceTransparencyEnabled: vi.fn(async () => false),
    addEventListener: vi.fn(() => ({ remove: vi.fn() })),
  },
  useColorScheme: () => state.appearance,
}));

vi.mock('./easedColor', () => ({
  chromeRecolour: { tab: {}, enter: {}, return: {} },
  RecolourContext: ({ children }: { children?: unknown }) => children,
}));

vi.mock('./scheme', async importOriginal => {
  const actual = await importOriginal<typeof import('./scheme')>();
  return {
    ...actual,
    schemeFromSeed: vi.fn((seed: string, dark: boolean, variant?: 'tonalSpot' | 'content') => {
      state.schemeFromSeedCalls.push({ seed, dark, variant });
      return actual.schemeFromSeed(seed, dark, variant);
    }),
    fromSystem: vi.fn((system: Record<string, string>, dark: boolean) => {
      state.fromSystemCalls.push({ dark });
      return actual.fromSystem(system, dark);
    }),
  };
});

vi.mock('./coverPalette', async importOriginal => {
  const actual = await importOriginal<typeof import('./coverPalette')>();
  return {
    ...actual,
    cachedPageMesh: vi.fn((thumbhash: string | null | undefined, colors: Parameters<typeof actual.cachedPageMesh>[1], dark: boolean) => {
      state.cachedMeshCalls.push({ thumbhash, dark });
      return actual.cachedPageMesh(thumbhash, colors, dark);
    }),
  };
});

afterEach(() => {
  cleanup();
  state.getMaterialColors.mockClear();
  state.schemeFromSeedCalls.length = 0;
  state.fromSystemCalls.length = 0;
  state.cachedMeshCalls.length = 0;
  state.appearance = 'dark';
  state.dynamicColor = true;
});

describe('MaterialTheme lazy scheme resolution', () => {
  it('runs zero DynamicScheme solves at module evaluation time and solves only the active appearance on mount', async () => {
    const mod = await import('./MaterialTheme');
    expect(state.schemeFromSeedCalls).toEqual([]);
    expect(state.fromSystemCalls).toEqual([]);
    expect(state.getMaterialColors).not.toHaveBeenCalled();

    let seenPrimary = '';
    function Reader() {
      seenPrimary = mod.useM3Colors().primary;
      return null;
    }

    const { rerender } = render(
      <mod.MaterialThemeProvider>
        <Reader />
      </mod.MaterialThemeProvider>,
    );

    expect(seenPrimary).toBe('#D0BCFF');
    expect(state.getMaterialColors).toHaveBeenCalledTimes(1);
    expect(state.getMaterialColors).toHaveBeenCalledWith({ scheme: 'dark' });
    expect(state.fromSystemCalls).toEqual([{ dark: true }]);
    expect(state.schemeFromSeedCalls).toEqual([]);

    // Switching appearance lazily computes the opposite appearance on first access.
    state.appearance = 'light';
    await act(async () => {
      rerender(
        <mod.MaterialThemeProvider>
          <Reader />
        </mod.MaterialThemeProvider>,
      );
    });
    expect(seenPrimary).toBe('#6750A4');
    expect(state.getMaterialColors).toHaveBeenCalledTimes(2);
    expect(state.getMaterialColors).toHaveBeenLastCalledWith({ scheme: 'light' });
    expect(state.fromSystemCalls).toEqual([{ dark: true }, { dark: false }]);
  });

  it('solves only the active appearance for ContentScheme and prepareContentScheme', async () => {
    const mod = await import('./MaterialTheme');
    const artwork = { thumbhash: 'kDcKJwgnh4iKhYiAikenh4iIeKAYZ4sA', color: '#E07030' };

    mod.prepareContentScheme(artwork, { dark: true, mesh: true });
    expect(state.schemeFromSeedCalls).toHaveLength(1);
    expect(state.schemeFromSeedCalls[0]!.dark).toBe(true);
    expect(state.schemeFromSeedCalls[0]!.variant).toBe('content');
    expect(state.cachedMeshCalls).toEqual([{ thumbhash: artwork.thumbhash, dark: true }]);

    // Mounting ContentScheme in dark mode reuses the cached dark scheme and still skips light.
    let accent = '';
    function Reader() {
      accent = mod.useM3Colors().primary;
      return null;
    }
    render(
      <mod.MaterialThemeProvider>
        <mod.ContentScheme artwork={artwork}>
          <Reader />
        </mod.ContentScheme>
      </mod.MaterialThemeProvider>,
    );
    expect(accent).toMatch(/^#[0-9A-F]{6}$/);
    expect(state.schemeFromSeedCalls).toHaveLength(1);
  });
});

it.each(['dark', 'light'] as const)('keeps Now Playing readable when a fixed background opposes %s mode', async system => {
  state.appearance = system;
  const { AppBackground } = await import('../theme');
  const { MaterialThemeProvider, ContentScheme, useM3Scheme, useArtworkScheme } = await import('./MaterialTheme');
  const { coverBackdrop } = await import('../player/backdrop');
  const { contrast } = await import('./scheme');
  const artwork = { thumbhash: 'kDcKJwgnh4iKhYiAikenh4iIeKAYZ4sA', color: '#E07030' };
  const fixed = system === 'dark' ? '#FFFFFF' : '#000000';
  function Controls({ stops }: { stops: string[] }) {
    const { colors } = useM3Scheme();
    for (const bg of stops) {
      expect(contrast(colors.onSurface, bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colors.onSurfaceVariant, bg)).toBeGreaterThanOrEqual(4.5);
    }
    return null;
  }
  function Player() {
    const { colors, dark } = useM3Scheme();
    expect(colors.surface).toBe(fixed);
    expect(dark).toBe(system === 'light');
    const cover = useArtworkScheme(artwork)!;
    const stops = coverBackdrop(artwork, cover, dark).colors;
    return <ContentScheme artwork={artwork}><Controls stops={stops} /></ContentScheme>;
  }
  render(<AppBackground value={fixed}><MaterialThemeProvider><Player /></MaterialThemeProvider></AppBackground>);
});
