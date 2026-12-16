import { HStack, NavigationLink, RNHostView, Section, Slider, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import { accessibilityLabel, font, foregroundStyle, lineLimit, tint } from '@expo/ui/swift-ui/modifiers';
import * as Haptics from 'expo-haptics';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { View, useWindowDimensions } from 'react-native';
import { SystemVolumeSlider } from '../modules/now-playing';
import { EqualizerLink, equalizerPage } from './account/EqualizerPage';
import { closeSheet } from './closeSheet';
import { titleCase } from './dialogButtons';
import { isAccessibilitySize } from './fontScale';
import { RunningJam, useJamRun } from './ListenTogetherSheet';
import { TrackCover, Symbol } from './native/Controls';
import { useEqualizerAvailable, usePlaybackState } from './playback';
import { DETACHED_SYMBOL, detachedHeader, hasQueueToBring } from './player/detach';
import { jamIdFrom } from './player/jam';
import { whereItPlays } from './player/session';
import { useVolumeSlider } from './player/volume';
import { RouteRow, SeparateDevices, useDeviceMoves } from './SessionSheets';
import { SheetPage, SheetRowLabel, SheetStack, useSheetNavigation } from './SheetStack';
import { SheetAction, SheetField, SheetInfo, SheetNote, SheetRow, SheetRows } from './SheetUI';
import { radii, useColors } from './theme';
import { deviceNoun } from './thisDevice';

/*
 * iPhone and iPad: Playback Device, as Apple's output pickers read. What plays and its volume
 * first, then where it plays (this device, the account's other devices, and AirPlay and
 * Bluetooth through the system's route picker), all in the sheet's first height. Then one
 * Listen Together section: Start, or Join with a Link, each pushed inside this sheet rather than
 * a second sheet over it. Squirmy's own devices are not AirPlay routes, so the system's
 * `AVRoutePickerView` can't list them: it is the AirPlay row's picker instead. Android keeps
 * its sheet (`DeviceSheet`, SessionSheets.tsx).
 */

export function DevicePicker() {
  const router = useRouter();
  const close = () => closeSheet(router);
  return <SheetStack pages={page => <DevicePage page={page} />}>
    <SheetPage title="Playback Device" onClose={close}>
      <Devices />
    </SheetPage>
  </SheetStack>;
}

/** The pages pushed inside the sheet: the listening session, and joining one from a link. */
function DevicePage({ page }: { page: string }) {
  if (page === 'listen-together') return <ListenTogetherPage />;
  if (page === 'join') return <JoinPage />;
  return equalizerPage(page);
}

function Devices() {
  const colors = useColors();
  const { track, devices, output, volume, session, queue, actions, detached, canDetach, allDevices, thisDeviceId, canJam } = usePlaybackState();
  const [shownVolume, setVolume] = useVolumeSlider(volume, value => actions.setVolume(output.id, value));
  const { moving, failure, move } = useDeviceMoves(detached);
  const separate = allDevices.filter(device => device.detached && device.id !== thisDeviceId);
  const equalizer = useEqualizerAvailable();
  const here = output.isThisDevice && !output.reconnecting;

  if (detached) {
    return <>
      <Section><SheetInfo icon={DETACHED_SYMBOL} {...detachedHeader(track, session.playing)} /></Section>
      <SheetRows>
        <SheetRow title="Rejoin Your Other Devices" icon="arrow.uturn.backward" hint="This device’s queue is cleared."
          busy={moving === 'attach'} onPress={() => move(() => actions.attach(), 'attach')} />
        {hasQueueToBring(session, queue) && <SheetRow title="Bring This Queue with Me" icon="arrow.triangle.merge"
          hint="Your other devices switch to what’s playing here" busy={moving === 'bring'}
          onPress={() => move(() => actions.attach({ bringQueue: true }), 'bring')} />}
        {output.isThisDevice && <RouteRow bare />}
        {here && equalizer && <EqualizerLink />}
      </SheetRows>
      {failure && <SheetNote error>{failure}</SheetNote>}
      {output.isThisDevice && SystemVolumeSlider && <Section><SystemVolumeRow label={`Volume on This ${deviceNoun()}`} /></Section>}
      <SeparateDevices devices={separate} />
    </>;
  }

  const playing = session.activeDeviceId ? whereItPlays(output, session.playing ? 'Playing' : 'Paused') : undefined;
  return <>
    {/* What plays, and its volume under it, as the system's media card has them. */}
    <Section>
      <NowPlayingRow track={track} subtitle={playing} />
      {session.activeDeviceId && !output.reconnecting && (output.isThisDevice && SystemVolumeSlider
        ? <SystemVolumeRow label={`Volume on ${output.name}`} />
        : <VolumeRow label={`Volume on ${output.name}`} value={shownVolume} onChange={setVolume} />)}
    </Section>
    <SheetRows>
      {devices.map(device => (
        <SheetRow key={device.id} title={device.name} icon={device.icon}
          // This device is named "This iPhone" and marked when it plays; the rest of its line repeats them.
          subtitle={device.isThisDevice && !device.reconnecting ? undefined : device.subtitle}
          selected={device.active} color={device.active ? colors.accent : colors.text}
          onPress={() => {
            void Haptics.selectionAsync();
            if (!device.active) actions.transfer(device.id);
          }} />
      ))}
      {here && <RouteRow bare />}
      {here && equalizer && <EqualizerLink />}
    </SheetRows>
    {canJam && <ListenTogetherRows />}
    {canDetach && <SheetRows footer="Your other devices keep their own queue.">
      <SheetRow title={titleCase(`Play separately on this ${deviceNoun()}`)} icon={DETACHED_SYMBOL}
        busy={moving === 'detach'} onPress={() => move(() => actions.detach(), 'detach')} />
    </SheetRows>}
    {failure && <SheetNote error>{failure}</SheetNote>}
    <SeparateDevices devices={separate} />
  </>;
}

/** What plays: its cover, title and where it plays, one row of the first section. */
function NowPlayingRow({ track, subtitle }: { track: ReturnType<typeof usePlaybackState>['track']; subtitle?: string }) {
  const colors = useColors();
  const lines = isAccessibilitySize(useWindowDimensions().fontScale) ? [] : [lineLimit(1)];
  return <HStack spacing={12}>
    <TrackCover track={track} size={48} radius={radii.largeCover} />
    <VStack alignment="leading" spacing={2}>
      <Text modifiers={[font({ textStyle: 'headline' }), ...lines]}>{track?.title ?? 'Not Playing'}</Text>
      {(subtitle ?? track?.artistCredit) ? <Text modifiers={[font({ textStyle: 'subheadline' }), foregroundStyle(colors.muted), ...lines]}>
        {subtitle ?? track?.artistCredit ?? ''}
      </Text> : null}
    </VStack>
    <Spacer minLength={0} />
  </HStack>;
}

/** A volume row as the system draws one: the quiet and loud speakers either side of the slider. */
function VolumeRow({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  const colors = useColors();
  return <HStack spacing={10}>
    <Symbol name="speaker.fill" size={13} color={colors.muted} />
    <Slider value={value} min={0} max={1} onValueChange={onChange} modifiers={[tint(colors.accent), accessibilityLabel(label)]} />
    <Symbol name="speaker.wave.3.fill" size={15} color={colors.muted} />
  </HStack>;
}

/**
 * This device's volume, which is the system's: the system's slider, which the side buttons move
 * too, between the same two speakers. (The Simulator draws no system slider, only the speakers.)
 */
function SystemVolumeRow({ label }: { label: string }) {
  const colors = useColors();
  if (!SystemVolumeSlider) return null;
  return <HStack spacing={10} modifiers={[accessibilityLabel(label)]}>
    <Symbol name="speaker.fill" size={13} color={colors.muted} />
    {/* Keep the 44 pt touch height and take the width the row leaves. */}
    <RNHostView matchContents={{ vertical: true }}>
      <View style={{ height: 44 }}>
        <SystemVolumeSlider tint={colors.accent} trackTint={colors.sliderTrack} style={{ flex: 1 }} />
      </View>
    </RNHostView>
    <Symbol name="speaker.wave.3.fill" size={15} color={colors.muted} />
  </HStack>;
}

/** A row that pushes `page` inside the sheet, with the system's chevron. */
function PushRow({ page, title, subtitle, icon }: { page: string; title: string; subtitle?: string; icon: string }) {
  return <NavigationLink value={page}>
    <SheetRowLabel title={title} subtitle={subtitle} icon={icon} />
  </NavigationLink>;
}

/**
 * Listen Together, one section: in a session, who is in it, opening the session's page; else
 * Start (which opens that page once the server has made the session) and Join with a Link.
 */
function ListenTogetherRows() {
  const { jam } = usePlaybackState();
  const { push } = useSheetNavigation();
  const { busy, failure, run } = useJamRun();
  if (jam) {
    const people = `${jam.members.length} ${jam.members.length === 1 ? 'Person' : 'People'}`;
    return <SheetRows title="Listen Together">
      <PushRow page="listen-together" title="Listening Together" icon="person.2.fill"
        subtitle={jam.role === 'host' ? `${people} · You’re Hosting` : people} />
    </SheetRows>;
  }
  return <>
    <SheetRows title="Listen Together" footer="People on this server hear what you play, in step, on their own devices.">
      <SheetRow title={busy === 'start' ? 'Starting…' : 'Start Listening Together'} icon="person.2.fill" busy={busy === 'start'}
        onPress={() => void run('start', { action: 'start' }, () => push('listen-together'))} />
      <PushRow page="join" title="Join with a Link" icon="link" />
    </SheetRows>
    {failure && <SheetNote error>{failure}</SheetNote>}
  </>;
}

/** The session this device is in, pushed inside the sheet: who listens, inviting, and leaving or ending it. */
function ListenTogetherPage() {
  const { jam } = usePlaybackState();
  const { pop } = useSheetNavigation();
  const { busy, failure, run } = useJamRun();
  return <SheetPage title={jam ? 'Listening Together' : 'Listen Together'}>
    {jam ? <RunningJam jam={jam} busy={busy} run={run} onDone={pop} />
      : <SheetNote>This listening session has ended.</SheetNote>}
    {failure && <SheetNote error>{failure}</SheetNote>}
  </SheetPage>;
}

/** Join with a Link: the link someone shared, then ✓ joins and goes back to the device list, now in the session. */
function JoinPage() {
  const { pop } = useSheetNavigation();
  const { busy, failure, run } = useJamRun();
  const [link, setLink] = useState('');
  const [invalid, setInvalid] = useState(false);
  const join = () => {
    const jamId = jamIdFrom(link);
    setInvalid(!jamId);
    if (jamId) void run('join', { action: 'join', jamId }, pop);
  };
  return <SheetPage title="Join with a Link">
    <SheetField label="Invite Link" value={link} onChange={value => { setLink(value); setInvalid(false); }} onSubmit={join} autoFocus url />
    {invalid ? <SheetNote error>That isn’t an invite link. Paste the link someone shared with you.</SheetNote>
      : failure ? <SheetNote error>{failure}</SheetNote>
      : <SheetNote>Paste the link someone on this server shared with you.</SheetNote>}
    <SheetAction title={busy === 'join' ? 'Joining…' : 'Join'} confirms disabled={!link.trim() || busy !== null} onPress={join} />
  </SheetPage>;
}
