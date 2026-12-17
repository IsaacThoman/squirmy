import type { TrackSummary } from '@squirmy/contracts';
import { memo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useCanPlay, useViewer } from '../downloads/DownloadsProvider';
import { useLiked } from '../data/library';
import { useRealtime } from '../data/realtime';
import { unavailableReason } from '../downloads/model';
import { trackDuration } from '../library/duration';
import { useCurrentTrackState, usePlaybackActions, useTrackLoading } from '../playback';
import type { TrackActionOptions } from '../library/trackActions';
import { Icon } from '../ui';
import { Artwork } from './Artwork';
import { ExplicitMark } from './ExplicitMark';
import { Focusable } from './Focusable';
import { useInk } from './ink';
import { MarqueeText } from './MarqueeText';
import { Menu } from './Menu';
import { useOpenPage, useTrackMenu } from './menus';
import { NowIndicator } from './NowIndicator';
import { songRowA11yLabel, songRowSecondLine } from './rowModel';
import { colors, type } from './theme';

type Props = {
  track: TrackSummary;
  /** Full-width library lists split title and credit into separate columns. */
  columns?: 'stacked' | 'wide';
  /** The position on its album; a row without one shows the cover instead. */
  number?: number | null;
  /** Shown under the title, such as the artist where it differs from the album's. */
  subtitle?: string;
  /** Show the cover, for a list of songs from many albums. */
  cover?: boolean;
  /** Say the album after the artist. */
  album?: boolean;
  /** Who added it, in a collaborative playlist. */
  addedBy?: string | null;
  onPress: () => void;
  menu?: TrackActionOptions;
  hasTVPreferredFocus?: boolean;
  onFocus?: () => void;
};

/**
 * A song in a list. Focus lays a frosted platter under it and its number becomes a play glyph,
 * as in the system's music app; holding the click opens the song's menu.
 */
