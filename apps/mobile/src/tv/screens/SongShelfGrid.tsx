import type { HomeSection, TrackSummary } from '@squirmy/contracts';
import { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useAvailabilityFlags, useCanPlay } from '../../downloads/DownloadsProvider';
import { unavailableReason } from '../../downloads/model';
import { trackDuration } from '../../library/duration';
import { chunk } from '../../library/rows';
import { useCurrentTrackState, usePlaybackActions, useTrackLoading } from '../../playback';
import { Artwork } from '../Artwork';
import { ExplicitMark } from '../ExplicitMark';
import { Focusable } from '../Focusable';
import { MarqueeText } from '../MarqueeText';
import { Menu } from '../Menu';
import { useOpenPage, useTrackMenu } from '../menus';
import { SeeAllTile } from '../pages/SeeAllTile';
import { NowIndicator } from '../NowIndicator';
import { songRowA11yLabel, songRowSecondLine } from '../rowModel';
import { Shelf } from '../Shelf';
import { colors, radii } from '../theme';

type Props = {
  section: Extract<HomeSection, { kind: 'tracks' }>;
  title: string;
  active: boolean;
  preferred: boolean;
  onSeeAll?: () => void;
};

const rows = 2;

/** Shelf scrolls by column. Playback still follows the section's original order, top to bottom. */
export function SongShelfGrid({ section, title, active, preferred, onSeeAll }: Props) {
  const { tracks, mix } = section;
  const { playTracks } = usePlaybackActions();
  const context = mix ? { type: 'mix' as const, id: mix.id, title: mix.name }
    : { type: 'other' as const, id: section.id, title: section.title };
  const columns = useMemo(() => chunk(tracks, rows), [tracks]);
  return <Shelf<TrackSummary[] | null> title={title} active={active} gap={24}
    items={onSeeAll ? [...columns, null] : columns} keyOf={column => column?.[0]?.id ?? 'see-all'}
    render={(column, at) => column
      ? <View style={styles.column}>
        {column.map((track, row) => <SongCard key={track.id} track={track} preferred={preferred && at === 0 && row === 0}
          onPlay={() => playTracks(tracks, { start: at * rows + row, context })} />)}
      </View>
      : <SeeAllTile size={160} height={152} label="See All" onPress={onSeeAll!} />} />;
}

function SongCard({ track, preferred, onPlay }: { track: TrackSummary; preferred: boolean; onPlay: () => void }) {
  const playable = useCanPlay(track);
  const current = useCurrentTrackState(track.id);
  const loading = useTrackLoading(track.id);
  const { offline, viewer } = useAvailabilityFlags();
  const { restartIfCurrent } = usePlaybackActions();
  const openPage = useOpenPage();
  const { actions, onAction } = useTrackMenu(track);
  const credit = [track.artistCredit, track.album?.title].filter(Boolean).join(' · ');
  const secondLine = songRowSecondLine({ credit, loading: current ? loading : 'none' });
  const label = songRowA11yLabel({
    title: track.title, credit, explicit: !!track.explicit, unavailable: playable ? null : unavailableReason(track, offline, viewer),
  });
  const press = () => {
    if (playable && restartIfCurrent(track.id)) return;
    if (playable) onPlay();
    else if (track.album) openPage('album', track.album.id);
  };
  return <Menu actions={actions} onAction={onAction} title={track.title}>
    <Focusable accessibilityRole="button" accessibilityLabel={label} hasTVPreferredFocus={preferred} onPress={press}
      scale={1.035} liftStyle={({ focused }) => [styles.card, focused && styles.focused]}>
      {({ focused }) => {
        const color = focused ? colors.onFocused : current ? colors.liked : playable ? colors.text : colors.tertiary;
        const secondary = focused ? colors.onFocusedSecondary : playable ? colors.secondary : colors.tertiary;
        return <>
          <Artwork artwork={track.album?.artwork} size={72} radius={radii.row} focusEffect={false} dim={!playable} />
          <View style={styles.words}>
            <View style={styles.titleLine}>
              {current && <NowIndicator playing={current === 'playing'} loading={loading !== 'none'} color={color} />}
              <MarqueeText active={focused} style={[styles.title, { color }]}>{track.title}</MarqueeText>
              {track.explicit && <ExplicitMark size={22} color={secondary} />}
            </View>
            <Text numberOfLines={1} style={[styles.credit, { color: secondary }]}>{secondLine}</Text>
          </View>
          <Text style={[styles.duration, { color: secondary }]}>{trackDuration(track.durationMs)}</Text>
        </>;
      }}
    </Focusable>
  </Menu>;
}

const styles = StyleSheet.create({
  column: { width: 520, gap: 16 },
  card: {
    height: 96, borderRadius: radii.card, flexDirection: 'row', alignItems: 'center', gap: 16,
    paddingLeft: 12, paddingRight: 20, backgroundColor: 'rgba(255,255,255,0.08)',
  },
  focused: { backgroundColor: colors.focused },
  words: { flex: 1, gap: 4 },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { flexShrink: 1, fontSize: 24, lineHeight: 29, fontWeight: '600' },
  credit: { fontSize: 20, lineHeight: 25 },
  duration: { fontSize: 20, fontVariant: ['tabular-nums'] },
});
