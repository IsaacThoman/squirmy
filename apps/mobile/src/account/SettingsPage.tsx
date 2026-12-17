import {
  Button, HStack, List, ProgressView, Section, Spacer, Text, TextField, Toggle, VStack, useNativeState,
} from '@expo/ui/swift-ui';
import {
  accessibilityAddTraits, accessibilityElement, accessibilityLabel, autocorrectionDisabled, disabled, font, foregroundStyle, frame,
  listRowBackground, listRowInsets, submitLabel, textInputAutocapitalization, tint,
} from '@expo/ui/swift-ui/modifiers';
import { audioTierLabel, canFetch } from '@squirmy/client-core';
import type { ScrobbleService } from '@squirmy/contracts';
import { useState } from 'react';
import {
  backdropBlurLabel, backdropStyleAvailable, backdropStyleNote, backdropVibrantLabel, setBackdropStyle, useBackdropStyle,
} from '../backdropStyle';
import {
  acquireOnDemandNote, applyListMove, atmosCapable, audioFormatDetail, audioFormatOrderNote, audioFormatRules, audioFormatSpoken, audioFormatSummary,
  setAcquireOnDemand,
} from '../audioFormats';
import { useViewer } from '../downloads/DownloadsProvider';
import { plainButton, Symbol } from '../native/Controls';
import { useCrossfadeAvailable, useEqualizerAvailable, useNormalizationBoosts } from '../playback';
import { supportedCodecs } from '../player/engine';
import { crossfadeNote, crossfadeOptions, smartTransitionsLabel, smartTransitionsNote } from '../player/engine/crossfade';
import { useCrossfadeSetting, useSmartTransitionsSetting } from '../player/engine/output';
import { queueHeaderNote, queueHeaderOptions, setQueueHeaderMode, useQueueHeaderMode } from '../player/queueHeaders';
import { setShowTransportModes, transportModesLabel, transportModesNote, useShowTransportModes } from '../player/transportModes';
import { SheetPickerRow } from '../SheetUI';
import { SheetLink, SheetPage, SheetRowLabel } from '../SheetStack';
import { StorageSection } from '../streamingCache/StorageSection';
import {
  mediaSuggestionsAvailable, mediaSuggestionsLabel, mediaSuggestionsNote, setMediaSuggestions, useMediaSuggestions,
} from '../surfaces/mediaSuggestions';
import { setTabBarMinimizes, tabBarMinimizeAvailable, tabBarMinimizeLabel, tabBarMinimizeNote, useTabBarMinimizes } from '../tabBarMinimize';
import { useColors } from '../theme';
import { deviceNoun } from '../thisDevice';
import { WatchSection } from '../watch/WatchSection';
import { watchRowStatus } from '../watch/model';
import { useWatchSnapshot } from '../watch/store';
import { supportsPasskeys } from '../../modules/passkeys';
import { useAccount, useAccountKey } from './AccountProvider';
import { EqualizerLink } from './EqualizerPage';
import { PasskeysSection } from './PasskeysSection';
import { serviceNames } from './scrobbling';
import {
  adaptiveQualityNote, explicitRestrictedNote, lastFmAdminNote, normalizationModeNote, normalizationOptions, normalizationSummary,
  normalizationTarget, openListenBrainzSettings, privacySummary, qualityOptions, ratingsNote, scrobbleDetail, scrobbleFooter, scrobblingSummary,
  shareActivityNote, shareNowPlayingNote, streamingQualityDetail, targetLoudnessNote, targetOptions, useSettingsScreen,
} from './settings';
import { useTotalStorageSummary } from './storageUsage';

/*
 * Settings on iOS, as Apple's Settings draw it: grouped sections of links with live summary
 * values that push focused subpages inside the sheet (src/account/AccountPages.tsx), title case
 * labels, monochrome leading symbols, and one sentence per footer explaining the setting above it.
 */

const device = deviceNoun();

/** One sentence under a section, in `muted` (the form's own secondary gray is about 3:1 in Light). */
function Footer({ children }: { children: string }) {
  const colors = useColors();
  return <Text modifiers={[foregroundStyle(colors.muted)]}>{children}</Text>;
}

