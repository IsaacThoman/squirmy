import { streamFormat, type TrackInfoSection } from '@squirmy/client-core';
import type { SignalPath } from '@squirmy/contracts';
import { BlurView } from 'expo-blur';
import { useIsFocused, useRouter } from 'expo-router';
import { useEffect, useRef, useState, type ComponentType } from 'react';
import { ActivityIndicator, Animated, ScrollView, StyleSheet, Text, TVFocusGuideView, TVTextScrollView, View, type ScrollViewProps } from 'react-native';
import { useTrackSonic, useTrackVersions } from '../../data/queries';
import { useRealtime } from '../../data/realtime';
import { announce } from '../../inlineFeedback';
import { useCapabilities } from '../../library/capabilities';
import { useVersionPick } from '../../library/useVersionPick';
import { usePlaybackState } from '../../playback';
import { analysisLine, trackInfoNote, trackInfoSections, trackVersionRows, versionPickFailure, versionsNote, type VersionRow } from '../../player/trackInfo';
import { Icon } from '../../ui';
import { Button } from '../Button';
import { FormatPill } from '../FormatPill';
import { Focusable } from '../Focusable';
import { colors, type } from '../theme';
import { useMenuKey } from './useMenuKey';

const panelWidth = 1120;
/** Wider with a third column, the versions to pick from. */
const panelWithVersions = 1640;
const TextScroll = TVTextScrollView as unknown as ComponentType<ScrollViewProps>;

/**
 * Track info, in a glass panel at the side of the screen as the devices panel opens: the song,
 * where it plays, its file, how it reaches that device and the normalization applied, in two
 * columns beside a scrolling list of versions, when available.
 * The song's menu in Now Playing opens it; Menu or Done closes it.
 */
export function TrackInfoScreen() {
  const { track, signal, output, session } = usePlaybackState();
  const { offline } = useRealtime();
  const { sonicAnalysis, formatPicker } = useCapabilities();
  const current = session.current;
  const versions = useTrackVersions(current?.trackId, current?.albumId ?? null, { enabled: formatPicker && !offline });
  const versionRows = offline || !formatPicker ? [] : trackVersionRows(versions.data, {
    albumId: current?.albumId ?? null,
    playing: signal?.trackId === current?.trackId ? signal?.source.versionId ?? undefined : undefined,
  });
  const router = useRouter();
  const analysis = analysisLine(useTrackSonic(sonicAnalysis ? track?.id : undefined).data);
  const close = () => { if (router.canGoBack()) router.back(); };
  useMenuKey(useIsFocused(), close);
  const appear = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.spring(appear, { toValue: 1, speed: 14, bounciness: 0, useNativeDriver: true }).start();
  }, [appear]);
  const where = { signal, output: session.activeDeviceId ? output : null };
  const sections = trackInfoSections(where);
  const note = trackInfoNote({ ...where, playing: session.playing, entryState: current?.state });

  return <View style={styles.screen}>
    <Animated.View style={[styles.dim, { opacity: appear }]} />
    <Animated.View style={[styles.panel, { width: versionRows.length ? panelWithVersions : panelWidth, opacity: appear, transform: [{ translateX: appear.interpolate({ inputRange: [0, 1], outputRange: [80, 0] }) }] }]}>
      <BlurView tint="dark" intensity={90} style={StyleSheet.absoluteFill} />
      <View style={styles.wash} />
      <View style={styles.content}>
        <Text accessibilityRole="header" style={styles.title}>Track info</Text>
        <Text numberOfLines={1} style={styles.subtitle}>{track ? [track.title, track.artistCredit, track.album?.title].filter(Boolean).join(' · ') : 'Not Playing'}</Text>
        {analysis ? <Text style={styles.analysis}>{analysis}</Text> : null}
        {/* Across the panel, so up from Done (at the left) reaches the versions at the right. */}
        <TVFocusGuideView autoFocus style={styles.columns}>
          <Metadata sections={sections} />
          {current && versionRows.length > 0 && <View style={styles.versionColumn}>
            <Versions key={current.trackId} trackId={current.trackId} rows={versionRows} />
          </View>}
        </TVFocusGuideView>
        {note && <Text style={styles.note}>{note}</Text>}
        <View style={styles.done}><Button label="Done" hasTVPreferredFocus onPress={close} /></View>
      </View>
    </Animated.View>
  </View>;
}

/** Only add a stop for the remote if wrapped rows need scrolling. Versions scroll independently. */
function Metadata({ sections }: { sections: readonly TrackInfoSection[] }) {
  const [height, setHeight] = useState(0);
  const [content, setContent] = useState(0);
  const [focused, setFocused] = useState(false);
  const scrollable = height > 0 && content > height;
  const Scroll = scrollable ? TextScroll : ScrollView;
  return <Scroll style={[styles.metadata, scrollable && focused && styles.metadataFocused]} contentContainerStyle={styles.metadataColumns}
    onLayout={event => setHeight(event.nativeEvent.layout.height)} onContentSizeChange={(_, size) => setContent(size)}
    onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}>
    {[sections.slice(0, 2), sections.slice(2)].map((column, index) => <View key={index} style={styles.column}>
      {column.map(section => <Section key={section.title} section={section} />)}
    </View>)}
  </Scroll>;
}

