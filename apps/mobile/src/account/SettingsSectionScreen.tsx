import { Column, Row, Slider as ComposeSlider, Text as ComposeText } from '@expo/ui/jetpack-compose';
import { fillMaxWidth, padding, semantics, weight, width } from '@expo/ui/jetpack-compose/modifiers';
import type { ScrobbleService } from '@squirmy/contracts';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import {
  backgroundColorAvailable, backgroundColorNote, backgroundPresetsForPlatform, overrideBackdropLabel,
  setBackgroundColor, useBackgroundColor,
} from '../backgroundColor';
import {
  backgroundPresetLabels, hexToHsv, hsvToHex, isCustomBackgroundHex, isDarkColor, normalizeBackgroundHex,
  resolveBackgroundHex,
} from '../backgroundShades';
import { closeSheet } from '../closeSheet';
import { sentenceCase } from '../dialogButtons';
import { isAccessibilitySize } from '../fontScale';
import { Button, ButtonGroup, ListItem, M3Host, SectionHeader, Slider, Text, TextField, fonts, gutter, haptics, list, shape, useM3Colors } from '../material';
import { useSystemAppearance } from '../theme';
import { Icon } from '../ui';
import { useCrossfadeAvailable, useEqualizerAvailable, useNormalizationBoosts } from '../playback';
import { crossfadeOptions, smartTransitionsLabel } from '../player/engine/crossfade';
import {
  automaticPreamp, clampGain, customEqualizerNote, equalizerBands, equalizerChoices, chooseEqualizer, equalizerNote, equalizerRangeDb, formatGain,
  maxPreampDb, type EqualizerSetting,
} from '../player/engine/equalizer';
import { useCrossfadeSetting, useEqualizerSetting, useSmartTransitionsSetting } from '../player/engine/output';
import { StorageSection } from '../streamingCache/StorageSection';
import { useAccount } from './AccountProvider';
import { AndroidAutoEqSheet } from './AndroidAutoEqSheet';
import { AudioFormatScreen } from './AudioFormatScreen';
import { PasskeysSection } from './PasskeysSection';
import { serviceNames } from './scrobbling';
import { ActionItem, ChoiceItem, Note, RadioItem, SectionLoading, SettingsEmpty, SettingsPage, SettingsSection, SwitchItem } from './SettingsList';
import {
  adaptiveQualityLabel, explicitLabel, lastFmAdminNote, normalizationOptions, normalizationTarget, openListenBrainzSettings,
  qualityOptions, ratingsLabel, scrobbleDetail, scrobbleFooter, shareActivityLabel, targetOptions, useSettingsScreen,
} from './settings';

/**
 * Android's inline copy: a row's supporting text says what the setting does in one line, as
 * Android's own settings do, and what needs more says it under its group.
 */
const copy = {
  qualityNote: 'Original uses the source file when supported. High and Data saver reduce data usage.',
  normalizationNote: 'Plays every song at a similar volume; Automatic keeps an album’s own dynamics when played in order.',
  targetNote: 'Loud matches most streaming services; Quiet leaves more room for dynamic range.',
  crossfadeNote: 'Blends consecutive songs, except when playing an album in order.',
  smartTransitions: 'Fits each crossfade to how the songs end',
  adaptiveQuality: 'Lowers quality while playback keeps buffering',
  serverMusic: { label: 'Include all server music', supporting: 'Adds every album on this server to your library' },
  libraryFooter: 'Your library is what you heart and what you upload. Everything on this server is on Home either way.',
  ratings: 'Rate songs from 1 to 5 stars in their menus',
  explicit: 'Turn off to skip explicit songs and play clean versions when available',
  explicitRestricted: 'Turned off for your account by an admin',
  shareActivity: 'Others on this server see what you play',
  shareNowPlaying: { label: 'Now playing in other apps', supporting: 'Other users can see it in Subsonic apps' },
};

