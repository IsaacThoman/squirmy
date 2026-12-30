// @vitest-environment jsdom
import { MILKDROP_PRESETS, milkdropPreset } from '@squirmy/client-core';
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
  useTrackMenu: () => ({ actions: [
    { id: 'info', title: 'Info' }, { id: 'blockTrack', title: 'Block song' },
    { id: 'playlist', title: 'Add to playlist', children: [{ id: 'playlist:p', title: 'Playlist' }] },
  ], onAction: mocks.menu }),
}));

function mount(
  awake = true,
  mode = 'liquid',
  overrides: { likedPresets?: typeof MILKDROP_PRESETS; cycleSource?: 'all' | 'liked'; randomize?: boolean; hosting?: boolean } = {},
) {
  const actions = { previous: vi.fn(), next: vi.fn(), toggleShuffle: vi.fn(), cycleRepeat: vi.fn(), toggleAutoplay: vi.fn() };
  const likedPresets = overrides.likedPresets ?? [];
  const likedIds = new Set(likedPresets.map(item => item.id));
  const props = {
    track: { id: 'a', title: 'Test' }, shuffle: false, repeat: 'one', autoplay: true, heart: { label: 'Save', icon: 'heart' },
    actions, awake: () => awake, artwork: 'compact', lyrics: false, queue: true,
    onArtwork: vi.fn(), onPanel: vi.fn(), hosting: overrides.hosting,
    visualizer: {
      backdrop: mode !== 'off', mode, presetId: milkdropPreset(0).id, autoCycle: true,
      cycleSource: overrides.cycleSource ?? 'all',
      randomize: overrides.randomize ?? false,
      likedPresets,
      isLiked: (id: string) => likedIds.has(id),
      toggleLiked: vi.fn(),
      setCycleSource: vi.fn(),
      toggleRandomize: vi.fn(),
      toggleLiquid: vi.fn(), setMode: vi.fn(), selectPreset: vi.fn(), nextPreset: vi.fn(),
      prevPreset: vi.fn(), randomPreset: vi.fn(), cycleNextPreset: vi.fn(), toggleAutoCycle: vi.fn(),
    },
  };
  const view = () => createElement(Controls, { ...props, track: { ...props.track }, visualizer: { ...props.visualizer } } as unknown as ComponentProps<typeof Controls>);
  const screen = render(view());
  return { ...props, update: () => screen.rerender(view()) };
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
  const more = mocks.items.find(item => item.id === 'more')!.actions!;
  expect(more.map(item => item.title)).not.toContain('Info');
  mocks.send('info');
  expect(mocks.push).toHaveBeenCalledWith('/track-info');
  mocks.send('more', 'speed:1.5');
  expect(mocks.rate).toHaveBeenCalledWith(1.5);
  mocks.send('more', more.find(item => item.title === 'Add to playlist')!.children![0]!.id);
  expect(mocks.menu).toHaveBeenCalledWith('playlist:p');
  mocks.send('artwork', 'hidden');
  expect(props.onArtwork).toHaveBeenCalledWith('hidden');
  expect(props.visualizer.toggleLiquid).not.toHaveBeenCalled();
  mocks.send('lyrics');
  expect(props.onPanel).toHaveBeenCalledWith('lyrics');
});

it('does not apply open menu actions to the next song when playback advances', () => {
  const { track, update } = mount();
  const more = () => mocks.items.find(item => item.id === 'more')!.actions!;
  const original = more();
  const block = original.find(item => item.title === 'Block song')!;
  const playlist = original.find(item => item.title === 'Add to playlist')!.children![0]!;
  track.id = 'b';
  update();
  mocks.send('more', block.id);
  mocks.send('more', playlist.id);
  expect(mocks.menu).not.toHaveBeenCalled();
  mocks.send('more', 'speed:1.5');
  expect(mocks.rate).toHaveBeenCalledWith(1.5);
  mocks.send('more', more().find(item => item.title === 'Block song')!.id);
  expect(mocks.menu).toHaveBeenCalledExactlyOnceWith('blockTrack');
});

