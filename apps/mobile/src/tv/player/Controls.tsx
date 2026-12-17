import { useRouter } from 'expo-router';
import { memo } from 'react';
import { StyleSheet, Text, TVFocusGuideView, View } from 'react-native';
import { useCrossfadeAvailable, usePlaybackSpeed, usePlaybackState, useSleepTimer } from '../../playback';
import { useCrossfadeSetting, useSmartTransitionsSetting } from '../../player/engine/output';
import { PLAYBACK_SPEEDS } from '../../player/speed';
import { useCurrentTrackHeart } from '../../player/useCurrentTrackHeart';
import { Icon } from '../../ui';
import { useLightsOut } from '../appearance';
import { SystemButton } from '../Button';
import { Focusable } from '../Focusable';
import { GlassCapsuleGroup, GlassPill } from '../GlassSurface';
import { useNowPlayingMenu } from '../menus';
import { colors, tv } from '../theme';
import { formatLine, togglePanel } from './model';
import { useNowPlayingView } from './viewSetting';

type Props = { awake: () => boolean; visible: boolean };

/** Keep transport centred regardless of the number of available playback modes. */
export const Controls = memo(function Controls({ awake, visible }: Props) {
  const { session, track, actions, output, remote, detached, signal, jam } = usePlaybackState();
  const { shuffle, repeat, autoplay, playing } = session;
  const { heart, toggle } = useCurrentTrackHeart();
  const router = useRouter();
  const sleep = useSleepTimer();
  const speed = usePlaybackSpeed();
  const crossfadeAvailable = useCrossfadeAvailable();
  const [crossfade] = useCrossfadeSetting();
  const [smart, setSmart] = useSmartTransitionsSetting();
  const [lightsOut, setLightsOut] = useLightsOut();
  const [view, setView] = useNowPlayingView();
  const info = () => router.push('/track-info');
  const together = () => router.push('/listen-together');
  const menu = useNowPlayingMenu(track, {
    trackInfo: info, listenTogether: together, listeningTogether: Boolean(jam),
    sleep: sleep.canSet ? { ...sleep, on: sleep.timer !== undefined, onSelect: actions.setSleepTimer } : null,
  });
  const guard = (run: () => void) => () => { if (awake()) run(); };
  const format = formatLine(signal, true);
  const mode = (label: string, icon: string, on: boolean, change: () => void) =>
    <SystemButton icon={icon} disabled={!visible} selected={on} activeDot={on} onPress={guard(change)}
      accessibilityLabel={label + ', ' + (on ? 'on' : 'off')} />;

  return <TVFocusGuideView autoFocus style={styles.deck}>
    <View style={styles.wing}>
      <Focusable accessibilityLabel={['Track Info', format].filter(Boolean).join(', ')} accessibilityRole="button"
        focusable={visible} onPress={guard(info)}>
        {({ focused }) => <GlassPill isInteractive focused={focused} style={styles.info}>
          <Icon name="info.circle" size={28} color={focused ? colors.onFocused : colors.text} />
          <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.format, focused && styles.focused]}>{format || 'Info'}</Text>
        </GlassPill>}
      </Focusable>
      <SystemButton icon={heart.icon} accessibilityLabel={heart.label} disabled={!visible || !track}
        tint={heart.failed ? colors.danger : heart.selected ? colors.liked : undefined} onPress={guard(toggle)} />
      <GlassCapsuleGroup style={styles.group}>
        {mode('Shuffle', 'shuffle', shuffle, actions.toggleShuffle)}
        {mode(repeat === 'one' ? 'Repeat One' : repeat === 'all' ? 'Repeat All' : 'Repeat',
          repeat === 'one' ? 'repeat.1' : 'repeat', repeat !== 'off', actions.cycleRepeat)}
        {mode('Autoplay', 'infinity', autoplay, actions.toggleAutoplay)}
        {crossfadeAvailable && crossfade > 0 && mode('Smart Transitions', 'waveform.path', smart, () => setSmart(!smart))}
      </GlassCapsuleGroup>
      <SystemButton icon="ellipsis" accessibilityLabel={track ? `More options for ${track.title}` : 'More options'}
        disabled={!visible || !track || !menu.actions.length} menu={visible ? menu : undefined} />
    </View>
    <View style={styles.transport}>
      <SystemButton icon="backward.end.fill" accessibilityLabel="Previous" disabled={!visible} onPress={guard(actions.previous)} />
      <SystemButton icon={playing ? 'pause.fill' : 'play.fill'} accessibilityLabel={playing ? 'Pause' : 'Play'}
        disabled={!visible} prominent onPress={guard(actions.playPause)} />
      <SystemButton icon="forward.end.fill" accessibilityLabel="Next" disabled={!visible} onPress={guard(actions.next)} />
    </View>
    <View style={[styles.wing, styles.trailing]}>
      {sleep.label && <View accessible accessibilityLabel={sleep.spoken ?? undefined} style={styles.sleep}>
        <Icon name="timer" size={24} color={colors.sectionTitle} />
        <Text numberOfLines={1} style={styles.timer}>{sleep.label}</Text>
      </View>}
      {speed.available && <SystemButton icon="gauge.with.dots.needle.67percent" activeDot={speed.rate !== 1} disabled={!visible}
        accessibilityLabel={`Playback Speed, ${speed.rate}×`} menu={visible ? {
          actions: PLAYBACK_SPEEDS.map(rate => ({ id: String(rate), title: `${rate}×`, checked: rate === speed.rate })),
          onAction: id => void speed.setRate(Number(id)),
        } : undefined} />}
      <GlassCapsuleGroup style={styles.group}>
        <SystemButton icon="dot.radiowaves.left.and.right" accessibilityLabel={jam ? 'Listening Together' : 'Listen Together'}
          disabled={!visible} activeDot={Boolean(jam)} tint={jam ? colors.liked : undefined} onPress={guard(together)} />
        <SystemButton icon={remote ? output.icon : 'airplayaudio'} accessibilityLabel="Playback Device"
          disabled={!visible} activeDot={remote || detached} onPress={guard(() => router.push('/devices'))} />
        {mode('Lights Out', 'moon.fill', lightsOut, () => setLightsOut(!lightsOut))}
      </GlassCapsuleGroup>
      <GlassCapsuleGroup style={styles.group}>
        {mode('Lyrics', 'quote.bubble', view === 'lyrics', () => setView(togglePanel(view, 'lyrics')))}
        {mode('Queue', 'list.bullet', view === 'queue', () => setView(togglePanel(view, 'queue')))}
      </GlassCapsuleGroup>
    </View>
  </TVFocusGuideView>;
});

const styles = StyleSheet.create({
  deck: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: tv.gutter, height: 86 },
  wing: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 18 },
  trailing: { justifyContent: 'flex-end' },
  transport: { width: 312, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 28 },
  group: { gap: 8 },
  info: { flexDirection: 'row', gap: 12, alignItems: 'center', height: 66, paddingHorizontal: 24, borderRadius: 33 },
  format: { fontSize: 23, fontWeight: '600', color: colors.text, maxWidth: 146 },
  focused: { color: colors.onFocused },
  sleep: { flexDirection: 'row', alignItems: 'center', flexShrink: 1, gap: 8 },
  timer: { fontSize: 22, color: colors.sectionTitle, fontVariant: ['tabular-nums'], flexShrink: 1 },
});
