import { VISUALIZER_SCENES, visualizerScene } from '@squirmy/client-core';
import type { TrackSummary } from '@squirmy/contracts';
import { useRouter, type Href } from 'expo-router';
import { memo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { usePlaybackSpeed, useSleepTimer, type PlaybackActions } from '../../playback';
import type { HeartButton } from '../../library/heart';
import { SystemButton } from '../Button';
import { Icon } from '../../ui';
import { useTrackMenu } from '../menus';
import { chosenSleepTimer, sleepTimerSubmenu } from '../menuModel';
import { colors, tv, type } from '../theme';
import { ink } from './ink';
import { showingLyrics, showingVisualizer, type Panel, type PanelButton } from './model';
import { nativeVisualizer } from '../../../modules/audio-engine';
import { PLAYBACK_SPEEDS } from '../../player/speed';
import { setVisualizerSettings, useVisualizerSettings } from '../../player/visualizerSettings';

type ModesProps = {
  track: TrackSummary | undefined;
  shuffle: boolean;
  repeat: 'off' | 'all' | 'one';
  autoplay: boolean;
  /** The lyrics leave only the song's own buttons, as the system's music app does. */
  songOnly: boolean;
  heart: HeartButton;
  onHeart: () => void;
  actions: PlaybackActions;
  awake: () => boolean;
  /** Ticks the sleep-timer countdown only while Now Playing is on screen. */
  live: boolean;
};

/**
 * The row above the scrubber, at the right as in the system's music app: Shuffle, Repeat and
 * Autoplay (on a lighter platter while on, as the Lyrics and Queue buttons are while chosen), then the song’s heart and its menu, which ends with the
 * sleep timer. While a timer is set, a moon and the time left come first.
 */
export const Modes = memo(function Modes({ track, shuffle, repeat, autoplay, songOnly, heart, onHeart, actions, awake, live }: ModesProps) {
  const songMenu = useTrackMenu(track);
  const sleep = useSleepTimer(live);
  const speed = usePlaybackSpeed();
  const menu = {
    actions: [
      ...songMenu.actions,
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
  const guard = (run: () => void) => () => { if (awake()) run(); };
  return <View style={styles.modes}>
    {sleep.label && <View style={[styles.sleep, !songOnly && styles.sleepLeading]} accessible accessibilityLabel={sleep.spoken ?? undefined}>
      <Icon name="moon.zzz.fill" size={26} color={ink.muted} />
      <Text style={styles.sleepText}>{sleep.label}</Text>
    </View>}
    {!songOnly && <>
      <SystemButton icon="shuffle" accessibilityLabel={shuffle ? 'Shuffle, on' : 'Shuffle, off'} selected={shuffle}
        onPress={guard(actions.toggleShuffle)} />
      <SystemButton icon={repeat === 'one' ? 'repeat.1' : 'repeat'} selected={repeat !== 'off'}
        accessibilityLabel={repeat === 'off' ? 'Repeat, off' : repeat === 'all' ? 'Repeat, all' : 'Repeat, one song'}
        onPress={guard(actions.cycleRepeat)} />
      <SystemButton icon="infinity" accessibilityLabel={autoplay ? 'Autoplay, on' : 'Autoplay, off'} selected={autoplay}
        onPress={guard(actions.toggleAutoplay)} />
    </>}
    <SystemButton icon={heart.icon} accessibilityLabel={heart.label} disabled={!track}
      tint={heart.failed ? colors.danger : undefined} onPress={guard(onHeart)} />
    <SystemButton icon="ellipsis" accessibilityLabel={track ? `More options for ${track.title}` : 'More options'} disabled={!track || !menu.actions.length}
      menu={menu} />
  </View>;
});

type PanelsProps = {
  panel: Panel;
  onPanel: (panel: PanelButton) => void;
  /** The device playing, for the Devices button's symbol; filled while it is not this Apple TV. */
  outputIcon: string;
  elsewhere: boolean;
  awake: () => boolean;
};

/**
 * The bottom row: where the music plays, then Visualizer, Lyrics and Queue, which choose what Now Playing
 * shows, on a lighter platter while chosen. None chosen leaves the cover playing alone.
 */
export const Panels = memo(function Panels({ panel, onPanel, outputIcon, elsewhere, awake }: PanelsProps) {
  const router = useRouter();
  return <View style={styles.panels}>
    {showingVisualizer(panel) && <SceneMenu />}
    <SystemButton icon={elsewhere ? outputIcon : 'airplay.audio'} accessibilityLabel="Playback device" selected={elsewhere}
      onPress={() => { if (awake()) router.push('/devices' as Href); }} />
    <View style={styles.gap} />
    {nativeVisualizer() && <SystemButton icon="waveform" accessibilityLabel={showingVisualizer(panel) ? 'Hide visualizer' : 'Show visualizer'}
      selected={showingVisualizer(panel)} onPress={() => { if (awake()) onPanel('visualizer'); }} />}
    <SystemButton icon="quote.bubble" accessibilityLabel={showingLyrics(panel) ? 'Hide lyrics' : 'Show lyrics'} selected={showingLyrics(panel)}
      onPress={() => { if (awake()) onPanel('lyrics'); }} />
    <SystemButton icon="list.bullet" accessibilityLabel={panel === 'queue' ? 'Hide queue' : 'Show queue'} selected={panel === 'queue'}
      onPress={() => { if (awake()) onPanel('queue'); }} />
  </View>;
});

function SceneMenu() {
  const { scene } = useVisualizerSettings();
  const current = visualizerScene(scene);
  return <View style={styles.scene}>
    <SystemButton icon="sparkles" label={current.name} accessibilityLabel={`Visualizer scene, ${current.name}`}
      menu={{
        actions: VISUALIZER_SCENES.map(({ id, name }) => ({ id, title: name, checked: id === scene })),
        onAction: id => setVisualizerSettings({ scene: visualizerScene(id).id }),
      }} />
  </View>;
}

const styles = StyleSheet.create({
  modes: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 28, paddingRight: tv.gutter, height: 70 },
  sleep: { flexDirection: 'row', alignItems: 'center', gap: 10, marginRight: 8 },
  sleepLeading: { marginLeft: tv.gutter, marginRight: 'auto' },
  sleepText: { ...type.caption, color: ink.muted, fontVariant: ['tabular-nums'] },
  panels: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 28, paddingHorizontal: tv.gutter, height: 70 },
  scene: { marginRight: 'auto' },
  gap: { width: 12 },
});
