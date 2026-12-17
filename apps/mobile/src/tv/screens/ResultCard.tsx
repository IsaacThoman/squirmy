import { ARTIST_BLOCKED_LABEL } from '@squirmy/client-core';
import type { Artwork as ArtworkInfo, TrackSummary } from '@squirmy/contracts';
import { memo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useRealtime } from '../../data/realtime';
import { useCanPlay, useViewer } from '../../downloads/DownloadsProvider';
import { unavailableReason } from '../../downloads/model';
import type { Collection } from '../../library/shared';
import type { TrackActionOptions } from '../../library/trackActions';
import { useCurrentTrackState, useTrackLoading } from '../../playback';
import { Artwork } from '../Artwork';
import { useCollectionFocusPlay } from '../CollectionLockup';
import { ExplicitMark } from '../ExplicitMark';
import { Focusable } from '../Focusable';
import { MarqueeText } from '../MarqueeText';
import { Menu, type MenuAction } from '../Menu';
import { useTrackMenu } from '../menus';
import { NowIndicator } from '../NowIndicator';
import { songRowSecondLine } from '../rowModel';
import { colors, type } from '../theme';

type Props = {
  item?: Collection | null;
  artwork: ArtworkInfo | null | undefined;
  /** Artists are round. */
  circle?: boolean;
  /** For something without artwork: its icon and the color behind it. */
  icon?: string;
  color?: string;
  title: string;
  subtitle?: string;
  /** A third line, such as the lyric or credit a search found the song by. */
  detail?: string;
  explicit?: boolean;
  /** Music that does not play: faded, still selectable. */
  dim?: boolean;
  /** Why it does not play, for VoiceOver; "Not available" by default. */
  dimReason?: string;
  /** The song playing, in the accent color with the playing indicator; whether it plays or waits for its audio. */
  current?: { playing: boolean; loading: boolean } | null;
  width: number;
  /**
   * A shorter card whose cover fills its left end, as an artist's top songs are drawn; the
   * full one has its cover inset, as search results are.
   */
  compact?: boolean;
  onPress: () => void;
  menu?: { actions: MenuAction[]; onAction: (id: string) => void };
};

/** The height of a full card and of a compact one. */
const cardHeight = 160;
export const compactCardHeight = 112;

/**
 * A result as the system's music app draws it in Search and among an artist's top songs: a
 * frosted card with the cover at its left and the title and what it is beside it. Focus lifts
 * the whole card and lightens it; holding the click opens its menu.
 */
export const ResultCard = memo(function ResultCard({
  item = null, artwork, circle, icon, color, title, subtitle, detail, explicit, dim, dimReason, current, width, compact, onPress, menu,
}: Props) {
  const focusPlay = useCollectionFocusPlay(item);
  const height = compact ? compactCardHeight : cardHeight;
  const cover = compact ? height : 120;
  const card = <Focusable
    accessibilityLabel={[title, subtitle, detail, explicit && 'Explicit', dim ? dimReason ?? 'Not available' : null].filter(Boolean).join(', ')}
    onPress={onPress}
    onFocusChange={focusPlay}
    scale={1.045}
    style={{ width }}
    liftStyle={styles.lift}
  >
    {({ focused }) => <View style={[styles.card, { height }, !compact && styles.inset, focused && styles.focused]}>
      <Artwork artwork={artwork} size={cover} circle={circle} radius={compact ? 0 : 10} focusEffect={false} icon={icon} color={color} dim={dim} />
      <View style={styles.words}>
        <View style={styles.titleLine}>
          {current && <NowIndicator playing={current.playing} loading={current.loading} color={focused ? colors.onFocused : colors.liked} />}
          <MarqueeText active={focused} style={[styles.title, dim && styles.dimText, current && styles.current, focused && styles.titleFocused]}>
            {title}
          </MarqueeText>
          {explicit && <ExplicitMark color={focused ? colors.onFocusedSecondary : colors.secondary} />}
        </View>
        {subtitle ? <Text numberOfLines={1} style={[styles.subtitle, focused && styles.subtitleFocused]}>{subtitle}</Text> : null}
        {detail ? <Text numberOfLines={1} style={[styles.detail, focused && styles.subtitleFocused]}>{detail}</Text> : null}
      </View>
    </View>}
  </Focusable>;
  return menu ? <Menu actions={menu.actions} onAction={menu.onAction} title={title}>{card}</Menu> : card;
});

/**
 * A song as a card. Choosing it runs `onPress` (play it, or for a song that does not play, open
 * its album); holding the click opens the song's menu.
 */
export const SongCard = memo(function SongCard({ track, subtitle, detail, width, compact, stale = false, forceDim = false, menuOptions, onPress }: {
  track: TrackSummary; subtitle?: string; detail?: string; width: number; compact?: boolean; stale?: boolean;
  /** Gray, as every song of a blocked artist is on their page. */
  forceDim?: boolean;
  /** The page it is on, which its menu does not offer again (an artist's songs, on their page). */
  menuOptions?: TrackActionOptions;
  onPress: () => void;
}) {
  const canPlay = useCanPlay(track);
  const playable = !forceDim && canPlay;
  const state = useCurrentTrackState(track.id);
  const loading = useTrackLoading(track.id);
  const { offline } = useRealtime();
  const viewer = useViewer();
  const menu = useTrackMenu(track, menuOptions);
  // The song playing says when it has waited long for its audio, as a row does.
  const line = songRowSecondLine({ credit: subtitle ?? `Song · ${track.artistCredit}`, loading: state ? loading : 'none' });
  return <ResultCard artwork={track.album?.artwork} title={track.title} subtitle={line} detail={detail}
    explicit={track.explicit ?? false} dim={!playable} dimReason={forceDim ? ARTIST_BLOCKED_LABEL : unavailableReason(track, offline, viewer)}
    current={state && { playing: state === 'playing', loading: loading !== 'none' }} width={width} compact={compact} onPress={onPress} menu={stale ? undefined : menu} />;
});

const styles = StyleSheet.create({
  lift: { borderRadius: 18 },
  card: { flexDirection: 'row', alignItems: 'center', gap: 20, borderRadius: 18, overflow: 'hidden', backgroundColor: colors.platter },
  inset: { paddingHorizontal: 20 },
  focused: { backgroundColor: colors.focused },
  words: { flex: 1, gap: 2, paddingRight: 20 },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  title: { ...type.bodyStrong, flexShrink: 1 },
  titleFocused: { color: colors.onFocused },
  dimText: { color: colors.tertiary },
  current: { color: colors.liked },
  subtitle: { ...type.body, color: colors.secondary },
  subtitleFocused: { color: colors.onFocusedSecondary },
  detail: { ...type.caption, fontSize: 25, color: colors.secondary, marginTop: 2 },
});
