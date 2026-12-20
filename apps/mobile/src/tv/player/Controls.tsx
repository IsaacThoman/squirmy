import type { TrackSummary } from '@squirmy/contracts';
import { getVisualizerMode, isVisualizerMode, VISUALIZER_MODES, type VisualizerModeId } from '@squirmy/visualizers';
import { useRouter, type Href } from 'expo-router';
import { memo, useMemo, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { usePlaybackSpeed, useSleepTimer, type PlaybackActions } from '../../playback';
import type { HeartButton } from '../../library/heart';
import { SystemButton } from '../Button';
import { Icon } from '../../ui';
import { useTrackMenu } from '../menus';
import { chosenSleepTimer, sleepTimerSubmenu } from '../menuModel';
import { colors, tv, type } from '../theme';
import { ink } from './ink';
import type { Panel } from './model';
import { PLAYBACK_SPEEDS } from '../../player/speed';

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
  /** Optional leading content on the left side of the row (e.g. compact track badge in visualizer). */
  leading?: ReactNode;
};

/**
 * The row above the scrubber, at the right as in the system's music app: Shuffle, Repeat and
 * Autoplay (on a lighter platter while on, as the Lyrics and Queue buttons are while chosen), then the song’s heart and its menu, which ends with the
 * sleep timer. While a timer is set, a moon and the time left come first.
 */
export const Modes = memo(function Modes({ track, shuffle, repeat, autoplay, songOnly, heart, onHeart, actions, awake, live, leading }: ModesProps) {
  const songMenu = useTrackMenu(track);
  const sleep = useSleepTimer(live);
  const speed = usePlaybackSpeed();
  const menu = {
    actions: [
      ...songMenu.actions,
      ...(speed.available ? [{
        id: 'speed', title: `Playback speed, ${speed.rate}×`,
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
    <View style={styles.leading}>{leading}</View>
    <View style={styles.modeGroup}>
      {sleep.label && <View style={styles.sleep} accessible accessibilityLabel={sleep.spoken ?? undefined}>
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
    </View>
  </View>;
});

type PanelsProps = {
  panel: Panel;
  onPanel: (panel: Exclude<Panel, 'none'>) => void;
  visualizerMode: VisualizerModeId;
  visualizerShowLyrics: boolean;
  onSelectVisualizerMode: (mode: VisualizerModeId) => void;
  onCycleVisualizerMode: () => void;
  onToggleVisualizerLyrics: () => void;
  /** The device playing, for the Devices button's symbol; filled while it is not this Apple TV. */
  outputIcon: string;
  elsewhere: boolean;
  awake: () => boolean;
};

/**
 * The bottom row: where the music plays, then Visualizer, Lyrics and Queue, which choose what
 * Now Playing shows, on a lighter platter while chosen. While the visualizer is active, its mode
 * menu and lyrics overlay toggle sit on the left. Neither chosen leaves the cover playing alone.
 */
export const Panels = memo(function Panels({
  panel,
  onPanel,
  visualizerMode,
  visualizerShowLyrics,
  onSelectVisualizerMode,
  onCycleVisualizerMode,
  onToggleVisualizerLyrics,
  outputIcon,
  elsewhere,
  awake,
}: PanelsProps) {
  const router = useRouter();
  const modeInfo = getVisualizerMode(visualizerMode);
  const modeMenu = useMemo(() => ({
    actions: VISUALIZER_MODES.map(preset => ({
      id: preset.id,
      title: preset.name,
      subtitle: preset.description,
      checked: preset.id === visualizerMode,
    })),
    onAction: (id: string) => {
      if (isVisualizerMode(id)) onSelectVisualizerMode(id);
    },
  }), [onSelectVisualizerMode, visualizerMode]);

  return <View style={styles.panels}>
    <View style={styles.panelGroup}>
      {panel === 'visualizer' && <>
        <SystemButton
          icon="sparkles"
          label={modeInfo.name}
          accessibilityLabel={`Visualizer mode, ${modeInfo.name}`}
          menu={modeMenu}
          onPress={() => { if (awake()) onCycleVisualizerMode(); }}
        />
        <SystemButton
          icon="captions.bubble"
          accessibilityLabel={visualizerShowLyrics ? 'Hide lyrics overlay' : 'Show lyrics overlay'}
          selected={visualizerShowLyrics}
          onPress={() => { if (awake()) onToggleVisualizerLyrics(); }}
        />
      </>}
    </View>
    <View style={styles.panelGroup}>
      <SystemButton icon={elsewhere ? outputIcon : 'airplay.audio'} accessibilityLabel="Playback device" prominent={elsewhere}
        onPress={() => { if (awake()) router.push('/devices' as Href); }} />
      <View style={styles.gap} />
      <SystemButton icon="waveform" accessibilityLabel={panel === 'visualizer' ? 'Hide visualizer' : 'Show visualizer'} selected={panel === 'visualizer'}
        onPress={() => { if (awake()) onPanel('visualizer'); }} />
      <SystemButton icon="quote.bubble" accessibilityLabel={panel === 'lyrics' ? 'Hide lyrics' : 'Show lyrics'} selected={panel === 'lyrics'}
        onPress={() => { if (awake()) onPanel('lyrics'); }} />
      <SystemButton icon="list.bullet" accessibilityLabel={panel === 'queue' ? 'Hide queue' : 'Show queue'} selected={panel === 'queue'}
        onPress={() => { if (awake()) onPanel('queue'); }} />
    </View>
  </View>;
});

const styles = StyleSheet.create({
  modes: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 28, paddingHorizontal: tv.gutter, height: 70 },
  leading: { flexShrink: 1, minWidth: 0 },
  modeGroup: { flexDirection: 'row', alignItems: 'center', gap: 28 },
  sleep: { flexDirection: 'row', alignItems: 'center', gap: 10, marginRight: 8 },
  sleepText: { ...type.caption, color: ink.muted, fontVariant: ['tabular-nums'] },
  panels: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: tv.gutter, height: 70 },
  panelGroup: { flexDirection: 'row', alignItems: 'center', gap: 28 },
  gap: { width: 12 },
});
