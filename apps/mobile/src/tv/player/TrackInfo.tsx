import { audioQualityLabel, audioQualityOf, codecLabel, fileSection, formatBitrate, isDolbyAtmos, signalSections } from '@squirmy/client-core';
import type { SignalPath, TrackSonic, TrackSummary } from '@squirmy/contracts';
import { useIsFocused, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useAlbum, useTrackFile, useTrackSonic, useTrackVersions } from '../../data/queries';
import { useRealtime } from '../../data/realtime';
import { announce } from '../../inlineFeedback';
import { useCapabilities } from '../../library/capabilities';
import { creditEntries } from '../../library/trackActionList';
import { useVersionPick } from '../../library/useVersionPick';
import { usePlaybackState } from '../../playback';
import { analysisRows, trackInfoNote, trackVersionRows, versionPickFailure, versionsNote, type VersionRow } from '../../player/trackInfo';
import { Icon } from '../../ui';
import { Artwork } from '../Artwork';
import { Button } from '../Button';
import { Focusable } from '../Focusable';
import { GlassPanel } from '../GlassSurface';
import { MarqueeText } from '../MarqueeText';
import { useOpenPage } from '../menus';
import { colors, radii, type } from '../theme';
import { formatLine } from './model';
import { useMenuKey } from './useMenuKey';

export function TrackInfoScreen() {
  const { track, signal, output, session, current } = usePlaybackState();
  const { offline } = useRealtime();
  const { formatPicker, sonicAnalysis } = useCapabilities();
  const versions = useTrackVersions(current?.trackId, current?.albumId, { enabled: formatPicker && !offline });
  const path = signal?.entryId === current?.id ? signal : null;
  const file = useTrackFile(current?.trackId, current?.albumId, { enabled: !path && !offline });
  const source = path?.source ?? file.data;
  const rows = offline || !formatPicker ? [] : trackVersionRows(versions.data, {
    albumId: current?.albumId, playing: path?.source.versionId,
  });
  const router = useRouter();
  const sonic = useTrackSonic(sonicAnalysis ? current?.trackId : undefined);
  const close = () => router.back();
  useMenuKey(useIsFocused(), close);
  const note = trackInfoNote({
    signal: path, output: session.activeDeviceId ? output : null, playing: session.playing, entryState: current?.state,
  });

  return <View style={styles.screen}>
    <GlassPanel style={styles.panel}>
      <ScrollView key={current?.id} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View style={styles.header}>
          <Artwork artwork={track?.album?.artwork} size={96} focusEffect={false} />
          <View style={styles.versionWords}>
            <MarqueeText active style={styles.title}>{track?.title ?? (current ? 'Loading…' : 'Not Playing')}</MarqueeText>
            <Text style={styles.subtitle} numberOfLines={1}>{[track?.artistCredit, track?.album?.title].filter(Boolean).join(' · ')}</Text>
          </View>
          <Button icon="xmark" accessibilityLabel="Close Track Info" hasTVPreferredFocus onPress={close} />
        </View>
        <View style={styles.section}>
          <Text accessibilityRole="header" style={styles.sectionTitle}>Signal Path</Text>
          {source && <SignalChain signal={path} source={source} device={output.name} icon={output.icon} />}
          {note && <Text style={styles.subtitle}>{note}</Text>}
        </View>
        {sonic.data && <SonicMetrics sonic={sonic.data} />}
        {track && <Credits key={track.id} track={track} />}
        {current && rows.length > 0 && <Versions key={current.trackId} trackId={current.trackId} rows={rows} />}
        {formatPicker && !offline && versions.isError && <Button label="Retry Checking Audio Versions" onPress={() => void versions.refetch()} />}
      </ScrollView>
    </GlassPanel>
  </View>;
}

function qualityBadge(facts: SignalPath['source'] | SignalPath['delivery']) {
  if (isDolbyAtmos(facts)) return 'Dolby Atmos';
  const quality = audioQualityOf(facts);
  return quality ? audioQualityLabel(quality) : null;
}

