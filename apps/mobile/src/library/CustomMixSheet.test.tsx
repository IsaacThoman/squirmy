// @vitest-environment jsdom
import { ApiError } from '@squirmy/client-core';
import type { MixDetail } from '@squirmy/contracts';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '../../test/render';

const harness = {
  offline: false,
  external: undefined as { kind: 'subsonic' | 'jellyfin'; canDownload: boolean } | undefined,
  mix: {
    data: undefined as MixDetail | undefined,
    isError: false,
    error: null as unknown,
    isPending: true,
    isFetching: true,
    isPlaceholderData: false,
    fetchStatus: 'fetching' as 'fetching' | 'paused' | 'idle',
    refetch: vi.fn(() => Promise.resolve()),
  },
  router: { navigate: vi.fn(), back: vi.fn(), canGoBack: () => true },
};

vi.mock('expo-router', () => ({ useRouter: () => harness.router }));
vi.mock('../account/AccountProvider', () => ({
  useAccount: () => ({ state: { status: 'signedIn', server: { url: 'https://music.example.com', external: harness.external } }, api: null }),
}));
vi.mock('../closeSheet', () => ({ closeSheet: vi.fn() }));
vi.mock('../data/queries', () => ({ useMix: () => harness.mix }));
vi.mock('../data/realtime', () => ({ useRealtime: () => ({ offline: harness.offline }) }));
vi.mock('./links', () => ({ pageHref: () => '/songs/mix', useCurrentTab: () => 'home' }));
vi.mock('./CustomMixScreen', () => ({
  CustomMixForm: ({ mix }: { mix?: MixDetail }) => <div data-testid="custom-mix-form">{mix?.name ?? 'new'}</div>,
}));
vi.mock('../SheetUI', () => ({
  SheetFrame: ({ title, onClose, children }: { title: string; onClose: () => void; children?: ReactNode }) => (
    <section aria-label={title}>
      <h1>{title}</h1>
      <button type="button" aria-label="Header Close" onClick={onClose}>X</button>
      {children}
    </section>
  ),
  SheetNote: ({ error, children }: { error?: boolean; children: string }) => <p role={error ? 'alert' : undefined}>{children}</p>,
  SheetAction: ({ title, secondary, onPress }: { title: string; secondary?: boolean; onPress: () => void }) => (
    <button type="button" data-secondary={Boolean(secondary)} onClick={onPress}>{title}</button>
  ),
  SheetLoading: ({ label = 'Loading' }: { label?: string }) => <div role="progressbar" aria-label={label} />,
}));

import { CustomMixSheet, EditCustomMix } from './CustomMixSheet';

const customMix = (overrides: Partial<MixDetail> = {}): MixDetail => ({
  id: 'mix-1',
  name: 'Evening Drive',
  description: '',
  custom: true,
  tracks: [],
  config: {
    sources: [{ kind: 'discover', weight: 100, familiarity: 'balanced' }],
    filters: {
      availability: 'playable',
      includeGenres: [],
      excludeGenres: [],
      likedOnly: false,
      unplayedOnly: false,
      losslessOnly: false,
      excludeSkipped: false,
    },
    trackCount: 30,
    order: 'balanced',
    maxPerArtist: 2,
    maxPerAlbum: 2,
    cooldownRuns: 0,
    excludeFromTaste: false,
  },
  schedule: { cadence: 'manual', daysOfWeek: [1], dayOfMonth: 1, hour: 9, timezone: 'UTC', paused: false },
  ...overrides,
} as unknown as MixDetail);

beforeEach(() => {
  harness.offline = false;
  harness.external = undefined;
  harness.mix = {
    data: undefined,
    isError: false,
    error: null,
    isPending: true,
    isFetching: true,
    isPlaceholderData: false,
    fetchStatus: 'fetching',
    refetch: vi.fn(() => Promise.resolve()),
  };
});

