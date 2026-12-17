import { useRouter } from 'expo-router';
import { audioFormatRules, audioFormatSummary } from '../audioFormats';
import { closeSheet } from '../closeSheet';
import { useCrossfadeAvailable, useEqualizerAvailable } from '../playback';
import { crossfadeOptions } from '../player/engine/crossfade';
import { equalizerLabel } from '../player/engine/equalizer';
import { useEqualizerState } from '../player/engine/equalizerStore';
import { useCrossfadeSetting, useEqualizerSetting, useSmartTransitionsSetting } from '../player/engine/output';
import { setShowTransportModes, transportModesLabel, transportModesSupporting, useShowTransportModes } from '../player/transportModes';
import { deviceNoun } from '../thisDevice';
import { useAccount } from './AccountProvider';
import { ActionItem, LinkItem, SectionLoading, SettingsPage, SettingsSection, SwitchItem } from './SettingsList';
import {
  librarySupporting, normalizationSupporting, privacySupporting, ratingsLabel, scrobblingSummary, streamingQualitySupporting, useSettingsScreen,
} from './settings';
import { useTotalStorageSummary } from './storageUsage';

const ratingsSupporting = 'Rate songs from 1 to 5 stars in their menus';
const plexRatingsSupporting = 'Plex treats four or five stars as a favorite. Removing the heart clears the rating.';

const deleteAccountNote = 'Deletes your likes, playlists, listening history and settings on this server, and signs you out everywhere.';

/**
 * Settings on Android: a full-screen Material 3 page of grouped sections whose links push focused
 * subpages on shared axis X, mirroring the iOS Settings structure while keeping single-toggle
 * settings inline.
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
  const eqState = useEqualizerState();
  const profiles = settings?.equalizerProfiles ?? eqState.profiles;
  const crossfadeAvailable = useCrossfadeAvailable();
  const [crossfade] = useCrossfadeSetting();
  const [smartTransitions] = useSmartTransitionsSetting();
  const showTransportModes = useShowTransportModes();
  const storage = useTotalStorageSummary();
  const device = deviceNoun();
  const scrobbleStatus = scrobblingSummary([screen.listenBrainz, screen.lastFm], screen.scrobbleEnabled, screen.scrobblingFailure);
  const crossfadeLabel = crossfadeOptions.find(option => option.value === crossfade)?.label ?? 'Off';
  const crossfadeSummary = crossfade > 0 && smartTransitions ? `${crossfadeLabel} · Smart transitions` : crossfadeLabel;

  return <SettingsPage title="Settings" onBack={() => closeSheet(router)}>
    {!settings && screen.settingsFailure && <SettingsSection error={screen.settingsFailure.description}>
      {screen.settingsFailure.retry && <ActionItem headline="Try again" icon="arrow.clockwise" onPress={screen.settingsFailure.retry} />}
    </SettingsSection>}
    {!settings && !screen.settingsFailure && <SectionLoading label="Loading settings" />}

    <SettingsSection title="Playback">
      {settings && !isExternal && <LinkItem headline="Audio format" icon="waveform" supporting={audioFormatSummary(audioFormatRules(settings))}
        onPress={() => router.push('/audio-format')} />}
      {settings && <LinkItem headline="Streaming quality" icon="antenna.radiowaves.left.and.right"
        supporting={streamingQualitySupporting(settings)} onPress={() => router.push('/settings-streaming')} />}
      {settings && <LinkItem headline="Volume normalization" icon="speaker.wave.2"
        supporting={normalizationSupporting(settings)} onPress={() => router.push('/settings-normalization')} />}
      {equalizerAvailable && <LinkItem headline="Equalizer" icon="slider.horizontal.3"
        supporting={equalizerLabel(equalizer, profiles)} preserveSupportingCase={Boolean(equalizer.profileId)}
        onPress={() => router.push('/settings-equalizer')} />}
      {crossfadeAvailable && <LinkItem headline="Crossfade" icon="arrow.left.arrow.right"
        supporting={crossfadeSummary} onPress={() => router.push('/settings-crossfade')} />}
      <SwitchItem headline={transportModesLabel} icon="shuffle" supporting={transportModesSupporting}
        value={showTransportModes} onChange={setShowTransportModes} />
    </SettingsSection>

    {!isExternal && (settings || screen.listenBrainz || screen.lastFm || screen.scrobblingFailure) && <SettingsSection title="Library & sharing">
      {settings && <LinkItem headline="Library" icon="music.note.list" supporting={librarySupporting(settings, screen.allowExplicit)}
        onPress={() => router.push('/settings-library')} />}
      {settings && <LinkItem headline="Privacy" icon="hand.raised" supporting={privacySupporting(settings)}
        onPress={() => router.push('/settings-privacy')} />}
      <LinkItem headline="Scrobbling" icon="dot.radiowaves.left.and.right" supporting={scrobbleStatus ?? 'ListenBrainz and Last.fm'}
        onPress={() => router.push('/settings-scrobbling')} />
    </SettingsSection>}

    {isExternal && settings && showRatings && <SettingsSection title="Library" error={screen.errors.library}>
      <SwitchItem headline={ratingsLabel} icon="star" supporting={external?.kind === 'plex' ? plexRatingsSupporting : ratingsSupporting}
        value={settings.showRatings ?? false} onChange={screen.setShowRatings} />
    </SettingsSection>}

    <SettingsSection title={`This ${device}`}>
      <LinkItem headline="Storage" icon="internaldrive" supporting={storage.supporting} onPress={() => router.push('/settings-storage')} />
    </SettingsSection>

    {!isExternal && <SettingsSection title="Account" footer={deleteAccountNote}>
      {passkeysAvailable && <LinkItem headline="Passkeys" icon="person.badge.key" supporting="Manage passkeys for this account"
        onPress={() => router.push('/settings-passkeys')} />}
      <ActionItem headline="Delete account…" icon="trash" destructive onPress={() => router.push('/delete-account')} />
    </SettingsSection>}
  </SettingsPage>;
}
