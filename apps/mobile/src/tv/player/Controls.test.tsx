// @vitest-environment jsdom
import { milkdropPreset } from '@squirmy/client-core';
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

function mount(awake = true, mode = 'liquid') {
  const actions = { previous: vi.fn(), next: vi.fn(), toggleShuffle: vi.fn(), cycleRepeat: vi.fn(), toggleAutoplay: vi.fn() };
  const props = {
    track: { title: 'Test' }, shuffle: false, repeat: 'one', autoplay: true, heart: { label: 'Save', icon: 'heart' },
    actions, awake: () => awake, artwork: 'compact', lyrics: false, queue: true,
    onArtwork: vi.fn(), onPanel: vi.fn(),
    visualizer: {
      backdrop: mode !== 'off', mode, presetId: milkdropPreset(0).id, autoCycle: true,
      toggleLiquid: vi.fn(), setMode: vi.fn(), selectPreset: vi.fn(), nextPreset: vi.fn(),
      prevPreset: vi.fn(), randomPreset: vi.fn(), toggleAutoCycle: vi.fn(),
    },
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
  expect(props.visualizer.toggleLiquid).not.toHaveBeenCalled();
  mocks.send('lyrics');
  expect(props.onPanel).toHaveBeenCalledWith('lyrics');
});

it('consumes a wake press before dispatching button actions', () => {
  const props = mount(false);
  mocks.send('queue');
  mocks.send('liquid');
  expect(props.onPanel).not.toHaveBeenCalled();
  expect(props.visualizer.toggleLiquid).not.toHaveBeenCalled();
});

it('offers the visualizer modes while off and leaves Off idempotent', () => {
  const { visualizer } = mount(true, 'off');
  const button = mocks.items.find(item => item.id === 'liquid')!;
  expect(button.active).toBe(false);
  expect(button.actions![0]!.children?.map(item => [item.title, item.checked]))
    .toEqual([['Off', true], ['Liquid', false], ['MilkDrop', false]]);
  mocks.send('liquid', 'off');
  expect(visualizer.toggleLiquid).not.toHaveBeenCalled();
  mocks.send('liquid', 'milkdrop');
  expect(visualizer.setMode).toHaveBeenCalledWith('milkdrop');
});

it('routes native preset menu actions independently of playback and marks the current preset', () => {
  const { visualizer, actions } = mount(false, 'milkdrop');
  const button = mocks.items.find(item => item.id === 'liquid')!;
  expect(button.label).toContain(milkdropPreset(0).name);
  const presets = button.actions!.find(item => item.id === 'presets')!.children!;
  expect(presets).toHaveLength(24);
  expect(presets.filter(item => item.checked).map(item => item.id)).toEqual([visualizer.presetId]);
  expect(button.actions!.flatMap(item => item.children ?? []).find(item => item.id === 'auto')?.checked).toBe(true);
  mocks.send('liquid', presets[2]!.id);
  expect(visualizer.selectPreset).toHaveBeenCalledWith(presets[2]!.id);
  for (const action of ['next', 'previous', 'random', 'auto', 'off']) mocks.send('liquid', action);
  for (const run of [visualizer.nextPreset, visualizer.prevPreset, visualizer.randomPreset, visualizer.toggleAutoCycle, visualizer.toggleLiquid]) {
    expect(run).toHaveBeenCalledOnce();
  }
  expect(actions.next).not.toHaveBeenCalled();
});
