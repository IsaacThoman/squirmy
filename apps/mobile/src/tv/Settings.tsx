import { visualizerMode } from '@squirmy/client-core';
import type { ScrobbleService } from '@squirmy/contracts';
import Constants from 'expo-constants';
import { LinearGradient } from 'expo-linear-gradient';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Alert, ScrollView, StyleSheet, Text, View } from 'react-native';
import { BrandMark } from '../BrandMark';
import { appVersion, displayAddress, shownServerVersion } from '../account/address';
import { unsavedSignIn, useAccount } from '../account/AccountProvider';
import { profileServerSummary, protocolNames, serverSummary } from '../account/server';
import { useCapabilities } from '../library/capabilities';
import { serviceNames } from '../account/scrobbling';
import {
  adaptiveQualityNote, dolbyAtmosNote, dolbyAtmosOptions, explicitNote, explicitRestrictedNote, lastFmAdminNote, normalizationNote, normalizationOptions, normalizationTarget,
  qualityOptions, ratingsNote, saveFailure, scrobbleDetail, scrobbleFooter, serverMusicNote, shareActivityLabel, shareActivityNote,
  shareNowPlayingNote, targetNote, targetOptions, useSettingsScreen,
} from '../account/settings';
import { useUpdateSettings, useUserSettings } from '../data/queries';
import { useAccountStorage } from '../account/storageUsage';
import { useCrossfadeAvailable, useEqualizerAvailable, useNormalizationBoosts } from '../playback';
import { crossfadeNote, crossfadeOptions, smartTransitionsLabel, smartTransitionsNote } from '../player/engine/crossfade';
import { chooseEqualizer, equalizerChoices, equalizerLabel, equalizerNote } from '../player/engine/equalizer';
import { useCrossfadeSetting, useEqualizerSetting, useSmartTransitionsSetting } from '../player/engine/output';
import { cacheNote, limitOptions, useStorageSection } from '../streamingCache/settings';
import { Icon } from '../ui';
import { switchProfile } from './Auth';
import { Focusable } from './Focusable';
import { Menu, type MenuAction } from './Menu';
import { Backdrop, PageState, QueryPageState } from './Page';
import {
  canToggleScrobbling, choiceSpec, isChoice, isDeviceChoice, onOff, optionLabel, scrobbleValue, tvQualityNote,
  type Choice, type DeviceChoice,
} from './settingsModel';
import { colors, tv, type } from './theme';
import { nativeVisualizer } from '../../modules/audio-engine';
import { setVisualizerSettings, useVisualizerSettings } from '../player/visualizerSettings';
import { idleReturnLabel, idleReturnNote, idleReturnOptions, useIdleReturnSetting } from './idleReturn';
import { TabRoot } from './Sidebar';

/** What the screen says about scrobbling, as the TV can't open the services' sign-in pages. */
const connectElsewhere = 'Connect ListenBrainz or Last.fm in Squirmy on your iPhone or iPad, or in the web app. Once connected, what you play on Apple TV is sent too.';

const externalQualityNote = 'Original keeps the source file when possible. High requests up to 320 kbps and Data Saver up to 192 kbps. This setting applies to this profile on Apple TV.';

/**
 * The system's Settings layout: the app's mark on the left with a word about the focused row
 * under it, and the rows on the right, in sections. Menu goes back as everywhere.
 */
function SettingsLayout({ title, note, root, children }: { title: string; note: string | null; root?: boolean; children: ReactNode }) {
  const page = <View style={styles.page}>
    <Backdrop />
    <Text accessibilityRole="header" style={styles.title}>{title}</Text>
    <View style={styles.columns}>
      <View style={styles.aside}>
        <View style={styles.mark}><BrandMark size={380} /></View>
        <Text style={styles.note}>{note ?? ''}</Text>
      </View>
      <View style={styles.list}>
        <ScrollView contentContainerStyle={styles.listContent} showsVerticalScrollIndicator={false}>
          {children}
        </ScrollView>
        <LinearGradient pointerEvents="none" colors={[colors.background, `${colors.background}00`]} style={styles.fade} />
      </View>
    </View>
  </View>;
  // The tab's first page carries the sidebar; a choice pushed over it does not.
  return root ? <TabRoot>{page}</TabRoot> : page;
}

