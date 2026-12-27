import type { JamInfo } from '@squirmy/contracts';
import { useRouter } from 'expo-router';
import { useEffect, useRef } from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';
import { usePlaybackState } from '../../playback';
import { guestCount, jamDescription, jamFailure, useJamRun } from '../../player/jam';
import { colors, tv, type } from '../theme';
import { CodePicture, useCodePicture } from './GuestCode';
import { panel, PanelRow, SidePanel, type PanelRowRef } from './SidePanel';
import { useGuestCode } from './useGuestCode';

const codeSize = 320;

/**
 * Start a listening session, let guests in with its QR code, and choose whether the code also stays
 * on Now Playing. New links and removing guests are left to a phone or the web.
 */
export function ListenTogetherScreen() {
  const { jam, canJam, detached, connection, track } = usePlaybackState();
  const { busy, failure, run } = useJamRun();
  const [shown, setShown] = useGuestCode(jam);
  const router = useRouter();
  const first = useRef<PanelRowRef>(null);
  const hosting = Boolean(jam);
  const previous = useRef(hosting);
  // The row that was selected is gone once a session starts or ends.
  useEffect(() => {
    if (previous.current === hosting) return;
    previous.current = hosting;
    const frame = requestAnimationFrame(() => first.current?.requestTVFocus?.());
    return () => cancelAnimationFrame(frame);
  }, [hosting]);
  const online = connection === 'online';
  const unavailable = detached ? jamFailure('jam_detached') : !canJam ? jamFailure('unsupported') : null;
  const end = () => Alert.alert('End this session?', 'Guests will disconnect and the link will stop working. Your playback and queue stay as they are.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'End session', style: 'destructive', onPress: () => void run({ action: 'end' }, () => { if (router.canGoBack()) router.back(); }) },
  ]);

  return <SidePanel title={jam ? 'Listening together' : 'Listen together'} subtitle={jam ? guestCount(jam) : jamDescription} contentKey={jam ? 'hosting' : 'start'}>
    {jam && !unavailable && <Code key={jam.id} jam={jam} artwork={track?.album?.artwork} />}
    <View style={panel.rows}>
      {jam && !unavailable ? <>
        <PanelRow ref={first} title="Show QR code on Now Playing" icon="qrcode" value={shown ? 'On' : 'Off'} onPress={() => setShown(!shown)} />
        <PanelRow title="End session" icon="stop.circle" busy={busy?.action === 'end'} disabled={!online} onPress={end} />
      </> : <PanelRow ref={first} title={busy ? 'Starting…' : 'Start listening together'} icon="person.2.fill"
        busy={busy !== null} disabled={Boolean(unavailable) || !online} onPress={() => void run({ action: 'start' })} />}
    </View>
    {failure && <Text accessibilityRole="alert" style={styles.failure}>{failure}</Text>}
    {(unavailable || !online) && <Text style={styles.note}>{unavailable ?? 'Connect to your server to listen together.'}</Text>}
  </SidePanel>;
}

function Code({ jam, artwork }: { jam: JamInfo; artwork: Parameters<typeof useCodePicture>[1] }) {
  const { uri, paper, failed } = useCodePicture(jam.id, artwork);
  return <View style={styles.code}>
    {uri ? <CodePicture uri={uri} paper={paper} size={codeSize} />
      : failed && <Text accessibilityRole="alert" style={styles.note}>Couldn’t load the QR code. Trying again…</Text>}
  </View>;
}

const styles = StyleSheet.create({
  code: { height: codeSize, marginBottom: tv.tileGap, alignItems: 'center', justifyContent: 'center' },
  failure: { ...type.body, color: colors.danger, marginTop: 24 },
  note: { ...type.body, color: colors.secondary, marginTop: 24 },
});
