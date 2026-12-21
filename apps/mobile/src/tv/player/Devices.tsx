import type { SessionMoveResult } from '@squirmy/client-core';
import type { DeviceInfo } from '@squirmy/contracts';
import MaskedViewClass from '@react-native-masked-view/masked-view';
import { BlurView } from 'expo-blur';
import { LinearGradient } from 'expo-linear-gradient';
import { useIsFocused, useRouter } from 'expo-router';
import { useEffect, useRef, useState, type ComponentRef, type ComponentType, type ReactElement, type Ref } from 'react';
import { Animated, Pressable, ScrollView, StyleSheet, Text, View, type ViewProps } from 'react-native';
import NowPlaying from '../../../modules/now-playing';
import { useTrack } from '../../data/library';
import { announce } from '../../inlineFeedback';
import { usePlaybackState } from '../../playback';
import { useAudioRoute } from '../../player/useAudioRoute';
import { DETACHED_SYMBOL, detachedHeader, hasQueueToBring, moveFailure, separateRows } from '../../player/detach';
import { whereItPlays } from '../../player/session';
import { Icon } from '../../ui';
import { Button } from '../Button';
import { Focusable } from '../Focusable';
import { colors, type } from '../theme';
import { useMenuKey } from './useMenuKey';

const panelWidth = 760;
// The same native mask as the phone's queue. Let partial rows fade under the fixed header.
const MaskedView = MaskedViewClass as unknown as ComponentType<ViewProps & { maskElement: ReactElement }>;
type RowRef = ComponentRef<typeof Pressable> & { requestTVFocus?: () => void };

/**
 * Where the music plays, in a glass panel at the side of the screen as the system's own audio
 * picker opens: this Apple TV first, then the user's other devices that can play, the one
 * playing marked. Selecting one moves the music there; it carries on from where it was. From
 * here this Apple TV can also play on its own, apart from the other devices, and rejoin them.
 * While it plays, AirPlay and Bluetooth send its own sound to speakers or headphones, in the system’s picker, as the
 * system's music app offers in Now Playing.
 */
