import {
  Button, ColorPicker, HStack, List, ProgressView, Section, Spacer, Text, TextField, Toggle, VStack, useNativeState,
} from '@expo/ui/swift-ui';
import {
  accessibilityAddTraits, accessibilityElement, accessibilityLabel, autocorrectionDisabled, disabled, font, foregroundStyle, frame,
  listRowBackground, listRowInsets, onSubmit, submitLabel, textInputAutocapitalization, tint,
} from '@expo/ui/swift-ui/modifiers';
import { audioTierLabel, canFetch } from '@squirmy/client-core';
import type { ScrobbleService } from '@squirmy/contracts';
import { useEffect, useState } from 'react';
import { accentColorAvailable, accentColorLabels, accentColorTitle, setAccentColor, useAccentColor } from '../accentColor';
import { accentColors } from '../accentShades';
import {
  backgroundColorAvailable, backgroundColorNote, backgroundColorTitle, backgroundPresetsForPlatform, customColorLabel,
  overrideBackdropLabel, setBackgroundColor, useBackgroundColor,
} from '../backgroundColor';
import { backgroundPresetLabels, isCustomBackgroundHex, normalizeBackgroundHex, resolveBackgroundHex } from '../backgroundShades';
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
import {
  outputButtonActionOptions, outputButtonActionsAvailable, outputButtonLongPressLabel, outputButtonNote, outputButtonSectionTitle,
  outputButtonTapLabel, setOutputButtonActions, useOutputButtonActions,
} from '../player/outputButtonActions';
import { nativeVisualizer } from '../../modules/audio-engine';
import { setVisualizerSettings, useVisualizerSettings } from '../player/visualizerSettings';
import { setShowTransportModes, transportModesLabel, transportModesNote, useShowTransportModes } from '../player/transportModes';
import { SheetPickerRow } from '../SheetUI';
import { SheetLink, SheetPage, SheetRowLabel } from '../SheetStack';
import { StorageSection } from '../streamingCache/StorageSection';
import {
  mediaSuggestionsAvailable, mediaSuggestionsLabel, mediaSuggestionsNote, setMediaSuggestions, useMediaSuggestions,
} from '../surfaces/mediaSuggestions';
import { setTabBarMinimizes, tabBarMinimizeAvailable, tabBarMinimizeLabel, tabBarMinimizeNote, useTabBarMinimizes } from '../tabBarMinimize';
import { palettesFor, useAppearance, useColors } from '../theme';
import { deviceNoun } from '../thisDevice';
import { WatchSection } from '../watch/WatchSection';
import { useWatchSnapshot } from '../watch/store';
import { supportsPasskeys } from '../../modules/passkeys';
import { useAccount } from './AccountProvider';
import { ColorSwatches } from './ColorSwatches';
import { PasskeysSection } from './PasskeysSection';
import { serviceNames } from './scrobbling';
import {
  adaptiveQualityNote, explicitRestrictedNote, lastFmAdminNote, normalizationNote, normalizationOptions, normalizationSummary, normalizationTarget,
  openListenBrainzSettings, privacySummary, qualityOptions, scrobbleDetail, scrobbleFooter, scrobblingSummary, shareActivityNote, shareNowPlayingNote,
  streamingQualitySummary, targetNote, targetOptions, useSettingsScreen,
} from './settings';

/*
 * Settings on iOS, organized as a concise two-level hierarchy of inset-grouped sections:
 * Playback, General, Account, and Delete Account. Each root row shows a monochrome symbol and
 * live summary value where helpful, pushing a focused subpage where each setting has room for
 * its own one-sentence footer. iOS only: the pages are pushed inside the sheet that shows them
 * (src/account/AccountPages.tsx).
 */

const device = deviceNoun();

/** One sentence under a section, in `muted` (the form's own secondary gray is about 3:1 in Light). */
function Footer({ children }: { children: string }) {
  const colors = useColors();
  return <Text modifiers={[foregroundStyle(colors.muted)]}>{children}</Text>;
}