/**
 * Focused settings subpages pushed from Settings on Android (`/settings/[section]`).
 * Unavailable or unknown routes render a clean message with a working Back bar instead of a blank screen.
 */
export function SettingsSectionScreen({ section: explicit }: { section?: string } = {}) {
  const params = useLocalSearchParams<{ section?: string }>();
  const section = explicit ?? (Array.isArray(params.section) ? params.section[0] : params.section);
  const { state } = useAccount();
  const external = state.status === 'signedIn' ? state.server.external : undefined;
  const isExternal = Boolean(external);
  const showRatings = !isExternal || external?.kind === 'subsonic' || external?.kind === 'plex';
  const passkeysAvailable = state.status === 'signedIn' && !isExternal && Boolean(state.server.passkeysAvailable);
  const equalizerAvailable = useEqualizerAvailable();
  const crossfadeAvailable = useCrossfadeAvailable();

  switch (section) {
    case 'audio-format': return isExternal ? <UnavailableSettingsScreen /> : <AudioFormatScreen />;
    case 'streaming-quality': return <StreamingQualityScreen />;
    case 'normalization': return <NormalizationScreen />;
    case 'equalizer': return equalizerAvailable ? <EqualizerScreen /> : <UnavailableSettingsScreen />;
    case 'crossfade': return crossfadeAvailable ? <CrossfadeScreen /> : <UnavailableSettingsScreen />;
    case 'library': return showRatings ? <LibrarySettingsScreen /> : <UnavailableSettingsScreen />;
    case 'appearance': return backgroundColorAvailable() ? <AppearanceScreen /> : <UnavailableSettingsScreen />;
    case 'storage': return <StorageSettingsScreen />;
    case 'scrobbling': return isExternal ? <UnavailableSettingsScreen /> : <ScrobblingScreen />;
    case 'privacy': return isExternal ? <UnavailableSettingsScreen /> : <PrivacyScreen />;
    case 'passkeys': return passkeysAvailable ? <PasskeysScreen /> : <UnavailableSettingsScreen />;
    default: return <UnavailableSettingsScreen />;
  }
}

function UnavailableSettingsScreen() {
  const router = useRouter();
  return <SettingsPage title="Settings" onBack={() => closeSheet(router)}>
    <SettingsEmpty fill icon="gearshape" title="Setting unavailable" description="This setting isn’t available for the current account or device." />
  </SettingsPage>;
}

function SettingsLoadState({ failure }: { failure: { description: string; retry: (() => void) | null } | null }) {
  if (failure) {
    return <SettingsSection error={failure.description}>
      {failure.retry && <ActionItem headline="Try again" icon="arrow.clockwise" onPress={failure.retry} />}
    </SettingsSection>;
  }
  return <SectionLoading label="Loading settings" />;
}

function StreamingQualityScreen() {
  const router = useRouter();
  const { settings, settingsFailure, update, errors } = useSettingsScreen();
  return <SettingsPage title="Streaming quality" onBack={() => closeSheet(router)}>
    {settings ? <SettingsSection error={errors.playback} footer={copy.qualityNote}>
      <ChoiceItem headline="Wi-Fi" value={settings.qualityWifi} options={qualityOptions} note={copy.qualityNote}
        onChange={qualityWifi => update({ qualityWifi })} />
      <ChoiceItem headline="Mobile data" value={settings.qualityCellular} options={qualityOptions} note={copy.qualityNote}
        onChange={qualityCellular => update({ qualityCellular })} />
      <SwitchItem headline={adaptiveQualityLabel} supporting={copy.adaptiveQuality} value={settings.adaptiveQuality}
        onChange={adaptiveQuality => update({ adaptiveQuality })} />
    </SettingsSection> : <SettingsLoadState failure={settingsFailure} />}
  </SettingsPage>;
}

