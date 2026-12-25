import { MILKDROP_PRESETS, milkdropPreset, VISUALIZER_MODES, visualizerMode } from '@squirmy/client-core';
import type { TrackSummary } from '@squirmy/contracts';
import { useRouter, type Href } from 'expo-router';
import { memo } from 'react';
import { StyleSheet } from 'react-native';
import { usePlaybackSpeed, useSleepTimer, type PlaybackActions } from '../../playback';
import type { HeartButton } from '../../library/heart';
import { PlayerButtons, type PlayerItem } from '../../../modules/tv-menu/player';
import { useTrackMenu } from '../menus';
import { chosenSleepTimer, sleepTimerSubmenu } from '../menuModel';
import { tv } from '../theme';
import type { useNowPlayingView } from './viewSetting';
import type { Art, PanelButton } from './model';
import { nativeVisualizer } from '../../../modules/audio-engine';
import { PLAYBACK_SPEEDS } from '../../player/speed';

type PlaybackProps = {
  track: TrackSummary | undefined;
  shuffle: boolean;
  repeat: 'off' | 'all' | 'one';
  autoplay: boolean;
  outputIcon: string;
  elsewhere: boolean;
  heart: HeartButton;
  onHeart: () => void;
  actions: PlaybackActions;
  awake: () => boolean;
  /** Ticks the sleep-timer countdown only while Now Playing is on screen. */
  live: boolean;
};

type DisplayProps = {
  artwork: Art;
  lyrics: boolean;
  queue: boolean;
  onPanel: (button: PanelButton) => void;
  onArtwork: (art: Art) => void;
  visualizer: ReturnType<typeof useNowPlayingView>;
};

const featured = MILKDROP_PRESETS.filter(preset => preset.featured);

// UIKit places this button by its original 'liquid' identifier.
function visualizerButton(display: DisplayProps['visualizer']): PlayerItem {
  const { backdrop, mode, presetId, autoCycle } = display;
  const active = backdrop && mode === 'milkdrop';
  const preset = milkdropPreset(presetId);
  const actions: PlayerItem['actions'] = [
    { id: 'mode', title: '', inline: true, children: [
      { id: 'off', title: 'Off', checked: !backdrop },
      ...VISUALIZER_MODES.map(item => ({
        id: item.id, title: item.name, checked: backdrop && item.id === mode,
        subtitle: item.id === 'milkdrop' && active ? preset.name : undefined,
      })),
    ] },
  ];
  if (active) {
    actions.push(
      { id: 'presets', image: 'square.grid.2x2', title: 'Presets',
        children: featured.map(item => ({
          id: item.id, title: item.name, subtitle: item.author, checked: item.id === presetId,
        })) },
      { id: 'cycle', title: '', inline: true, children: [
        { id: 'next', image: 'forward.fill', title: 'Next preset' },
        { id: 'previous', image: 'backward.fill', title: 'Previous preset' },
        { id: 'random', image: 'shuffle', title: 'Random preset' },
        { id: 'auto', image: 'timer', title: 'Auto-cycle', checked: autoCycle },
      ] },
    );
  }
  const name = backdrop ? visualizerMode(mode).name : 'Off';
  return { id: 'liquid', label: `Visualizer, ${name}${active ? ', ' + preset.name : ''}`, icon: 'waveform', active: backdrop, actions };
}

function chooseVisualizer(action: string, display: DisplayProps['visualizer']) {
  switch (action) {
    case 'off':
      if (display.backdrop) display.toggleLiquid();
      return;
    case 'liquid': case 'milkdrop': return display.setMode(action);
    case 'next': return display.nextPreset();
    case 'previous': return display.prevPreset();
    case 'random': return display.randomPreset();
    case 'auto': return display.toggleAutoCycle();
    default: if (featured.some(preset => preset.id === action)) display.selectPreset(action);
  }
}

const layouts = [
  { id: 'center', title: 'Centered' },
  { id: 'compact', title: 'Compact' },
  { id: 'hidden', title: 'Hidden' },
] as const;