export function SettingsPage({ onClose }: { onClose?: () => void }) {
  const { state } = useAccount();
  const screen = useSettingsScreen();
  const { settings } = screen;
  const external = state.status === 'signedIn' ? state.server.external : undefined;
  const isExternal = Boolean(external);
  const showRatings = !isExternal || external?.kind === 'subsonic' || external?.kind === 'plex';
  const passkeysAvailable = state.status === 'signedIn' && !isExternal && Boolean(state.server.passkeysAvailable && supportsPasskeys());
  const equalizerAvailable = useEqualizerAvailable();
  const [equalizer] = useEqualizerSetting();
  const crossfadeAvailable = useCrossfadeAvailable();
  const [crossfade] = useCrossfadeSetting();
  const watch = useWatchSnapshot();
  const scrobblingValue = scrobblingSummary([screen.listenBrainz, screen.lastFm], screen.scrobbleEnabled, Boolean(screen.scrobblingFailure), screen.scrobblingLoaded);
  const qualitySplit = Boolean(settings && settings.qualityWifi !== settings.qualityCellular);
  const qualityText = settings ? streamingQualitySummary(settings, 'Cellular') : undefined;
  const showPlayback = Boolean(settings || equalizerAvailable || crossfadeAvailable);
  const accountError = screen.errors.privacy ?? screen.errors.listenbrainz ?? screen.errors.lastfm;

  return <SheetPage title="Settings" onClose={onClose}>
    {!settings && (screen.settingsFailure
      ? <LoadFailure title="Couldn’t load your settings" failure={screen.settingsFailure} />
      : <Section modifiers={clearRow}><HStack><Spacer /><ProgressView /><Spacer /></HStack></Section>)}

    {showPlayback && <Section title="Playback">
      {settings && !isExternal && <SheetLink page="settings/audio-format" title="Audio Format" icon="waveform"
        value={audioFormatSummary(audioFormatRules(settings))} />}
      {settings && <SheetLink page="settings/streaming-quality" title="Streaming Quality" icon="antenna.radiowaves.left.and.right"
        value={qualitySplit ? undefined : qualityText} subtitle={qualitySplit ? qualityText : undefined} />}
      {settings && <SheetLink page="settings/normalization" title="Normalization" icon="speaker.wave.2"
        value={normalizationSummary(settings)} />}
      {/* Equalizer and Crossfade are device-local, so they stay reachable while offline or loading. */}
      {equalizerAvailable && <SheetLink page="settings/equalizer" title="Equalizer" icon="slider.horizontal.3"
        value={equalizerLabel(equalizer, settings?.equalizerProfiles)} />}
      {crossfadeAvailable && <SheetLink page="settings/crossfade" title="Crossfade" icon="arrow.triangle.merge"
        value={crossfadeOptions.find(option => option.value === crossfade)?.label} />}
      {screen.errors.playback && <ServiceError message={screen.errors.playback} />}
    </Section>}

    {/* Device-local preferences stay available even while server settings are loading or offline. */}
    <Section title="General">
      {settings && showRatings && <SheetLink page="settings/library" title="Library" icon="music.note.list" />}
      <SheetLink page="settings/interface" title="Interface" icon="paintbrush" />
      <SheetLink page="settings/storage" title="Storage" icon="internaldrive" />
      {!isExternal && watch?.paired && <SheetLink page="settings/watch" title="Apple Watch" icon="applewatch" />}
      {screen.errors.library && <ServiceError message={screen.errors.library} />}
    </Section>

    {!isExternal && <Section title="Account">
      <SheetLink page="settings/scrobbling" title="Scrobbling" icon="clock.arrow.circlepath" value={scrobblingValue} />
      {settings && <SheetLink page="settings/privacy" title="Privacy" icon="hand.raised" value={privacySummary(settings)} />}
      {passkeysAvailable && <SheetLink page="settings/passkeys" title="Passkeys" icon="person.badge.key" />}
      {accountError && <ServiceError message={accountError} />}
    </Section>}

    {!isExternal && <Section>
      <SheetLink page="delete-account" title="Delete Account" icon="trash" destructive />
    </Section>}
  </SheetPage>;
}