it('likes the preset named by the open menu even after auto-cycle', () => {
  const { visualizer, update } = mount(true, 'milkdrop');
  const like = mocks.items.find(item => item.id === 'liquid')!.actions!.find(item => item.title === 'Like preset')!;
  const offered = visualizer.presetId;
  visualizer.presetId = milkdropPreset(1).id;
  update();
  mocks.send('liquid', like.id);
  expect(visualizer.toggleLiked).toHaveBeenCalledExactlyOnceWith(offered);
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

it('routes MilkDrop like, preset lists, cycle source and randomize menu actions', () => {
  const liked = [milkdropPreset(0), milkdropPreset(4)];
  const { visualizer, actions } = mount(false, 'milkdrop', { likedPresets: liked, cycleSource: 'liked', randomize: true });
  const button = mocks.items.find(item => item.id === 'liquid')!;
  expect(button.label).toContain(milkdropPreset(0).name);

  const likeAction = button.actions!.find(item => item.title === 'Unlike preset')!;
  expect(likeAction.title).toBe('Unlike preset');
  mocks.send('liquid', likeAction.id);
  expect(visualizer.toggleLiked).toHaveBeenCalledWith(visualizer.presetId);

  const likedMenu = button.actions!.find(item => item.id === 'liked-presets')!.children!;
  expect(likedMenu).toHaveLength(2);
  expect(likedMenu.filter(item => item.checked).map(item => item.id)).toEqual([`preset:${visualizer.presetId}`]);

  const allMenu = button.actions!.find(item => item.id === 'all-presets')!.children!;
  expect(allMenu).toHaveLength(100);
  mocks.send('liquid', allMenu[2]!.id);
  expect(visualizer.selectPreset).toHaveBeenCalledWith(milkdropPreset(2).id);

  const cycleActions = button.actions!.find(item => item.id === 'cycle')!.children!;
  expect(cycleActions.find(item => item.id === 'auto')?.checked).toBe(true);
  expect(cycleActions.find(item => item.id === 'randomize')?.checked).toBe(true);
  const sourceMenu = cycleActions.find(item => item.id === 'cycle-source')!;
  expect(sourceMenu.subtitle).toBe('Liked');
  expect(sourceMenu.children?.find(item => item.id === 'source:liked')?.checked).toBe(true);

  mocks.send('liquid', 'source:all');
  expect(visualizer.setCycleSource).toHaveBeenCalledWith('all');
  mocks.send('liquid', 'source:liked');
  expect(visualizer.setCycleSource).toHaveBeenCalledWith('liked');
  mocks.send('liquid', 'randomize');
  expect(visualizer.toggleRandomize).toHaveBeenCalledOnce();

  for (const action of ['next', 'previous', 'random', 'auto', 'off']) mocks.send('liquid', action);
  for (const run of [visualizer.nextPreset, visualizer.prevPreset, visualizer.randomPreset, visualizer.toggleAutoCycle, visualizer.toggleLiquid]) {
    expect(run).toHaveBeenCalledOnce();
  }
  expect(actions.next).not.toHaveBeenCalled();
});

it('hides the liked submenu and disables liked cycling until a preset is liked', () => {
  mount(true, 'milkdrop');
  const button = mocks.items.find(item => item.id === 'liquid')!;
  expect(button.actions!.some(item => item.title === 'Like preset')).toBe(true);
  expect(button.actions!.find(item => item.id === 'liked-presets')).toBeUndefined();
  const cycleActions = button.actions!.find(item => item.id === 'cycle')!.children!;
  const likedOption = cycleActions.find(item => item.id === 'cycle-source')!.children!.find(item => item.id === 'source:liked')!;
  expect(likedOption.disabled).toBe(true);
});

it('opens Listen together only where a session can run', () => {
  const guests = () => mocks.items.find(item => item.id === 'guests');
  mount();
  expect(guests()).toBeUndefined();
  cleanup();
  mount(true, 'liquid', { hosting: false });
  expect(guests()).toMatchObject({ label: 'Listen together', active: false });
  mocks.send('guests');
  expect(mocks.push).toHaveBeenCalledExactlyOnceWith('/listen-together');
  cleanup();
  mount(true, 'liquid', { hosting: true });
  expect(guests()).toMatchObject({ label: 'Listening together', active: true });
});