/** Keep the file's resolution separate from the stream that actually reaches the device. */
function SignalChain({ signal, source, device, icon }: {
  signal: SignalPath | null; source: SignalPath['source']; device: string; icon: string;
}) {
  const [file, playback, normalization] = signal ? signalSections(signal) : [fileSection(source)];
  const delivery = signal?.delivery;
  const normalizationFacts = normalization?.rows.map(row => {
    if (row.label === 'Setting') return `Normalization ${row.value.toLowerCase()}`;
    if (row.label === 'Peak limiter') return `Peak limiter · ${row.value}`;
    return row.value;
  }).join(' · ');
  const nodes = [
    {
      title: 'Source', icon: 'opticaldisc', badge: qualityBadge(source),
      detail: [codecLabel(source.codec), ...file.rows.slice(1).map(row => row.value)].join(' · '),
    },
    ...delivery ? [{
      title: 'Processing', icon: 'slider.horizontal.3', badge: null,
      detail: [playback?.rows.map(row => row.value).join(' · '), normalizationFacts].filter(Boolean).join('\n'),
    },
    {
      title: 'Output', icon, badge: qualityBadge(delivery),
      detail: [device, formatLine(signal), delivery.lossless && delivery.bitrate ? formatBitrate(delivery.bitrate) : null].filter(Boolean).join(' · '),
    }] : [],
  ];
  return <View>
    {nodes.map((node, index) => <View key={node.title}>
      {index < nodes.length - 1 && <View style={styles.connector} />}
      <Focusable accessibilityRole="text" accessibilityLabel={[node.title, node.badge, node.detail].filter(Boolean).join(', ')}
        scale={1} shadow={false} liftStyle={({ focused }) => [styles.node, focused && styles.highlight]}>
        <View style={styles.symbol}><Icon name={node.icon} color={colors.liked} size={28} /></View>
        <View style={styles.versionWords}>
          <View style={styles.nodeTitle}>
            <Text style={styles.versionTitle}>{node.title}</Text>
            {node.badge && <Text style={styles.badge}>{node.badge}</Text>}
          </View>
          <Text style={styles.detail}>{node.detail}</Text>
        </View>
      </Focusable>
    </View>)}
  </View>;
}

function SonicMetrics({ sonic }: { sonic: TrackSonic }) {
  const metrics = analysisRows(sonic);
  if (sonic.camelot) metrics.push({ label: 'Camelot', value: sonic.camelot });
  if (sonic.energy !== null) metrics.push({ label: 'Energy', value: `${Math.round(sonic.energy * 100)}%` });
  if (sonic.danceability !== null) metrics.push({ label: 'Danceability', value: `${Math.round(sonic.danceability * 100)}%` });
  if (sonic.moods.length) metrics.push({ label: 'Mood', value: sonic.moods.join(', ') });
  if (!metrics.length) return null;
  return <View style={styles.section}>
    <Text accessibilityRole="header" style={styles.sectionTitle}>Sonic DNA</Text>
    <View style={styles.metrics}>
      {metrics.map(metric => <Focusable accessibilityRole="text" key={metric.label} scale={1.025}
        accessibilityLabel={`${metric.label}, ${metric.value}`} liftStyle={({ focused }) => [styles.metric, focused && styles.highlight]}>
        <Text style={styles.metricLabel}>{metric.label}</Text>
        <Text style={styles.versionTitle}>{metric.value}</Text>
      </Focusable>)}
    </View>
  </View>;
}