/**
 * The versions of the song playing, when the server holds two or more, as the phone's Track info
 * lists them: Automatic, then each version with its quality, the one that plays by default for
 * this user checked. Selecting one makes it the pick on every device, from the next time the
 * song starts.
 */
function Versions({ trackId, rows }: { trackId: string; rows: readonly VersionRow[] }) {
  const pickVersion = useVersionPick();
  const [picking, setPicking] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const choose = (row: VersionRow) => {
    if (picking || row.picked) return;
    setPicking(row.key);
    setFailure(null);
    pickVersion('track', trackId, row.versionId).then(() => {
      if (mounted.current) setPicking(null);
    }, () => {
      if (!mounted.current) return;
      setPicking(null);
      setFailure(versionPickFailure);
      announce(versionPickFailure);
    });
  };
  return <>
    <Text style={styles.sectionTitle}>Versions</Text>
    <ScrollView style={styles.versions} contentContainerStyle={styles.versionList}>
      {rows.map(row => <Focusable key={row.key} accessibilityRole="button" accessibilityState={{ selected: row.picked, busy: picking === row.key }}
        accessibilityLabel={`${row.title}, ${row.subtitle}`} scale={1.02} onPress={() => choose(row)}
        liftStyle={({ focused }) => [styles.version, focused && styles.versionFocused]}>
        {({ focused }) => <>
          <Icon name={row.icon} size={26} color={focused ? colors.onFocused : colors.secondary} />
          <View style={styles.versionWords}>
            <Text numberOfLines={1} style={[styles.versionTitle, focused && styles.onFocused]}>{row.title}</Text>
            <Text numberOfLines={1} style={[styles.versionSubtitle, focused && styles.onFocused]}>{row.subtitle}</Text>
          </View>
          {picking === row.key
            ? <ActivityIndicator color={focused ? colors.onFocused : colors.text} />
            : row.picked ? <Icon name="checkmark" size={24} color={focused ? colors.onFocused : colors.text} /> : null}
        </>}
      </Focusable>)}
    </ScrollView>
    <Text style={[styles.versionsNote, failure !== null && styles.failure]}>{failure ?? versionsNote}</Text>
  </>;
}

function Section({ section }: { section: TrackInfoSection }) {
  return <View accessible accessibilityLabel={[section.title, ...section.rows.map(row => `${row.label}, ${row.value}`)].join('. ')} style={styles.section}>
    <Text style={styles.sectionTitle}>{section.title}</Text>
    {section.rows.map(row => <View key={row.label} style={styles.row}>
      <Text style={styles.label}>{row.label}</Text>
      <Text numberOfLines={2} style={styles.value}>{row.value}</Text>
    </View>)}
  </View>;
}

/** What reaches the device, as a format pill under Now Playing's titles: "FLAC", "AAC 256kbps". */
export function QualityBadge({ signal }: { signal: SignalPath | null }) {
  return <FormatPill format={streamFormat(signal)} />;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  dim: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.45)' },
  panel: { position: 'absolute', top: 60, bottom: 60, right: 60, width: panelWidth, borderRadius: 44, overflow: 'hidden' },
  // The blur darkened a little, with no tint of its own: the colour comes from what is under it.
  wash: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.18)' },
  content: { flex: 1, padding: 44 },
  title: { ...type.title2 },
  subtitle: { ...type.body, color: colors.secondary, marginTop: 6 },
  analysis: { ...type.caption, color: colors.secondary, marginTop: 8 },
  columns: { flex: 1, flexDirection: 'row', gap: 56, marginTop: 34 },
  metadata: { flex: 2, overflow: 'hidden', borderLeftWidth: 4, borderColor: 'transparent', paddingLeft: 14, marginLeft: -18 },
  metadataFocused: { borderColor: colors.accent },
  metadataColumns: { flexDirection: 'row', gap: 56 },
  column: { flex: 1, gap: 34 },
  section: { gap: 4 },
  sectionTitle: { ...type.headline, fontSize: 29, color: colors.secondary, marginBottom: 6 },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: 24, paddingVertical: 6, borderBottomWidth: 1, borderColor: colors.hairline },
  label: { ...type.caption, color: colors.secondary },
  value: { ...type.caption, color: colors.text, flexShrink: 1, textAlign: 'right' },
  note: { ...type.body, color: colors.secondary, marginTop: 30 },
  versionColumn: { flex: 1 },
  versions: { flexShrink: 1, marginHorizontal: -14 },
  versionList: { padding: 14, gap: 4 },
  version: { flexDirection: 'row', alignItems: 'center', gap: 18, paddingHorizontal: 18, paddingVertical: 12, borderRadius: 16 },
  versionFocused: { backgroundColor: colors.focused },
  versionWords: { flex: 1, gap: 2 },
  versionTitle: { ...type.caption, color: colors.text },
  versionSubtitle: { ...type.footnote, color: colors.secondary },
  onFocused: { color: colors.onFocused },
  versionsNote: { ...type.footnote, color: colors.secondary, marginTop: 10 },
  failure: { color: colors.danger },
  done: { marginTop: 24, alignSelf: 'flex-start' },
});
