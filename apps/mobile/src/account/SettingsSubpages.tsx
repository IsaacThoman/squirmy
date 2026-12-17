import { Column, Row, Slider as ComposeSlider, Text as ComposeText } from '@expo/ui/jetpack-compose';
import { fillMaxWidth, padding, semantics, weight, width } from '@expo/ui/jetpack-compose/modifiers';
import type { ScrobbleService } from '@squirmy/contracts';
import { useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { closeSheet } from '../closeSheet';
import { sentenceCase } from '../dialogButtons';
import { isAccessibilitySize } from '../fontScale';
import { Button, ButtonGroup, ListItem, M3Host, SectionHeader, TextField, fonts, gutter, haptics, list, useM3Colors } from '../material';
import { useNormalizationBoosts } from '../playback';
import { crossfadeNote, crossfadeOptions, smartTransitionsLabel } from '../player/engine/crossfade';
import {
  automaticPreamp, chooseEqualizer, clampGain, customEqualizerNote, equalizerBands, equalizerNote, equalizerOptions, equalizerRangeDb,
  formatGain, maxPreampDb, type EqualizerSetting,
} from '../player/engine/equalizer';
import { useEqualizerState } from '../player/engine/equalizerStore';
import { useCrossfadeSetting, useEqualizerSetting, useSmartTransitionsSetting } from '../player/engine/output';
import { StorageSection } from '../streamingCache/StorageSection';
import { useAccount } from './AccountProvider';
import { PasskeysSection } from './PasskeysSection';
import { serviceNames } from './scrobbling';
import { ActionItem, ChoiceItem, Note, SectionLoading, SelectItem, SettingsPage, SettingsSection, SwitchItem } from './SettingsList';
import {
  adaptiveQualityLabel, explicitLabel, lastFmAdminNote, normalizationModeNote, normalizationOptions, normalizationTarget,
  openListenBrainzSettings, qualityNote, qualityOptions, ratingsLabel, scrobbleDetail, scrobbleFooter, shareActivityLabel,
  targetLoudnessNote, targetOptions, useSettingsScreen,
} from './settings';

/**
 * Android's inline copy: a row's supporting text says what the setting does in one line, as
 * Android's own settings do, and what needs more says it under its group.
 */
const androidCopy = {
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

/** Settings → Streaming quality on Android: Wi-Fi, Mobile data and Adaptive quality. */
export function StreamingQualityScreen() {
  const router = useRouter();
  const screen = useSettingsScreen();
  const { settings, update } = screen;
  return <SettingsPage title="Streaming quality" onBack={() => closeSheet(router)}>
    {settings ? <>
      <SettingsSection title="Quality">
        <ChoiceItem headline="Wi-Fi" value={settings.qualityWifi} options={qualityOptions} note={qualityNote}
          onChange={qualityWifi => update({ qualityWifi })} />
        <ChoiceItem headline="Mobile data" value={settings.qualityCellular} options={qualityOptions} note={qualityNote}
          onChange={qualityCellular => update({ qualityCellular })} />
      </SettingsSection>
      <SettingsSection>
        <SwitchItem headline={adaptiveQualityLabel} supporting={androidCopy.adaptiveQuality} value={settings.adaptiveQuality}
          onChange={adaptiveQuality => update({ adaptiveQuality })} />
      </SettingsSection>
      {screen.errors.playback && <SettingsSection error={screen.errors.playback} />}
    </> : screen.settingsFailure
      ? <SettingsSection error={screen.settingsFailure.description}>
        {screen.settingsFailure.retry && <ActionItem headline="Try again" icon="arrow.clockwise" onPress={screen.settingsFailure.retry} />}
      </SettingsSection>
      : <SectionLoading label="Loading settings" />}
  </SettingsPage>;
}

/** Settings → Volume normalization on Android: direct selection for mode and target loudness. */
export function NormalizationScreen() {
  const router = useRouter();
  const screen = useSettingsScreen();
  const { settings, update } = screen;
  const boosts = useNormalizationBoosts();
  return <SettingsPage title="Volume normalization" onBack={() => closeSheet(router)}>
    {settings ? <>
      <SettingsSection title="Mode" footer={normalizationModeNote}>
        {normalizationOptions.map(option => <SelectItem key={option.value} headline={option.label}
          selected={settings.normalization === option.value}
          onPress={() => update({ normalization: option.value })} />)}
      </SettingsSection>
      {settings.normalization !== 'off' && <SettingsSection title="Target loudness" footer={targetLoudnessNote(boosts)}>
        {targetOptions.map(option => <SelectItem key={option.value} headline={option.label}
          selected={normalizationTarget(settings) === option.value}
          onPress={() => update({ normalizationTarget: option.value })} />)}
      </SettingsSection>}
      {screen.errors.playback && <SettingsSection error={screen.errors.playback} />}
    </> : screen.settingsFailure
      ? <SettingsSection error={screen.settingsFailure.description}>
        {screen.settingsFailure.retry && <ActionItem headline="Try again" icon="arrow.clockwise" onPress={screen.settingsFailure.retry} />}
      </SettingsSection>
      : <SectionLoading label="Loading settings" />}
  </SettingsPage>;
}

/**
 * Settings → Equalizer on Android: built-in presets, custom curve sliders immediately below Custom,
 * and synced user profiles (kept verbatim without sentence-casing).
 */
export function EqualizerScreen() {
  const router = useRouter();
  const screen = useSettingsScreen();
  const [equalizer, setEqualizer] = useEqualizerSetting();
  const eqState = useEqualizerState();
  const profiles = screen.settings?.equalizerProfiles ?? eqState.profiles;
  const active = equalizer.profileId ?? equalizer.preset;
  return <SettingsPage title="Equalizer" onBack={() => closeSheet(router)}>
    <SettingsSection title="Presets" footer={equalizerNote}>
      {equalizerOptions.map(option => <SelectItem key={option.value} headline={option.label}
        selected={active === option.value}
        onPress={() => setEqualizer(chooseEqualizer(equalizer, option.value))} />)}
    </SettingsSection>
    {equalizer.preset === 'custom' && !equalizer.profileId && <CustomEqualizer setting={equalizer} onChange={setEqualizer} />}
    {profiles.length > 0 && <SettingsSection title="My profiles">
      {profiles.map(profile => <SelectItem key={profile.id} headline={profile.name} preserveCase
        selected={active === profile.id}
        onPress={() => setEqualizer(chooseEqualizer(equalizer, profile.id))} />)}
    </SettingsSection>}
  </SettingsPage>;
}

/**
 * Settings → Crossfade on Android: the stepped Expressive slider directly on the page (no extra
 * dialog tap), followed by Smart transitions once Crossfade is on.
 */
export function CrossfadeScreen() {
  const router = useRouter();
  const colors = useM3Colors();
  const [crossfade, setCrossfade] = useCrossfadeSetting();
  const [smartTransitions, setSmartTransitions] = useSmartTransitionsSetting();
  const index = Math.max(0, crossfadeOptions.findIndex(option => option.value === crossfade));
  const last = crossfadeOptions.length - 1;
  const current = sentenceCase(crossfadeOptions[index].label);
  const labelStyle = { fontFamily: fonts.text, fontSize: 14, lineHeight: 20 } as const;
  return <SettingsPage title="Crossfade" onBack={() => closeSheet(router)}>
    <View style={styles.section}>
      <SectionHeader variant="list" title="Length" />
      <View style={[styles.bands, styles.crossfadeCard, { backgroundColor: colors.surfaceContainer }]}>
        <M3Host matchContents={{ vertical: true }} style={styles.bandsHost}>
          <Column modifiers={[fillMaxWidth(), padding(16, 16, 16, 12)]}>
            <ComposeText color={colors.onSurface} style={{ fontFamily: fonts.text, fontSize: 32, lineHeight: 40, textAlign: 'center' }}
              modifiers={[fillMaxWidth()]}>{current}</ComposeText>
            <ComposeSlider value={index} min={0} max={last} steps={Math.max(0, last - 1)}
              modifiers={[fillMaxWidth(), padding(0, 8, 0, 0), semantics({ contentDescription: `Crossfade length, ${current}` })]}
              onValueChange={raw => {
                const step = Math.round(raw);
                if (step === index) return;
                haptics.segmentTick();
                setCrossfade(crossfadeOptions[step].value);
              }} />
            <Row horizontalArrangement="spaceBetween" modifiers={[fillMaxWidth()]}>
              <ComposeText color={colors.onSurfaceVariant} style={labelStyle}>{sentenceCase(crossfadeOptions[0].label)}</ComposeText>
              <ComposeText color={colors.onSurfaceVariant} style={labelStyle}>{sentenceCase(crossfadeOptions[last].label)}</ComposeText>
            </Row>
          </Column>
        </M3Host>
      </View>
      <Note>{crossfadeNote}</Note>
    </View>
    {crossfade > 0 && <SettingsSection>
      <SwitchItem headline={smartTransitionsLabel} supporting={androidCopy.smartTransitions}
        value={smartTransitions} onChange={setSmartTransitions} />
    </SettingsSection>}
  </SettingsPage>;
}

/** Settings → Library on Android (Squirmy): server music, star ratings and explicit content. */
export function LibrarySettingsScreen() {
  const router = useRouter();
  const { state } = useAccount();
  const screen = useSettingsScreen();
  const { settings } = screen;
  const isExternal = state.status === 'signedIn' && Boolean(state.server.external);
  if (isExternal) return null;
  return <SettingsPage title="Library" onBack={() => closeSheet(router)}>
    {settings ? <SettingsSection error={screen.errors.library} footer={androidCopy.libraryFooter}>
      <SwitchItem headline={androidCopy.serverMusic.label} supporting={androidCopy.serverMusic.supporting}
        value={settings.libraryIncludesServerMusic} onChange={screen.setLibraryIncludesServerMusic} />
      <SwitchItem headline={ratingsLabel} supporting={androidCopy.ratings}
        value={settings.showRatings ?? false} onChange={screen.setShowRatings} />
      {/* Shown off and inert while an admin keeps explicit content off for the account. */}
      <SwitchItem headline={explicitLabel} supporting={screen.explicitRestricted ? androidCopy.explicitRestricted : androidCopy.explicit}
        value={screen.allowExplicit} disabled={screen.explicitRestricted} onChange={screen.setAllowExplicit} />
    </SettingsSection> : screen.settingsFailure
      ? <SettingsSection error={screen.settingsFailure.description}>
        {screen.settingsFailure.retry && <ActionItem headline="Try again" icon="arrow.clockwise" onPress={screen.settingsFailure.retry} />}
      </SettingsSection>
      : <SectionLoading label="Loading settings" />}
  </SettingsPage>;
}

/** Settings → Privacy on Android (Squirmy): Listening Activity and Subsonic Now Playing sharing. */
export function PrivacyScreen() {
  const router = useRouter();
  const { state } = useAccount();
  const screen = useSettingsScreen();
  const { settings } = screen;
  const isExternal = state.status === 'signedIn' && Boolean(state.server.external);
  if (isExternal) return null;
  return <SettingsPage title="Privacy" onBack={() => closeSheet(router)}>
    {settings ? <SettingsSection error={screen.errors.privacy}>
      <SwitchItem headline={shareActivityLabel} supporting={androidCopy.shareActivity} value={settings.shareActivity} onChange={screen.setShareActivity} />
      <SwitchItem headline={androidCopy.shareNowPlaying.label} supporting={androidCopy.shareNowPlaying.supporting}
        value={settings.shareNowPlaying ?? false} onChange={screen.setShareNowPlaying} />
    </SettingsSection> : screen.settingsFailure
      ? <SettingsSection error={screen.settingsFailure.description}>
        {screen.settingsFailure.retry && <ActionItem headline="Try again" icon="arrow.clockwise" onPress={screen.settingsFailure.retry} />}
      </SettingsSection>
      : <SectionLoading label="Loading settings" />}
  </SettingsPage>;
}

/** Settings → Scrobbling on Android (Squirmy): ListenBrainz and Last.fm connections. */
export function ScrobblingScreen() {
  const router = useRouter();
  const { state } = useAccount();
  const screen = useSettingsScreen();
  const isExternal = state.status === 'signedIn' && Boolean(state.server.external);
  if (isExternal) return null;
  const lastFm = screen.lastFm;
  const failure = screen.scrobblingFailure ?? (!screen.listenBrainz && !lastFm ? screen.settingsFailure : null);
  const loading = !screen.listenBrainz && !lastFm && !failure;
  return <SettingsPage title="Scrobbling" onBack={() => closeSheet(router)}>
    {failure && <SettingsSection error={failure.description}>
      {failure.retry && <ActionItem headline="Try again" icon="arrow.clockwise" onPress={failure.retry} />}
    </SettingsSection>}
    {loading && <SectionLoading label="Loading scrobbling" />}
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
  </SettingsPage>;
}

/** Settings → Storage on Android: streaming cache and per-account storage breakdown. */
export function StorageScreen() {
  const router = useRouter();
  return <SettingsPage title="Storage" onBack={() => closeSheet(router)}>
    <StorageSection />
  </SettingsPage>;
}

/** Settings → Passkeys on Android (Squirmy): passkeys list, rename, remove and browser link. */
export function PasskeysScreen() {
  const router = useRouter();
  const { state } = useAccount();
  if (state.status === 'signedIn' && state.server.external) return null;
  return <SettingsPage title="Passkeys" onBack={() => closeSheet(router)}>
    <PasskeysSection />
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
  crossfadeCard: { paddingBottom: 4 },
  bandsHost: { alignSelf: 'stretch' },
  equalizerButtons: { paddingHorizontal: 16, paddingTop: 4 },
  token: { padding: list.padding, gap: 12 },
  connect: { alignSelf: 'flex-end' },
});