/** Shown when a direct deep link opens a settings section not available for this account or device. */
export function UnavailableSettingsPage({ onClose }: { onClose?: () => void }) {
  const colors = useColors();
  return <SheetPage title="Settings" onClose={onClose}>
    <Section>
      <VStack alignment="leading" spacing={4}>
        <Text>Setting Unavailable</Text>
        <Text modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(colors.muted)]}>This setting isn’t available for the current account or device.</Text>
      </VStack>
    </Section>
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
  const toggle = [tint(colors.accent)];
  return <SheetPage title="Streaming Quality" onClose={onClose}>
    {settings ? <>
      <Section footer={<Footer>Original uses the source file when supported; High and Data Saver use less data.</Footer>}>
        <SheetPickerRow label="Wi-Fi" value={settings.qualityWifi} options={qualityOptions} onChange={qualityWifi => update({ qualityWifi })} />
        <SheetPickerRow label="Cellular" value={settings.qualityCellular} options={qualityOptions}
          onChange={qualityCellular => update({ qualityCellular })} />
      </Section>
      <Section footer={<Footer>{adaptiveQualityNote}</Footer>}>
        <Toggle isOn={settings.adaptiveQuality} onIsOnChange={adaptiveQuality => update({ adaptiveQuality })} modifiers={toggle}>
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

/** Library, pushed from Settings: server music membership, star ratings and explicit content. */
export function LibrarySettingsPage({ onClose }: { onClose?: () => void }) {
  const colors = useColors();
  const { state } = useAccount();
  const screen = useSettingsScreen();
  const { settings } = screen;
  const external = state.status === 'signedIn' ? state.server.external : undefined;
  const isExternal = Boolean(external);
  const showRatings = !isExternal || external?.kind === 'subsonic' || external?.kind === 'plex';
  const toggle = [tint(colors.accent)];
  if (!showRatings) return null;
  return <SheetPage title="Library" onClose={onClose}>
    {settings ? <>
      {!isExternal && <Section footer={<Footer>Include every album on this server in your library, not only what you heart and upload.</Footer>}>
        <Toggle isOn={settings.libraryIncludesServerMusic} onIsOnChange={screen.setLibraryIncludesServerMusic} modifiers={toggle}>
          <Text>All Server Music</Text>
        </Toggle>
      </Section>}
      <Section footer={<Footer>{external?.kind === 'plex'
        ? 'Plex treats four or five stars as a favorite. Removing the heart clears the rating.'
        : 'Rate songs from one to five stars in their menus.'}</Footer>}>
        <Toggle isOn={settings.showRatings ?? false} onIsOnChange={screen.setShowRatings} modifiers={toggle}>
          <Text>Star Ratings</Text>
        </Toggle>
      </Section>
      {!isExternal && <Section footer={<Footer>{screen.explicitRestricted ? explicitRestrictedNote
        : 'When this is off, songs marked explicit are grayed out and never play on their own.'}</Footer>}>
        <Toggle isOn={screen.allowExplicit} onIsOnChange={screen.setAllowExplicit} modifiers={[...toggle, disabled(screen.explicitRestricted)]}>
          <Text>Explicit Content</Text>
        </Toggle>
      </Section>}
      {screen.errors.library && <Section><ServiceError message={screen.errors.library} /></Section>}
    </> : screen.settingsFailure
      ? <LoadFailure title="Couldn’t load your settings" failure={screen.settingsFailure} />
      : <Section modifiers={clearRow}><HStack><Spacer /><ProgressView /><Spacer /></HStack></Section>}
  </SheetPage>;
}

/** The accent's choices, each in its own colour as the appearance has it. */
function AccentColorSection() {
  const accent = useAccentColor();
  const appearance = useAppearance();
  return <Section title={accentColorTitle}>
    <ColorSwatches value={accent} onChange={setAccentColor}
      options={accentColors.map(value => ({ value, label: accentColorLabels[value], color: palettesFor(false, false, value)[appearance].accent }))} />
  </Section>;
}

/** App background presets, a native custom colour picker and the solid background switch. */
function BackgroundColorSection() {
  const colors = useColors();
  const appearance = useAppearance();
  const background = useBackgroundColor();
  const fallback = appearance === 'dark' ? '#000000' : '#FFFFFF';
  const currentHex = resolveBackgroundHex(background.color, appearance, fallback);
  const presets = backgroundPresetsForPlatform();
  return <Section title={backgroundColorTitle} footer={<Footer>{backgroundColorNote}</Footer>}>
    <ColorSwatches
      value={isCustomBackgroundHex(background.color) ? '' : background.color}
      onChange={color => setBackgroundColor({ color })}
      borderColor={colors.stroke}
      options={presets.map(value => ({
        value,
        label: backgroundPresetLabels[value],
        color: resolveBackgroundHex(value, appearance, fallback),
      }))}
    />
    <ColorPicker
      label={customColorLabel}
      selection={currentHex}
      supportsOpacity={false}
      onSelectionChange={value => {
        const hex = normalizeBackgroundHex(value);
        if (hex) setBackgroundColor({ color: hex });
      }}
    />
    {background.color !== 'default' && <Button label="Reset to Default" onPress={() => setBackgroundColor({ color: 'default' })} />}
    <Toggle
      isOn={background.overrideBackdrop}
      onIsOnChange={overrideBackdrop => setBackgroundColor({ overrideBackdrop })}
      modifiers={[tint(colors.accent)]}
    >
      <Text>{overrideBackdropLabel}</Text>
    </Toggle>
  </Section>;
}

/** Interface, pushed from Settings: device-local appearance, player controls, tab bar and lock screen suggestions. */
export function InterfaceSettingsPage({ onClose }: { onClose?: () => void }) {
  const colors = useColors();
  const { state } = useAccount();
  const isExternal = state.status === 'signedIn' && Boolean(state.server.external);
  const background = useBackgroundColor();
  const backdropStyle = useBackdropStyle();
  const showTransportModes = useShowTransportModes();
  const visualizer = useVisualizerSettings();
  const outputButtonActions = useOutputButtonActions();
  const tabBarMinimizes = useTabBarMinimizes();
  const mediaSuggestions = useMediaSuggestions();
  const toggle = [tint(colors.accent)];
  return <SheetPage title="Interface" onClose={onClose}>
    {accentColorAvailable() && <AccentColorSection />}
    {backgroundColorAvailable() && <BackgroundColorSection />}
    {backdropStyleAvailable() && !background.overrideBackdrop && <Section title="Artwork Backdrop" footer={<Footer>{backdropStyleNote(backdropStyle.blur)}</Footer>}>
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
    {nativeVisualizer() && <Section title="Visualizer" footer={<Footer>Tap the waveform in Now Playing to open the visualizer. With Landscape on, turning your device sideways opens it automatically.</Footer>}>
      <Toggle isOn={visualizer.backdrop} onIsOnChange={backdrop => setVisualizerSettings({ backdrop })} modifiers={toggle}>
        <Text>Liquid Background</Text>
      </Toggle>
      <Toggle isOn={visualizer.landscape} onIsOnChange={landscape => setVisualizerSettings({ landscape })} modifiers={toggle}>
        <Text>Landscape</Text>
      </Toggle>
    </Section>}
    {outputButtonActionsAvailable() && <Section title={outputButtonSectionTitle} footer={<Footer>{outputButtonNote(device)}</Footer>}>
      <SheetPickerRow label={outputButtonTapLabel} value={outputButtonActions.tap} options={outputButtonActionOptions}
        onChange={tap => setOutputButtonActions({ tap })} />
      <SheetPickerRow label={outputButtonLongPressLabel} value={outputButtonActions.longPress} options={outputButtonActionOptions}
        onChange={longPress => setOutputButtonActions({ longPress })} />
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
  </SheetPage>;
}

/** Scrobbling, pushed from Settings: ListenBrainz and Last.fm connections. */
export function ScrobblingPage({ onClose }: { onClose?: () => void }) {
  const colors = useColors();
  const { state } = useAccount();
  const screen = useSettingsScreen();
  const lastFm = screen.lastFm;
  if (state.status === 'signedIn' && state.server.external) return null;
  const loaded = screen.scrobblingLoaded || Boolean(screen.listenBrainz || lastFm);
  const anyVisible = Boolean(screen.listenBrainz || lastFm?.available || (lastFm && !lastFm.available && screen.isAdmin));
  return <SheetPage title="Scrobbling" onClose={onClose}>
    {screen.scrobblingFailure && !loaded && <LoadFailure title="Couldn’t load scrobbling" failure={screen.scrobblingFailure} />}
    {!loaded && !screen.scrobblingFailure && <Section modifiers={clearRow}><HStack><Spacer /><ProgressView /><Spacer /></HStack></Section>}
    {loaded && !anyVisible && <Section><Footer>No scrobbling services are set up on this server.</Footer></Section>}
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
  </SheetPage>;
}

/** Privacy, pushed from Settings: listening activity and Subsonic now playing sharing. */
export function PrivacyPage({ onClose }: { onClose?: () => void }) {
  const colors = useColors();
  const { state } = useAccount();
  const screen = useSettingsScreen();
  const { settings } = screen;
  const toggle = [tint(colors.accent)];
  if (state.status === 'signedIn' && state.server.external) return null;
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
  const detail = <Text modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(warning ? colors.danger : colors.muted)]}>{scrobbleDetail(service)}</Text>;
  if (!service.connected) return <VStack alignment="leading" spacing={2}><Text>Status</Text>{detail}</VStack>;
  return <Toggle isOn={enabled} onIsOnChange={onToggle} modifiers={[tint(colors.accent), accessibilityLabel(`Scrobble to ${serviceNames[service.target]}`)]}>
    <Text>Scrobbling</Text>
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