type RowProps = {
  title: string;
  /** The current value, on the right in gray. */
  value?: string;
  /** Selecting opens a list of choices. */
  chevron?: boolean;
  /** The chosen one in a list of choices. */
  checked?: boolean;
  /** Keep the explanation reachable with the remote even when the action is unavailable. */
  disabled?: boolean;
  /** Shown under the mark while the row is focused. */
  note?: string;
  onNote: (note: string | null) => void;
  onPress?: () => void;
  /** Held, the row opens these, as the system's long-press menus do. */
  menu?: { actions: MenuAction[]; onAction: (id: string) => void };
  hasTVPreferredFocus?: boolean;
};

/**
 * A row as in the system's Settings: a frosted platter with the setting on the left and its
 * value on the right, which turns white with dark ink when focused. A row without an action is
 * still focusable, so focus can reach it and its note.
 */
function Row({ title, value, chevron, checked, disabled, note, onNote, onPress, menu, hasTVPreferredFocus }: RowProps) {
  const row = <Focusable
    accessibilityRole={onPress ? 'button' : 'text'}
    accessibilityLabel={value ? `${title}, ${value}` : title}
    accessibilityState={{ selected: checked, disabled }}
    onPress={disabled ? undefined : onPress}
    hasTVPreferredFocus={hasTVPreferredFocus}
    onFocusChange={focused => { if (focused) onNote(note ?? null); }}
    scale={1.025}
    style={styles.rowBox}
    liftStyle={({ focused }) => [styles.row, focused && styles.rowFocused]}
  >
    {({ focused }) => <>
      <Text numberOfLines={2} style={[styles.rowTitle, focused && styles.inkFocused, disabled && styles.dimmed]}>{title}</Text>
      {value ? <Text numberOfLines={2} style={[styles.value, focused && styles.valueFocused, disabled && styles.dimmed]}>{value}</Text> : null}
      {checked && <Icon name="checkmark" size={30} color={focused ? colors.onFocused : colors.accent} />}
      {chevron && <Icon name="chevron.right" size={24} color={focused ? colors.onFocusedSecondary : colors.tertiary} />}
    </>}
  </Focusable>;
  return menu ? <Menu actions={menu.actions} onAction={menu.onAction} title={title}>{row}</Menu> : row;
}

function Section({ title, footer, error, children }: { title?: string; footer?: string | null; error?: string | null; children: ReactNode }) {
  return <View style={styles.section}>
    {title ? <Text accessibilityRole="header" style={styles.sectionTitle}>{title}</Text> : null}
    <View style={styles.rows}>{children}</View>
    {error ? <Text style={[styles.footer, styles.error]}>{error}</Text> : null}
    {footer ? <Text style={styles.footer}>{footer}</Text> : null}
  </View>;
}

