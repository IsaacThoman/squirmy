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
import { layoutOptions, otherLayout, type NowPlayingLayout } from './layoutSetting';
import type { Panel } from './model';
import { ink } from './SongWords';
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
};

/**
 * The row above the scrubber, at the right as in the system's music app: Shuffle, Repeat and
 * Autoplay, on a lighter platter while on as the system's are, then the song’s heart and its
 * menu, which ends with the sleep timer. While a timer is set, a moon and the time left come first.
 */
export const Modes = memo(function Modes({ track, shuffle, repeat, autoplay, songOnly, heart, onHeart, actions, awake }: ModesProps) {
  const songMenu = useTrackMenu(track);
  const sleep = useSleepTimer();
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
    {/* The filled heart says it is in the library; it stays white, as the system's star does. */}
    <SystemButton icon={heart.icon} accessibilityLabel={heart.label} disabled={!track}
      tint={heart.failed ? colors.danger : undefined} onPress={guard(onHeart)} />
    <SystemButton icon="ellipsis" accessibilityLabel={track ? `More options for ${track.title}` : 'More options'} disabled={!track || !menu.actions.length}
      menu={menu} />
  </View>;
});

type TransportProps = {
  playing: boolean;
  panel: Panel;
  onPanel: (panel: Exclude<Panel, 'none'>) => void;
  layout: NowPlayingLayout;
  onLayout: (layout: NowPlayingLayout) => void;
  /** The device playing, for the Devices button's symbol; filled while it is not this Apple TV. */
  outputIcon: string;
  elsewhere: boolean;
  actions: PlaybackActions;
  awake: () => boolean;
};

/**
 * The bottom row, as the web's Now Playing lays it out: where the music plays at the left;
 * Previous, Play or Pause and Next in the middle, since Focused has no covers beside the one
 * playing to select; and at the right the layout (on a lighter platter while it is the carousel)
 * and the Lyrics and Up Next panels (likewise while open). The focus engine moves along it by position, so left
 * and right go from button to button, and down from the scrubber lands in the middle, on Play.
 */
export const Transport = memo(function Transport({ playing, panel, onPanel, layout, onLayout, outputIcon, elsewhere, actions, awake }: TransportProps) {
  const router = useRouter();
  const guard = (run: () => void) => () => { if (awake()) run(); };
  const shown = layoutOptions.find(option => option.value === layout)!.label;
  return <View style={styles.transport}>
    <View style={styles.side}>
      <SystemButton icon={elsewhere ? outputIcon : 'airplay.audio'} accessibilityLabel="Playback device" prominent={elsewhere}
        onPress={guard(() => router.push('/devices' as Href))} />
    </View>
    <View style={styles.centre}>
      <SystemButton icon="backward.fill" accessibilityLabel="Previous" onPress={guard(actions.previous)} />
      <SystemButton icon={playing ? 'pause.fill' : 'play.fill'} accessibilityLabel={playing ? 'Pause' : 'Play'} onPress={guard(actions.playPause)} />
      <SystemButton icon="forward.fill" accessibilityLabel="Next" onPress={guard(actions.next)} />
    </View>
    <View style={[styles.side, styles.end]}>
      <SystemButton icon="rectangle.split.3x1" accessibilityLabel={`Now Playing view, ${shown}`} selected={layout === 'carousel'}
        onPress={guard(() => onLayout(otherLayout(layout)))} />
      <SystemButton icon="quote.bubble" accessibilityLabel={panel === 'lyrics' ? 'Hide lyrics' : 'Lyrics'} selected={panel === 'lyrics'}
        onPress={guard(() => onPanel('lyrics'))} />
      <SystemButton icon="list.bullet" accessibilityLabel={panel === 'queue' ? 'Hide queue' : 'Up next'} selected={panel === 'queue'}
        onPress={guard(() => onPanel('queue'))} />
    </View>
  </View>;
});

const styles = StyleSheet.create({
  modes: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 28, paddingHorizontal: tv.gutter, height: 70 },
  sleep: { flexDirection: 'row', alignItems: 'center', gap: 10, marginRight: 8 },
  sleepText: { ...type.caption, color: ink.muted, fontVariant: ['tabular-nums'] },
  transport: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: tv.gutter, height: 70 },
  side: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 28 },
  end: { justifyContent: 'flex-end' },
  centre: { flexDirection: 'row', alignItems: 'center', gap: 40 },
});
