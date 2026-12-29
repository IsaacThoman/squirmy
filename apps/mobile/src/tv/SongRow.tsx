import type { TrackSummary } from '@squirmy/contracts';
import { memo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useCanPlay, useViewer } from '../downloads/DownloadsProvider';
import { useRealtime } from '../data/realtime';
import { unavailableReason } from '../downloads/model';
import { trackDuration } from '../library/duration';
import { useCurrentTrackState, usePlaybackActions, useTrackLoading } from '../playback';
import type { TrackActionOptions } from '../library/trackActions';
import { Icon } from '../ui';
import { Artwork } from './Artwork';
import { ExplicitMark } from './ExplicitMark';
import { Focusable } from './Focusable';
import { createInkStyles, useInk } from './ink';
import { Menu } from './Menu';
import { useOpenPage, useTrackMenu } from './menus';
import { NowIndicator } from './NowIndicator';
import { songRowSecondLine } from './rowModel';
import { type } from './theme';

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
export const SongRow = memo(function SongRow({ track, number, subtitle, cover, album, addedBy, onPress, menu, hasTVPreferredFocus, onFocus }: Props) {
  const styles = useStyles();
  const ink = useInk();
  const playable = useCanPlay(track);
  const current = useCurrentTrackState(track.id);
  const loading = useTrackLoading(track.id);
  const { offline } = useRealtime();
  const viewer = useViewer();
  // Only the focused row needs a native menu entry for every playlist.
  const [focused, setFocused] = useState(false);
  const { actions, onAction } = useTrackMenu(track, { ...menu, playlists: focused });
  const { restartIfCurrent } = usePlaybackActions();
  const openPage = useOpenPage();
  // As on the phone: the song playing (or paused) restarts from the beginning rather than pausing or
  // rebuilding the queue, and one that can't play opens its album, where the rest of it may.
  const press = () => {
    if (playable && restartIfCurrent(track.id)) return;
    if (playable) onPress();
    else if (track.album && track.album.id !== menu?.album) openPage('album', track.album.id);
  };
  const credit = subtitle ?? (album && track.album ? `${track.artistCredit} · ${track.album.title}` : undefined);
  // As on the phone: the song playing says when it has waited long for its audio, in place of its credit.
  const secondLine = songRowSecondLine({ credit, addedBy, loading: current ? loading : 'none' });
  return <Menu actions={actions} onAction={onAction} title={track.title}>
    <Focusable
      accessibilityLabel={[track.title, credit, addedBy && `added by ${addedBy}`, track.explicit && 'Explicit',
        playable ? null : unavailableReason(track, offline, viewer)].filter(Boolean).join(', ')}
      onPress={press}
      hasTVPreferredFocus={hasTVPreferredFocus}
      onFocusChange={active => {
        setFocused(active);
        if (active) onFocus?.();
      }}
      scale={1.025}
      liftStyle={({ focused }) => [styles.row, cover && styles.coverRow, focused && styles.focused]}
    >
      {({ focused }) => {
        const color = focused || playable ? ink.text : ink.tertiary;
        const marker = current
          ? <NowIndicator playing={current === 'playing'} loading={loading !== 'none'} color={focused || cover ? ink.text : ink.accent} />
          : focused && playable ? <Icon name="play.fill" size={24} color={ink.text} />
            : <Text style={[styles.number, !playable && styles.faded]}>{number ?? ''}</Text>;
        return <>
          {cover
            ? <View style={styles.cover}>
              <Artwork artwork={track.album?.artwork} size={72} radius={8} focusEffect={false} dim={!playable} />
              {(current || (focused && playable)) && <View style={styles.coverMarker}>{marker}</View>}
            </View>
            : <View style={styles.marker}>{marker}</View>}
          <View style={styles.words}>
            <View style={styles.titleLine}>
              <Text numberOfLines={1} style={[styles.title, { color: current && !focused ? ink.accent : color }]}>{track.title}</Text>
              {track.explicit && <ExplicitMark color={playable ? ink.secondary : ink.tertiary} />}
            </View>
            {secondLine ? <Text numberOfLines={1} style={[styles.credit, !playable && styles.faded]}>{secondLine}</Text> : null}
          </View>
          <Text style={[styles.duration, focused && styles.durationFocused, !playable && styles.faded]}>
            {track.durationMs ? trackDuration(track.durationMs) : ''}
          </Text>
        </>;
      }}
    </Focusable>
  </Menu>;
});

const useStyles = createInkStyles(ink => StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 95, paddingHorizontal: 30, borderRadius: 16, gap: 24 },
  coverRow: { minHeight: 104, paddingHorizontal: 16 },
  focused: { backgroundColor: 'rgba(255,255,255,0.24)' },
  marker: { width: 44, alignItems: 'center' },
  number: { ...type.body, color: ink.secondary, fontVariant: ['tabular-nums'] },
  cover: { width: 72, height: 72 },
  coverMarker: { ...StyleSheet.absoluteFill, borderRadius: 8, backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center' },
  words: { flex: 1, gap: 2 },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  title: { ...type.body, fontWeight: '500', flexShrink: 1 },
  credit: { ...type.caption, fontSize: 25, color: ink.secondary },
  duration: { ...type.body, color: ink.secondary, fontVariant: ['tabular-nums'] },
  durationFocused: { color: ink.text },
  faded: { color: ink.tertiary },
}));