/** Settings: the account, playback, the library's switch, scrobbling and the app's version. */
export function TvSettingsScreen() {
  const router = useRouter();
  const { state, unsaved, signOut, addAccount, switchTo } = useAccount();
  const storage = useStorageSection();
  const stored = useAccountStorage();
  const profiles = stored.filter(profile => !profile.account.current);
  const servers = stored.map(profile => profile.account.server);
  const screen = useSettingsScreen();
  const { external, externalKind, ratings } = useCapabilities();
  const [note, setNote] = useState<string | null>(null);
  const boosts = useNormalizationBoosts();
  const equalizerAvailable = useEqualizerAvailable();
  const [equalizer] = useEqualizerSetting();
  const crossfadeAvailable = useCrossfadeAvailable();
  const [crossfade] = useCrossfadeSetting();
  const smartAvailable = crossfadeAvailable && crossfade > 0;
  const [smartTransitions, setSmartTransitions] = useSmartTransitionsSetting();
  const [idleReturn] = useIdleReturnSetting();
  const visualizer = useVisualizerSettings();
  if (state.status !== 'signedIn') return null;
  const { server, user } = state;
  const { settings } = screen;
  const name = user.displayName ?? user.username;
  const role = externalKind ? protocolNames[externalKind] : user.role === 'admin' ? 'Admin' : 'Member';
  const currentServer = profileServerSummary(server, servers);

  const confirm = (title: string, message: string, action: string, perform: () => void) => {
    Alert.alert(title, message, [
      { text: 'Cancel', style: 'cancel' },
      { text: action, style: 'destructive', onPress: perform },
    ]);
  };
  const open = (choice: Choice | DeviceChoice) => router.push(`/settings/${choice}`);

  return <SettingsLayout title="Settings" note={note} root>
    <Section title="Account" error={unsaved ? unsavedSignIn : null}>
      <Row title={name} value={role} onNote={setNote} hasTVPreferredFocus
        note={user.displayName ? `Signed in as ${user.username}.` : `Signed in to ${server.name}.`} />
      <Row title="Server" value={serverSummary(server)} onNote={setNote} note={displayAddress(server.url)} />
      <Row title="Sign Out" onNote={setNote} note={`Sign out of ${currentServer} on this Apple TV.${profiles.length ? ' The other profiles stay.' : ''}`}
        onPress={() => confirm(`Sign out of ${currentServer}?`, 'You can sign back in at any time.', 'Sign Out', signOut)} />
    </Section>

    {/* The household's other accounts on this Apple TV: one press opens one, signed in still. */}
    <Section title="Profiles" footer={profiles.length ? 'Hold a profile to remove it from this Apple TV.' : null}>
      {profiles.map(({ account, title, cacheLine, removeAccount }) => <Row key={account.key} title={title}
        value={account.signedIn ? profileServerSummary(account.server, servers)
          : account.server.external ? `${profileServerSummary(account.server, servers)} · Signed Out` : 'Signed Out'} onNote={setNote}
        note={`${account.signedIn ? 'Switch to' : 'Sign in as'} ${title} on ${serverSummary(account.server)}, at ${displayAddress(account.server.url)}. Streaming cache: ${cacheLine}.`}
        onPress={() => switchProfile(account, switchTo)}
        menu={removeAccount ? {
          actions: [{ id: 'remove', title: 'Remove Profile', image: 'person.crop.circle.badge.minus', destructive: true }],
          onAction: () => removeAccount(),
        } : undefined} />)}
      <Row title="Add Profile" onNote={setNote} note="Sign in to another music server, library or account. This profile stays signed in."
        onPress={addAccount} />
    </Section>

    {settings ? <>
      <Section title="Playback" error={screen.errors.playback}>
        <Row title="Volume Normalization" value={optionLabel(normalizationOptions, settings.normalization)} chevron
          note={normalizationNote(boosts)} onNote={setNote} onPress={() => open('normalization')} />
        {settings.normalization !== 'off' && <Row title="Target Loudness" value={optionLabel(targetOptions, normalizationTarget(settings))} chevron
          note={targetNote(boosts)} onNote={setNote} onPress={() => open('target')} />}
        {!external && <Row title="Dolby Atmos" value={optionLabel(dolbyAtmosOptions, settings.dolbyAtmos ?? 'off')} chevron
          note={dolbyAtmosNote} onNote={setNote} onPress={() => open('dolby-atmos')} />}
        <Row title="Streaming Quality" value={optionLabel(qualityOptions, settings.qualityWifi)} chevron
          note={external ? externalQualityNote : tvQualityNote} onNote={setNote} onPress={() => open('quality')} />
        <Row title="Adaptive Quality" value={onOff(settings.adaptiveQuality)} note={adaptiveQualityNote} onNote={setNote}
          onPress={() => screen.update({ adaptiveQuality: !settings.adaptiveQuality })} />
        {equalizerAvailable && <Row title="Equalizer" value={equalizerLabel(equalizer, settings.equalizerProfiles)} chevron
          note={equalizerNote} onNote={setNote} onPress={() => open('equalizer')} />}
        {crossfadeAvailable && <Row title="Crossfade" value={optionLabel(crossfadeOptions, crossfade)} chevron
          note={crossfadeNote} onNote={setNote} onPress={() => open('crossfade')} />}
        {smartAvailable && <Row title={smartTransitionsLabel} value={onOff(smartTransitions)} note={smartTransitionsNote} onNote={setNote}
          onPress={() => setSmartTransitions(!smartTransitions)} />}
      </Section>
      {ratings && <Section title="Library" error={screen.errors.library}>
        {!external && <Row title="Include Server Music" value={onOff(settings.libraryIncludesServerMusic)} note={serverMusicNote} onNote={setNote}
          onPress={() => screen.setLibraryIncludesServerMusic(!settings.libraryIncludesServerMusic)} />}
        {/* No press while an admin keeps explicit content off for the account: the note says why. */}
        {!external && <Row title="Allow Explicit Content" value={onOff(screen.allowExplicit)} note={screen.explicitRestricted ? explicitRestrictedNote : explicitNote} onNote={setNote}
          disabled={screen.explicitRestricted} onPress={() => screen.setAllowExplicit(!screen.allowExplicit)} />}
        {/* Your account's, as on the phone: Rating joins every song's menu. */}
        <Row title="Show Star Ratings" value={onOff(settings.showRatings ?? false)} note={externalKind === 'plex'
          ? 'Plex treats four or five stars as a favorite. Removing the heart clears the rating.' : ratingsNote} onNote={setNote}
          onPress={() => screen.setShowRatings(!settings.showRatings)} />
      </Section>}
      {!external && <Section title="Privacy" error={screen.errors.privacy}>
        <Row title={shareActivityLabel} value={onOff(settings.shareActivity)} note={shareActivityNote} onNote={setNote}
          onPress={() => screen.setShareActivity(!settings.shareActivity)} />
        <Row title="Share Now Playing (Subsonic)" value={onOff(settings.shareNowPlaying ?? false)} note={shareNowPlayingNote} onNote={setNote}
          onPress={() => screen.setShareNowPlaying(!settings.shareNowPlaying)} />
      </Section>}
    </> : <Section title="Playback">
      {screen.settingsFailure
        ? <Row title="Couldn’t load your settings" value={screen.settingsFailure.retry ? 'Try again' : undefined}
          note={screen.settingsFailure.description} onNote={setNote} onPress={screen.settingsFailure.retry ?? undefined} />
        : <View style={styles.loading}><ActivityIndicator color={colors.secondary} /></View>}
    </Section>}

    {/* This Apple TV's own, so it is there whether or not the account's settings have loaded. */}
    <Section title="Now Playing">
      <Row title={idleReturnLabel} value={optionLabel(idleReturnOptions, idleReturn)} chevron note={idleReturnNote} onNote={setNote}
        onPress={() => open('idleReturn')} />
      {nativeVisualizer() && <Row title="Visualizer Background"
        value={visualizer.backdrop ? visualizerMode(visualizer.mode).name : 'Off'}
        note="Show Liquid cover colors or MilkDrop presets reacting to the music on Now Playing." onNote={setNote}
        onPress={() => {
          if (!visualizer.backdrop) setVisualizerSettings({ backdrop: true, mode: 'liquid' });
          else if (visualizer.mode === 'liquid') setVisualizerSettings({ backdrop: true, mode: 'milkdrop' });
          else setVisualizerSettings({ backdrop: false });
        }} />}
    </Section>

    <Section title="Storage">
      <Row title="Streaming Cache" value={optionLabel(limitOptions, storage.limitBytes)} chevron onNote={setNote}
        note={cacheNote} onPress={() => router.push('/settings/cache')} />
      <Row title="Used by This Profile" value={storage.used} onNote={setNote} note="Space used by this profile’s cached songs." />
      <Row title="Clear Streaming Cache" onNote={setNote} note={storage.empty ? 'This profile has no cached songs.' : 'Clear cached songs for this profile.'}
        disabled={storage.empty} onPress={storage.clear} />
    </Section>

    {!external && <Scrobbling screen={screen} onNote={setNote} />}

    <Section title="About">
      <Row title="Squirmy for Apple TV" value={appVersion(Constants.expoConfig?.version, Constants.platform?.ios?.buildNumber)}
        note="The version of this app, for bug reports." onNote={setNote} />
      {/* The phone's words: "Version 1.4.0", or "Development build" for a server run from source. */}
      {server.version ? <Row title={server.name} value={shownServerVersion(server.version)}
        note={`The version of ${externalKind ? protocolNames[externalKind] : 'Squirmy'} on ${server.name}, at ${displayAddress(server.url)}.`} onNote={setNote} /> : null}
    </Section>
  </SettingsLayout>;
}

