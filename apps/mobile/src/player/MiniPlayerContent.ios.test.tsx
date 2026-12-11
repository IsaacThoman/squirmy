// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MiniPlayerContent } from './MiniPlayerContent.ios';

type HostProps = { ignoreSafeArea?: string; children?: ReactNode };
type Modifier = { $type: string; params?: unknown };

const recordedHosts: HostProps[] = [];
const recordedHStacks: { modifiers: Modifier[] }[] = [];

vi.mock('@expo/ui/swift-ui', () => ({
  Host: (props: HostProps) => {
    recordedHosts.push(props);
    return <div>{props.children}</div>;
  },
  HStack: ({ children, modifiers = [] }: { children?: ReactNode; modifiers?: Modifier[] }) => {
    recordedHStacks.push({ modifiers });
    return <div>{children}</div>;
  },
  RNHostView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock('@expo/ui/swift-ui/modifiers', () => ({
  frame: (params?: unknown) => ({ $type: 'frame', params }),
  padding: (params?: unknown) => ({ $type: 'padding', params }),
}));
vi.mock('expo-symbols', () => ({ SymbolView: () => null }));
vi.mock('react-native', () => ({
  Pressable: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  StyleSheet: { create: <T,>(styles: T) => styles },
  useWindowDimensions: () => ({ width: 1180, height: 820, scale: 2, fontScale: 1 }),
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock('react-native-reanimated', () => ({
  default: { View: ({ children }: { children?: ReactNode }) => <div>{children}</div> },
  useAnimatedStyle: () => ({}),
}));
vi.mock('../../modules/now-playing', () => ({ default: {} }));
vi.mock('../native/Controls', () => ({ IconButton: () => null }));
vi.mock('../playback', () => ({
  useLoading: () => 'none',
  useCurrentEntryId: () => 'entry-1',
  useCurrentTrack: () => ({
    id: 'track-1',
    title: 'Trying on Shoes',
    artistCredit: 'Tate McRae',
    album: { artwork: null },
  }),
  useIsPlaying: () => true,
  usePlaybackActions: () => ({ playPause: vi.fn() }),
  usePlaybackOutput: () => ({ kind: 'local' }),
}));
vi.mock('../library/heart', () => ({ heartColor: () => '#FFFFFF' }));
vi.mock('./design', () => ({ holdFeedback: vi.fn(), selectionFeedback: vi.fn() }));
vi.mock('./destination', () => ({
  playbackDestination: () => ({ icon: 'airplayaudio', label: 'Playing on This iPad', away: false }),
  playbackDestinationAccessibility: () => ({}),
  playbackRoutePicker: () => null,
}));
vi.mock('./useAudioRoute', () => ({ useAudioRoute: () => null }));
vi.mock('./useCurrentTrackHeart', () => ({
  useCurrentTrackHeart: () => ({
    heart: { icon: 'heart', label: 'Save to library', selected: false, failed: false },
    toggle: vi.fn(),
  }),
}));
vi.mock('./loading', () => ({ playPauseLabel: () => 'Pause', STILL_LOADING_LABEL: 'Still loading…' }));
vi.mock('../ui', () => ({ Cover: () => null }));
vi.mock('./transition', () => ({
  miniCoverSize: () => 40,
  usePlayerTransition: () => ({ motion: { active: { value: false }, bubble: { value: null } } }),
}));
vi.mock('./usePlaybackStatus', () => ({ useStatusLines: () => ({ line: null }) }));
vi.mock('./SwipeTitles', () => ({
  skipActions: () => ({}),
  SwipeTitles: () => null,
  useSkipNeighbours: () => ({ previous: null, next: null }),
}));
vi.mock('../theme', () => ({
  radii: { rowCover: 5 },
  useColors: () => ({ text: '#FFFFFF', muted: '#A9A2B4', accent: '#8B74F2', liked: '#8B74F2' }),
}));

describe('MiniPlayerContent (iOS)', () => {
  afterEach(cleanup);

  beforeEach(() => {
    recordedHosts.length = 0;
    recordedHStacks.length = 0;
  });

  it('ignores both container and keyboard safe areas so the software keyboard does not shift content inside the tab accessory', () => {
    render(<MiniPlayerContent native />);
    expect(recordedHosts).toHaveLength(1);
    expect(recordedHosts[0]?.ignoreSafeArea).toBe('all');
    expect(recordedHStacks[0]?.modifiers).toContainEqual({ $type: 'frame', params: { maxHeight: Infinity } });
  });

  it('ignores all safe areas in compact inline mode as well', () => {
    render(<MiniPlayerContent native compact />);
    expect(recordedHosts).toHaveLength(1);
    expect(recordedHosts[0]?.ignoreSafeArea).toBe('all');
  });
});
