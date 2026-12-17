import { Column, Row, Slider as ComposeSlider, Text as ComposeText } from '@expo/ui/jetpack-compose';
import { fillMaxWidth, padding, semantics, weight, width } from '@expo/ui/jetpack-compose/modifiers';
import type { ScrobbleService } from '@squirmy/contracts';
import { useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { closeSheet } from '../closeSheet';
import { isAccessibilitySize } from '../fontScale';
import { Button, ButtonGroup, ListItem, M3Host, SectionHeader, TextField, fonts, gutter, haptics, list, useM3Colors } from '../material';
import { useCrossfadeAvailable, useEqualizerAvailable, useNormalizationBoosts } from '../playback';
import { crossfadeNote, crossfadeOptions, smartTransitionsLabel } from '../player/engine/crossfade';
import {
  automaticPreamp, clampGain, customEqualizerNote, equalizerBands, equalizerNote, equalizerChoices, chooseEqualizer, equalizerRangeDb, formatGain,
  maxPreampDb, type EqualizerSetting,
} from '../player/engine/equalizer';
import { useCrossfadeSetting, useEqualizerSetting, useSmartTransitionsSetting } from '../player/engine/output';
import { setShowTransportModes, transportModesLabel, transportModesSupporting, useShowTransportModes } from '../player/transportModes';
import { audioFormatRules, audioFormatSummary } from '../audioFormats';
import { StorageSection } from '../streamingCache/StorageSection';
import { useAccount } from './AccountProvider';
import { AndroidAutoEqSheet } from './AndroidAutoEqSheet';
import { PasskeysSection } from './PasskeysSection';
import { serviceNames } from './scrobbling';
import { ActionItem, ChoiceItem, Note, SectionLoading, SettingsPage, SettingsSection, SwitchItem } from './SettingsList';
import {
  adaptiveQualityLabel, explicitLabel, lastFmAdminNote, normalizationNote, normalizationOptions, normalizationTarget, openListenBrainzSettings,
  qualityNote, qualityOptions, ratingsLabel, scrobbleDetail, scrobbleFooter, shareActivityLabel, targetNote, targetOptions, useSettingsScreen,
} from './settings';

/**
 * Android's inline copy: a row's supporting text says what the setting does in one line, as
 * Android's own settings do, and what needs more says it under its group. The fuller wording
 * in `settings.ts` stays iOS's, and the choice dialogs' (which explain a value) are shared.
 */
const copy = {
  smartTransitions: 'Fits each crossfade to how the songs end',
  adaptiveQuality: 'Lowers quality while playback keeps buffering',
  serverMusic: { label: 'Include all server music', supporting: 'Adds every album on this server to your library' },
  libraryFooter: 'Your library is what you heart and what you upload. Everything on this server is on Home either way.',
  ratings: 'Rate songs from 1 to 5 stars in their menus',
  explicit: 'Off grays out explicit songs and plays clean versions',
  explicitRestricted: 'Turned off for your account by an admin',
  shareActivity: 'Others on this server see what you play',
  shareNowPlaying: { label: 'Share your current song', supporting: 'With other users, in Subsonic apps' },
};

const deleteAccountNote = 'Deletes your likes, playlists, listening history and settings on this server, and signs you out everywhere.';

/**
 * Settings on Android: a full-screen page of grouped sections, as Android's own settings are.
 * A value opens a radio dialog that explains it, a boolean is a switch, the custom equalizer is
 * a column of sliders, and Audio format (the account's order of formats) a page of its own.
 * Queue Headers is an iOS setting (it tries iOS 26's scroll edge), so it is not offered here.
 */
export function SettingsScreen() {
  const router = useRouter();
  const { state } = useAccount();
  const screen = useSettingsScreen();
  const { settings, update } = screen;
  const external = state.status === 'signedIn' ? state.server.external : undefined;
  const isExternal = Boolean(external);
  const showRatings = !isExternal || external?.kind === 'subsonic' || external?.kind === 'plex';
  const lastFm = screen.lastFm;
  const boosts = useNormalizationBoosts();
  const equalizerAvailable = useEqualizerAvailable();
  const [showAutoEq, setShowAutoEq] = useState(false);
  const [equalizer, setEqualizer] = useEqualizerSetting();
  const crossfadeAvailable = useCrossfadeAvailable();
  const [crossfade, setCrossfade] = useCrossfadeSetting();
  // Beside a crossfade that is on, which they shape.
  const smartAvailable = crossfadeAvailable && crossfade > 0;
  const [smartTransitions, setSmartTransitions] = useSmartTransitionsSetting();
  const showTransportModes = useShowTransportModes();

  return <SettingsPage title="Settings" onBack={() => closeSheet(router)}>
    {settings ? <>
      <SettingsSection title="Playback" error={screen.errors.playback}>
        {/* The account's order of formats, first one named, each fetched on demand or not: on its own page. */}
        {!isExternal && <ListItem headline="Audio format" supporting={audioFormatSummary(audioFormatRules(settings))}
          accessibilityLabel={`Audio format, ${audioFormatSummary(audioFormatRules(settings))}`} onPress={() => router.push('/audio-format')} />}
        <ChoiceItem headline="Volume normalization" value={settings.normalization} options={normalizationOptions}
          note={normalizationNote(boosts)} onChange={normalization => update({ normalization })} />
        {/* Only normalization has a target: with it off, songs play as they are. */}
        {settings.normalization !== 'off' && <ChoiceItem headline="Target loudness" value={normalizationTarget(settings)} options={targetOptions}
          note={targetNote(boosts)} onChange={target => update({ normalizationTarget: target })} />}
        {/* The selected profile stays on this device. Its curve follows the account. */}
        {equalizerAvailable && <ChoiceItem headline="Equalizer" value={equalizer.profileId ?? equalizer.preset} options={equalizerChoices(settings.equalizerProfiles)} note={equalizerNote}
          onChange={value => setEqualizer(chooseEqualizer(equalizer, value))} />}
        {equalizerAvailable && <ActionItem headline="AutoEq headphone presets" icon="headphones" supporting="Find headphones or paste Equalizer APO text"
          onPress={() => setShowAutoEq(true)} />}
        {crossfadeAvailable && <ChoiceItem headline="Crossfade" value={crossfade} options={crossfadeOptions} note={crossfadeNote} onChange={setCrossfade} stops />}
        {smartAvailable && <SwitchItem headline={smartTransitionsLabel} supporting={copy.smartTransitions}
          value={smartTransitions} onChange={setSmartTransitions} />}
        <SwitchItem headline={transportModesLabel} supporting={transportModesSupporting}
          value={showTransportModes} onChange={setShowTransportModes} />
      </SettingsSection>
      {equalizerAvailable && showAutoEq && <AndroidAutoEqSheet onClose={() => setShowAutoEq(false)} />}
      {equalizerAvailable && equalizer.preset === 'custom' && <CustomEqualizer setting={equalizer} onChange={setEqualizer} />}
      <SettingsSection title="Streaming quality">
        <ChoiceItem headline="Wi-Fi" value={settings.qualityWifi} options={qualityOptions} note={qualityNote}
          onChange={qualityWifi => update({ qualityWifi })} />
        <ChoiceItem headline="Mobile data" value={settings.qualityCellular} options={qualityOptions} note={qualityNote}
          onChange={qualityCellular => update({ qualityCellular })} />
        <SwitchItem headline={adaptiveQualityLabel} supporting={copy.adaptiveQuality} value={settings.adaptiveQuality}
          onChange={adaptiveQuality => update({ adaptiveQuality })} />
      </SettingsSection>
      {showRatings && <SettingsSection title="Library" error={screen.errors.library} footer={isExternal ? null : copy.libraryFooter}>
        {!isExternal && <SwitchItem headline={copy.serverMusic.label} supporting={copy.serverMusic.supporting} value={settings.libraryIncludesServerMusic}
          onChange={screen.setLibraryIncludesServerMusic} />}
        <SwitchItem headline={ratingsLabel} supporting={external?.kind === 'plex' ? 'Plex treats four or five stars as a favorite. Removing the heart clears the rating.' : copy.ratings} value={settings.showRatings ?? false} onChange={screen.setShowRatings} />
        {/* Shown off and inert while an admin keeps explicit content off for the account. */}
        {!isExternal && <SwitchItem headline={explicitLabel} supporting={screen.explicitRestricted ? copy.explicitRestricted : copy.explicit}
          value={screen.allowExplicit} disabled={screen.explicitRestricted} onChange={screen.setAllowExplicit} />}
      </SettingsSection>}
    </> : screen.settingsFailure
      ? <SettingsSection title="Settings" error={screen.settingsFailure.description}>
        {screen.settingsFailure.retry && <ActionItem headline="Try again" icon="arrow.clockwise" onPress={screen.settingsFailure.retry} />}
      </SettingsSection>
      : <SectionLoading label="Loading settings" />}
    {!isExternal && <PasskeysSection />}
    <StorageSection />
    {settings && !isExternal && <SettingsSection title="Privacy" error={screen.errors.privacy}>
      <SwitchItem headline={shareActivityLabel} supporting={copy.shareActivity} value={settings.shareActivity} onChange={screen.setShareActivity} />
      <SwitchItem headline={copy.shareNowPlaying.label} supporting={copy.shareNowPlaying.supporting} value={settings.shareNowPlaying ?? false}
        onChange={screen.setShareNowPlaying} />
    </SettingsSection>}
    {!isExternal && <>
      {/* Settings' own failure says it already; the connections have one only when they fail alone. */}
      {screen.scrobblingFailure && !screen.settingsFailure && <SettingsSection title="Scrobbling" error={screen.scrobblingFailure.description}>
        {screen.scrobblingFailure.retry && <ActionItem headline="Try again" icon="arrow.clockwise" onPress={screen.scrobblingFailure.retry} />}
      </SettingsSection>}
      {screen.listenBrainz && <ListenBrainzSection service={screen.listenBrainz} enabled={screen.scrobbleEnabled(screen.listenBrainz)}
        busy={screen.connectingListenBrainz} error={screen.errors.listenbrainz} onConnect={screen.connectListenBrainz}
        onToggle={enabled => screen.setScrobbling('listenbrainz', enabled)} onDisconnect={() => screen.disconnect('listenbrainz')} />}
      {/* Without the server's Last.fm key there is nothing to connect; only an admin can add one. */}
      {lastFm?.available && <SettingsSection title="Last.fm" footer={scrobbleFooter(lastFm, screen.scrobbleEnabled(lastFm))} error={screen.errors.lastfm}>
        <ServiceStatus service={lastFm} enabled={screen.scrobbleEnabled(lastFm)} onToggle={enabled => screen.setScrobbling('lastfm', enabled)} />
        {lastFm.connected && !lastFm.needsAttention
          ? <ActionItem headline="Disconnect" icon="xmark" destructive onPress={() => screen.disconnect('lastfm')} />
          : <ActionItem headline={lastFm.connected ? 'Connect again' : 'Connect'} icon="arrow.up.forward.square" onPress={screen.connectLastFm} />}
      </SettingsSection>}
      {lastFm && !lastFm.available && screen.isAdmin && <SettingsSection title="Last.fm" footer={lastFmAdminNote} />}
    </>}
    {!isExternal && <SettingsSection title="Account" footer={deleteAccountNote}>
      <ActionItem headline="Delete account…" icon="trash" destructive onPress={() => router.push('/delete-account')} />
    </SettingsSection>}
  </SettingsPage>;
}

/**
 * The custom curve: a slider for each band, its frequency at the start and its gain at the end,
 * and the preamp, automatic until it is moved. One Compose host holds every slider, so the page
 * mounts one native view for them, not eleven. Each move plays at once.
 */
function CustomEqualizer({ setting, onChange }: { setting: EqualizerSetting; onChange: (setting: EqualizerSetting) => void }) {
  const colors = useM3Colors();
  const { fontScale } = useWindowDimensions();
  const stacked = isAccessibilitySize(fontScale);
  const { bandsDb, preampDb } = setting.custom;
  // Read by the sliders' callbacks, which can run before this renders the last change.
  const latest = useRef(setting);
  latest.current = setting;
  const change = (custom: Partial<EqualizerSetting['custom']>) => {
    const next = { ...latest.current, custom: { ...latest.current.custom, ...custom } };
    latest.current = next;
    onChange(next);
  };
  const automatic = automaticPreamp(bandsDb);
  const untouched = preampDb === null && bandsDb.every(gain => gain === 0);
  const rows = [
    ...equalizerBands.map((band, index) => ({
      key: band.label, label: band.label, spoken: band.spoken, value: bandsDb[index], max: equalizerRangeDb, note: null as string | null,
      set: (gain: number) => change({ bandsDb: latest.current.custom.bandsDb.map((old, at) => at === index ? gain : old) }),
    })),
    {
      key: 'preamp', label: 'Preamp', spoken: 'Preamp', value: preampDb ?? automatic, max: maxPreampDb, note: preampDb === null ? 'Automatic' : null,
      set: (gain: number) => change({ preampDb: Math.min(maxPreampDb, gain) }),
    },
  ];
  const text = { fontFamily: fonts.text, fontSize: 14, lineHeight: 20 } as const;
  return <View style={styles.section}>
    <SectionHeader variant="list" title="Custom equalizer" />
    <View style={[styles.bands, { backgroundColor: colors.surfaceContainer }]}>
      <M3Host matchContents={{ vertical: true }} style={styles.bandsHost}>
        <Column modifiers={[fillMaxWidth(), padding(16, 8, 16, 8)]}>
          {rows.map(row => {
            const shown = formatGain(row.value);
            const label = <Column modifiers={stacked ? [] : [width(72)]}>
              <ComposeText color={colors.onSurface} style={text}>{row.label}</ComposeText>
              {row.note ? <ComposeText color={colors.onSurfaceVariant} style={{ ...text, fontSize: 12, lineHeight: 16 }}>{row.note}</ComposeText> : null}
            </Column>;
            const gain = <ComposeText color={colors.onSurfaceVariant} style={{ ...text, textAlign: 'right' }}
              modifiers={stacked ? [] : [width(64)]}>{shown}</ComposeText>;
            const slider = <ComposeSlider value={row.value} min={-equalizerRangeDb} max={row.max}
              modifiers={[...stacked ? [fillMaxWidth()] : [weight(1)], semantics({ contentDescription: `${row.spoken}, ${row.note ? `${row.note}, ` : ''}${shown.replace('−', 'minus ')}` })]}
              onValueChange={raw => {
                const next = clampGain(Math.round(raw * 2) / 2);
                if (next === row.value) return;
                // A tick as a band crosses flat, the one detent worth feeling.
                if (next === 0 || Math.sign(next) !== Math.sign(row.value)) haptics.segmentTick();
                row.set(next);
              }} />;
            return stacked
              ? <Column key={row.key} modifiers={[fillMaxWidth(), padding(0, 4, 0, 4)]}>
                <Row modifiers={[fillMaxWidth()]} horizontalArrangement="spaceBetween">{label}{gain}</Row>
                {slider}
              </Column>
              : <Row key={row.key} verticalAlignment="center" horizontalArrangement={{ spacedBy: 8 }} modifiers={[fillMaxWidth()]}>
                {label}{slider}{gain}
              </Row>;
          })}
        </Column>
      </M3Host>
      <ButtonGroup style={styles.equalizerButtons}>
        {preampDb !== null && <Button label="Automatic preamp" variant="tonal" onPress={() => change({ preampDb: null })} />}
        <Button label="Reset" variant="outlined" disabled={untouched} onPress={() => change({ bandsDb: bandsDb.map(() => 0), preampDb: null })} />
      </ButtonGroup>
    </View>
    <Note>{customEqualizerNote}</Note>
  </View>;
}

/**
 * Who a service is connected as, or what is wrong. While connected it is the service's switch,
 * as on the web: off, plays are kept from the service without disconnecting it.
 */
function ServiceStatus({ service, enabled, onToggle, segment }: {
  service: ScrobbleService; enabled: boolean; onToggle: (enabled: boolean) => void; segment?: { first: boolean; last: boolean };
}) {
  const colors = useM3Colors();
  const warning = service.needsAttention || Boolean(service.lastError);
  const detail = scrobbleDetail(service);
  if (!service.connected) {
    return <ListItem headline="Scrobbling" supporting={detail} supportingLines={0} segment={segment}
      supportingColor={warning ? colors.error : undefined} />;
  }
  return <SwitchItem headline={`Scrobble to ${serviceNames[service.target]}`} supporting={detail} value={enabled} onChange={onToggle} segment={segment} />;
}

function ListenBrainzSection({ service, enabled, busy, error, onConnect, onToggle, onDisconnect }: {
  service: ScrobbleService; enabled: boolean; busy: boolean; error?: string;
  onConnect: (token: string) => void; onToggle: (enabled: boolean) => void; onDisconnect: () => void;
}) {
  const connected = service.connected && !service.needsAttention;
  return <SettingsSection title="ListenBrainz" footer={connected ? scrobbleFooter(service, enabled) : null} error={connected ? error : null}>
    <ServiceStatus service={service} enabled={enabled} onToggle={onToggle} />
    {connected
      ? <ActionItem headline="Disconnect" icon="xmark" destructive onPress={onDisconnect} />
      : <ActionItem headline="Get your token" supporting="From your ListenBrainz settings page" icon="arrow.up.forward.square"
        onPress={openListenBrainzSettings} />}
    {!connected && <TokenItem busy={busy} error={error} supporting={scrobbleFooter(service, enabled)} onConnect={onConnect} />}
  </SettingsSection>;
}

/**
 * The user token and Connect, as the ListenBrainz group's last segment (as a passkey's rename
 * is in its group), so the form sits in the section's rhythm rather than floating under it.
 */
function TokenItem({ busy, error, supporting, onConnect, segment }: {
  busy: boolean; error?: string; supporting: string | null; onConnect: (token: string) => void;
  segment?: { first: boolean; last: boolean };
}) {
  const colors = useM3Colors();
  const [token, setToken] = useState('');
  const connect = () => { if (token.trim() && !busy) onConnect(token.trim()); };
  const outer = list.segmentOuter;
  const inner = list.segmentInner;
  return <View style={[styles.token, {
    backgroundColor: colors.surfaceContainer,
    borderTopLeftRadius: segment?.first ? outer : inner, borderTopRightRadius: segment?.first ? outer : inner,
    borderBottomLeftRadius: segment?.last ? outer : inner, borderBottomRightRadius: segment?.last ? outer : inner,
  }]}>
    <TextField label="User token" value={token} onChangeText={setToken} autoCapitalize="none" autoCorrect={false}
      accessibilityLabel="ListenBrainz user token" error={Boolean(error)} returnKeyType="done" onSubmitEditing={connect}
      supportingText={error ?? supporting} />
    <Button label={busy ? 'Connecting…' : 'Connect'} variant="tonal" disabled={!token.trim() || busy} onPress={connect} style={styles.connect} />
  </View>;
}

const styles = StyleSheet.create({
  section: { paddingBottom: 8 },
  bands: { marginHorizontal: gutter, borderRadius: 16, overflow: 'hidden', paddingBottom: 12 },
  bandsHost: { alignSelf: 'stretch' },
  equalizerButtons: { paddingHorizontal: 16, paddingTop: 4 },
  token: { padding: list.padding, gap: 12 },
  connect: { alignSelf: 'flex-end' },
});
