import type { TrackSummary } from '@squirmy/contracts';
import { memo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useLiked } from '../data/library';
import { useCanPlay } from '../downloads/DownloadsProvider';
import { trackDuration } from '../library/duration';
import { useCurrentTrackState, usePlaybackActions, useTrackLoading } from '../playback';
import type { TrackActionOptions } from '../library/trackActions';
import { Icon } from '../ui';
import { Artwork } from './Artwork';
import { Focusable } from './Focusable';
import { createInkStyles, useInk } from './ink';
import { Menu } from './Menu';
import { useOpenPage, useTrackMenu } from './menus';
import { PlayingBars } from './PlayingBars';
import { useRowSeparator } from './rowSeparators';
import { explicitBadge, tvRadii, type } from './theme';

type Props = {
  track: TrackSummary;
  /** The position on its album; a row without one shows the cover instead. */
  number?: number | null;
  /** Shown under the title, such as the artist where it differs from the album's. */
  subtitle?: string;
  /** Show the cover, for a list of songs from many albums. */
  cover?: boolean;
  /** Say the album after the artist. */
  album?: boolean;
  onPress: () => void;
  menu?: TrackActionOptions;
  hasTVPreferredFocus?: boolean;
  onFocus?: () => void;
  /** Its place in its `SeparatedRows` list, so the separators beside the focused row hide. */
  index?: number;
};

/**
 * A song in a list, in Apple's list style: a regular-weight title, a hairline under it that
 * starts under the title, a small heart beside the length of a song in the library. Focus lays
 * a frosted platter under it and its number becomes a play glyph, as in the system's music app;
 * the song playing has the playing bars. Holding the click opens the song's menu, which has the heart.
 */
export const SongRow = memo(function SongRow({ track, number, subtitle, cover, album, onPress, menu, hasTVPreferredFocus, onFocus, index }: Props) {
  const styles = useStyles();
  const ink = useInk();
  const playable = useCanPlay(track);
  const current = useCurrentTrackState(track.id);
  const loading = useTrackLoading(track.id);
  const liked = useLiked('track', track.id, track.liked);
  const [focusedRow, setFocusedRow] = useState(false);
  const separator = useRowSeparator(index, focusedRow);
  const { actions, onAction } = useTrackMenu(track, menu);
  const { toggleIfCurrent } = usePlaybackActions();
  const openPage = useOpenPage();
  // As on the phone: the song playing (or paused) pauses or resumes rather than starting over,
  // and one that can't play opens its album, where the rest of it may.
  const press = () => {
    if (toggleIfCurrent(track.id)) return;
    if (playable) onPress();
    else if (track.album && track.album.id !== menu?.album) openPage('album', track.album.id);
  };
  const credit = subtitle ?? (album && track.album ? `${track.artistCredit} · ${track.album.title}` : undefined);
  return <View>
    <Menu actions={actions} onAction={onAction} title={track.title}>
      <Focusable
        accessibilityLabel={[track.title, credit, liked ? 'In your library' : null, playable ? null : 'Not available'].filter(Boolean).join(', ')}
        onPress={press}
        hasTVPreferredFocus={hasTVPreferredFocus}
        onFocusChange={focused => {
          setFocusedRow(focused);
          separator.onFocusChange(focused);
          if (focused) onFocus?.();
        }}
        scale={1.025}
        liftStyle={({ focused }) => [styles.row, cover && styles.coverRow, focused && styles.focused]}
      >
        {({ focused }) => {
          const color = focused || playable ? ink.text : ink.tertiary;
          const marker = current
            ? <PlayingBars playing={current === 'playing' && loading === 'none'} color={focused ? ink.text : ink.accent} />
            : focused && playable ? <Icon name="play.fill" size={24} color={ink.text} />
              : <Text style={[styles.number, !playable && styles.faded]}>{number ?? ''}</Text>;
          return <>
            {cover
              ? <View style={styles.cover}>
                <Artwork artwork={track.album?.artwork} size={coverSize} radius={tvRadii.rowCover} focusEffect={false} dim={!playable} />
                {(current || (focused && playable)) && <View style={styles.coverMarker}>{marker}</View>}
              </View>
              : <View style={styles.marker}>{marker}</View>}
            <View style={styles.words}>
              <View style={styles.titleLine}>
                <Text numberOfLines={1} style={[styles.title, { color: current && !focused ? ink.accent : color }]}>{track.title}</Text>
                {track.explicit && <Text style={styles.explicit}>E</Text>}
              </View>
              {credit ? <Text numberOfLines={1} style={[styles.credit, !playable && styles.faded]}>{credit}</Text> : null}
            </View>
            {liked && <Icon name="heart.fill" size={22} color={focused ? ink.text : ink.accent} />}
            <Text style={[styles.duration, focused && styles.durationFocused, !playable && styles.faded]}>
              {track.durationMs ? trackDuration(track.durationMs) : ''}
            </Text>
          </>;
        }}
      </Focusable>
    </Menu>
    {/* Outside the lifted part, so it stays put while the row grows; it starts under the title. */}
    {!separator.hidden && <View pointerEvents="none" style={[styles.separator, cover ? styles.coverSeparator : styles.numberSeparator]} />}
  </View>;
});

const coverSize = 72;
const markerWidth = 44;
const gap = 24;
const padding = 30;
const coverPadding = 16;

const useStyles = createInkStyles(ink => StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 95, paddingHorizontal: padding, borderRadius: tvRadii.row, gap },
  coverRow: { minHeight: 104, paddingHorizontal: coverPadding },
  focused: { backgroundColor: 'rgba(255,255,255,0.24)' },
  marker: { width: markerWidth, alignItems: 'center' },
  number: { ...type.body, color: ink.secondary, fontVariant: ['tabular-nums'] },
  cover: { width: coverSize, height: coverSize },
  coverMarker: { ...StyleSheet.absoluteFill, borderRadius: tvRadii.rowCover, backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center' },
  words: { flex: 1, gap: 2 },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  title: { ...type.body, flexShrink: 1 },
  credit: { ...type.caption, fontSize: 25, color: ink.secondary },
  explicit: explicitBadge,
  duration: { ...type.body, color: ink.secondary, fontVariant: ['tabular-nums'] },
  durationFocused: { color: ink.text },
  faded: { color: ink.tertiary },
  separator: { position: 'absolute', bottom: 0, height: 1, backgroundColor: ink.hairline },
  numberSeparator: { left: padding + markerWidth + gap, right: padding },
  coverSeparator: { left: coverPadding + coverSize + gap, right: coverPadding },
}));
