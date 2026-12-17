import type { ScrobbleService } from '@squirmy/contracts';
import Constants from 'expo-constants';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, Alert, ScrollView, StyleSheet, Text, View } from 'react-native';
import { BrandMark } from '../BrandMark';
import { appVersion, displayAddress, serverVersion } from '../account/address';
import { unsavedSignIn, useAccount } from '../account/AccountProvider';
import { serviceNames } from '../account/scrobbling';
import {
  adaptiveQualityLabel, adaptiveQualityNote, dolbyAtmosNote, dolbyAtmosOptions, explicitLabel, explicitNote, explicitRestrictedNote, lastFmAdminNote, normalizationNote, normalizationOptions, normalizationTarget,
  qualityOptions, ratingsLabel, ratingsNote, saveFailure, scrobbleDetail, scrobbleFooter, serverMusicLabel, serverMusicNote, shareActivityNote,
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
import { useBackgroundBlurSetting, useIdleStageSetting, useVibrantBackdropSetting } from './appearance';
import { GlassPill } from './GlassSurface';
import { Focusable } from './Focusable';
import { Menu, type MenuAction } from './Menu';
import { Backdrop, PageState, QueryPageState } from './Page';
import {
  canToggleScrobbling, choiceSpec, idleStageLabel, idleStageNote, idleStageOptions, isChoice, isDeviceChoice, onOff,
  optionLabel, privacyRowLabel, readIdleStage, scrobbleValue, tvAppearanceLabels, tvQualityNote,
  type Choice, type DeviceChoice,
} from './settingsModel';
import { colors, tv, type } from './theme';
import { idleReturnLabel, idleReturnNote, idleReturnOptions, useIdleReturnSetting } from './idleReturn';
import { TabRoot } from './Sidebar';

/** What the screen says about scrobbling, as the TV can't open the services' sign-in pages. */
const connectElsewhere = 'Connect ListenBrainz or Last.fm in Squirmy on your iPhone or iPad, or in the web app. Once connected, what you play on Apple TV is sent too.';

/**
 * The system's Settings layout: the app's mark on the left with a word about the focused row
 * under it, and the rows on the right, in sections. Menu goes back as everywhere.
 */
type Inspection = { title: string; value?: string; note?: string };
const Inspect = createContext<((row: Inspection) => void) | undefined>(undefined);

function SettingsLayout({ title, note, value, root, children }: Inspection & { root?: boolean; children: ReactNode }) {
  const [row, inspect] = useState<Inspection>();
  const detail = root && row ? row : { title, note, value };
  const page = <View style={styles.page}>
    <Backdrop />
    <Text accessibilityRole="header" style={styles.title}>{root ? title : 'Settings'}</Text>
    <View style={styles.columns}>
      <View style={styles.aside}>
        <View style={styles.mark}><BrandMark size={180} /></View>
        <Text numberOfLines={2} style={styles.detailTitle}>{detail.title}</Text>
        {detail.value ? <GlassPill style={styles.capsule}><Text numberOfLines={1} style={styles.current}>{detail.value}</Text></GlassPill> : null}
        {detail.note ? <Text style={styles.note}>{detail.note}</Text> : null}
      </View>
      <ScrollView style={styles.list} contentContainerStyle={styles.listContent} showsVerticalScrollIndicator={false}>
        <Inspect.Provider value={root ? inspect : undefined}>{children}</Inspect.Provider>
      </ScrollView>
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
  /** Shown under the mark while the row is focused. */
  note?: string;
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
function Row({ title, value, chevron, checked, note, onPress, menu, hasTVPreferredFocus }: RowProps) {
  const inspect = useContext(Inspect);
  const [active, setActive] = useState(false);
  // A toggle can change in place without another focus event.
  useEffect(() => {
    if (active) inspect?.({ title, note, value });
  }, [active, inspect, note, title, value]);
  const row = <Focusable
    accessibilityRole={onPress ? 'button' : 'text'}
    accessibilityLabel={value ? `${title}, ${value}` : title}
    accessibilityState={checked === undefined ? undefined : { selected: checked }}
    onPress={onPress}
    hasTVPreferredFocus={hasTVPreferredFocus}
    onFocusChange={setActive}
    scale={1.025}
    style={styles.rowBox}
    liftStyle={({ focused }) => [styles.row, focused && styles.rowFocused]}
  >
    {({ focused }) => <>
      <Text numberOfLines={2} style={[styles.rowTitle, focused && styles.inkFocused]}>{title}</Text>
      {value ? <Text numberOfLines={1} style={[styles.value, focused && styles.valueFocused]}>{value}</Text> : null}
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
  const profiles = useAccountStorage().filter(profile => !profile.account.current);
  const screen = useSettingsScreen();
  const [blur, setBlur] = useBackgroundBlurSetting();
  const [vibrant, setVibrant] = useVibrantBackdropSetting();
  const [stage] = useIdleStageSetting();
  const boosts = useNormalizationBoosts();
  const equalizerAvailable = useEqualizerAvailable();
  const [equalizer] = useEqualizerSetting();
  const crossfadeAvailable = useCrossfadeAvailable();
  const [crossfade] = useCrossfadeSetting();
  const smartAvailable = crossfadeAvailable && crossfade > 0;
  const [smartTransitions, setSmartTransitions] = useSmartTransitionsSetting();
  const [idleReturn] = useIdleReturnSetting();
  if (state.status !== 'signedIn') return null;
  const { server, user } = state;
  const { settings } = screen;
  const name = user.displayName ?? user.username;
  const role = user.role === 'admin' ? 'Admin' : 'Member';

  const confirm = (title: string, message: string, action: string, perform: () => void) => {
    Alert.alert(title, message, [
      { text: 'Cancel', style: 'cancel' },
      { text: action, style: 'destructive', onPress: perform },
    ]);
  };
  const open = (choice: Choice | DeviceChoice) => router.push(`/settings/${choice}`);

  return <SettingsLayout title="Settings" root>
    <Section title="Account" error={unsaved ? unsavedSignIn : null}>
      <Row title={name} value={role} hasTVPreferredFocus
        note={user.displayName ? `Signed in as ${user.username}.` : `Signed in to ${server.name}.`} />
      <Row title="Server" value={server.name} note={displayAddress(server.url)} />
      <Row title="Sign Out" note={`Sign out of ${server.name} on this Apple TV. The other profiles stay.`}
        onPress={() => confirm(`Sign out of ${server.name}?`, 'You can sign back in at any time.', 'Sign Out', signOut)} />
    </Section>

    {/* The household's other accounts on this Apple TV: one press opens one, signed in still. */}
    <Section title="Profiles" footer={profiles.length ? 'Hold a profile to remove it from this Apple TV.' : null}>
      {profiles.map(({ account, title, cacheLine, removeAccount }) => <Row key={account.key} title={title}
        value={account.signedIn ? account.server.name : 'Signed Out'}
        note={`${account.signedIn ? 'Switch to' : 'Sign in as'} ${title} on ${account.server.name}, at ${displayAddress(account.server.url)}. Streaming cache: ${cacheLine}.`}
        onPress={() => void switchTo(account.key)}
        menu={removeAccount ? {
          actions: [{ id: 'remove', title: 'Remove Profile', image: 'person.crop.circle.badge.minus', destructive: true }],
          onAction: () => removeAccount(),
        } : undefined} />)}
      <Row title="Add Profile" note="Sign in to another Squirmy server, or as someone else on this one. This profile stays signed in."
        onPress={addAccount} />
    </Section>

    {settings ? <>
      <Section title="Playback" error={screen.errors.playback}>
        <Row title="Volume Normalization" value={optionLabel(normalizationOptions, settings.normalization)} chevron
          note={normalizationNote(boosts)} onPress={() => open('normalization')} />
        {settings.normalization !== 'off' && <Row title="Target Loudness" value={optionLabel(targetOptions, normalizationTarget(settings))} chevron
          note={targetNote(boosts)} onPress={() => open('target')} />}
        <Row title="Dolby Atmos" value={optionLabel(dolbyAtmosOptions, settings.dolbyAtmos ?? 'off')} chevron
          note={dolbyAtmosNote} onPress={() => open('dolby-atmos')} />
        <Row title="Streaming Quality" value={optionLabel(qualityOptions, settings.qualityWifi)} chevron
          note={tvQualityNote} onPress={() => open('quality')} />
        <Row title={adaptiveQualityLabel} value={onOff(settings.adaptiveQuality)} note={adaptiveQualityNote}
          onPress={() => screen.update({ adaptiveQuality: !settings.adaptiveQuality })} />
        {equalizerAvailable && <Row title="Equalizer" value={equalizerLabel(equalizer, settings.equalizerProfiles)} chevron
          note={equalizerNote} onPress={() => open('equalizer')} />}
        {crossfadeAvailable && <Row title="Crossfade" value={optionLabel(crossfadeOptions, crossfade)} chevron
          note={crossfadeNote} onPress={() => open('crossfade')} />}
        {smartAvailable && <Row title={smartTransitionsLabel} value={onOff(smartTransitions)} note={smartTransitionsNote}
          onPress={() => setSmartTransitions(!smartTransitions)} />}
      </Section>
      <Section title="Library" error={screen.errors.library}>
        <Row title={serverMusicLabel} value={onOff(settings.libraryIncludesServerMusic)} note={serverMusicNote}
          onPress={() => screen.setLibraryIncludesServerMusic(!settings.libraryIncludesServerMusic)} />
        {/* No press while an admin keeps explicit content off for the account: the note says why. */}
        <Row title={explicitLabel} value={onOff(screen.allowExplicit)} note={screen.explicitRestricted ? explicitRestrictedNote : explicitNote}
          onPress={screen.explicitRestricted ? undefined : () => screen.setAllowExplicit(!screen.allowExplicit)} />
        {/* Your account's, as on the phone: Rating joins every song's menu. */}
        <Row title={ratingsLabel} value={onOff(settings.showRatings ?? false)} note={ratingsNote}
          onPress={() => screen.setShowRatings(!settings.showRatings)} />
      </Section>
      <Section title="Privacy" error={screen.errors.privacy}>
        <Row title={privacyRowLabel('shareActivity')} value={onOff(settings.shareActivity)} note={shareActivityNote}
          onPress={() => screen.setShareActivity(!settings.shareActivity)} />
        <Row title={privacyRowLabel('shareNowPlaying')} value={onOff(settings.shareNowPlaying ?? false)} note={shareNowPlayingNote}
          onPress={() => screen.setShareNowPlaying(!settings.shareNowPlaying)} />
      </Section>
    </> : <Section title="Playback">
      {screen.settingsFailure
        ? <Row title="Couldn’t load your settings" value={screen.settingsFailure.retry ? 'Try again' : undefined}
          note={screen.settingsFailure.description} onPress={screen.settingsFailure.retry ?? undefined} />
        : <View style={styles.loading}><ActivityIndicator color={colors.secondary} /></View>}
    </Section>}

    {/* This Apple TV's own, so it is there whether or not the account's settings have loaded. */}
    <Section title="Now Playing">
      <Row title={idleReturnLabel} value={optionLabel(idleReturnOptions, idleReturn)} chevron note={idleReturnNote}
        onPress={() => open('idleReturn')} />
    </Section>

    <Section title="Appearance">
      <Row title={tvAppearanceLabels.backgroundBlur} value={onOff(blur)} onPress={() => setBlur(!blur)}
        note="Use the artwork’s colors behind your music. Turn this off for a black background." />
      <Row title={tvAppearanceLabels.vibrantBackdrop} value={onOff(vibrant)} onPress={() => setVibrant(!vibrant)}
        note="Brighten the cover colors in Now Playing when Background Blur is on." />
      <Row title={idleStageLabel} value={optionLabel(idleStageOptions, stage)} chevron note={idleStageNote}
        onPress={() => open('idleStage')} />
    </Section>

    <Section title="Storage">
      <Row title="Streaming Cache" value={optionLabel(limitOptions, storage.limitBytes)} chevron
        note={cacheNote} onPress={() => router.push('/settings/cache')} />
      <Row title="Used by This Profile" value={storage.used} note="Space used by this profile’s cached songs." />
      <Row title="Clear Streaming Cache" note="Clear cached songs for this profile."
        onPress={storage.empty ? undefined : storage.clear} />
    </Section>

    <Scrobbling screen={screen} />

    <Section title="About">
      <Row title="Squirmy for Apple TV" value={appVersion(Constants.expoConfig?.version, Constants.platform?.ios?.buildNumber)}
        note="The version of this app, for bug reports." />
      {/* The phone's words: "Version 1.4.0", or "Development build" for a server run from source. */}
      <Row title={server.name} value={serverVersion(server.version)} note={`The version of Squirmy on ${server.name}, at ${displayAddress(server.url)}.`} />
    </Section>
  </SettingsLayout>;
}

type Screen = ReturnType<typeof useSettingsScreen>;

/**
 * Each service's state, and its switch once connected. Connecting needs the service's web
 * sign-in or a pasted token, which belong on the phone or the web; holding a connected row
 * offers Disconnect.
 */
function Scrobbling({ screen }: { screen: Screen }) {
  const services = [screen.listenBrainz, screen.lastFm].filter((service): service is ScrobbleService => Boolean(
    service && (service.available || service.connected),
  ));
  const lastFmMissing = screen.lastFm && !screen.lastFm.available && !screen.lastFm.connected && screen.isAdmin;
  // Settings' own failure says it already; the connections have one only when they fail alone.
  if (screen.scrobblingFailure && !screen.settingsFailure) {
    const failure = screen.scrobblingFailure;
    return <Section title="Scrobbling">
      <Row title="Couldn’t load scrobbling" value={failure.retry ? 'Try again' : undefined} note={failure.description}
        onPress={failure.retry ?? undefined} />
    </Section>;
  }
  if (!services.length) return null;
  const error = screen.errors.listenbrainz ?? screen.errors.lastfm;
  return <Section title="Scrobbling" error={error} footer={[connectElsewhere, lastFmMissing ? lastFmAdminNote : null].filter(Boolean).join('\n\n')}>
    {services.map(service => {
      const enabled = screen.scrobbleEnabled(service);
      const toggle = canToggleScrobbling(service) ? () => screen.setScrobbling(service.target, !enabled) : undefined;
      const menu = toggle ? {
        actions: [
          { id: 'toggle', title: enabled ? 'Turn Off Scrobbling' : 'Turn On Scrobbling', image: enabled ? 'pause.circle' : 'play.circle' },
          { id: 'disconnect', title: 'Disconnect', image: 'xmark', destructive: true },
        ],
        onAction: (id: string) => id === 'toggle' ? toggle() : screen.disconnect(service.target),
      } : undefined;
      return <Row key={service.target} title={serviceNames[service.target]} value={scrobbleValue(service, enabled)}
        note={`${scrobbleDetail(service)}.\n\n${toggle ? scrobbleFooter(service, enabled) : connectElsewhere}`} onPress={toggle} menu={menu} />;
    })}
  </Section>;
}

/** A list of choices for one setting, opened from Settings. Choosing one saves it and goes back. */
export function TvSettingsChoiceScreen() {
  const router = useRouter();
  const { choice } = useLocalSearchParams<{ choice: string }>();
  const settings = useUserSettings();
  const update = useUpdateSettings();
  const [error, setError] = useState<string | null>(null);
  const boosts = useNormalizationBoosts();
  if (choice === 'cache') return <TvCacheLimitScreen />;
  if (isDeviceChoice(choice)) return <TvDeviceChoiceScreen choice={choice} />;
  if (!isChoice(choice)) return <PageState message="There’s no such setting." />;
  if (!settings.data) return <QueryPageState query={settings} what="your settings" />;
  const spec = choiceSpec(choice, {
    normalization: normalizationOptions, target: targetOptions, quality: qualityOptions,
    dolbyAtmos: dolbyAtmosOptions, dolbyAtmosNote,
    normalizationNote: normalizationNote(boosts), targetNote: targetNote(boosts),
  });
  const current = spec.current(settings.data);
  const choose = (value: string) => {
    setError(null);
    if (value === current) return router.back();
    // The check moves at once; the list closes once the server has it, or says why it didn't.
    update.mutate(spec.change(value), { onSuccess: () => router.back(), onError: failure => setError(saveFailure(failure)) });
  };
  return <SettingsLayout title={spec.title} note={spec.note} value={optionLabel(spec.options, current)}>
    <Section error={error}>
      {spec.options.map(option => <Row key={option.value} title={option.label} checked={option.value === current}
        hasTVPreferredFocus={option.value === current} onPress={() => choose(option.value)} />)}
    </Section>
  </SettingsLayout>;
}

function TvCacheLimitScreen() {
  const router = useRouter();
  const storage = useStorageSection();
  return <SettingsLayout title="Streaming Cache" note={cacheNote} value={optionLabel(limitOptions, storage.limitBytes)}>
    <Section>
      {limitOptions.map(option => <Row key={option.value} title={option.label} checked={option.value === storage.limitBytes}
        hasTVPreferredFocus={option.value === storage.limitBytes}
        onPress={() => { storage.setLimit(option.value); router.back(); }} />)}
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
  const [stage, setStage] = useIdleStageSetting();
  const spec = choice === 'idleStage' ? {
    title: idleStageLabel, note: idleStageNote, current: stage, options: idleStageOptions,
    choose: (value: string) => setStage(readIdleStage(value)),
  } : choice === 'idleReturn' ? {
    title: idleReturnLabel, note: idleReturnNote, current: String(idleReturn),
    options: idleReturnOptions.map(option => ({ value: String(option.value), label: option.label })),
    choose: (value: string) => setIdleReturn(Number(value)),
  } : choice === 'equalizer'
    ? {
      title: 'Equalizer', note: equalizerNote, current: equalizer.profileId ?? equalizer.preset,
      // A custom curve set before (on a build that had the editor) still shows as chosen.
      options: equalizerChoices(profiles, equalizer.preset === 'custom'),
      choose: (value: string) => setEqualizer(chooseEqualizer(equalizer, value)),
    }
    : {
      title: 'Crossfade', note: crossfadeNote, current: String(crossfade),
      options: crossfadeOptions.map(option => ({ value: String(option.value), label: option.label })),
      choose: (value: string) => setCrossfade(Number(value)),
    };
  return <SettingsLayout title={spec.title} note={spec.note} value={optionLabel(spec.options, spec.current)}>
    <Section>
      {spec.options.map(option => <Row key={option.value} title={option.label} checked={option.value === spec.current}
        hasTVPreferredFocus={option.value === spec.current}
        onPress={() => { spec.choose(option.value); router.back(); }} />)}
    </Section>
  </SettingsLayout>;
}

const asideWidth = 760;

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  title: { ...type.title2, textAlign: 'center', marginTop: tv.top, marginBottom: 24, marginHorizontal: 360 },
  columns: { flex: 1, flexDirection: 'row' },
  aside: { width: asideWidth, marginLeft: tv.gutter, alignItems: 'center', paddingTop: 54 },
  mark: { borderRadius: 40, shadowColor: colors.shadow, shadowOpacity: 0.5, shadowRadius: 40, shadowOffset: { width: 0, height: 24 } },
  detailTitle: { ...type.playingTitle, textAlign: 'center', marginTop: 34, maxWidth: 620 },
  capsule: { paddingHorizontal: 24, paddingVertical: 10, marginTop: 18, maxWidth: 580 },
  current: { ...type.caption, color: colors.liked },
  note: { ...type.caption, color: colors.sectionTitle, textAlign: 'center', marginTop: 24, maxWidth: 580, lineHeight: 34 },
  // Clipped, so rows scrolled up go under the title rather than over it; the padding leaves a focused row room to grow.
  list: { flex: 1, overflow: 'hidden' },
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
  inkFocused: { color: colors.onFocused },
  value: { ...type.callout, fontWeight: '400', color: colors.secondary, maxWidth: 420, textAlign: 'right' },
  valueFocused: { color: colors.onFocusedSecondary },
  footer: { ...type.footnote, color: colors.secondary, marginTop: 16, marginHorizontal: 32, lineHeight: 32 },
  error: { color: colors.danger, fontWeight: '600' },
  loading: { minHeight: 76, alignItems: 'center', justifyContent: 'center' },
});