type Screen = ReturnType<typeof useSettingsScreen>;

/**
 * Each service's state, and its switch once connected. Connecting needs the service's web
 * sign-in or a pasted token, which belong on the phone or the web; holding a connected row
 * offers Disconnect.
 */
function Scrobbling({ screen, onNote }: { screen: Screen; onNote: (note: string | null) => void }) {
  const services = [screen.listenBrainz, screen.lastFm].filter((service): service is ScrobbleService => Boolean(
    service && (service.available || service.connected),
  ));
  const lastFmMissing = screen.lastFm && !screen.lastFm.available && !screen.lastFm.connected && screen.isAdmin;
  // Settings' own failure says it already; the connections have one only when they fail alone.
  if (screen.scrobblingFailure && !screen.settingsFailure) {
    const failure = screen.scrobblingFailure;
    return <Section title="Scrobbling">
      <Row title="Couldn’t load scrobbling" value={failure.retry ? 'Try again' : undefined} note={failure.description} onNote={onNote}
        onPress={failure.retry ?? undefined} />
    </Section>;
  }
  if (!services.length) return null;
  const error = screen.errors.listenbrainz ?? screen.errors.lastfm;
  return <Section title="Scrobbling" error={error} footer={[connectElsewhere, lastFmMissing ? lastFmAdminNote : null].filter(Boolean).join('\n\n')}>
    {services.map(service => {
      const enabled = screen.scrobbleEnabled(service);
      const toggle = canToggleScrobbling(service) ? () => screen.setScrobbling(service.target, !enabled) : undefined;
      const menu = service.connected ? {
        actions: [
          ...toggle ? [{ id: 'toggle', title: enabled ? 'Turn Off Scrobbling' : 'Turn On Scrobbling', image: enabled ? 'pause.circle' : 'play.circle' }] : [],
          { id: 'disconnect', title: 'Disconnect', image: 'xmark', destructive: true },
        ],
        onAction: (id: string) => id === 'toggle' ? toggle?.() : screen.disconnect(service.target),
      } : undefined;
      return <Row key={service.target} title={serviceNames[service.target]} value={scrobbleValue(service, enabled)} onNote={onNote}
        note={toggle ? `${scrobbleDetail(service)}.\n\n${scrobbleFooter(service, enabled)}` : `${scrobbleDetail(service)}.`} onPress={toggle} menu={menu} />;
    })}
  </Section>;
}