export const SongRow = memo(function SongRow({ track, columns = 'stacked', number, subtitle, cover, album, addedBy, onPress, menu, hasTVPreferredFocus, onFocus }: Props) {
  const ink = useInk();
  const wide = columns === 'wide';
  const playable = useCanPlay(track);
  const liked = useLiked('track', track.id, track.liked);
  const current = useCurrentTrackState(track.id);
  const loading = useTrackLoading(track.id);
  const { offline } = useRealtime();
  const viewer = useViewer();
  const { actions, onAction } = useTrackMenu(track, menu);
  const { restartIfCurrent } = usePlaybackActions();
  const openPage = useOpenPage();
  // As on the phone: the song playing (or paused) restarts from the beginning rather than pausing or
  // rebuilding the queue, and one that can't play opens its album, where the rest of it may.
  const press = () => {
    if (playable && restartIfCurrent(track.id)) return;
    if (playable) onPress();
    else if (track.album && track.album.id !== menu?.album) openPage('album', track.album.id);
  };
  const credit = subtitle ?? ((wide || album) && track.album
    ? [track.artistCredit, track.album.title].filter(Boolean).join(' · ') : wide ? track.artistCredit : undefined);
  // As on the phone: the song playing says when it has waited long for its audio, in place of its credit.
  const secondLine = songRowSecondLine({ credit, addedBy, loading: current ? loading : 'none' });
  return <Menu actions={actions} onAction={onAction} title={track.title}>
    <Focusable
      accessibilityLabel={songRowA11yLabel({ title: track.title, credit, addedBy, explicit: track.explicit ?? false,
        unavailable: playable ? null : unavailableReason(track, offline, viewer) })}
      onPress={press}
      hasTVPreferredFocus={hasTVPreferredFocus}
      onFocusChange={focused => { if (focused) onFocus?.(); }}
      scale={1.025}
      liftStyle={({ focused }) => [styles.row, cover && styles.coverRow, wide && table.row, focused && styles.focused]}
    >
      {({ focused }) => {
        const color = focused ? colors.onFocused : !playable ? ink.tertiary : current ? ink.accent : ink.text;
        const secondary = focused ? colors.onFocusedSecondary : playable ? ink.secondary : ink.tertiary;
        const accent = focused ? colors.onFocused : colors.liked;
        const indicator = current && <NowIndicator playing={current === 'playing'} loading={loading !== 'none'}
          color={!wide && cover ? colors.liked : accent} />;
        const title = <View style={styles.titleLine}>
          <MarqueeText active={focused} style={[styles.title, wide && table.title, { color }]}>{track.title}</MarqueeText>
          {track.explicit && <ExplicitMark color={secondary} />}
        </View>;
        const duration = <Text style={[styles.duration, wide && table.duration, { color: secondary }]}>
          {trackDuration(track.durationMs)}
        </Text>;
        const heart = liked && <Icon name="heart.fill" size={23} color={accent} />;
        if (wide) return <>
          <View style={table.first}>
            <Artwork artwork={track.album?.artwork} size={coverSize} radius={8} focusEffect={false} dim={!playable} />
            <View style={styles.words}>{title}</View>
          </View>
          <Text numberOfLines={1} style={[table.middle, table.credit, { color: secondary }]}>{secondLine}</Text>
          <View style={table.last}><View style={table.trailing}>{indicator || heart}{duration}</View></View>
        </>;
        const marker = indicator || (focused && playable ? <Icon name="play.fill" size={24} color={cover ? colors.text : color} />
          : <Text style={[styles.number, { color: secondary }]}>{number ?? ''}</Text>);
        return <>
          {cover
            ? <View style={styles.cover}>
              <Artwork artwork={track.album?.artwork} size={72} radius={8} focusEffect={false} dim={!playable} />
              {(current || (focused && playable)) && <View style={styles.coverMarker}>{marker}</View>}
            </View>
            : <View style={styles.marker}>{marker}</View>}
          <View style={styles.words}>
            {title}
            {secondLine ? <Text numberOfLines={1} style={[styles.credit, { color: secondary }]}>{secondLine}</Text> : null}
          </View>
          {heart}
          {duration}
        </>;
      }}
    </Focusable>
  </Menu>;
});

const coverSize = 56;

/** Share the column geometry with the rows so the labels stay aligned at any width. */
export function SongTableHeader() {
  return <View style={[table.row, table.header]}>
    <View style={table.first}><View style={{ width: coverSize }} /><Text style={table.label}>Title</Text></View>
    <Text style={[table.middle, table.label]}>Artist &amp; Album</Text>
    <View style={table.last}><Text style={table.label}>Duration</Text></View>
  </View>;
}

const table = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 24, paddingHorizontal: 16, minHeight: 84 },
  header: { minHeight: 52, borderBottomWidth: 1, borderColor: colors.hairline, marginBottom: 8 },
  label: { ...type.footnote, color: colors.secondary, fontWeight: '600' },
  first: { flex: 4.5, flexDirection: 'row', alignItems: 'center', gap: 18 },
  middle: { flex: 3.8 },
  last: { width: 140, alignItems: 'flex-end' },
  trailing: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  title: { fontSize: 26, fontWeight: '600' },
  credit: { fontSize: 23 },
  duration: { fontSize: 23 },
});

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 95, paddingHorizontal: 30, borderRadius: 16, gap: 24 },
  coverRow: { minHeight: 104, paddingHorizontal: 16 },
  focused: { backgroundColor: colors.focused },
  marker: { width: 44, alignItems: 'center' },
  number: { ...type.body, fontVariant: ['tabular-nums'] },
  cover: { width: 72, height: 72 },
  coverMarker: { ...StyleSheet.absoluteFill, borderRadius: 8, backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center' },
  words: { flex: 1, gap: 2 },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  title: { ...type.body, fontWeight: '500', flexShrink: 1 },
  credit: { ...type.caption, fontSize: 25 },
  duration: { ...type.body, fontVariant: ['tabular-nums'] },
});
