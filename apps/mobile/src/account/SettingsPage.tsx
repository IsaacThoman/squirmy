import {
  Button, HStack, List, ProgressView, Section, Spacer, Text, TextField, Toggle, VStack, useNativeState,
} from '@expo/ui/swift-ui';
import {
  accessibilityAddTraits, accessibilityElement, accessibilityLabel, autocorrectionDisabled, disabled, font, foregroundStyle, frame,
  listRowBackground, listRowInsets, onSubmit, submitLabel, textInputAutocapitalization, tint,
} from '@expo/ui/swift-ui/modifiers';
import { audioTierLabel, canFetch } from '@squirmy/client-core';
import type { ScrobbleService } from '@squirmy/contracts';
import { useEffect, useState } from 'react';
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
import { equalizerLabel } from '../player/engine/equalizer';
import { useCrossfadeSetting, useEqualizerSetting, useSmartTransitionsSetting } from '../player/engine/output';
import { queueHeaderOptions, setQueueHeaderMode, useQueueHeaderMode } from '../player/queueHeaders';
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
import { useWatchSnapshot } from '../watch/store';
import { supportsPasskeys } from '../../modules/passkeys';
import { useAccount } from './AccountProvider';
import { PasskeysSection } from './PasskeysSection';
import { serviceNames } from './scrobbling';
import {
  adaptiveQualityNote, explicitRestrictedNote, lastFmAdminNote, normalizationNote, normalizationOptions, normalizationTarget,
  openListenBrainzSettings, qualityOptions, scrobbleDetail, scrobbleFooter, targetNote, targetOptions, useSettingsScreen,
} from './settings';

/*
 * Settings on iOS, as Apple's Settings draw it: inset-grouped sections of switches and of value
 * rows that open a menu or push a page, title case labels, and a footer of one sentence at most.
 * What a setting needs explaining at length is said on its own page (Volume Normalization,
 * Crossfade, Equalizer). iOS only: the pages are pushed inside the sheet that shows them
 * (src/account/AccountPages.tsx).
 */

const device = deviceNoun();

/** One sentence under a section, in `muted` (the form's own secondary gray is about 3:1 in Light). */
function Footer({ children }: { children: string }) {
  const colors = useColors();
  return <Text modifiers={[foregroundStyle(colors.muted)]}>{children}</Text>;
}

