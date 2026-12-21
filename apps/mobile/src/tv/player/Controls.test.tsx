// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { createElement, type ComponentProps } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { PlayerItem } from '../../../modules/tv-menu/player';
import { Controls } from './Controls';

const mocks = vi.hoisted(() => ({
  push: vi.fn(), menu: vi.fn(), rate: vi.fn(),
  items: [] as PlayerItem[],
  send: (_id: PlayerItem['id'], _action?: string) => {},
}));

vi.mock('react-native', () => ({ StyleSheet: { create: (styles: unknown) => styles } }));
vi.mock('expo-router', () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock('../../../modules/audio-engine', () => ({ nativeVisualizer: () => true }));
vi.mock('../../../modules/tv-menu/player', () => ({
  PlayerButtons: ({ items, onCommand }: { items: PlayerItem[]; onCommand: (e: unknown) => void }) => {
    mocks.items = items;
    mocks.send = (id, action) => onCommand({ nativeEvent: { id, action } });
    return null;
  },
}));
vi.mock('../../playback', () => ({
  usePlaybackSpeed: () => ({ available: true, rate: 1, setRate: mocks.rate }),
  useSleepTimer: () => ({ canSet: false, choices: [] }),
}));
vi.mock('../menus', () => ({
  useTrackMenu: () => ({ actions: [{ id: 'info' }, { id: 'playlist' }], onAction: mocks.menu }),
}));

function mount(awake = true) {
  const actions = { previous: vi.fn(), next: vi.fn(), toggleShuffle: vi.fn(), cycleRepeat: vi.fn(), toggleAutoplay: vi.fn() };
  const props = {
    track: { title: 'Test' }, shuffle: false, repeat: 'one', autoplay: true, heart: { label: 'Save', icon: 'heart' },
    actions, awake: () => awake, artwork: 'compact', visual: true, lyrics: false, queue: true,
    onArtwork: vi.fn(), onPanel: vi.fn(), toggleLiquid: vi.fn(),
  };
  render(createElement(Controls, props as unknown as ComponentProps<typeof Controls>));
  return props;
}

afterEach(() => { cleanup(); vi.clearAllMocks(); });

it('routes the remote transport alternatives through the playback menu', () => {
  const { actions } = mount();
  const modes = mocks.items.find(item => item.id === 'modes')!.actions!;
  expect(modes.flatMap(item => item.children ?? [item]).filter(item => item.checked).map(item => item.id))
    .toEqual(['repeat', 'autoplay']);
  for (const action of ['previous', 'next', 'shuffle', 'repeat', 'autoplay']) mocks.send('modes', action);
  for (const run of Object.values(actions)) expect(run).toHaveBeenCalledOnce();
});

it('keeps the info button, song menu and layout selections independent', () => {
  const props = mount();
  expect(mocks.items.find(item => item.id === 'more')!.actions!.map(item => item.id)).not.toContain('info');
  mocks.send('info');
  expect(mocks.push).toHaveBeenCalledWith('/track-info');
  mocks.send('more', 'speed:1.5');
  expect(mocks.rate).toHaveBeenCalledWith(1.5);
  mocks.send('more', 'playlist');
  expect(mocks.menu).toHaveBeenCalledWith('playlist');
  mocks.send('artwork', 'hidden');
  expect(props.onArtwork).toHaveBeenCalledWith('hidden');
  expect(props.toggleLiquid).not.toHaveBeenCalled();
  mocks.send('lyrics');
  expect(props.onPanel).toHaveBeenCalledWith('lyrics');
});

it('consumes a wake press before dispatching button actions', () => {
  const props = mount(false);
  mocks.send('queue');
  mocks.send('liquid');
  expect(props.onPanel).not.toHaveBeenCalled();
  expect(props.toggleLiquid).not.toHaveBeenCalled();
});