/** A list of choices for one setting, opened from Settings. Choosing one saves it and goes back. */
export function TvSettingsChoiceScreen() {
  const router = useRouter();
  const { choice: rawChoice } = useLocalSearchParams<{ choice?: string | string[] }>();
  const choice = Array.isArray(rawChoice) ? rawChoice[0] : rawChoice;
  const settings = useUserSettings();
  const { external } = useCapabilities();
  const update = useUpdateSettings();
  const [error, setError] = useState<string | null>(null);
  const boosts = useNormalizationBoosts();
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  if (choice === 'cache') return <TvCacheLimitScreen />;
  if (isDeviceChoice(choice)) return <TvDeviceChoiceScreen choice={choice} />;
  if (!isChoice(choice)) return <PageState message="There’s no such setting." />;
  if (!settings.data) return <QueryPageState query={settings} what="your settings" />;
  const spec = choiceSpec(choice, {
    normalization: normalizationOptions, target: targetOptions, quality: qualityOptions,
    qualityNote: external ? externalQualityNote : tvQualityNote,
    dolbyAtmos: dolbyAtmosOptions, dolbyAtmosNote,
    normalizationNote: normalizationNote(boosts), targetNote: targetNote(boosts),
  });
  const current = spec.current(settings.data);
  const hasCurrent = spec.options.some(option => option.value === current);
  const choose = (value: string) => {
    if (update.isPending) return;
    setError(null);
    if (value === current) {
      if (router.canGoBack()) router.back();
      return;
    }
    // The check moves at once; the list closes once the server has it, or says why it didn't.
    update.mutate(spec.change(value), {
      onSuccess: () => { if (mounted.current && router.canGoBack()) router.back(); },
      onError: failure => { if (mounted.current) setError(saveFailure(failure)); },
    });
  };
  return <SettingsLayout title={spec.title} note={spec.note}>
    <Section error={error}>
      {spec.options.map((option, index) => <Row key={option.value} title={option.label} checked={option.value === current}
        hasTVPreferredFocus={hasCurrent ? option.value === current : index === 0} onNote={() => undefined} onPress={() => choose(option.value)} />)}
    </Section>
  </SettingsLayout>;
}

function TvCacheLimitScreen() {
  const router = useRouter();
  const storage = useStorageSection();
  const hasCurrent = limitOptions.some(option => option.value === storage.limitBytes);
  return <SettingsLayout title="Streaming Cache" note={cacheNote}>
    <Section>
      {limitOptions.map((option, index) => <Row key={option.value} title={option.label} checked={option.value === storage.limitBytes}
        hasTVPreferredFocus={hasCurrent ? option.value === storage.limitBytes : index === 0} onNote={() => undefined}
        onPress={() => { storage.setLimit(option.value); if (router.canGoBack()) router.back(); }} />)}
    </Section>
  </SettingsLayout>;
}

