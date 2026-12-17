import { queryKeys, type JamInfo, type QueueEntry } from '@squirmy/contracts';
import { useQuery } from '@tanstack/react-query';
import { Image } from 'expo-image';
import { useIsFocused, useRouter } from 'expo-router';
import { useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Alert, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSignedInApi } from '../../account/AccountProvider';
import { titleCase } from '../../dialogButtons';
import { useAddedBy, useJam, usePlaybackState } from '../../playback';
import { guestCount, jamDescription, jamFailure, jamLibraryLabel, jamLibraryNote, useJamRun } from '../../player/jam';
import { Icon } from '../../ui';
import { Button } from '../Button';
import { Focusable } from '../Focusable';
import { GlassPanel, GlassPill } from '../GlassSurface';
import { onOff } from '../settingsModel';
import { colors, radii, tv, type } from '../theme';
import { useMenuKey } from './useMenuKey';

// Rotating the invite changes jam.id. Keep the host's choice through a rotation, but never opt a new room in.
let dockedRoom: string | null = null;
const subscribers = new Set<() => void>();
function subscribe(notify: () => void) {
  subscribers.add(notify);
  return () => subscribers.delete(notify);
}

export function usePartyQrDock(): [boolean, (enabled: boolean) => void] {
  const jam = useJam();
  const room = jam && `${jam.hostUserId}:${jam.startedAt}`;
  const enabled = useSyncExternalStore(subscribe, () => Boolean(room && room === dockedRoom));
  return [enabled, on => {
    dockedRoom = on && room ? room : null;
    for (const notify of subscribers) notify();
  }];
}

/** The host's invitation stays in memory only while displayed. */
function Invite({ id, small = false }: { id: string; small?: boolean }) {
  const api = useSignedInApi();
  const link = useQuery({ queryKey: queryKeys.jamLink(id), queryFn: () => api!.sessions.jamLink(), enabled: Boolean(api), retry: false, gcTime: 0 });
  const [failed, setFailed] = useState(false);
  const size = small ? 136 : 280;
  if (failed || link.isError) return small ? <Text style={styles.count}>QR unavailable</Text> : <>
    <Text style={styles.error}>Couldn’t load the QR code.</Text>
    <Button label="Try Again" onPress={() => { setFailed(false); void link.refetch(); }} />
  </>;
  if (!link.data) return <ActivityIndicator accessibilityLabel="Loading QR code" color={colors.text} style={{ height: size }} />;
  return <View style={[styles.frame, { padding: small ? 6 : 10 }]}>
    <Image source={{ uri: link.data.qrCodeDataUrl }} cachePolicy="none" style={{ width: size, height: size }}
      accessible accessibilityLabel="Scan to join the queue" onError={() => setFailed(true)} />
  </View>;
}

export function PartyDock({ jam, next }: { jam: JamInfo; next: QueueEntry | null }) {
  const guest = useAddedBy(next ?? {});
  const name = guest ?? jam.members.find(member => member.userId === next?.addedBy)?.name;
  return <View pointerEvents="none" style={styles.dock}>
    <GlassPanel style={styles.card}>
      <Invite key={jam.id} id={jam.id} small />
      <Text style={styles.join}>Join Session</Text>
      <Text style={styles.count}>{guestCount(jam)}</Text>
    </GlassPanel>
    {name && <GlassPill style={styles.upNext}>
      <Text numberOfLines={3} style={styles.queued}>Up Next · Queued by {name}</Text>
    </GlassPill>}
  </View>;
}