export function DevicesScreen() {
  const { track, devices, output, volume, session, queue, actions, detached, canDetach, allDevices, thisDeviceId, connection } = usePlaybackState();
  const route = useAudioRoute();
  const [moving, setMoving] = useState<'detach' | 'attach' | 'bring' | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const openingPicker = useRef(false);
  const showPicker = async () => {
    if (!NowPlaying || openingPicker.current) return;
    openingPicker.current = true;
    setFailure(null);
    try {
      await NowPlaying.showRoutePicker();
    } catch {
      const message = 'Couldn’t open AirPlay and Bluetooth. Try again.';
      setFailure(message);
      announce(message);
    } finally {
      openingPicker.current = false;
    }
  };
  const router = useRouter();
  // Menu closes the panel, back to Now Playing.
  useMenuKey(useIsFocused(), () => { if (router.canGoBack()) router.back(); });
  const appear = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.spring(appear, { toValue: 1, speed: 14, bounciness: 0, useNativeDriver: true }).start();
  }, [appear]);
  // The panel turns to the other way of playing: what failed in the last one no longer applies.
  const preferredRow = useRef<RowRef>(null);
  const previousDetached = useRef(detached);
  useEffect(() => {
    if (previousDetached.current === detached) return;
    previousDetached.current = detached;
    setFailure(null);
    const frame = requestAnimationFrame(() => preferredRow.current?.requestTVFocus?.());
    return () => cancelAnimationFrame(frame);
  }, [detached]);
  const online = connection === 'online';
  const separate = allDevices.filter(device => device.detached && device.id !== thisDeviceId);
  const move = (run: () => Promise<SessionMoveResult>, kind: 'detach' | 'attach' | 'bring') => {
    if (moving) return;
    setMoving(kind);
    setFailure(null);
    void run().then(result => {
      setMoving(null);
      if (!result.ok) setFailure(moveFailure(kind === 'detach' ? 'detach' : 'attach', result.error));
    }, () => {
      setMoving(null);
      setFailure(moveFailure(kind === 'detach' ? 'detach' : 'attach', 'internal_error'));
    });
  };
  const header = detached ? detachedHeader(track, session.playing)
    : { title: 'Playback device', subtitle: session.activeDeviceId ? whereItPlays(output, session.playing ? 'Playing' : 'Paused') : 'Nothing playing' };
  const remoteVolume = !detached && session.activeDeviceId && !output.reconnecting && !output.isThisDevice && online;
  const preferred = devices.find(device => device.active) ?? devices[0];

  return <View style={styles.screen}>
    <Animated.View style={[styles.dim, { opacity: appear }]} />
    <Animated.View style={[styles.panel, { opacity: appear, transform: [{ translateX: appear.interpolate({ inputRange: [0, 1], outputRange: [80, 0] }) }] }]}>
      <BlurView tint="dark" intensity={90} style={StyleSheet.absoluteFill} />
      <View style={styles.wash} />
      <View style={styles.header}>
        <Text accessibilityRole="header" style={styles.title}>{header.title}</Text>
        <Text numberOfLines={2} style={styles.subtitle}>{header.subtitle}</Text>
      </View>
      <MaskedView style={styles.scroll} maskElement={listEdges}>
        <ScrollView key={detached ? 'separate' : 'shared'} contentContainerStyle={styles.content}>
          <View style={styles.rows}>
            {detached ? <>
              <Row title="Rejoin your other devices" subtitle="This Apple TV’s queue is cleared" icon="arrow.uturn.backward"
                busy={moving === 'attach'} disabled={!online} ref={preferredRow} onPress={() => move(() => actions.attach(), 'attach')} />
              {hasQueueToBring(session, queue) && <Row title="Bring this queue with me" icon="arrow.triangle.merge"
                subtitle="Your other devices switch to what’s playing here" busy={moving === 'bring'} disabled={!online}
                onPress={() => move(() => actions.attach({ bringQueue: true }), 'bring')} />}
            </> : <>
              {devices.map(device => <Row key={device.id || 'this'} title={device.name} subtitle={device.subtitle} icon={device.icon}
                active={device.active} ref={device === preferred ? preferredRow : undefined}
                disabled={!device.id || !device.canPlay || Boolean(device.reconnecting) || (!online && !device.active)}
                onPress={() => { if (!device.active) actions.transfer(device.id); }} />)}
              {canDetach && <Row title="Play separately on this Apple TV" subtitle="Your other devices keep their own queue"
                icon={DETACHED_SYMBOL} busy={moving === 'detach'} disabled={!online} onPress={() => move(() => actions.detach(), 'detach')} />}
            </>}
          </View>
          {/* Squirmy's list chooses which device plays; AirPlay chooses where this Apple TV's sound goes. */}
          {output.isThisDevice && !output.reconnecting && NowPlaying && <View style={styles.airplay}>
            <View style={styles.airplayRows}>
              <Row title="AirPlay and Bluetooth" icon={route?.icon ?? 'airplay.audio'}
                subtitle={route ? `Playing through ${route.name}` : 'Choose speakers or headphones for this Apple TV’s sound'}
                onPress={() => void showPicker()} />
            </View>
          </View>}
          {remoteVolume && <View style={styles.volume}>
            <View style={styles.volumeWords}>
              <Text style={styles.rowTitle}>Volume</Text>
              <Text numberOfLines={1} style={styles.rowSubtitle}>{output.name}</Text>
            </View>
            <Button icon="speaker.minus.fill" accessibilityLabel={`Lower the volume on ${output.name}`}
              onPress={() => actions.setVolume(output.id, volume - 0.1)} />
            <Text style={styles.percent}>{`${Math.round(volume * 100)}%`}</Text>
            <Button icon="speaker.plus.fill" accessibilityLabel={`Raise the volume on ${output.name}`}
              onPress={() => actions.setVolume(output.id, volume + 0.1)} />
          </View>}
          {failure && <Text accessibilityRole="alert" style={styles.failure}>{failure}</Text>}
          {!online && <Text style={styles.note}>Connect to your server to switch playback devices.</Text>}
          {separate.length > 0 && <>
            <Text accessibilityRole="header" style={styles.section}>Playing separately</Text>
            {separate.map(device => <SeparateDevice key={device.id} device={device} />)}
          </>}
        </ScrollView>
      </MaskedView>
    </Animated.View>
  </View>;
}