/** A toggle row with a monochrome leading symbol aligned to the same keyline as `SheetLink`. */
function IconToggle({ icon, label, isOn, onChange }: { icon: string; label: string; isOn: boolean; onChange: (value: boolean) => void }) {
  const colors = useColors();
  return <Toggle isOn={isOn} onIsOnChange={onChange} modifiers={[tint(colors.accent)]}>
    <HStack spacing={14} modifiers={[frame({ minHeight: 30 })]}>
      <HStack modifiers={[frame({ width: 26 })]}>
        <Symbol name={icon} size={19} color={colors.muted} />
      </HStack>
      <Text>{label}</Text>
    </HStack>
  </Toggle>;
}

export function SettingsPage({ onClose }: { onClose?: () => void }) {
  const { state } = useAccount();
  const accountKey = useAccountKey();
  const screen = useSettingsScreen();
  const { settings } = screen;
  const external = state.status === 'signedIn' ? state.server.external : undefined;
  const isExternal = Boolean(external);
  const showRatings = !isExternal || external?.kind === 'subsonic' || external?.kind === 'plex';
  const passkeysAvailable = state.status === 'signedIn' && !isExternal && Boolean(state.server.passkeysAvailable && supportsPasskeys());
  const equalizerAvailable = useEqualizerAvailable();
  const crossfadeAvailable = useCrossfadeAvailable();
  const [crossfade] = useCrossfadeSetting();
  const mediaSuggestions = useMediaSuggestions();
  const showMediaSuggestions = !isExternal && mediaSuggestionsAvailable();
  const storage = useTotalStorageSummary();
  const watch = useWatchSnapshot();
  const scrobbleStatus = scrobblingSummary([screen.listenBrainz, screen.lastFm], screen.scrobbleEnabled, screen.scrobblingFailure);
  const hasPlaybackRows = Boolean(settings || equalizerAvailable || crossfadeAvailable);
  const streamingDetail = settings ? streamingQualityDetail(settings) : null;

  return <SheetPage title="Settings" onClose={onClose}>
    {!settings && screen.settingsFailure
      && <LoadFailure title="Couldn’t load your settings" failure={screen.settingsFailure} />}
    {hasPlaybackRows ? <Section title="Playback">
      {settings && !isExternal && <SheetLink page="settings/audio-format" title="Audio Format" icon="waveform"
        value={audioFormatSummary(audioFormatRules(settings))} />}
      {settings && streamingDetail && <SheetLink page="settings/streaming-quality" title="Streaming Quality" icon="antenna.radiowaves.left.and.right"
        value={streamingDetail.value} subtitle={streamingDetail.subtitle} />}
      {settings && <SheetLink page="settings/normalization" title="Volume Normalization" icon="speaker.wave.2"
        value={normalizationSummary(settings)} />}
      {equalizerAvailable && <EqualizerLink />}
      {crossfadeAvailable && <SheetLink page="settings/crossfade" title="Crossfade" icon="arrow.left.arrow.right"
        value={crossfadeOptions.find(option => option.value === crossfade)?.label} />}
      {!settings && !screen.settingsFailure && <HStack><Spacer /><ProgressView /><Spacer /></HStack>}
    </Section> : !screen.settingsFailure
      && <Section modifiers={clearRow}><HStack><Spacer /><ProgressView /><Spacer /></HStack></Section>}

    {/* On Squirmy, Library has three explained switches on its own page; on Subsonic/Plex it is one inline toggle. */}
    {!isExternal ? <Section>
      {settings && <SheetLink page="settings/library" title="Library" icon="music.note.list" />}
      <SheetLink page="settings/appearance" title="Appearance" icon="paintbrush" />
    </Section> : <>
      {settings && showRatings && <Section title="Library" footer={<Footer>{external?.kind === 'plex'
        ? 'Plex treats four or five stars as a favorite; removing the heart clears the rating.'
        : 'Rate songs from one to five stars in their menus.'}</Footer>}>
        <IconToggle icon="star" label="Star Ratings" isOn={settings.showRatings ?? false} onChange={screen.setShowRatings} />
        {screen.errors.library && <ServiceError message={screen.errors.library} />}
      </Section>}
      <Section>
        <SheetLink page="settings/appearance" title="Appearance" icon="paintbrush" />
      </Section>
    </>}

    {!isExternal && (settings || screen.listenBrainz || screen.lastFm || screen.scrobblingFailure) && <Section>
      {settings && <SheetLink page="settings/privacy" title="Privacy" icon="hand.raised" value={privacySummary(settings)} />}
      <SheetLink page="settings/scrobbling" title="Scrobbling" icon="dot.radiowaves.left.and.right" value={scrobbleStatus} />
    </Section>}

    {/* This device's own storage, paired watch and Lock Screen suggestions (footer explains the toggle when shown). */}
    <Section title={`This ${device}`} footer={showMediaSuggestions ? <Footer>{mediaSuggestionsNote}</Footer> : undefined}>
      <SheetLink page="settings/storage" title="Storage" icon="internaldrive" value={storage.shortLabel} />
      {!isExternal && watch?.paired && <SheetLink page="settings/watch" title="Apple Watch" icon="applewatch"
        value={watchRowStatus(watch, accountKey)} />}
      {showMediaSuggestions && <IconToggle icon="sparkles" label={mediaSuggestionsLabel} isOn={mediaSuggestions} onChange={setMediaSuggestions} />}
    </Section>

    {!isExternal && <Section title="Account">
      {passkeysAvailable && <SheetLink page="settings/passkeys" title="Passkeys" icon="person.badge.key" />}
      <SheetLink page="delete-account" title="Delete Account" icon="trash" destructive />
    </Section>}
  </SheetPage>;
}

