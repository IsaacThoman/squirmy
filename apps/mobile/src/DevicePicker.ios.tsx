import { HStack, RNHostView, Section } from '@expo/ui/swift-ui';
import { accessibilityLabel, listRowInsets, listSectionMargins } from '@expo/ui/swift-ui/modifiers';
import * as Haptics from 'expo-haptics';
import { useRouter } from 'expo-router';
import { View } from 'react-native';
import { SystemVolumeSlider } from '../modules/now-playing';
import { EqualizerLink, equalizerPage } from './account/EqualizerPage';
import { closeSheet } from './closeSheet';
import { titleCase } from './dialogButtons';
import { JamContent } from './ListenTogetherSheet';
import { Symbol } from './native/Controls';
import { useEqualizerAvailable, useJam, usePlaybackState } from './playback';
import { DETACHED_SYMBOL, detachedHeader, hasQueueToBring } from './player/detach';
import { guestCount, jamDescription, useJamRun } from './player/jam';
import { RouteRow, SeparateDevices, useDeviceMoves } from './SessionSheets';
import { SheetLink, SheetPage, SheetStack, useSheetNavigation } from './SheetStack';
import { SheetInfo, SheetNote, SheetRow, SheetRows } from './SheetUI';
import { useColors } from './theme';
import { deviceNoun } from './thisDevice';

/*
 * On iPhone and iPad the sheet opens with playback destinations. Listen Together opens
 * the guest link and QR code inside the same sheet.
 * Squirmy's own devices are not AirPlay routes, so the system's
 * `AVRoutePickerView` can't list them: it is the AirPlay row's picker instead. Android keeps
 * its sheet (`DeviceSheet`, SessionSheets.tsx).
 */

export function DevicePicker() {
  const router = useRouter();
  const close = () => closeSheet(router);
  return <SheetStack pages={page => page === 'listen-together' ? <ListenTogetherPage /> : equalizerPage(page)}>
    <SheetPage title="Playback Device" onClose={close}>
      <Devices />
    </SheetPage>
  </SheetStack>;
}

function Devices() {
  const colors = useColors();
  const { track, devices, output, session, queue, actions, detached, canDetach, allDevices, thisDeviceId, canJam } = usePlaybackState();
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

  return <>
    <Section modifiers={[listSectionMargins({ edges: 'top', length: 0 })]}>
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
    </Section>
    {canJam && <ListenTogetherRows />}
    {canDetach && <SheetRows footer="Your other devices keep their own queue.">
      <SheetRow title={titleCase(`Play separately on this ${deviceNoun()}`)} icon={DETACHED_SYMBOL}
        busy={moving === 'detach'} onPress={() => move(() => actions.detach(), 'detach')} />
    </SheetRows>}
    {failure && <SheetNote error>{failure}</SheetNote>}
    <SeparateDevices devices={separate} />
  </>;
}

/**
 * This device's volume, which is the system's: the system's slider, which the side buttons move
 * too, between the two speakers. (The Simulator draws no system slider, only the speakers.)
 */
function SystemVolumeRow({ label }: { label: string }) {
  const colors = useColors();
  if (!SystemVolumeSlider) return null;
  return <HStack spacing={10} modifiers={[accessibilityLabel(label), listRowInsets({ top: 5, leading: 20, bottom: 5, trailing: 20 })]}>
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

function ListenTogetherRows() {
  const jam = useJam();
  const { push } = useSheetNavigation();
  const { busy, failure, run } = useJamRun();
  if (jam) return <SheetRows title="Listen Together">
    <SheetLink page="listen-together" title="Listening Together" icon="person.2.fill" subtitle={titleCase(guestCount(jam))} />
  </SheetRows>;
  return <>
    <SheetRows title="Listen Together" footer={jamDescription}>
      <SheetRow title={busy ? 'Starting…' : 'Start Listening Together'} icon="person.2.fill" busy={Boolean(busy)}
        onPress={() => void run({ action: 'start' }, () => push('listen-together'))} />
    </SheetRows>
    {failure && <SheetNote error>{failure}</SheetNote>}
  </>;
}

function ListenTogetherPage() {
  const { pop } = useSheetNavigation();
  return <SheetPage title="Listening Together">
    <JamContent onDone={pop} />
  </SheetPage>;
}