function Credits({ track }: { track: TrackSummary }) {
  const router = useRouter();
  const open = useOpenPage();
  const id = track.album?.id;
  const album = useAlbum(id ?? '', { enabled: Boolean(id) });
  const artists = track.artists.map(artist => ({ key: artist.id, artistId: artist.id, name: artist.name, role: 'Artist' }));
  const albumArtists = (album.query.data?.artists ?? []).filter(artist => !track.artists.some(item => item.id === artist.id))
    .map(artist => ({ key: artist.id, artistId: artist.id, name: artist.name, role: 'Album Artist' }));
  const credits = [...artists, ...albumArtists, ...creditEntries(track)];
  if (!credits.length) return null;
  return <View style={styles.section}>
    <Text accessibilityRole="header" style={styles.sectionTitle}>Credits</Text>
    {credits.map(credit => <Focusable key={credit.key} accessibilityRole="button" accessibilityLabel={`${credit.name}, ${credit.role}`}
      onPress={() => { router.back(); open('artist', credit.artistId); }} scale={1.02}
      liftStyle={({ focused }) => [styles.version, focused && styles.versionFocused]}>
      {({ focused }) => <>
        <Icon name="music.mic" size={26} color={focused ? colors.onFocused : colors.liked} />
        <View style={styles.versionWords}>
          <Text numberOfLines={1} style={[styles.versionTitle, focused && styles.onFocused]}>{credit.name}</Text>
          <Text style={[styles.versionSubtitle, focused && styles.onFocused]}>{credit.role}</Text>
        </View>
        <Icon name="chevron.right" size={20} color={focused ? colors.onFocused : colors.secondary} />
      </>}
    </Focusable>)}
  </View>;
}

function Versions({ trackId, rows }: { trackId: string; rows: readonly VersionRow[] }) {
  const pickVersion = useVersionPick();
  const [picking, setPicking] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const mounted = useRef(true);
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
  return <View style={styles.section}>
    <Text style={styles.sectionTitle}>Audio Versions</Text>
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
    <Text style={[styles.versionsNote, failure !== null && styles.failure]}>{failure ?? versionsNote}</Text>
  </View>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)' },
  panel: { position: 'absolute', top: 48, bottom: 48, right: 48, width: 920 },
  content: { padding: 40, gap: 28, paddingBottom: 64 },
  header: { flexDirection: 'row', gap: 22, alignItems: 'center' },
  title: { ...type.playingTitle, fontSize: 36 },
  subtitle: { ...type.caption, marginTop: 4 },
  section: { gap: 6 },
  sectionTitle: { ...type.bodyStrong, marginBottom: 6 },
  node: { flexDirection: 'row', gap: 20, padding: 14, borderRadius: radii.card },
  highlight: { backgroundColor: colors.platterStrong },
  nodeTitle: { flexDirection: 'row', gap: 14, alignItems: 'center' },
  badge: { fontSize: 18, fontWeight: '700', color: colors.liked, paddingHorizontal: 12, paddingVertical: 4,
    backgroundColor: 'rgba(160,135,255,0.16)', borderRadius: 14, overflow: 'hidden' },
  detail: { fontSize: 22, lineHeight: 29, color: colors.sectionTitle },
  connector: { position: 'absolute', top: 56, bottom: -20, width: 3, left: 40, backgroundColor: colors.accentStrong },
  symbol: { width: 54, height: 54, alignItems: 'center', justifyContent: 'center', borderRadius: 27, borderWidth: 2,
    borderColor: colors.accentStrong, backgroundColor: '#312451', shadowColor: colors.accent, shadowRadius: 12, shadowOpacity: 0.6 },
  metrics: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  metric: { gap: 3, paddingHorizontal: 22, paddingVertical: 12, borderRadius: radii.card, backgroundColor: colors.platter },
  metricLabel: { fontSize: 19, color: colors.liked, fontWeight: '500' },
  version: { flexDirection: 'row', alignItems: 'center', gap: 18, paddingHorizontal: 18, paddingVertical: 12, borderRadius: 16 },
  versionFocused: { backgroundColor: colors.focused },
  versionWords: { flex: 1, gap: 2 },
  versionTitle: { ...type.caption, fontWeight: '600', color: colors.text },
  versionSubtitle: { ...type.footnote, color: colors.secondary },
  onFocused: { color: colors.onFocused },
  versionsNote: { ...type.footnote, color: colors.secondary, marginTop: 10 },
  failure: { color: colors.danger },
});