function NormalizationScreen() {
  const router = useRouter();
  const { settings, settingsFailure, update, errors } = useSettingsScreen();
  const boosts = useNormalizationBoosts();
  const targetFooter = boosts
    ? `${copy.targetNote} Quiet songs are boosted with a limiter to prevent distortion.`
    : `${copy.targetNote} Loud songs are turned down without boosting quiet ones.`;
  return <SettingsPage title="Volume normalization" onBack={() => closeSheet(router)}>
    {settings ? <>
      <SettingsSection title="Mode" error={errors.playback} footer={copy.normalizationNote}>
        {normalizationOptions.map(option => <RadioItem key={option.value} headline={option.label}
          selected={option.value === settings.normalization} onPress={() => update({ normalization: option.value })} />)}
      </SettingsSection>
      {/* Only normalization has a target: with it off, songs play as they are. */}
      {settings.normalization !== 'off' && <SettingsSection title="Target loudness" footer={targetFooter}>
        {targetOptions.map(option => <RadioItem key={option.value} headline={option.label}
          selected={option.value === normalizationTarget(settings)} onPress={() => update({ normalizationTarget: option.value })} />)}
      </SettingsSection>}
    </> : <SettingsLoadState failure={settingsFailure} />}
  </SettingsPage>;
}

function EqualizerScreen() {
  const router = useRouter();
  const { settings } = useSettingsScreen();
  const [showAutoEq, setShowAutoEq] = useState(false);
  const [equalizer, setEqualizer] = useEqualizerSetting();
  return <SettingsPage title="Equalizer" onBack={() => closeSheet(router)}>
    <SettingsSection>
      {/* The selected profile stays on this device. Its curve follows the account. */}
      <ChoiceItem headline="Preset" value={equalizer.profileId ?? equalizer.preset} options={equalizerChoices(settings?.equalizerProfiles)} note={equalizerNote}
        onChange={value => setEqualizer(chooseEqualizer(equalizer, value))} />
      <ActionItem headline="AutoEq headphone presets" icon="headphones" supporting="Find headphones or paste Equalizer APO text"
        onPress={() => setShowAutoEq(true)} />
    </SettingsSection>
    {showAutoEq && <AndroidAutoEqSheet onClose={() => setShowAutoEq(false)} />}
    {equalizer.preset === 'custom' && <CustomEqualizer setting={equalizer} onChange={setEqualizer} />}
  </SettingsPage>;
}

function CrossfadeScreen() {
  const router = useRouter();
  const colors = useM3Colors();
  const [crossfade, setCrossfade] = useCrossfadeSetting();
  const [smartTransitions, setSmartTransitions] = useSmartTransitionsSetting();
  const index = Math.max(0, crossfadeOptions.findIndex(option => option.value === crossfade));
  const current = sentenceCase(crossfadeOptions[index]?.label ?? 'Off');
  return <SettingsPage title="Crossfade" onBack={() => closeSheet(router)}>
    <View style={styles.section}>
      <View style={[styles.sliderCard, { backgroundColor: colors.surfaceContainer }]}>
        <View style={styles.sliderHeader}>
          <Text variant="bodyLarge">Duration</Text>
          <Text variant="titleMediumEmphasized" color={colors.primary}>{current}</Text>
        </View>
        <Slider value={index} min={0} max={crossfadeOptions.length - 1} steps={Math.max(0, crossfadeOptions.length - 2)}
          accessibilityLabel="Crossfade duration" valueDescription={current}
          onValueChange={raw => {
            const next = crossfadeOptions[Math.round(raw)]?.value;
            if (next !== undefined && next !== crossfade) setCrossfade(next);
          }} />
      </View>
      <Note>{copy.crossfadeNote}</Note>
    </View>
    {/* Beside a crossfade that is on, which they shape. */}
    {crossfade > 0 && <SettingsSection>
      <SwitchItem headline={smartTransitionsLabel} supporting={copy.smartTransitions}
        value={smartTransitions} onChange={setSmartTransitions} />
    </SettingsSection>}
  </SettingsPage>;
}

