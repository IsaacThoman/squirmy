import type { SessionMoveResult } from '@squirmy/client-core';
import type { DeviceInfo } from '@squirmy/contracts';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import NowPlaying from '../../../modules/now-playing';
import { useTrack } from '../../data/library';
import { announce } from '../../inlineFeedback';
import { usePlaybackState } from '../../playback';
import { useAudioRoute } from '../../player/useAudioRoute';
import { DETACHED_SYMBOL, detachedHeader, hasQueueToBring, moveFailure, separateRows } from '../../player/detach';
import { whereItPlays } from '../../player/session';
import { Icon } from '../../ui';
import { Button } from '../Button';
import { colors, type } from '../theme';
import { panel, PanelRow, SidePanel, type PanelRowRef } from './SidePanel';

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
  // The panel turns to the other way of playing: what failed in the last one no longer applies.
  const preferredRow = useRef<PanelRowRef>(null);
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

  return <SidePanel title={header.title} subtitle={header.subtitle} contentKey={detached ? 'separate' : 'shared'}>
    <View style={panel.rows}>
      {detached ? <>
        <PanelRow title="Rejoin your other devices" subtitle="This Apple TV’s queue is cleared" icon="arrow.uturn.backward"
          busy={moving === 'attach'} disabled={!online} ref={preferredRow} onPress={() => move(() => actions.attach(), 'attach')} />
        {hasQueueToBring(session, queue) && <PanelRow title="Bring this queue with me" icon="arrow.triangle.merge"
          subtitle="Your other devices switch to what’s playing here" busy={moving === 'bring'} disabled={!online}
          onPress={() => move(() => actions.attach({ bringQueue: true }), 'bring')} />}
      </> : <>
        {devices.map(device => <PanelRow key={device.id || 'this'} title={device.name} subtitle={device.subtitle} icon={device.icon}
          active={device.active} ref={device === preferred ? preferredRow : undefined}
          disabled={!device.id || !device.canPlay || Boolean(device.reconnecting) || (!online && !device.active)}
          onPress={() => { if (!device.active) actions.transfer(device.id); }} />)}
        {canDetach && <PanelRow title="Play separately on this Apple TV" subtitle="Your other devices keep their own queue"
          icon={DETACHED_SYMBOL} busy={moving === 'detach'} disabled={!online} onPress={() => move(() => actions.detach(), 'detach')} />}
      </>}
    </View>
    {/* Squirmy's list chooses which device plays; AirPlay chooses where this Apple TV's sound goes. */}
    {output.isThisDevice && !output.reconnecting && NowPlaying && <View style={styles.airplay}>
      <View style={styles.airplayRows}>
        <PanelRow title="AirPlay and Bluetooth" icon={route?.icon ?? 'airplay.audio'}
          subtitle={route ? `Playing through ${route.name}` : 'Choose speakers or headphones for this Apple TV’s sound'}
          onPress={() => void showPicker()} />
      </View>
    </View>}
    {remoteVolume && <View style={styles.volume}>
      <View style={styles.volumeWords}>
        <Text style={panel.rowTitle}>Volume</Text>
        <Text numberOfLines={1} style={panel.rowSubtitle}>{output.name}</Text>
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
  </SidePanel>;
}

function SeparateDevice({ device }: { device: DeviceInfo }) {
  const track = useTrack(device.detached?.trackId, device.detached?.albumId);
  const [row] = separateRows([device], '', () => track?.title);
  if (!row) return null;
  return <View style={styles.separate}>
    <View style={panel.icon}><Icon name={row.icon} size={34} color={colors.secondary} style={panel.deviceSymbol} /></View>
    <View style={panel.words}>
      <Text numberOfLines={1} style={panel.rowTitle}>{row.name}</Text>
      <Text numberOfLines={1} style={panel.rowSubtitle}>{row.subtitle}</Text>
    </View>
  </View>;
}

const styles = StyleSheet.create({
  airplay: { marginTop: 24, paddingTop: 18, borderTopWidth: 1, borderColor: colors.hairline },
  airplayRows: { marginHorizontal: -20 },
  volume: { flexDirection: 'row', alignItems: 'center', gap: 20, marginTop: 30, paddingTop: 30, borderTopWidth: 1, borderColor: colors.hairline },
  volumeWords: { flex: 1, gap: 2 },
  percent: { ...type.callout, fontVariant: ['tabular-nums'], minWidth: 80, textAlign: 'center' },
  failure: { ...type.body, color: colors.danger, marginTop: 24 },
  note: { ...type.body, color: colors.secondary, marginTop: 24 },
  section: { ...type.headline, color: colors.secondary, marginTop: 40, marginBottom: 12 },
  separate: { flexDirection: 'row', alignItems: 'center', gap: 24, paddingVertical: 12 },
});
