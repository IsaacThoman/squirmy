import type { SessionMoveResult } from '@squirmy/client-core';
import type { DeviceInfo } from '@squirmy/contracts';
import { useIsFocused, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import NowPlaying from '../../../modules/now-playing';
import { useTrack } from '../../data/library';
import { usePlaybackState } from '../../playback';
import { useAudioRoute } from '../../player/useAudioRoute';
import { DETACHED_SYMBOL, hasQueueToBring, moveFailure, separateRows } from '../../player/detach';
import { whereItPlays } from '../../player/session';
import { Icon } from '../../ui';
import { Button } from '../Button';
import { Focusable } from '../Focusable';
import { GlassPanel } from '../GlassSurface';
import { deviceSummary } from './model';
import { colors, type } from '../theme';
import { useMenuKey } from './useMenuKey';

const panelWidth = 760;

/**
 * Where the music plays, in a glass panel at the side of the screen as the system's own audio
 * picker opens: this Apple TV first, then the user's other devices that can play, the one
 * playing marked. Selecting one moves the music there; it carries on from where it was. From
 * here this Apple TV can also play on its own, apart from the other devices, and rejoin them.
 * While it plays, AirPlay and Bluetooth send its own sound to speakers or headphones, in the system’s picker, as the
 * system's music app offers in Now Playing.
 */
export function DevicesScreen() {
  const { track, devices, output, volume, session, queue, actions, detached, canDetach, allDevices, thisDeviceId, connection, jam } = usePlaybackState();
  const route = useAudioRoute();
  const [moving, setMoving] = useState<'detach' | 'attach' | 'bring' | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const router = useRouter();
  // Menu closes the panel, back to Now Playing.
  useMenuKey(useIsFocused(), () => router.back());
  // The panel turns to the other way of playing: what failed in the last one no longer applies.
  useEffect(() => setFailure(null), [detached]);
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
  const where = session.activeDeviceId ? whereItPlays(output, session.playing ? 'Playing' : 'Paused') : null;
  const { summary, hint } = deviceSummary(track?.title, Boolean(session.current), where);
  const remoteVolume = !detached && session.activeDeviceId && !output.reconnecting && !output.isThisDevice && online;
  const preferred = devices.find(device => device.active) ?? devices[0];

  return <View style={styles.screen}>
    <View style={styles.dim} />
    <GlassPanel style={styles.panel}>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <Text accessibilityRole="header" style={styles.title}>Playback Device</Text>
        <Text numberOfLines={2} style={styles.subtitle}>{summary}</Text>
        {hint && <Text style={styles.rowSubtitle}>{hint}</Text>}
        {!detached && <View style={styles.rows}>
          {devices.map(device => <Row key={device.id || 'this'} title={device.isThisDevice ? 'This Apple TV' : device.name}
            subtitle={device.isThisDevice && !device.active ? device.name : device.subtitle} icon={device.icon} active={device.active} preferred={device === preferred}
            disabled={!device.id || !device.canPlay || Boolean(device.reconnecting) || (!online && !device.active)}
            onPress={() => { if (!device.active) actions.transfer(device.id); }} />)}
        </View>}
        {/* Squirmy's list chooses which device plays; AirPlay chooses where this Apple TV's sound goes. */}
        {output.isThisDevice && !output.reconnecting && NowPlaying && <View style={styles.airplay}>
          <View style={styles.airplayRows}>
            <Row title="AirPlay and Bluetooth" icon={route?.icon ?? 'airplay.audio'}
              subtitle={route ? `Output through ${route.name}` : 'Choose speakers or headphones for this Apple TV’s sound'}
              onPress={() => void NowPlaying?.showRoutePicker()} />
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
        {(detached || canDetach || separate.length > 0) && <>
          <Text accessibilityRole="header" style={styles.section}>Playing Separately</Text>
          {detached && <Text style={styles.rowSubtitle}>This Apple TV has its own queue. Rejoin to control playback across your devices.</Text>}
          <View style={styles.options}>
            {detached ? <>
              <Row title="Rejoin Your Other Devices" subtitle="Discard this Apple TV’s queue and return to the shared queue." icon="arrow.uturn.backward"
                busy={moving === 'attach'} disabled={!online} preferred onPress={() => move(() => actions.attach(), 'attach')} />
              {hasQueueToBring(session, queue) && <Row title="Bring This Queue with Me" icon="arrow.triangle.merge"
                subtitle="Replace the shared queue with what’s playing here." busy={moving === 'bring'} disabled={!online}
                onPress={() => move(() => actions.attach({ bringQueue: true }), 'bring')} />}
            </> : canDetach && <Row title="Play Separately on This Apple TV" subtitle="Start a separate queue here. Your other devices keep their current queue."
              icon={DETACHED_SYMBOL} busy={moving === 'detach'} disabled={!online} onPress={() => move(() => actions.detach(), 'detach')} />}
          </View>
          {separate.map(device => <SeparateDevice key={device.id} device={device} />)}
        </>}
        <View style={styles.airplay}>
          <View style={styles.airplayRows}>
            <Row title="Listen Together" icon="person.2.fill"
              subtitle={jam ? 'Manage guests and show your QR code' : 'Invite guests to control playback and add songs'}
              onPress={() => router.replace('/listen-together')} />
          </View>
        </View>
      </ScrollView>
    </GlassPanel>
  </View>;
}

function Row({ title, subtitle, icon, active, busy, disabled, preferred, onPress }: {
  title: string;
  subtitle?: string;
  icon: string;
  active?: boolean;
  busy?: boolean;
  disabled?: boolean;
  preferred?: boolean;
  onPress: () => void;
}) {
  return <Focusable
    accessibilityLabel={[title, subtitle, active ? 'Selected' : null].filter(Boolean).join(', ')}
    accessibilityState={{ selected: active, disabled, busy }}
    onPress={disabled || busy ? undefined : onPress}
    hasTVPreferredFocus={preferred}
    scale={1.03}
    liftStyle={({ focused }) => [styles.row, focused && styles.rowFocused]}
  >
    {({ focused }) => {
      const ink = focused ? colors.onFocused : disabled ? colors.tertiary : colors.text;
      return <>
        <View style={[styles.icon, focused && styles.iconFocused, active && !focused && styles.iconActive]}>
          <Icon name={icon} size={34} color={active && !focused ? colors.onFocused : ink} />
        </View>
        <View style={styles.words}>
          <Text numberOfLines={1} style={[styles.rowTitle, { color: ink }]}>{title}</Text>
          {subtitle ? <Text numberOfLines={2} style={[styles.rowSubtitle, focused && styles.rowSubtitleFocused]}>{busy ? 'One moment…' : subtitle}</Text> : null}
        </View>
        {active && <Icon name="checkmark" size={30} color={focused ? colors.onFocused : colors.accent} />}
      </>;
    }}
  </Focusable>;
}

function SeparateDevice({ device }: { device: DeviceInfo }) {
  const track = useTrack(device.detached?.trackId, device.detached?.albumId);
  const [row] = separateRows([device], '', () => track?.title);
  if (!row) return null;
  return <View style={styles.separate}>
    <View style={styles.icon}><Icon name={row.icon} size={34} color={colors.secondary} /></View>
    <View style={styles.words}>
      <Text numberOfLines={1} style={styles.rowTitle}>{row.name}</Text>
      <Text numberOfLines={1} style={styles.rowSubtitle}>{row.subtitle}</Text>
    </View>
  </View>;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  dim: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.45)' },
  panel: { position: 'absolute', top: 48, bottom: 48, right: 48, width: panelWidth },
  options: { marginTop: 10, marginHorizontal: -20, gap: 6 },
  content: { padding: 44, paddingBottom: 60 },
  title: { ...type.title2 },
  subtitle: { ...type.body, color: colors.secondary, marginTop: 6 },
  rows: { marginTop: 34, marginHorizontal: -20, gap: 6 },
  airplay: { marginTop: 24, paddingTop: 18, borderTopWidth: 1, borderColor: colors.hairline },
  airplayRows: { marginHorizontal: -20 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 24, paddingHorizontal: 20, paddingVertical: 16, borderRadius: 22 },
  rowFocused: { backgroundColor: colors.focused },
  icon: { width: 68, height: 68, borderRadius: 34, backgroundColor: colors.platter, alignItems: 'center', justifyContent: 'center' },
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