function LibrarySettingsScreen() {
  const router = useRouter();
  const { state } = useAccount();
  const screen = useSettingsScreen();
  const { settings } = screen;
  const external = state.status === 'signedIn' ? state.server.external : undefined;
  const isExternal = Boolean(external);
  return <SettingsPage title="Library" onBack={() => closeSheet(router)}>
    {settings ? <SettingsSection error={screen.errors.library} footer={isExternal ? null : copy.libraryFooter}>
      {!isExternal && <SwitchItem headline={copy.serverMusic.label} supporting={copy.serverMusic.supporting} value={settings.libraryIncludesServerMusic}
        onChange={screen.setLibraryIncludesServerMusic} />}
      <SwitchItem headline={ratingsLabel}
        supporting={external?.kind === 'plex' ? 'Plex treats four or five stars as a favorite. Removing the heart clears the rating.' : copy.ratings}
        value={settings.showRatings ?? false} onChange={screen.setShowRatings} />
      {/* Shown off and inert while an admin keeps explicit content off for the account. */}
      {!isExternal && <SwitchItem headline={explicitLabel} supporting={screen.explicitRestricted ? copy.explicitRestricted : copy.explicit}
        value={screen.allowExplicit} disabled={screen.explicitRestricted} onChange={screen.setAllowExplicit} />}
    </SettingsSection> : <SettingsLoadState failure={screen.settingsFailure} />}
  </SettingsPage>;
}

