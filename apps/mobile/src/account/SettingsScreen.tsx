import { getVisualizerMode, VISUALIZER_MODES, type VisualizerModeId } from '@squirmy/visualizers';
import { useRouter } from 'expo-router';
import { useRef, useState, type ComponentRef } from 'react';
import type { View } from 'react-native';
import { audioFormatRules, audioFormatSummary } from '../audioFormats';
import { closeSheet } from '../closeSheet';
import { DropdownMenu, haptics, ListItem, MenuAnchor, useM3Colors, type ListItemProps } from '../material';
import { useCrossfadeAvailable, useEqualizerAvailable } from '../playback';
import { crossfadeOptions } from '../player/engine/crossfade';
import { equalizerLabel } from '../player/engine/equalizer';
import { useCrossfadeSetting, useEqualizerSetting } from '../player/engine/output';
import { setShowTransportModes, useShowTransportModes } from '../player/transportModes';
import {
  setAmbientBackdrop, setLandscapeVisualizer, setVisualizerMode, useVisualizerSettings,
} from '../player/visualizerSettings';
import { useAccount } from './AccountProvider';
import { ActionItem, NavigationItem, SectionLoading, SettingsPage, SettingsSection, SwitchItem } from './SettingsList';
import { normalizationSummary, privacySummary, scrobblingSummary, streamingQualitySummary, useSettingsScreen } from './settings';

/**
 * Settings on Android: a concise hub of grouped sections (Playback, Now Playing, General, Account
 * and Delete account), each row showing a live summary and pushing a focused page under its own
 * top app bar.
 */
