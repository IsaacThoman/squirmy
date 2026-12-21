import type { TrackSummary } from '@squirmy/contracts';
import { useRouter, type Href } from 'expo-router';
import { memo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { usePlaybackSpeed, useSleepTimer, type PlaybackActions } from '../../playback';
import type { HeartButton } from '../../library/heart';
import { Button, SystemButton } from '../Button';
import { Icon } from '../../ui';
import { useTrackMenu } from '../menus';
import { chosenSleepTimer, sleepTimerSubmenu } from '../menuModel';
import { colors, tv, type } from '../theme';
import { ink } from './ink';
import type { Art, PanelButton } from './model';
import { nativeVisualizer } from '../../../modules/audio-engine';
import { PLAYBACK_SPEEDS } from '../../player/speed';

type PlaybackProps = {
  track: TrackSummary | undefined;
  shuffle: boolean;
  repeat: 'off' | 'all' | 'one';
  autoplay: boolean;
  playing: boolean;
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
  visual: boolean;
  lyrics: boolean;
  queue: boolean;
  onPanel: (button: PanelButton) => void;
  onArtwork: (art: Art) => void;
  toggleLiquid: () => void;
};

const layouts = [
  { id: 'center', title: 'Centered' },
  { id: 'compact', title: 'Compact' },
  { id: 'hidden', title: 'Hidden' },
] as const;

/** Keep transport centered, with viewing choices on the left and playback options on the right. */
export const Controls = memo(function Controls({
  track, shuffle, repeat, autoplay, heart, onHeart, actions, awake, live, playing, outputIcon, elsewhere,
  artwork, visual, lyrics, queue, onPanel, onArtwork, toggleLiquid,
}: PlaybackProps & DisplayProps) {
  const router = useRouter();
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
  const artworkMenu = {
    actions: layouts.map(item => ({ ...item, checked: item.id === artwork })),
    onAction: (id: string) => {
      const layout = layouts.find(item => item.id === id);
      if (layout) onArtwork(layout.id);
    },
  };
  return <View style={styles.row}>
    <View style={styles.group}>
      {nativeVisualizer() && <SystemButton icon="waveform" accessibilityLabel={visual ? 'Turn off Liquid' : 'Turn on Liquid'}
        selected={visual} onPress={guard(toggleLiquid)} />}
      <SystemButton icon="square.stack" accessibilityLabel={`Album artwork, ${artwork}`} menu={artworkMenu} />
      <SystemButton icon="quote.bubble" accessibilityLabel={lyrics ? 'Hide lyrics' : 'Show lyrics'} selected={lyrics}
        onPress={guard(() => onPanel('lyrics'))} />
      <SystemButton icon="list.bullet" accessibilityLabel={queue ? 'Hide queue' : 'Show queue'} selected={queue}
        onPress={guard(() => onPanel('queue'))} />
    </View>
    <View style={[styles.group, styles.transport]}>
      <SystemButton icon="shuffle" accessibilityLabel={shuffle ? 'Shuffle, on' : 'Shuffle, off'} selected={shuffle}
        onPress={guard(actions.toggleShuffle)} />
      <SystemButton icon="backward.fill" accessibilityLabel="Previous" onPress={guard(actions.previous)} />
      <Button prominent icon={playing ? 'pause.fill' : 'play.fill'} accessibilityLabel={playing ? 'Pause' : 'Play'}
        onPress={guard(actions.playPause)} />
      <SystemButton icon="forward.fill" accessibilityLabel="Next" onPress={guard(actions.next)} />
      <SystemButton icon={repeat === 'one' ? 'repeat.1' : 'repeat'} selected={repeat !== 'off'}
        accessibilityLabel={repeat === 'off' ? 'Repeat, off' : repeat === 'all' ? 'Repeat, all' : 'Repeat, one song'}
        onPress={guard(actions.cycleRepeat)} />
    </View>
    <View style={styles.group}>
      {sleep.label && <View style={styles.sleep} accessible accessibilityLabel={sleep.spoken ?? undefined}>
        <Icon name="moon.zzz.fill" size={26} color={ink.muted} />
        <Text style={styles.sleepText}>{sleep.label}</Text>
      </View>}
      <SystemButton icon="infinity" accessibilityLabel={autoplay ? 'Autoplay, on' : 'Autoplay, off'} selected={autoplay}
        onPress={guard(actions.toggleAutoplay)} />
      <SystemButton icon={heart.icon} accessibilityLabel={heart.label} disabled={!track}
        tint={heart.failed ? colors.danger : undefined} onPress={guard(onHeart)} />
      <SystemButton icon="ellipsis" accessibilityLabel={track ? `More options for ${track.title}` : 'More options'}
        disabled={!track || !menu.actions.length} menu={menu} />
      <SystemButton icon={elsewhere ? outputIcon : 'airplay.audio'} accessibilityLabel="Playback device" selected={elsewhere}
        onPress={guard(() => router.push('/devices' as Href))} />
    </View>
  </View>;
});

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: tv.gutter, height: 90 },
  group: { flexDirection: 'row', alignItems: 'center', gap: 32 },
  transport: { position: 'absolute', width: 500, left: 710, justifyContent: 'center', gap: 38 },
  sleep: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  sleepText: { ...type.caption, color: ink.muted, fontVariant: ['tabular-nums'] },
});