const clearRow = [listRowBackground('clear'), listRowInsets({ top: 0, leading: 0, bottom: 0, trailing: 0 })];

/** A row of a list of choices: the choice, and a check mark on the one in use. */
function Choice({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  const colors = useColors();
  return <Button onPress={onPress} modifiers={[plainButton, accessibilityLabel(label), ...(selected ? [accessibilityAddTraits(['isSelected'])] : [])]}>
    <SheetRowLabel title={label} trailing={selected ? <Symbol name="checkmark" size={16} color={colors.accent} /> : null} />
  </Button>;
}

function Choices<T extends string | number>({ title, options, value, footer, onChange }: {
  title?: string; options: readonly { value: T; label: string }[]; value: T; footer?: string; onChange: (value: T) => void;
}) {
  return <Section title={title} footer={footer ? <Footer>{footer}</Footer> : undefined}>
    {options.map(option => <Choice key={String(option.value)} label={option.label} selected={option.value === value}
      onPress={() => onChange(option.value)} />)}
  </Section>;
}

/** Streaming Quality, pushed from Settings: Wi-Fi, Cellular and Adaptive Quality. */
export function StreamingQualityPage({ onClose }: { onClose?: () => void }) {
  const colors = useColors();
  const { settings, settingsFailure, update, errors } = useSettingsScreen();
  return <SheetPage title="Streaming Quality" onClose={onClose}>
    {settings ? <>
      <Section title="Quality" footer={<Footer>Original plays each file as it is; High is Opus 192 kbps (or AAC 256 kbps) and Data Saver uses less data.</Footer>}>
        <SheetPickerRow label="Wi-Fi" value={settings.qualityWifi} options={qualityOptions} onChange={qualityWifi => update({ qualityWifi })} />
        <SheetPickerRow label="Cellular" value={settings.qualityCellular} options={qualityOptions}
          onChange={qualityCellular => update({ qualityCellular })} />
      </Section>
      <Section footer={<Footer>{adaptiveQualityNote}</Footer>}>
        <Toggle isOn={settings.adaptiveQuality} onIsOnChange={adaptiveQuality => update({ adaptiveQuality })} modifiers={[tint(colors.accent)]}>
          <Text>Adaptive Quality</Text>
        </Toggle>
      </Section>
      {errors.playback && <Section><ServiceError message={errors.playback} /></Section>}
    </> : settingsFailure
      ? <LoadFailure title="Couldn’t load your settings" failure={settingsFailure} />
      : <Section modifiers={clearRow}><HStack><Spacer /><ProgressView /><Spacer /></HStack></Section>}
  </SheetPage>;
}

/** Volume Normalization, pushed from Settings: how it works and the loudness it aims for, with the detail said here. */
export function NormalizationPage({ onClose }: { onClose?: () => void }) {
  const { settings, settingsFailure, update, errors } = useSettingsScreen();
  const boosts = useNormalizationBoosts();
  return <SheetPage title="Volume Normalization" onClose={onClose}>
    {settings ? <>
      <Choices options={normalizationOptions} value={settings.normalization} footer={normalizationModeNote}
        onChange={normalization => update({ normalization })} />
      {/* Only normalization has a target: with it off, songs play as they are. */}
      {settings.normalization !== 'off' && <Choices title="Target Loudness" options={targetOptions} value={normalizationTarget(settings)}
        footer={targetLoudnessNote(boosts)} onChange={target => update({ normalizationTarget: target })} />}
      {errors.playback && <Section><ServiceError message={errors.playback} /></Section>}
    </> : settingsFailure
      ? <LoadFailure title="Couldn’t load your settings" failure={settingsFailure} />
      : <Section modifiers={clearRow}><HStack><Spacer /><ProgressView /><Spacer /></HStack></Section>}
  </SheetPage>;
}

/** Crossfade, pushed from Settings: its length, and Smart Transitions while it is on. */
export function CrossfadePage({ onClose }: { onClose?: () => void }) {
  const colors = useColors();
  const [crossfade, setCrossfade] = useCrossfadeSetting();
  const [smart, setSmart] = useSmartTransitionsSetting();
  return <SheetPage title="Crossfade" onClose={onClose}>
    <Choices options={crossfadeOptions} value={crossfade} footer={crossfadeNote} onChange={setCrossfade} />
    {/* Beside a crossfade that is on, which they shape. */}
    {crossfade > 0 && <Section footer={<Footer>{smartTransitionsNote}</Footer>}>
      <Toggle isOn={smart} onIsOnChange={setSmart} modifiers={[tint(colors.accent)]}><Text>{smartTransitionsLabel}</Text></Toggle>
    </Section>}
  </SheetPage>;
}

/** Library, pushed from Settings on Squirmy: server music, star ratings and explicit content, each with its own footer. */
export function LibrarySettingsPage({ onClose }: { onClose?: () => void }) {
  const colors = useColors();
  const { state } = useAccount();
  const screen = useSettingsScreen();
  const { settings } = screen;
  const isExternal = state.status === 'signedIn' && Boolean(state.server.external);
  if (isExternal) return null;
  const toggle = [tint(colors.accent)];
  return <SheetPage title="Library" onClose={onClose}>
    {settings ? <>
      <Section footer={<Footer>All Server Music adds every album on this server, not only what you heart and upload.</Footer>}>
        <Toggle isOn={settings.libraryIncludesServerMusic} onIsOnChange={screen.setLibraryIncludesServerMusic} modifiers={toggle}>
          <Text>All Server Music</Text>
        </Toggle>
      </Section>
      <Section footer={<Footer>{ratingsNote}</Footer>}>
        <Toggle isOn={settings.showRatings ?? false} onIsOnChange={screen.setShowRatings} modifiers={toggle}>
          <Text>Star Ratings</Text>
        </Toggle>
      </Section>
      <Section footer={<Footer>{screen.explicitRestricted ? explicitRestrictedNote
        : 'When this is off, songs marked explicit are grayed out and never play on their own.'}</Footer>}>
        <Toggle isOn={screen.allowExplicit} onIsOnChange={screen.setAllowExplicit} modifiers={[...toggle, disabled(screen.explicitRestricted)]}>
          <Text>Explicit Content</Text>
        </Toggle>
      </Section>
      {screen.errors.library && <Section><ServiceError message={screen.errors.library} /></Section>}
    </> : screen.settingsFailure
      ? <LoadFailure title="Couldn’t load your settings" failure={screen.settingsFailure} />
      : <Section modifiers={clearRow}><HStack><Spacer /><ProgressView /><Spacer /></HStack></Section>}
  </SheetPage>;
}

/** Appearance, pushed from Settings: artwork backdrops, Now Playing controls, tab bar behavior and queue headers. */
export function AppearancePage({ onClose }: { onClose?: () => void }) {
  const colors = useColors();
  const backdropStyle = useBackdropStyle();
  const showTransportModes = useShowTransportModes();
  const tabBarMinimizes = useTabBarMinimizes();
  const queueHeaders = useQueueHeaderMode();
  const toggle = [tint(colors.accent)];
  return <SheetPage title="Appearance" onClose={onClose}>
    {backdropStyleAvailable() && <Section title="Artwork Backdrop" footer={<Footer>{backdropStyleNote(backdropStyle.blur)}</Footer>}>
      <Toggle isOn={backdropStyle.blur} onIsOnChange={blur => setBackdropStyle({ blur })} modifiers={toggle}>
        <Text>{backdropBlurLabel}</Text>
      </Toggle>
      {/* Only the blurred colours have a brighter way to draw. */}
      {backdropStyle.blur && <Toggle isOn={backdropStyle.vibrant} onIsOnChange={vibrant => setBackdropStyle({ vibrant })} modifiers={toggle}>
        <Text>{backdropVibrantLabel}</Text>
      </Toggle>}
    </Section>}
    <Section title="Now Playing" footer={<Footer>{transportModesNote}</Footer>}>
      <Toggle isOn={showTransportModes} onIsOnChange={setShowTransportModes} modifiers={toggle}>
        <Text>{transportModesLabel}</Text>
      </Toggle>
    </Section>
    {tabBarMinimizeAvailable() && <Section title="Tab Bar" footer={<Footer>{tabBarMinimizeNote}</Footer>}>
      <Toggle isOn={tabBarMinimizes} onIsOnChange={setTabBarMinimizes} modifiers={toggle}>
        <Text>{tabBarMinimizeLabel}</Text>
      </Toggle>
    </Section>}
    {/* Temporary: the owner tries both edges on the phone, then one stays and this goes. */}
    <Section title="Queue" footer={<Footer>{queueHeaderNote}</Footer>}>
      <SheetPickerRow label="Queue Headers" value={queueHeaders} options={queueHeaderOptions} onChange={setQueueHeaderMode} />
    </Section>
  </SheetPage>;
}

/** Privacy, pushed from Settings on Squirmy: Listening Activity and Subsonic Now Playing sharing. */
export function PrivacyPage({ onClose }: { onClose?: () => void }) {
  const colors = useColors();
  const { state } = useAccount();
  const screen = useSettingsScreen();
  const { settings } = screen;
  const isExternal = state.status === 'signedIn' && Boolean(state.server.external);
  if (isExternal) return null;
  const toggle = [tint(colors.accent)];
  return <SheetPage title="Privacy" onClose={onClose}>
    {settings ? <>
      <Section footer={<Footer>{shareActivityNote}</Footer>}>
        <Toggle isOn={settings.shareActivity} onIsOnChange={screen.setShareActivity} modifiers={toggle}>
          <Text>Listening Activity</Text>
        </Toggle>
      </Section>
      <Section footer={<Footer>{shareNowPlayingNote}</Footer>}>
        <Toggle isOn={settings.shareNowPlaying ?? false} onIsOnChange={screen.setShareNowPlaying} modifiers={toggle}>
          <Text>Now Playing in Other Apps</Text>
        </Toggle>
      </Section>
      {screen.errors.privacy && <Section><ServiceError message={screen.errors.privacy} /></Section>}
    </> : screen.settingsFailure
      ? <LoadFailure title="Couldn’t load your settings" failure={screen.settingsFailure} />
      : <Section modifiers={clearRow}><HStack><Spacer /><ProgressView /><Spacer /></HStack></Section>}
  </SheetPage>;
}

/** Scrobbling, pushed from Settings on Squirmy: ListenBrainz and Last.fm connections. */
export function ScrobblingPage({ onClose }: { onClose?: () => void }) {
  const colors = useColors();
  const { state } = useAccount();
  const screen = useSettingsScreen();
  const isExternal = state.status === 'signedIn' && Boolean(state.server.external);
  if (isExternal) return null;
  const lastFm = screen.lastFm;
  const failure = screen.scrobblingFailure ?? (!screen.listenBrainz && !lastFm ? screen.settingsFailure : null);
  const loading = !screen.listenBrainz && !lastFm && !failure;
  return <SheetPage title="Scrobbling" onClose={onClose}>
    {failure && <LoadFailure title="Couldn’t load scrobbling" failure={failure} />}
    {loading && <Section modifiers={clearRow}><HStack><Spacer /><ProgressView /><Spacer /></HStack></Section>}
    {screen.listenBrainz && <ListenBrainzSection service={screen.listenBrainz} enabled={screen.scrobbleEnabled(screen.listenBrainz)}
      busy={screen.connectingListenBrainz} error={screen.errors.listenbrainz} onConnect={screen.connectListenBrainz}
      onToggle={enabled => screen.setScrobbling('listenbrainz', enabled)} onDisconnect={() => screen.disconnect('listenbrainz')} />}
    {/* Without the server's Last.fm key there is nothing to connect; only an admin can add one. */}
    {lastFm?.available && <Section title="Last.fm" footer={<Footer>{scrobbleFooter(lastFm, screen.scrobbleEnabled(lastFm))}</Footer>}>
      <ServiceStatus service={lastFm} enabled={screen.scrobbleEnabled(lastFm)} onToggle={enabled => screen.setScrobbling('lastfm', enabled)} />
      {lastFm.connected && !lastFm.needsAttention
        ? <Button label="Disconnect" role="destructive" onPress={() => screen.disconnect('lastfm')} />
        : <Button label={lastFm.connected ? 'Connect Again' : 'Connect'} onPress={screen.connectLastFm} />}
      {screen.errors.lastfm && <ServiceError message={screen.errors.lastfm} />}
    </Section>}
    {lastFm && !lastFm.available && screen.isAdmin && <Section title="Last.fm" footer={<Footer>{lastFmAdminNote}</Footer>}>
      <Text modifiers={[foregroundStyle(colors.muted)]}>Not configured on this server</Text>
    </Section>}
  </SheetPage>;
}

/**
 * Audio Format, pushed from Settings: the four formats in the order Squirmy prefers them, moved
 * by their reorder handles (the page stays in edit mode, as Settings' ordered lists do), then a
 * switch for each saying whether it is fetched on demand when an album lacks it, for someone who
 * may fetch music. Each change is saved at once.
 */
export function AudioFormatPage({ onClose }: { onClose?: () => void }) {
  const colors = useColors();
  const { state } = useAccount();
  const { settings, settingsFailure, update, errors } = useSettingsScreen();
  const viewer = useViewer();
  const isExternal = state.status === 'signedIn' && Boolean(state.server.external);
  if (isExternal) return null;
  const rules = audioFormatRules(settings);
  const capable = atmosCapable(supportedCodecs());
  const save = (audioFormats: ReturnType<typeof audioFormatRules>) => update({ audioFormats });
  return <SheetPage title="Audio Format" onClose={onClose} reorders>
    {settings ? <>
      <Section title="Order" footer={<Footer>{audioFormatOrderNote(device)}</Footer>}>
        <List.ForEach data={rules} keyExtractor={rule => rule.tier} recycling={false}
          onMove={(sources, destination) => save(applyListMove(rules, sources, destination))}>
          {({ item, index }) => {
            const detail = audioFormatDetail(item.tier, capable, device);
            return <VStack alignment="leading" spacing={2} modifiers={[frame({ minHeight: 44, alignment: 'leading' }),
              accessibilityElement('ignore'), accessibilityLabel(audioFormatSpoken(item, index, rules.length, detail))]}>
              <Text>{audioTierLabel(item.tier)}</Text>
              <Text modifiers={[font({ textStyle: 'subheadline' }), foregroundStyle(colors.muted)]}>{detail}</Text>
            </VStack>;
          }}
        </List.ForEach>
      </Section>
      {canFetch(viewer) && <Section title="Acquire on Demand" footer={<Footer>{acquireOnDemandNote}</Footer>}>
        {rules.map(rule => <Toggle key={rule.tier} isOn={rule.acquireOnDemand} modifiers={[tint(colors.accent)]}
          onIsOnChange={on => save(setAcquireOnDemand(rules, rule.tier, on))}>
          <Text>{audioTierLabel(rule.tier)}</Text>
        </Toggle>)}
      </Section>}
      {errors.playback && <Section><ServiceError message={errors.playback} /></Section>}
    </> : settingsFailure
      ? <LoadFailure title="Couldn’t load your settings" failure={settingsFailure} />
      : <Section modifiers={clearRow}><HStack><Spacer /><ProgressView /><Spacer /></HStack></Section>}
  </SheetPage>;
}

export function PasskeysPage({ onClose }: { onClose?: () => void }) {
  const { state } = useAccount();
  if (state.status === 'signedIn' && state.server.external) return null;
  return <SheetPage title="Passkeys" onClose={onClose}><PasskeysSection /></SheetPage>;
}

export function StoragePage({ onClose }: { onClose?: () => void }) {
  return <SheetPage title="Storage" onClose={onClose}><StorageSection /></SheetPage>;
}

export function WatchPage({ onClose }: { onClose?: () => void }) {
  const { state } = useAccount();
  if (state.status === 'signedIn' && state.server.external) return null;
  return <SheetPage title="Apple Watch" onClose={onClose}><WatchSection /></SheetPage>;
}

/**
 * Who a service is connected as, or what is wrong. While connected it is the service's switch,
 * as on the web: off, plays are kept from the service without disconnecting it.
 */
function ServiceStatus({ service, enabled, onToggle }: { service: ScrobbleService; enabled: boolean; onToggle: (enabled: boolean) => void }) {
  const colors = useColors();
  const warning = service.needsAttention || Boolean(service.lastError);
  const title = <Text>Scrobbling</Text>;
  const detail = <Text modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(warning ? colors.danger : colors.muted)]}>{scrobbleDetail(service)}</Text>;
  if (!service.connected) return <VStack alignment="leading" spacing={2}>{title}{detail}</VStack>;
  return <Toggle isOn={enabled} onIsOnChange={onToggle} modifiers={[tint(colors.accent), accessibilityLabel(`Scrobble to ${serviceNames[service.target]}`)]}>
    {title}
    {detail}
  </Toggle>;
}