/** Keep session actions here and let UIKit handle layout, menus and remote focus. */
export const Controls = memo(function Controls({
  track, shuffle, repeat, autoplay, heart, onHeart, actions, awake, live, outputIcon, elsewhere,
  artwork, visualizer, lyrics, queue, onPanel, onArtwork,
}: PlaybackProps & DisplayProps) {
  const router = useRouter();
  const songMenu = useTrackMenu(track);
  const sleep = useSleepTimer(live);
  const speed = usePlaybackSpeed();
  const menu = {
    actions: [
      ...songMenu.actions.filter(action => action.id !== 'info'),
      ...(speed.available ? [{
        id: 'speed', image: 'gauge.with.dots.needle.67percent', title: `Playback speed, ${speed.rate}×`,
        children: PLAYBACK_SPEEDS.map(rate => ({ id: `speed:${rate}`, title: `${rate}×`, checked: rate === speed.rate })),
      }] : []),
      ...(sleep.canSet ? [sleepTimerSubmenu({ ...sleep, on: sleep.timer !== undefined })] : []),
    ],
    onAction: (id: string) => {
      const rate = PLAYBACK_SPEEDS.find(rate => id === `speed:${rate}`);
      if (rate !== undefined) return void speed.setRate(rate);
      const timer = chosenSleepTimer(id, sleep.choices);
      if (timer === undefined) songMenu.onAction(id);
      else actions.setSleepTimer(timer);
    },
  };
  const items: PlayerItem[] = [
    { id: 'modes', label: 'Playback options', icon: 'slider.horizontal.3', actions: [
      { id: 'previous', image: 'backward.fill', title: 'Previous song' },
      { id: 'next', image: 'forward.fill', title: 'Next song' },
      { id: 'modes', title: '', inline: true, children: [
        { id: 'shuffle', image: 'shuffle', title: 'Shuffle', checked: shuffle },
        { id: 'repeat', image: repeat === 'one' ? 'repeat.1' : 'repeat', checked: repeat !== 'off',
          title: repeat === 'one' ? 'Repeat one' : repeat === 'all' ? 'Repeat all' : 'Repeat' },
        { id: 'autoplay', image: 'infinity', title: 'Autoplay', checked: autoplay },
      ] },
    ] },
    { id: 'heart', label: heart.label, icon: heart.icon, failed: heart.failed, disabled: !track },
    { id: 'more', label: track ? `More options for ${track.title}` : 'More options', icon: 'ellipsis',
      actions: menu.actions, disabled: !track || !menu.actions.length },
    { id: 'info', label: 'Info', disabled: !track },
    { id: 'artwork', label: `Album artwork, ${artwork}`, icon: 'photo',
      actions: layouts.map(item => ({ ...item, checked: item.id === artwork })) },
    { id: 'device', label: 'Playback device', icon: elsewhere ? outputIcon : 'airplay.audio', active: elsewhere },
    { id: 'lyrics', label: lyrics ? 'Hide lyrics' : 'Show lyrics', icon: 'quote.bubble', active: lyrics },
    { id: 'queue', label: queue ? 'Hide queue' : 'Show queue', icon: 'list.bullet', active: queue },
  ];
  if (nativeVisualizer()) items.push(visualizerButton(visualizer));
  return <PlayerButtons style={styles.buttons} items={items} timer={sleep.label ?? undefined}
    onCommand={({ nativeEvent: { id, action } }) => {
      // Native menu selections are already deliberate, even immediately after waking.
      if (action) {
        if (id === 'liquid') return chooseVisualizer(action, visualizer);
        if (id === 'more') return menu.onAction(action);
        if (id === 'artwork') {
          const choice = layouts.find(item => item.id === action);
          if (choice) onArtwork(choice.id);
          return;
        }
        if (id === 'modes') {
          switch (action) {
            case 'previous': return actions.previous();
            case 'next': return actions.next();
            case 'shuffle': return actions.toggleShuffle();
            case 'repeat': return actions.cycleRepeat();
            case 'autoplay': return actions.toggleAutoplay();
          }
        }
        return;
      }
      if (!awake()) return;
      switch (id) {
        case 'lyrics': case 'queue': return onPanel(id);
        case 'heart': return onHeart();
        case 'info': return router.push('/track-info' as Href);
        case 'device': return router.push('/devices' as Href);
      }
    }} />;
});

const styles = StyleSheet.create({
  buttons: { flex: 1, marginHorizontal: tv.gutter },
});