export function SettingsScreen() {
  const router = useRouter();
  const { state } = useAccount();
  const screen = useSettingsScreen();
  const { settings } = screen;
  const external = state.status === 'signedIn' ? state.server.external : undefined;
  const isExternal = Boolean(external);
  const showRatings = !isExternal || external?.kind === 'subsonic' || external?.kind === 'plex';
  const passkeysAvailable = state.status === 'signedIn' && !isExternal && Boolean(state.server.passkeysAvailable);
  const equalizerAvailable = useEqualizerAvailable();
  const [equalizer] = useEqualizerSetting();
  const crossfadeAvailable = useCrossfadeAvailable();
  const [crossfade] = useCrossfadeSetting();
  const showTransportModes = useShowTransportModes();
  const visualizer = useVisualizerSettings();
  const scrobblingValue = scrobblingSummary([screen.listenBrainz, screen.lastFm], screen.scrobbleEnabled, Boolean(screen.scrobblingFailure), screen.scrobblingLoaded);
  const showPlayback = Boolean(settings || equalizerAvailable || crossfadeAvailable);
  const accountError = screen.errors.privacy ?? screen.errors.listenbrainz ?? screen.errors.lastfm;

  return <SettingsPage title="Settings" onBack={() => closeSheet(router)}>
    {!settings && (screen.settingsFailure
      ? <SettingsSection error={screen.settingsFailure.description}>
        {screen.settingsFailure.retry && <ActionItem headline="Try again" icon="arrow.clockwise" onPress={screen.settingsFailure.retry} />}
      </SettingsSection>
      : <SectionLoading label="Loading settings" />)}

    {showPlayback && <SettingsSection title="Playback" error={screen.errors.playback}>
      {settings && !isExternal && <NavigationItem headline="Audio format" icon="waveform"
        supporting={audioFormatSummary(audioFormatRules(settings))} onPress={() => router.push('/audio-format')} />}
      {settings && <NavigationItem headline="Streaming quality" icon="antenna.radiowaves.left.and.right"
        supporting={streamingQualitySummary(settings, 'Mobile')} onPress={() => router.push('/settings/streaming-quality')} />}
      {settings && <NavigationItem headline="Volume normalization" icon="speaker.wave.2"
        supporting={normalizationSummary(settings)} onPress={() => router.push('/settings/normalization')} />}
      {/* Equalizer and Crossfade are device-local, so they stay reachable while offline or loading. */}
      {equalizerAvailable && <NavigationItem headline="Equalizer" icon="slider.horizontal.3" preserveSupportingCase
        supporting={equalizerLabel(equalizer, settings?.equalizerProfiles)} onPress={() => router.push('/settings/equalizer')} />}
      {crossfadeAvailable && <NavigationItem headline="Crossfade" icon="arrow.triangle.merge"
        supporting={crossfadeOptions.find(option => option.value === crossfade)?.label} onPress={() => router.push('/settings/crossfade')} />}
    </SettingsSection>}

    <SettingsSection title="Now Playing">
      <SwitchItem headline="Show shuffle and repeat" icon="shuffle" supporting="On Now Playing beside previous and next"
        value={showTransportModes} onChange={setShowTransportModes} />
      <VisualizerModeItem value={visualizer.mode} onChange={setVisualizerMode} />
      <SwitchItem headline="Liquid Aura backdrop" icon="sparkles" supporting="Animate the cover palette behind Now Playing"
        value={visualizer.ambientBackdrop} onChange={setAmbientBackdrop} />
      <SwitchItem headline="Landscape desk visualizer" icon="iphone" supporting="Open full-screen visualizer when rotating sideways"
        value={visualizer.landscapeVisualizer} onChange={setLandscapeVisualizer} />
    </SettingsSection>

    <SettingsSection title="General" error={screen.errors.library}>
      {settings && showRatings && <NavigationItem headline="Library" icon="music.note.list"
        supporting={isExternal ? 'Star ratings' : 'Server music, star ratings, explicit content'}
        onPress={() => router.push('/settings/library')} />}
      <NavigationItem headline="Storage" icon="internaldrive" supporting="Streaming cache and saved accounts"
        onPress={() => router.push('/settings/storage')} />
    </SettingsSection>

    {!isExternal && <SettingsSection title="Account" error={accountError}>
      <NavigationItem headline="Scrobbling" icon="clock.arrow.circlepath"
        supporting={scrobblingValue} onPress={() => router.push('/settings/scrobbling')} />
      {settings && <NavigationItem headline="Privacy" icon="hand.raised"
        supporting={privacySummary(settings)} onPress={() => router.push('/settings/privacy')} />}
      {passkeysAvailable && <NavigationItem headline="Passkeys" icon="person.badge.key"
        supporting="Sign in without a password" onPress={() => router.push('/settings/passkeys')} />}
    </SettingsSection>}

    {!isExternal && <SettingsSection>
      <ActionItem headline="Delete account" icon="trash" destructive onPress={() => router.push('/delete-account')} />
    </SettingsSection>}
  </SettingsPage>;
}

/** Material 3 anchored dropdown selector for the active full-screen visualizer mode. */
function VisualizerModeItem({ value, onChange, segment }: {
  value: VisualizerModeId;
  onChange: (mode: VisualizerModeId) => void;
  segment?: ListItemProps['segment'];
}) {
  const colors = useM3Colors();
  const anchor = useRef<ComponentRef<typeof View>>(null);
  const [open, setOpen] = useState(false);
  const current = getVisualizerMode(value);
  return <>
    <MenuAnchor anchorRef={anchor}>
      <ListItem
        headline="Visualizer mode"
        headlineLines={0}
        supporting={current.name}
        segment={segment}
        leading={{ icon: 'waveform', color: colors.onSurfaceVariant }}
        accessibilityLabel={`Visualizer mode, ${current.name}`}
        accessibilityHint="Opens the visualizer modes"
        onPress={() => { haptics.segmentTick(); setOpen(true); }}
      />
    </MenuAnchor>
    <DropdownMenu
      anchor={anchor}
      visible={open}
      onDismiss={() => setOpen(false)}
      matchAnchorWidth
      entries={VISUALIZER_MODES.map(mode => ({
        title: mode.name,
        selected: mode.id === value,
        onPress: () => {
          if (mode.id !== value) haptics.segmentTick();
          onChange(mode.id);
        },
      }))}
    />
  </>;
}