/** A section that didn't load: why, and a way to try again when trying can help. */
function LoadFailure({ title, failure }: { title: string; failure: { description: string; retry: (() => void) | null } }) {
  const colors = useColors();
  return <Section>
    <HStack>
      <VStack alignment="leading" spacing={2}>
        <Text>{title}</Text>
        <Text modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(colors.muted)]}>{failure.description}</Text>
      </VStack>
      <Spacer />
      {failure.retry && <Button label="Try Again" onPress={failure.retry} />}
    </HStack>
  </Section>;
}

/** A refusal, in the error color, under the control that was refused (the app has no toasts). */
function ServiceError({ message }: { message: string }) {
  const colors = useColors();
  return <Text modifiers={[font({ textStyle: 'footnote', weight: 'semibold' }), foregroundStyle(colors.danger)]}>{message}</Text>;
}

function ListenBrainzSection({ service, enabled, busy, error, onConnect, onToggle, onDisconnect }: {
  service: ScrobbleService; enabled: boolean; busy: boolean; error?: string;
  onConnect: (token: string) => void; onToggle: (enabled: boolean) => void; onDisconnect: () => void;
}) {
  const [token, setToken] = useState('');
  const text = useNativeState('');
  const connected = service.connected && !service.needsAttention;
  return <Section title="ListenBrainz" footer={<Footer>{scrobbleFooter(service, enabled)}</Footer>}>
    <ServiceStatus service={service} enabled={enabled} onToggle={onToggle} />
    {connected ? <Button label="Disconnect" role="destructive" onPress={onDisconnect} /> : <>
      <Button label="Get Your Token" systemImage="arrow.up.forward.square" onPress={openListenBrainzSettings} />
      <TextField text={text} onTextChange={setToken} placeholder="User Token"
        modifiers={[accessibilityLabel('ListenBrainz user token'), autocorrectionDisabled(), textInputAutocapitalization('never'), submitLabel('done')]} />
      <Button onPress={() => onConnect(token.trim())} modifiers={[disabled(!token.trim() || busy)]}>
        <HStack spacing={8}>
          <Text>Connect</Text>
          {busy && <ProgressView />}
        </HStack>
      </Button>
    </>}
    {error && <ServiceError message={error} />}
  </Section>;
}