/**
 * A list of choices for a setting of this Apple TV's own: the equalizer's presets (the TV has
 * no band editor), the crossfade's length, or how long before Now Playing comes back. Choosing
 * one applies it at once and goes back.
 */
function TvDeviceChoiceScreen({ choice }: { choice: DeviceChoice }) {
  const router = useRouter();
  const [equalizer, setEqualizer] = useEqualizerSetting();
  const profiles = useUserSettings().data?.equalizerProfiles;
  const [crossfade, setCrossfade] = useCrossfadeSetting();
  const [idleReturn, setIdleReturn] = useIdleReturnSetting();
  const spec = choice === 'idleReturn' ? {
    title: idleReturnLabel, note: idleReturnNote, current: String(idleReturn),
    options: idleReturnOptions.map(option => ({ value: String(option.value), label: option.label })),
    choose: (value: string) => setIdleReturn(Number(value)),
  } : choice === 'equalizer'
    ? {
      title: 'Equalizer', note: equalizerNote, current: profiles?.find(profile => profile.id === equalizer.profileId)?.id ?? equalizer.preset,
      // A custom curve set before (on a build that had the editor) still shows as chosen.
      options: equalizerChoices(profiles, equalizer.preset === 'custom'),
      choose: (value: string) => setEqualizer(chooseEqualizer(equalizer, value)),
    }
    : {
      title: 'Crossfade', note: crossfadeNote, current: String(crossfade),
      options: crossfadeOptions.map(option => ({ value: String(option.value), label: option.label })),
      choose: (value: string) => setCrossfade(Number(value)),
    };
  const hasCurrent = spec.options.some(option => option.value === spec.current);
  return <SettingsLayout title={spec.title} note={spec.note}>
    <Section>
      {spec.options.map((option, index) => <Row key={option.value} title={option.label} checked={option.value === spec.current}
        hasTVPreferredFocus={hasCurrent ? option.value === spec.current : index === 0} onNote={() => undefined}
        onPress={() => { spec.choose(option.value); if (router.canGoBack()) router.back(); }} />)}
    </Section>
  </SettingsLayout>;
}

const asideWidth = 760;

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  title: { ...type.title2, textAlign: 'center', marginTop: tv.top, marginBottom: 24, marginHorizontal: 360 },
  columns: { flex: 1, flexDirection: 'row' },
  aside: { width: asideWidth, marginLeft: tv.gutter, alignItems: 'center', paddingTop: 120 },
  mark: { borderRadius: 84, shadowColor: colors.shadow, shadowOpacity: 0.5, shadowRadius: 40, shadowOffset: { width: 0, height: 24 } },
  note: { ...type.body, color: colors.secondary, textAlign: 'center', marginTop: 56, maxWidth: 620, lineHeight: 40 },
  // Clipped, so rows scrolled up go under the title rather than over it; the padding leaves a focused row room to grow.
  list: { flex: 1, overflow: 'hidden' },
  fade: { position: 'absolute', top: 0, left: 0, right: 0, height: 40 },
  // Room at the sides for a focused row to grow into.
  listContent: { paddingLeft: 80, paddingRight: tv.gutter + 20, paddingTop: 40, paddingBottom: 160 },
  section: { marginBottom: 48 },
  sectionTitle: { ...type.caption, fontSize: 27, fontWeight: '600', marginLeft: 32, marginBottom: 14 },
  rows: { gap: 10 },
  rowBox: { alignSelf: 'stretch' },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: 20, minHeight: 76, paddingHorizontal: 32, paddingVertical: 14,
    borderRadius: 14, backgroundColor: colors.platter,
  },
  rowFocused: { backgroundColor: colors.focused },
  rowTitle: { ...type.callout, flex: 1 },
  dimmed: { opacity: 0.55 },
  inkFocused: { color: colors.onFocused },
  value: { ...type.callout, fontWeight: '400', color: colors.secondary, maxWidth: 420, textAlign: 'right' },
  valueFocused: { color: colors.onFocusedSecondary },
  footer: { ...type.footnote, color: colors.secondary, marginTop: 16, marginHorizontal: 32, lineHeight: 32 },
  error: { color: colors.danger, fontWeight: '600' },
  loading: { minHeight: 76, alignItems: 'center', justifyContent: 'center' },
});