function AppearanceScreen() {
  const router = useRouter();
  const colors = useM3Colors();
  const appearance = useSystemAppearance();
  const background = useBackgroundColor();
  const presets = backgroundPresetsForPlatform();
  const defaultHex = appearance === 'dark' ? '#141218' : '#FEF7FF';
  const currentHex = resolveBackgroundHex(background.color, appearance, colors.surface);
  const [expanded, setExpanded] = useState(false);
  const [hexError, setHexError] = useState(false);
  const [hexDraft, setHexDraft] = useState<string | null>(null);
  const [hsv, setHsv] = useState(() => hexToHsv(currentHex));
  const lastHex = useRef(currentHex);
  if (lastHex.current !== currentHex) {
    lastHex.current = currentHex;
    // Keep hue intact when saturation or brightness is dragged to zero.
    const next = hexToHsv(currentHex);
    setHsv(prev => ({
      h: next.s === 0 ? prev.h : next.h,
      s: next.v === 0 ? prev.s : next.s,
      v: next.v,
    }));
  }

  const clearDraft = () => {
    setHexDraft(null);
    setHexError(false);
  };

  // Only complete RGB values apply live. Three digits are usually half a six-digit entry.
  const completeHex = (raw: string) => /^#?[0-9a-f]{6}$/i.test(raw.trim()) ? normalizeBackgroundHex(raw) : null;
  const pickHex = (raw: string) => {
    setHexDraft(raw);
    const normalized = completeHex(raw);
    setHexError(!/^#?[0-9a-f]{0,6}$/i.test(raw.trim()));
    if (normalized) setBackgroundColor({ color: normalized });
  };

  const updateHsv = (next: { h: number; s: number; v: number }) => {
    clearDraft();
    setHsv(next);
    setBackgroundColor({ color: hsvToHex(next.h, next.s, next.v) });
  };

  const customActive = isCustomBackgroundHex(background.color);

  return <SettingsPage title="Appearance" onBack={() => closeSheet(router)}>
    <View style={styles.section}>
      <SectionHeader variant="list" title="Background color" />
      <View style={[styles.appearanceCard, { backgroundColor: colors.surfaceContainer }]}>
        <View style={styles.swatchGrid}>
          {presets.map(preset => {
            const swatchColor = preset === 'default' ? defaultHex : resolveBackgroundHex(preset, appearance, defaultHex);
            const selected = !customActive && background.color === preset;
            const label = sentenceCase(backgroundPresetLabels[preset]);
            const checkColor = isDarkColor(swatchColor) ? '#FFFFFF' : '#000000';
            return <Pressable
              key={preset}
              accessibilityRole="radio"
              accessibilityLabel={label}
              accessibilityState={{ checked: selected }}
              onPress={() => {
                haptics.segmentTick();
                clearDraft();
                setExpanded(false);
                setBackgroundColor({ color: preset });
              }}
              style={styles.swatchItem}
            >
              <View style={[
                styles.swatchRing,
                { borderColor: selected ? colors.primary : colors.outlineVariant, borderWidth: selected ? 2.5 : 1 },
              ]}>
                <View style={[styles.swatchDot, { backgroundColor: swatchColor }]}>
                  {selected && <Icon name="checkmark" size={18} color={checkColor} />}
                </View>
              </View>
              <Text variant={selected ? 'labelMediumEmphasized' : 'labelMedium'} color={selected ? colors.primary : colors.onSurfaceVariant} numberOfLines={1}>
                {label}
              </Text>
            </Pressable>;
          })}
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          accessibilityLabel={customActive ? `Custom color, ${currentHex}` : 'Custom color'}
          onPress={() => { clearDraft(); setExpanded(!expanded); }}
          style={styles.customHeader}
        >
          <View style={[styles.customPreview, { backgroundColor: currentHex, borderColor: colors.outline }]} />
          <View style={styles.customField}>
            <Text variant="bodyLargeEmphasized">Custom color</Text>
            {customActive && <Text variant="bodyMedium" color={colors.onSurfaceVariant}>{currentHex}</Text>}
          </View>
          <Icon name={expanded ? 'chevron.up' : 'chevron.down'} size={24} color={colors.onSurfaceVariant} />
        </Pressable>
        {expanded && <>
          <TextField
            label="Hex color"
            value={hexDraft ?? currentHex}
            onChangeText={pickHex}
            onBlur={() => {
              if (hexDraft !== null && !completeHex(hexDraft)) setHexError(true);
              else clearDraft();
            }}
            autoCapitalize="characters"
            autoCorrect={false}
            selectTextOnFocus
            accessibilityLabel="Custom background hex color"
            error={hexError}
            supportingText={hexError ? 'Enter six hex digits, like #0D1526.' : 'Enter a 6-digit hex color or adjust below'}
          />
          <View style={styles.hsvRow}>
            <View style={styles.sliderHeader}>
              <Text variant="bodyMedium" color={colors.onSurfaceVariant}>Hue</Text>
              <Text variant="labelMedium" color={colors.onSurfaceVariant}>{`${Math.round(hsv.h)}°`}</Text>
            </View>
            <Slider
              value={hsv.h}
              min={0}
              max={360}
              accessibilityLabel="Background hue"
              valueDescription={`${Math.round(hsv.h)} degrees`}
              onValueChange={h => updateHsv({ ...hsv, h })}
            />
            <View style={styles.sliderHeader}>
              <Text variant="bodyMedium" color={colors.onSurfaceVariant}>Saturation</Text>
              <Text variant="labelMedium" color={colors.onSurfaceVariant}>{`${Math.round(hsv.s * 100)}%`}</Text>
            </View>
            <Slider
              value={hsv.s * 100}
              min={0}
              max={100}
              accessibilityLabel="Background saturation"
              valueDescription={`${Math.round(hsv.s * 100)} percent`}
              onValueChange={s => updateHsv({ ...hsv, s: s / 100 })}
            />
            <View style={styles.sliderHeader}>
              <Text variant="bodyMedium" color={colors.onSurfaceVariant}>Brightness</Text>
              <Text variant="labelMedium" color={colors.onSurfaceVariant}>{`${Math.round(hsv.v * 100)}%`}</Text>
            </View>
            <Slider
              value={hsv.v * 100}
              min={0}
              max={100}
              accessibilityLabel="Background brightness"
              valueDescription={`${Math.round(hsv.v * 100)} percent`}
              onValueChange={v => updateHsv({ ...hsv, v: v / 100 })}
            />
          </View>
        </>}
        {background.color !== 'default' && <ButtonGroup>
          <Button label="Reset to default" variant="outlined" onPress={() => {
            clearDraft();
            setExpanded(false);
            setBackgroundColor({ color: 'default' });
          }} />
        </ButtonGroup>}
      </View>
      <Note>Presets follow light and dark mode. A custom color stays the same.</Note>
    </View>

    <SettingsSection title="Artwork backdrops">
      <SwitchItem
        headline={overrideBackdropLabel}
        supporting={backgroundColorNote}
        value={background.overrideBackdrop}
        onChange={overrideBackdrop => setBackgroundColor({ overrideBackdrop })}
      />
    </SettingsSection>
  </SettingsPage>;
}

function StorageSettingsScreen() {
  const router = useRouter();
  return <SettingsPage title="Storage" onBack={() => closeSheet(router)}>
    <StorageSection />
  </SettingsPage>;
}

function ScrobblingScreen() {
  const router = useRouter();
  const screen = useSettingsScreen();
  const lastFm = screen.lastFm;
  const loaded = screen.scrobblingLoaded || Boolean(screen.listenBrainz || lastFm);
  const anyVisible = Boolean(screen.listenBrainz || lastFm?.available || (lastFm && !lastFm.available && screen.isAdmin));
  return <SettingsPage title="Scrobbling" onBack={() => closeSheet(router)}>
    {screen.scrobblingFailure && !loaded && <SettingsSection error={screen.scrobblingFailure.description}>
      {screen.scrobblingFailure.retry && <ActionItem headline="Try again" icon="arrow.clockwise" onPress={screen.scrobblingFailure.retry} />}
    </SettingsSection>}
    {!loaded && !screen.scrobblingFailure && <SectionLoading label="Loading scrobbling" />}
    {loaded && !anyVisible && <SettingsSection footer="No scrobbling services are set up on this server." />}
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

function PrivacyScreen() {
  const router = useRouter();
  const screen = useSettingsScreen();
  const { settings } = screen;
  return <SettingsPage title="Privacy" onBack={() => closeSheet(router)}>
    {settings ? <SettingsSection error={screen.errors.privacy}>
      <SwitchItem headline={shareActivityLabel} supporting={copy.shareActivity} value={settings.shareActivity} onChange={screen.setShareActivity} />
      <SwitchItem headline={copy.shareNowPlaying.label} supporting={copy.shareNowPlaying.supporting} value={settings.shareNowPlaying ?? false}
        onChange={screen.setShareNowPlaying} />
    </SettingsSection> : <SettingsLoadState failure={screen.settingsFailure} />}
  </SettingsPage>;
}

function PasskeysScreen() {
  const router = useRouter();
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
    return <ListItem headline="Status" supporting={detail} supportingLines={0} segment={segment}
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
      : <ActionItem headline="Get your token" icon="arrow.up.forward.square" onPress={openListenBrainzSettings} />}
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
  sliderCard: { marginHorizontal: gutter, borderRadius: shape.large, paddingHorizontal: list.padding, paddingVertical: 14, gap: 6 },
  sliderHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  bands: { marginHorizontal: gutter, borderRadius: 16, overflow: 'hidden', paddingBottom: 12 },
  bandsHost: { alignSelf: 'stretch' },
  equalizerButtons: { paddingHorizontal: 16, paddingTop: 4 },
  token: { padding: list.padding, gap: 12 },
  connect: { alignSelf: 'flex-end' },
  appearanceCard: { marginHorizontal: gutter, borderRadius: shape.large, padding: list.padding, gap: 14 },
  swatchGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  swatchItem: { width: 72, minHeight: 68, alignItems: 'center', justifyContent: 'center', gap: 6 },
  swatchRing: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center', padding: 2 },
  swatchDot: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  customHeader: { flexDirection: 'row', alignItems: 'center', minHeight: 48, gap: 12 },
  customPreview: { width: 34, height: 34, borderRadius: 17, borderWidth: 1 },
  customField: { flex: 1 },
  hsvRow: { gap: 4 },
});