function Row({ title, subtitle, icon, active, busy, disabled, ref, onPress }: {
  title: string;
  subtitle?: string;
  icon: string;
  active?: boolean;
  busy?: boolean;
  disabled?: boolean;
  ref?: Ref<RowRef>;
  onPress: () => void;
}) {
  // Keep a focus destination even when every device is offline.
  return <Focusable
    accessibilityLabel={[title, subtitle, active ? 'Selected' : null].filter(Boolean).join(', ')}
    accessibilityState={{ selected: active, disabled, busy }}
    onPress={disabled || busy ? undefined : onPress}
    ref={ref}
    hasTVPreferredFocus={Boolean(ref)}
    scale={disabled ? 1 : 1.03}
    shadow={!disabled}
    liftStyle={({ focused }) => [styles.row, focused && (disabled ? styles.rowUnavailable : styles.rowFocused)]}
  >
    {({ focused }) => {
      const highlighted = focused && !disabled;
      const ink = disabled ? colors.tertiary : highlighted ? colors.onFocused : colors.text;
      const selected = active && !focused && !disabled;
      return <>
        <View style={[styles.icon, highlighted && styles.iconFocused, selected && styles.iconActive]}>
          <Icon name={icon} size={34} color={selected ? colors.onFocused : ink} style={styles.deviceSymbol} />
        </View>
        <View style={styles.words}>
          <Text numberOfLines={1} style={[styles.rowTitle, { color: ink }]}>{title}</Text>
          {subtitle ? <Text numberOfLines={2} style={[styles.rowSubtitle, highlighted && styles.rowSubtitleFocused]}>{busy ? 'One moment…' : subtitle}</Text> : null}
        </View>
        {active && <Icon name="checkmark" size={30} color={selected ? colors.accent : ink} />}
      </>;
    }}
  </Focusable>;
}

function SeparateDevice({ device }: { device: DeviceInfo }) {
  const track = useTrack(device.detached?.trackId, device.detached?.albumId);
  const [row] = separateRows([device], '', () => track?.title);
  if (!row) return null;
  return <View style={styles.separate}>
    <View style={styles.icon}><Icon name={row.icon} size={34} color={colors.secondary} style={styles.deviceSymbol} /></View>
    <View style={styles.words}>
      <Text numberOfLines={1} style={styles.rowTitle}>{row.name}</Text>
      <Text numberOfLines={1} style={styles.rowSubtitle}>{row.subtitle}</Text>
    </View>
  </View>;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  dim: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.45)' },
  panel: { position: 'absolute', top: 60, bottom: 60, right: 60, width: panelWidth, borderRadius: 44, overflow: 'hidden' },
  // The blur darkened a little, with no tint of its own: the colour comes from what is under it.
  wash: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.18)' },
  header: { paddingHorizontal: 44, paddingTop: 44, paddingBottom: 16 },
  scroll: { flex: 1, marginBottom: 24 },
  content: { paddingHorizontal: 44, paddingTop: 24, paddingBottom: 36 },
  title: { ...type.title2 },
  subtitle: { ...type.body, color: colors.secondary, marginTop: 6 },
  rows: { marginHorizontal: -20, gap: 6 },
  airplay: { marginTop: 24, paddingTop: 18, borderTopWidth: 1, borderColor: colors.hairline },
  airplayRows: { marginHorizontal: -20 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 24, paddingHorizontal: 20, paddingVertical: 16, borderRadius: 22 },
  rowFocused: { backgroundColor: colors.focused },
  rowUnavailable: { backgroundColor: colors.platterStrong },
  icon: { width: 68, height: 68, borderRadius: 34, backgroundColor: colors.platter, alignItems: 'center', justifyContent: 'center' },
  // Wide device symbols (`laptopcomputer`, `appletv.fill`, `airpods.pro`) shrink inside a square SymbolView box.
  deviceSymbol: { width: 48 },
  iconFocused: { backgroundColor: 'rgba(0,0,0,0.08)' },
  iconActive: { backgroundColor: colors.accent },
  words: { flex: 1, gap: 2 },
  rowTitle: { ...type.callout, fontWeight: '600', color: colors.text },
  rowSubtitle: { ...type.caption, color: colors.secondary },
  rowSubtitleFocused: { color: colors.onFocusedSecondary },
  volume: { flexDirection: 'row', alignItems: 'center', gap: 20, marginTop: 30, paddingTop: 30, borderTopWidth: 1, borderColor: colors.hairline },
  volumeWords: { flex: 1, gap: 2 },
  percent: { ...type.callout, fontVariant: ['tabular-nums'], minWidth: 80, textAlign: 'center' },
  failure: { ...type.body, color: colors.danger, marginTop: 24 },
  note: { ...type.body, color: colors.secondary, marginTop: 24 },
  section: { ...type.headline, color: colors.secondary, marginTop: 40, marginBottom: 12 },
  separate: { flexDirection: 'row', alignItems: 'center', gap: 24, paddingVertical: 12 },
});

const listEdges = <LinearGradient style={StyleSheet.absoluteFill} colors={['transparent', '#000', '#000', 'transparent']}
  locations={[0, 0.03, 0.96, 1]} />;