export function SettingsPage({ onClose }: { onClose?: () => void }) {
  const colors = useColors();
  const { state } = useAccount();
  const screen = useSettingsScreen();
  const { settings, update } = screen;
  const external = state.status === 'signedIn' ? state.server.external : undefined;
  const isExternal = Boolean(external);
  const showRatings = !isExternal || external?.kind === 'subsonic' || external?.kind === 'plex';
  const passkeysAvailable = state.status === 'signedIn' && !isExternal && Boolean(state.server.passkeysAvailable && supportsPasskeys());
  const lastFm = screen.lastFm;
  const equalizerAvailable = useEqualizerAvailable();
  const [equalizer] = useEqualizerSetting();
  const crossfadeAvailable = useCrossfadeAvailable();
  const [crossfade] = useCrossfadeSetting();
  const queueHeaders = useQueueHeaderMode();
  const showTransportModes = useShowTransportModes();
  const tabBarMinimizes = useTabBarMinimizes();
  const mediaSuggestions = useMediaSuggestions();
  const backdropStyle = useBackdropStyle();
  const watch = useWatchSnapshot();
  const toggle = [tint(colors.accent)];

  return <SheetPage title="Settings" onClose={onClose}>
    {settings ? <>
      {/* Each footer sits under the one setting it explains, so a setting with one is last in its section or alone. */}
      <Section title="Playback" footer={<Footer>{transportModesNote}</Footer>}>
        {/* The account's order of formats, first one named, each fetched on demand or not: on its own page. */}
        {!isExternal && <SheetLink page="settings/audio-format" title="Audio Format" value={audioFormatSummary(audioFormatRules(settings))} />}
        <SheetLink page="settings/normalization" title="Volume Normalization"
          value={normalizationOptions.find(option => option.value === settings.normalization)?.label} />
        {/* The output choice stays local. Named curves follow the account. */}
        {equalizerAvailable && <SheetLink page="settings/equalizer" title="Equalizer"
          value={equalizerLabel(equalizer, settings.equalizerProfiles)} />}
        {crossfadeAvailable && <SheetLink page="settings/crossfade" title="Crossfade"
          value={crossfadeOptions.find(option => option.value === crossfade)?.label} />}
        {/* Temporary: the owner tries both edges on the phone, then one stays and this goes. */}
        <SheetPickerRow label="Queue Headers" value={queueHeaders} options={queueHeaderOptions} onChange={setQueueHeaderMode} />
        <Toggle isOn={showTransportModes} onIsOnChange={setShowTransportModes} modifiers={toggle}>
          <Text>{transportModesLabel}</Text>
        </Toggle>
      </Section>
      <Section title="Streaming Quality" footer={<Footer>Original plays each file as it is; High and Data Saver use less data.</Footer>}>
        <SheetPickerRow label="Wi-Fi" value={settings.qualityWifi} options={qualityOptions} onChange={qualityWifi => update({ qualityWifi })} />
        <SheetPickerRow label="Cellular" value={settings.qualityCellular} options={qualityOptions}
          onChange={qualityCellular => update({ qualityCellular })} />
      </Section>
      <Section footer={<Footer>{adaptiveQualityNote}</Footer>}>
        <Toggle isOn={settings.adaptiveQuality} onIsOnChange={adaptiveQuality => update({ adaptiveQuality })} modifiers={toggle}>
          <Text>Adaptive Quality</Text>
        </Toggle>
        {screen.errors.playback && <ServiceError message={screen.errors.playback} />}
      </Section>
      {showRatings && <Section title="Library" footer={<Footer>{isExternal
        ? external?.kind === 'plex' ? 'Plex treats four or five stars as a favorite. Removing the heart clears the rating.' : 'Rate songs from one to five stars in their menus.'
        : 'All Server Music adds every album on this server, not only what you heart and upload.'}</Footer>}>
        <Toggle isOn={settings.showRatings ?? false} onIsOnChange={screen.setShowRatings} modifiers={toggle}>
          <Text>Star Ratings</Text>
        </Toggle>
        {!isExternal && <Toggle isOn={settings.libraryIncludesServerMusic} onIsOnChange={screen.setLibraryIncludesServerMusic} modifiers={toggle}>
          <Text>All Server Music</Text>
        </Toggle>}
        {screen.errors.library && <ServiceError message={screen.errors.library} />}
      </Section>}
      {!isExternal && <Section footer={<Footer>{screen.explicitRestricted ? explicitRestrictedNote
        : 'When this is off, songs marked explicit are grayed out and never play on their own.'}</Footer>}>
        <Toggle isOn={screen.allowExplicit} onIsOnChange={screen.setAllowExplicit} modifiers={[...toggle, disabled(screen.explicitRestricted)]}>
          <Text>Explicit Content</Text>
        </Toggle>
      </Section>}
      {!isExternal && <Section title="Privacy" footer={<Footer>Others on this server see what you’re playing, here and in other music apps connected to it.</Footer>}>
        <Toggle isOn={settings.shareActivity} onIsOnChange={screen.setShareActivity} modifiers={toggle}>
          <Text>Listening Activity</Text>
        </Toggle>
        <Toggle isOn={settings.shareNowPlaying ?? false} onIsOnChange={screen.setShareNowPlaying} modifiers={toggle}>
          <Text>Now Playing in Other Apps</Text>
        </Toggle>
        {screen.errors.privacy && <ServiceError message={screen.errors.privacy} />}
      </Section>}
    </> : screen.settingsFailure
      ? <LoadFailure title="Couldn’t load your settings" failure={screen.settingsFailure} />
      : <Section modifiers={clearRow}><HStack><Spacer /><ProgressView /><Spacer /></HStack></Section>}
    {!isExternal && <>
      {/* Settings' own failure says it already; the connections have one only when they fail alone. */}
      {screen.scrobblingFailure && !screen.settingsFailure
        && <LoadFailure title="Couldn’t load scrobbling" failure={screen.scrobblingFailure} />}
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
        <Text modifiers={[foregroundStyle(colors.muted)]}>Not Configured</Text>
      </Section>}
    </>}
    {/* This device's own, so they show without the account's settings. */}
    {backdropStyleAvailable() && <Section title="Appearance" footer={<Footer>{backdropStyleNote(backdropStyle.blur)}</Footer>}>
      <Toggle isOn={backdropStyle.blur} onIsOnChange={blur => setBackdropStyle({ blur })} modifiers={toggle}>
        <Text>{backdropBlurLabel}</Text>
      </Toggle>
      {/* Only the blurred colours have a brighter way to draw. */}
      {backdropStyle.blur && <Toggle isOn={backdropStyle.vibrant} onIsOnChange={vibrant => setBackdropStyle({ vibrant })} modifiers={toggle}>
        <Text>{backdropVibrantLabel}</Text>
      </Toggle>}
    </Section>}
    {tabBarMinimizeAvailable() && <Section title="Tab Bar" footer={<Footer>{tabBarMinimizeNote}</Footer>}>
      <Toggle isOn={tabBarMinimizes} onIsOnChange={setTabBarMinimizes} modifiers={toggle}>
        <Text>{tabBarMinimizeLabel}</Text>
      </Toggle>
    </Section>}
    {!isExternal && mediaSuggestionsAvailable() && <Section title="Lock Screen" footer={<Footer>{mediaSuggestionsNote}</Footer>}>
      <Toggle isOn={mediaSuggestions} onIsOnChange={setMediaSuggestions} modifiers={toggle}>
        <Text>{mediaSuggestionsLabel}</Text>
      </Toggle>
    </Section>}
    <Section>
      {passkeysAvailable && <SheetLink page="settings/passkeys" title="Passkeys" />}
      <SheetLink page="settings/storage" title="Storage" />
      {!isExternal && watch?.paired && <SheetLink page="settings/watch" title="Apple Watch" />}
    </Section>
    {!isExternal && <Section>
      <SheetLink page="delete-account" title="Delete Account" />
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

/** Volume Normalization, pushed from Settings: how it works and the loudness it aims for, with the detail said here. */
export function NormalizationPage() {
  const { settings, settingsFailure, update, errors } = useSettingsScreen();
  const boosts = useNormalizationBoosts();
  return <SheetPage title="Volume Normalization">
    {settings ? <>
      <Choices options={normalizationOptions} value={settings.normalization} footer={normalizationNote(boosts)}
        onChange={normalization => update({ normalization })} />
      {/* Only normalization has a target: with it off, songs play as they are. */}
      {settings.normalization !== 'off' && <Choices title="Target Loudness" options={targetOptions} value={normalizationTarget(settings)}
        footer={targetNote(boosts)} onChange={target => update({ normalizationTarget: target })} />}
      {errors.playback && <Section><ServiceError message={errors.playback} /></Section>}
    </> : settingsFailure
      ? <LoadFailure title="Couldn’t load your settings" failure={settingsFailure} />
      : <Section modifiers={clearRow}><HStack><Spacer /><ProgressView /><Spacer /></HStack></Section>}
  </SheetPage>;
}

/** Crossfade, pushed from Settings: its length, and Smart Transitions while it is on. */
export function CrossfadePage() {
  const colors = useColors();
  const [crossfade, setCrossfade] = useCrossfadeSetting();
  const [smart, setSmart] = useSmartTransitionsSetting();
  return <SheetPage title="Crossfade">
    <Choices options={crossfadeOptions} value={crossfade} footer={crossfadeNote} onChange={setCrossfade} />
    {/* Beside a crossfade that is on, which they shape. */}
    {crossfade > 0 && <Section footer={<Footer>{smartTransitionsNote}</Footer>}>
      <Toggle isOn={smart} onIsOnChange={setSmart} modifiers={[tint(colors.accent)]}><Text>{smartTransitionsLabel}</Text></Toggle>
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

export function PasskeysPage() {
  const { state } = useAccount();
  if (state.status === 'signedIn' && state.server.external) return null;
  return <SheetPage title="Passkeys"><PasskeysSection /></SheetPage>;
}

export function StoragePage() {
  return <SheetPage title="Storage"><StorageSection /></SheetPage>;
}

export function WatchPage() {
  const { state } = useAccount();
  if (state.status === 'signedIn' && state.server.external) return null;
  return <SheetPage title="Apple Watch"><WatchSection /></SheetPage>;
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
  useEffect(() => {
    if (!connected) return;
    setToken('');
    text.set('');
  }, [connected, text]);
  const submit = () => {
    const trimmed = token.trim();
    if (trimmed && !busy) onConnect(trimmed);
  };
  return <Section title="ListenBrainz" footer={<Footer>{scrobbleFooter(service, enabled)}</Footer>}>
    <ServiceStatus service={service} enabled={enabled} onToggle={onToggle} />
    {connected ? <Button label="Disconnect" role="destructive" onPress={onDisconnect} /> : <>
      <Button label="Get Your Token" onPress={openListenBrainzSettings} />
      <TextField text={text} onTextChange={setToken} placeholder="User Token"
        modifiers={[accessibilityLabel('ListenBrainz user token'), autocorrectionDisabled(), textInputAutocapitalization('never'), submitLabel('done'), onSubmit(submit)]} />
      <Button onPress={submit} modifiers={[disabled(!token.trim() || busy)]}>
        <HStack spacing={8}>
          <Text>Connect</Text>
          {busy && <ProgressView />}
        </HStack>
      </Button>
    </>}
    {error && <ServiceError message={error} />}
  </Section>;
}