export function ListenTogetherPanel() {
  const router = useRouter();
  const { jam, canJam, detached, connection } = usePlaybackState();
  const [dock, setDock] = usePartyQrDock();
  const { busy, failure, run } = useJamRun();
  const close = () => router.back();
  useMenuKey(useIsFocused(), close);
  const unavailable = detached ? 'Rejoin your other devices to listen together.'
    : !canJam ? connection === 'online' ? jamFailure('unsupported') : 'Connect to your server to listen together.' : null;
  const remove = (userId: string, name: string) => Alert.alert(`Remove ${name}?`,
    'They’ll disconnect and the link and QR code will change. Other guests stay connected.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: () => void run({ action: 'remove', userId }) },
    ]);
  const rotate = () => Alert.alert('Create a new link?', 'The old link and QR code will stop working. Current guests stay connected.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Create New Link', onPress: () => void run({ action: 'rotate' }) },
  ]);
  const end = () => Alert.alert('End this session?', 'Guests will disconnect and the link will stop working. Your playback and queue stay as they are.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'End Session', style: 'destructive', onPress: () => void run({ action: 'end' }, close) },
  ]);

  return <View style={styles.screen}>
    <GlassPanel style={styles.panel}>
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content}>
        <Text accessibilityRole="header" style={styles.heading}>{jam ? 'Listening Together' : 'Listen Together'}</Text>
        {unavailable ? <>
          <Text style={styles.note}>{unavailable}</Text>
          <Button label="Done" hasTVPreferredFocus onPress={close} />
        </> : !jam ? <>
          <Text style={styles.note}>{jamDescription}</Text>
          <Button label={busy?.action === 'start' ? 'Starting…' : 'Start Listening Together'}
            icon="person.2.fill" prominent hasTVPreferredFocus disabled={Boolean(busy)} onPress={() => void run({ action: 'start' })} />
        </> : <>
          <View style={styles.invite}>
            <Invite key={jam.id} id={jam.id} />
            <Text style={styles.scan}>Scan with iPhone or Android to join the queue</Text>
          </View>
          <Action title="Show QR on Now Playing" icon="appletv" on={dock} preferred press={() => setDock(!dock)} />
          {jam.allowLibraryEdits !== undefined && <>
            <Action title={titleCase(jamLibraryLabel)} icon="music.note.list" on={jam.allowLibraryEdits} disabled={Boolean(busy)}
              press={() => void run({ action: 'setLibraryEdits', allowed: !jam.allowLibraryEdits })} />
            <Text style={styles.note}>{jamLibraryNote(jam.allowLibraryEdits)}</Text>
          </>}
          <Text accessibilityRole="header" style={styles.section}>{guestCount(jam)}</Text>
          {jam.members.map(member => member.userId === jam.hostUserId
            ? <View key={member.userId} style={styles.host}>
              <Icon name="crown.fill" color={colors.liked} size={28} />
              <Text numberOfLines={1} style={styles.label}>{member.name}</Text>
              <Text style={styles.value}>Host</Text>
            </View>
            : <Action key={member.userId} title={member.name} icon="person.crop.circle.badge.minus" disabled={Boolean(busy)}
              remove press={() => remove(member.userId, member.name)} />)}
          <Action title="Create New Link" icon="arrow.triangle.2.circlepath" disabled={Boolean(busy)} press={rotate} />
          <Action title="End Session" icon="stop.circle" disabled={Boolean(busy)} destructive press={end} />
        </>}
        {failure && <Text accessibilityRole="alert" style={styles.error}>{failure}</Text>}
      </ScrollView>
    </GlassPanel>
  </View>;
}

function Action({ title, icon, on, preferred, disabled, press, remove, destructive }: {
  title: string; icon: string; on?: boolean; preferred?: boolean; disabled?: boolean; press: () => void; remove?: boolean; destructive?: boolean;
}) {
  return <Focusable accessibilityRole={on === undefined ? 'button' : 'switch'} accessibilityState={{ checked: on, disabled }}
    accessibilityLabel={remove ? `Remove ${title}` : title} hasTVPreferredFocus={preferred} scale={1.025}
    onPress={disabled ? undefined : press} onLongPress={remove && !disabled ? press : undefined}
    liftStyle={({ focused }) => [styles.action, focused && styles.focused]}>
    {({ focused }) => {
      const color = focused ? colors.onFocused : destructive ? colors.danger : colors.text;
      return <>
        <Icon name={icon} size={28} color={color} />
        <Text numberOfLines={2} style={[styles.label, { color }]}>{title}</Text>
        {on !== undefined && <Text style={[styles.value, focused && styles.dark]}>{onOff(on)}</Text>}
      </>;
    }}
  </Focusable>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)' },
  panel: { position: 'absolute', width: 680, right: 48, top: 48, bottom: 48 },
  content: { padding: 38, gap: 16, paddingBottom: 60 },
  heading: { ...type.playingTitle, marginBottom: 8 },
  invite: { alignItems: 'center', gap: 14, marginBottom: 8 },
  frame: { backgroundColor: 'white', borderRadius: 14 },
  scan: { ...type.footnote, color: colors.sectionTitle, textAlign: 'center' },
  note: { ...type.footnote, color: colors.sectionTitle, lineHeight: 30, marginBottom: 12 },
  error: { ...type.footnote, color: colors.danger },
  section: { ...type.bodyStrong, marginTop: 8 },
  action: { flexDirection: 'row', gap: 16, alignItems: 'center', backgroundColor: colors.platter, borderRadius: radii.card, padding: 20 },
  host: { flexDirection: 'row', gap: 16, alignItems: 'center', paddingHorizontal: 20, paddingVertical: 8 },
  label: { ...type.caption, color: colors.text, flex: 1 },
  value: { ...type.footnote, color: colors.liked },
  focused: { backgroundColor: colors.focused },
  dark: { color: colors.onFocused },
  dock: { position: 'absolute', top: 56, right: tv.gutter, width: 222, alignItems: 'center', gap: 16 },
  card: { alignItems: 'center', width: 214, gap: 7, paddingVertical: 18 },
  join: { fontSize: 21, fontWeight: '600', color: colors.text },
  count: { fontSize: 18, color: colors.sectionTitle },
  queued: { fontSize: 19, fontWeight: '500', color: colors.text, textAlign: 'center' },
  upNext: { maxWidth: 222, paddingHorizontal: 20, paddingVertical: 12, borderRadius: 28 },
});