describe('EditCustomMix', () => {
  it('renders SheetLoading (never raw RN ActivityIndicator) while fetching', () => {
    render(<EditCustomMix id="mix-1" onClose={vi.fn()} onSaved={vi.fn()} />);

    expect(screen.getByRole('progressbar', { name: 'Loading mix' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByTestId('custom-mix-form')).toBeNull();
  });

  it('renders CustomMixForm once a custom mix with config has loaded', () => {
    harness.mix = {
      ...harness.mix,
      data: customMix(),
      isPending: false,
      isFetching: false,
      fetchStatus: 'idle',
    };
    render(<EditCustomMix id="mix-1" onClose={vi.fn()} onSaved={vi.fn()} />);

    expect(screen.getByTestId('custom-mix-form').textContent).toBe('Evening Drive');
  });

  it('renders CustomMixForm offline when a cached custom mix already has config', () => {
    harness.offline = true;
    harness.mix = {
      ...harness.mix,
      data: customMix(),
      isPending: false,
      isFetching: false,
      fetchStatus: 'paused',
    };
    render(<EditCustomMix id="mix-1" onClose={vi.fn()} onSaved={vi.fn()} />);

    expect(screen.getByTestId('custom-mix-form').textContent).toBe('Evening Drive');
  });

  it('shows error with Try Again and Close on a retryable fetch error', () => {
    const onClose = vi.fn();
    harness.mix = {
      ...harness.mix,
      isError: true,
      error: new Error('network down'),
      isPending: false,
      isFetching: false,
      fetchStatus: 'idle',
    };
    render(<EditCustomMix id="mix-1" onClose={onClose} onSaved={vi.fn()} />);

    expect(screen.getByRole('alert').textContent).toBe('Couldn’t load this mix. Check your connection to the server.');
    fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(harness.mix.refetch).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('omits Try Again when the mix returns 404 Not Found', () => {
    const onClose = vi.fn();
    harness.mix = {
      ...harness.mix,
      isError: true,
      error: new ApiError(404, 'not_found', 'Not found'),
      isPending: false,
      isFetching: false,
      fetchStatus: 'idle',
    };
    render(<EditCustomMix id="mix-1" onClose={onClose} onSaved={vi.fn()} />);

    expect(screen.getByRole('alert').textContent).toBe('Couldn’t load this mix. It isn’t on the server any more.');
    expect(screen.queryByRole('button', { name: 'Try Again' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows loading instead of error while a retry refetch is in flight', () => {
    harness.mix = {
      ...harness.mix,
      isError: true,
      error: new Error('previous failure'),
      isPending: false,
      isFetching: true,
      fetchStatus: 'fetching',
    };
    render(<EditCustomMix id="mix-1" onClose={vi.fn()} onSaved={vi.fn()} />);

    expect(screen.getByRole('progressbar', { name: 'Loading mix' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows connection error with Try Again and Close when paused offline without data', () => {
    const onClose = vi.fn();
    harness.mix = {
      ...harness.mix,
      data: undefined,
      isPending: true,
      isFetching: false,
      fetchStatus: 'paused',
    };
    render(<EditCustomMix id="mix-1" onClose={onClose} onSaved={vi.fn()} />);

    expect(screen.getByRole('alert').textContent).toBe('Couldn’t load this mix. Check your connection to the server.');
    expect(screen.queryByRole('progressbar')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(harness.mix.refetch).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows connection error when realtime is offline and cached custom mix has no config', () => {
    harness.offline = true;
    harness.mix = {
      ...harness.mix,
      data: customMix({ config: null }),
      isPending: false,
      isFetching: true,
      fetchStatus: 'fetching',
    };
    render(<EditCustomMix id="mix-1" onClose={vi.fn()} onSaved={vi.fn()} />);

    expect(screen.getByRole('alert').textContent).toBe('Couldn’t load this mix. Check your connection to the server.');
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it('shows a settings error with Try Again and Close when a settled custom mix has no config', () => {
    const onClose = vi.fn();
    harness.mix = {
      ...harness.mix,
      data: customMix({ config: null }),
      isPending: false,
      isFetching: false,
      fetchStatus: 'idle',
    };
    render(<EditCustomMix id="mix-1" onClose={onClose} onSaved={vi.fn()} />);

    expect(screen.getByRole('alert').textContent).toBe('Couldn’t load this mix’s settings. Try again.');
    expect(screen.queryByRole('progressbar')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(harness.mix.refetch).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps showing loading when a custom mix without config is still fetching from the server', () => {
    harness.mix = {
      ...harness.mix,
      data: customMix({ config: null }),
      isPending: false,
      isFetching: true,
      fetchStatus: 'fetching',
    };
    render(<EditCustomMix id="mix-1" onClose={vi.fn()} onSaved={vi.fn()} />);

    expect(screen.getByRole('progressbar', { name: 'Loading mix' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows a non-editable message without Try Again for non-custom mixes', () => {
    const onClose = vi.fn();
    harness.mix = {
      ...harness.mix,
      data: customMix({ custom: false, config: null }),
      isPending: false,
      isFetching: false,
      fetchStatus: 'idle',
    };
    render(<EditCustomMix id="mix-1" onClose={onClose} onSaved={vi.fn()} />);

    expect(screen.getByRole('alert').textContent).toBe('Only mixes you made can be edited.');
    expect(screen.queryByRole('button', { name: 'Try Again' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('CustomMixSheet on external accounts', () => {
  it('shows an unsupported notice instead of opening the custom mix form', () => {
    harness.external = { kind: 'subsonic', canDownload: true };
    render(<CustomMixSheet />);
    expect(screen.getByText('Custom mixes need a Squirmy server.')).toBeTruthy();
    expect(screen.queryByTestId('custom-mix-form')).toBeNull();
  });
});
