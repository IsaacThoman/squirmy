import { fileSection, plural } from '@squirmy/client-core';
import { PLAYLIST_NAME_MAX_LENGTH, type Artwork, type PlaylistSummary, type TrackSummary as Track } from '@squirmy/contracts';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter, type ErrorBoundaryProps } from 'expo-router';
import { Fragment, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Dimensions, FlatList, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useAccount } from '../account/AccountProvider';
import { closeSheet, useCloseOwnSheet } from '../closeSheet';
import { awaitsTrackList } from '../data/albums';
import { usePlaylistActions, useTrack } from '../data/library';
import { useAlbum, useAllPlaylists, useArtist, useTrackFile, useTrackSonic, useTrackVersions } from '../data/queries';
import { useRealtime } from '../data/realtime';
import { useCanPlay, useViewer } from '../downloads/DownloadsProvider';
import { unavailableReason } from '../downloads/model';
import { announce } from '../inlineFeedback';
import { useTalkBackFocus } from '../material/useTalkBackFocus';
import {
  BottomSheet, Button, CircularProgress, ShownPageScheme, gutter, haptics, IconButton, list, ListItem, LoadingIndicator, QuickActions, SearchBar, SectionHeader, shape, sheetEnd,
  Text, TextField, useM3Colors, type ModalBottomSheetRef, type TextFieldHandle,
} from '../material';
import { usePlaybackState, useSessionSelection } from '../playback';
import { analysisRows, trackInfoNote, trackInfoSections, trackVersionRows, versionPickFailure, versionsNote, type VersionRow } from '../player/trackInfo';
import { logRenderError } from '../ScreenError';
import { Cover, Icon } from '../ui';
import { repeatedAddPrompt } from './albumActions';
import { useCapabilities } from './capabilities';
import { playlistAddFailure } from './failures';
import { usePageLinks } from './links';
import { CollectionCover, matches } from './shared';
import { creditEntries, starsLabel } from './trackActionList';
import { trackActionKey, useTrackActionRunner, useTrackActions, type TrackAction } from './trackActions';
import { halfDetent as restingDetent, leftSheetEntry, songSheet, type SongSheetRow } from './songSheet';
import { takeContinueOffer } from './continueOffer';
import { useVersionPick } from './useVersionPick';

/**
 * Android's song sheets: Track options, Credits, Track info, Add to playlist and Name playlist,
 * each a Material modal bottom sheet (Compose's, src/material). The routes that show them are
 * invisible hosts on Android (app/_layout.tsx): the sheet opens in its own window, so it is above
 * Now Playing too, and has the drag handle, the scrim and the predictive back gesture. What they
 * do is SessionSheets.tsx's, which iOS keeps showing (TrackSheets.ios.tsx).
 */

/** Up to this many playlists the sheet lists them all; beyond, a search field filters them. */
const fittingPlaylists = 8;
const headerCover = 56;
/** The song or album under a sheet's headline. */
const subjectCover = 40;
/** What a song sheet holds above its list (the header, the quick row and a divider) until it is measured. */
const sheetChrome = 212;
/** Compose's drag handle and the room around it at the sheet's top. */
const sheetHandle = 48;
/**
 * Material's gap above a modal bottom sheet at its tallest: the page stays in sight above it, and
 * the sheet, never pressed against the status bar, ends above the gesture bar.
 */
const sheetTopMargin = 72;


type SheetControl = {
  ref: RefObject<ModalBottomSheetRef | null>;
  /** The sheet was dragged away, or closed by the scrim or back: the route goes with it. */
  dismissed: () => void;
  /** Animates the sheet away, then runs `then` (which closes or replaces the route; by default it closes it). */
  leave: (then?: () => void) => void;
  /**
   * False once the sheet is leaving or its route is gone: an answer from the server that comes
   * later must not close the route a second time, which would close the page beneath.
   */
  open: RefObject<boolean>;
  /**
   * The sheet has gone from the screen. Its window goes with it at once rather than with the
   * route: Compose keeps a hidden sheet's window, scrim and all, until it leaves composition,
   * and until the route closed (a second on a busy phone) that invisible window took the next
   * tap, such as one on a row's ⋮.
   */
  gone: boolean;
};

function useSheetControl(): SheetControl {
  // Closes this sheet's own route: another sheet may be over it by the time it has animated away.
  const close = useCloseOwnSheet();
  const ref = useRef<ModalBottomSheetRef>(null);
  const open = useRef(true);
  const [gone, setGone] = useState(false);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  return {
    ref,
    open,
    gone,
    dismissed: () => {
      if (!open.current) return;
      open.current = false;
      setGone(true);
      close();
    },
    leave: (then = close) => {
      if (!open.current) return;
      open.current = false;
      const done = () => {
        setGone(true);
        then();
      };
      const hiding = ref.current?.hide();
      if (hiding) hiding.then(done, done);
      else done();
    },
  };
}

/**
 * A song sheet takes the colours of what it was opened from: the cover-coloured page on screen,
 * or Now Playing while it is open, or the app's own (`ShownPageScheme`). Every song sheet
 * follows that one rule; the menus a page opens itself sit in its scheme already.
 */
function inOpenerScheme<Props extends object>(Body: (props: Props) => ReactNode) {
  return function SheetInOpenerScheme(props: Props) {
    return <ShownPageScheme sheet><Body {...props} /></ShownPageScheme>;
  };
}

function Sheet({ control, title, halfDetent = false, detent, children }: {
  control: SheetControl; title: string; halfDetent?: boolean; detent?: ReturnType<typeof restingDetent>; children: ReactNode;
}) {
  if (control.gone) return null;
  return <BottomSheet title={title} sheetRef={control.ref} onDismiss={control.dismissed} halfDetent={halfDetent} detent={detent}>{children}</BottomSheet>;
}

/**
 * What the sheet is about. A sheet that does one thing (Add to playlist, Track info, Credits)
 * says so in its headline (titleLarge emphasized, as a bottom sheet's title is), with the song
 * or album under it as a smaller cover, title and artist; a song's menu is about the song, so
 * the song is its headline.
 */
function SheetHeader({ artwork, cover, headline, title, subtitle, onExpand }: {
  artwork?: Artwork | null; cover?: ReactNode; headline?: string; title: string; subtitle?: string | null; onExpand?: () => void;
}) {
  const colors = useM3Colors();
  const heading = useTalkBackFocus(true);
  const size = headline ? subjectCover : headerCover;
  return <View style={styles.headerBlock}>
    {headline ? <Text ref={heading} variant="titleLargeEmphasized" numberOfLines={2} accessibilityRole="header" style={styles.headline}>{headline}</Text> : null}
    <View style={[styles.header, headline ? styles.subject : null]}>
      {cover ?? <Cover artwork={artwork} size={size} radius={headline ? shape.small : shape.medium} />}
      <View style={styles.headerText}>
        <Text ref={headline ? undefined : heading} variant={headline ? 'bodyLargeEmphasized' : 'titleMediumEmphasized'} numberOfLines={headline ? 1 : 2}
          accessibilityRole={headline ? undefined : 'header'}
          accessibilityActions={onExpand ? [{ name: 'expand', label: 'Expand for more actions' }] : undefined}
          onAccessibilityAction={onExpand && (event => {
            if (event.nativeEvent.actionName === 'expand') onExpand();
          })}>{title}</Text>
        {subtitle ? <Text variant="bodyMedium" color={colors.onSurfaceVariant} numberOfLines={headline ? 1 : 2}>{subtitle}</Text> : null}
      </View>
    </View>
  </View>;
}

function Divider() {
  const colors = useM3Colors();
  return <View style={[styles.divider, { backgroundColor: colors.outlineVariant }]} />;
}

/** Small print under rows: a note, or in `error` what the server refused (the app has no toasts). */
function Note({ error = false, children }: { error?: boolean; children: string }) {
  const colors = useM3Colors();
  return <Text variant="bodySmall" color={error ? colors.error : colors.onSurfaceVariant} style={styles.note}
    accessibilityLiveRegion={error ? 'polite' : 'none'}>{children}</Text>;
}

export const TrackActionSheet = inOpenerScheme(function TrackActionSheet({ id, albumId, playlistId, itemId, nowPlaying = false }: {
  id: string; albumId?: string; playlistId?: string; itemId?: string;
  /** Opened from Now Playing for the song playing: without Play, which is the player's own button. */
  nowPlaying?: boolean;
}) {
  const control = useSheetControl();
  const { entryId } = useLocalSearchParams<{ entryId?: string }>();
  const changed = useSessionSelection(({ session }) => nowPlaying && leftSheetEntry(entryId, session.current?.id), Object.is);
  useEffect(() => { if (changed) control.leave(); }, [changed, control]);
  const colors = useM3Colors();
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const track = useTrack(id, albumId || null);
  // Opened from the row of the song playing from another list: "Continue from here" leads.
  const [continueHere] = useState(() => takeContinueOffer(id));
  const actions = useTrackActions(track, { playlist: playlistId && itemId ? { id: playlistId, itemId } : undefined, continueHere: continueHere !== null });
  const playable = useCanPlay(track);
  const { offline } = useRealtime();
  const viewer = useViewer();
  const { open } = useTrackActionRunner(true);
  const [rating, setRating] = useState(false);
  // The row of several artists (Go to artist, Block artist) shown opened in place.
  const [expanded, setExpanded] = useState<string | null>(null);
  const [chrome, setChrome] = useState(sheetChrome);
  const [chromeMeasured, setChromeMeasured] = useState(false);
  // Where each row of the list ends, by its key, for where the half-height detent rests.
  const rowEnds = useRef(new Map<string, number>());
  const [rowsMeasured, setRowsMeasured] = useState(0);
  const [detent, setDetent] = useState<ReturnType<typeof restingDetent>>(null);
  const settled = useRef(false);
  // The sheet animates away before the action runs, so a sheet or page it opens is not under it.
  const choose = (action: TrackAction) => control.leave(() => {
    if (action.id === 'continue') continueHere?.();
    else action.run?.();
    open(action);
  });
  // A rating shows on the stars at once; the sheet then goes as for any other action.
  const rate = (action: TrackAction) => {
    action.run?.();
    control.leave(() => open(action));
  };
  const { quick, groups } = songSheet(actions, { nowPlaying });
  // Rows opened in place (an artist each, the stars) come up under the half-height sheet's foot,
  // out of sight: the sheet grows to full height to show them. A no-op when it is there already.
  const reveal = () => { void control.ref.current?.expand(); };
  const item = (action: TrackAction, child = false, onAccessibilityFocus?: () => void) => {
    if (action.children) {
      return <RatingItem key={trackActionKey(action)} action={action} expanded={rating} onAccessibilityFocus={onAccessibilityFocus}
        onToggle={() => { if (!rating) reveal(); setRating(!rating); }} onRate={rate} />;
    }
    const tone = action.destructive ? colors.error : undefined;
    // In a submenu Go to artist's rows name the artist (Block's say what they do to whom); the icon is the parent's, beside it.
    // An artist's row in a submenu shows who it is, so it reads as a destination (or as whom Block acts on).
    const artistId = child ? (action.page?.page === 'artist' ? action.page.id : action.artistRef?.id) : undefined;
    const artistName = action.id === 'artist' ? action.subtitle ?? action.title : action.artistRef?.name ?? action.title;
    return <ListItem key={trackActionKey(action)} headline={child && action.id === 'artist' ? artistName : action.title}
      onAccessibilityFocus={onAccessibilityFocus} supporting={child ? undefined : action.subtitle} headlineColor={tone} style={child ? styles.child : undefined}
      leading={artistId ? { node: <ArtistAvatar id={artistId} name={artistName} /> }
        : child ? undefined : { icon: action.icon, color: tone ?? colors.onSurfaceVariant }} onPress={() => choose(action)} />;
  };
  const row = (entry: SongSheetRow, onAccessibilityFocus?: () => void) => entry.kind === 'action' ? item(entry.action, false, onAccessibilityFocus)
    : <Fragment key={entry.key}>
      <ListItem onAccessibilityFocus={onAccessibilityFocus} headline={entry.title} supporting={entry.subtitle} headlineColor={entry.destructive ? colors.error : undefined}
        leading={{ icon: entry.icon, color: entry.destructive ? colors.error : colors.onSurfaceVariant }}
        trailing={<Icon name={expanded === entry.key ? 'chevron.up' : 'chevron.down'} size={list.icon} color={colors.onSurfaceVariant} />}
        accessibilityHint={expanded === entry.key ? 'Hides the artists' : 'Shows each artist'}
        onPress={() => { if (expanded !== entry.key) reveal(); setExpanded(expanded === entry.key ? null : entry.key); }} />
      {expanded === entry.key && entry.children.map(child => item(child, true))}
    </Fragment>;
  // The sheet opens at about half the screen's height when it is taller (Material's partially
  // expanded state: the song, the quick row and the first rows), resting at the end of a row with
  // the next one fading into the gesture bar (`halfDetent`), and a drag up grows it to its content's
  // height. The list takes at most what the screen has left under Material's top margin, the
  // header and the quick row (measured: they grow with the font size and a two-line title), so
  // at full height the sheet never runs past the screen's foot and its last row rests above the
  // gesture bar.
  const room = height - insets.top - sheetTopMargin - sheetHandle - chrome;
  const rowCount = groups.reduce((count, group) => count + group.length, 0);
  // The detent is set once, from the rows as the sheet opens: rows opening in place later (an
  // artist list, the stars) never move where it rests.
  const measureRow = (key: string, end: number) => {
    rowEnds.current.set(key, end);
    setRowsMeasured(rowEnds.current.size);
  };
  useEffect(() => {
    if (settled.current || !track || !chromeMeasured || rowCount === 0 || rowsMeasured < rowCount) return;
    settled.current = true;
    setDetent(restingDetent({
      screen: Dimensions.get('screen').height, above: sheetHandle + chrome, rowEnds: [...rowEnds.current.values()], bottomInset: insets.bottom,
    }));
  }, [chrome, chromeMeasured, insets.bottom, rowCount, rowsMeasured, track]);
  return <Sheet title={track ? `Song options, ${track.title}` : 'Song options'} control={control} halfDetent detent={detent}>
    <View onLayout={event => {
      setChrome(event.nativeEvent.layout.height);
      setChromeMeasured(true);
    }}>
      {track
        ? <SheetHeader artwork={track.album?.artwork} title={track.title} onExpand={reveal}
          subtitle={playable ? track.artistCredit : `${track.artistCredit} · ${unavailableReason(track, offline, viewer)}`} />
        : <SheetHeader title="Track options" />}
      {track && quick.length > 0 && <QuickActions actions={quick.map(slot => ({
        key: slot.id, title: slot.title, icon: slot.icon, onPress: () => choose(slot.action),
      }))} />}
      <Divider />
    </View>
    {!track ? <View style={[styles.loading, { marginBottom: sheetEnd(insets.bottom) }]}><LoadingIndicator /></View>
      // A song's whole menu shows on a phone; opened artists or a large font size scroll, the last
      // row always clearing the gesture bar (Compose's sheet draws under it).
      : <ScrollView style={{ maxHeight: Math.max(height * 0.4, room) }}
        contentContainerStyle={[styles.rows, { paddingBottom: sheetEnd(insets.bottom) }]}>
        {groups.map((group, index) => <Fragment key={index}>
          {index > 0 && <Divider />}
          {group.map((entry, at) => {
            const key = `${index}-${at}`;
            // The next linear swipe can only see rows inside the window. Reveal the rest
            // as TalkBack reaches the last whole row, using the same detent as a drag.
            const atFold = detent !== null && rowEnds.current.get(key) === detent.lastRowEnd;
            return <View key={entry.kind === 'action' ? trackActionKey(entry.action) : entry.key}
              onLayout={event => measureRow(key, event.nativeEvent.layout.y + event.nativeEvent.layout.height)}>{row(entry, atFold ? reveal : undefined)}</View>;
          })}
        </Fragment>)}
      </ScrollView>}
  </Sheet>;
});

/** An artist's picture, 32 dp and round, or their initial on `primaryContainer` while it has none. */
function ArtistAvatar({ id, name }: { id: string; name: string }) {
  const colors = useM3Colors();
  const image = useArtist(id, { poll: false }).data?.image ?? null;
  if (image) return <Cover artwork={image} size={artistAvatar} radius={artistAvatar / 2} icon="person.crop.circle" />;
  return <View style={[styles.avatar, { backgroundColor: colors.primaryContainer }]}>
    <Text variant="labelLarge" color={colors.onPrimaryContainer}>{name.slice(0, 1).toUpperCase()}</Text>
  </View>;
}

const artistAvatar = 32;

/**
 * Rating, a submenu elsewhere: here a row that opens in place to five stars, filled up to the
 * song's rating. A star rates the song; the current one takes the rating away, as No rating does.
 */
function RatingItem({ action, expanded, onToggle, onRate, onAccessibilityFocus }: {
  action: TrackAction; expanded: boolean; onToggle: () => void; onRate: (action: TrackAction) => void; onAccessibilityFocus?: () => void;
}) {
  const colors = useM3Colors();
  const current = action.children?.find(child => child.checked)?.rating ?? 0;
  return <>
    <ListItem onAccessibilityFocus={onAccessibilityFocus} headline="Rating" supporting={current ? starsLabel(current) : 'Not rated'} leading={{ icon: 'star', color: colors.onSurfaceVariant }}
      trailing={<Icon name={expanded ? 'chevron.up' : 'chevron.down'} size={list.icon} color={colors.onSurfaceVariant} />}
      accessibilityHint={expanded ? 'Hides the stars' : 'Shows the stars to rate the song'} onPress={onToggle} />
    {expanded && <View style={styles.stars}>
      {[1, 2, 3, 4, 5].map(stars => {
        const choice = action.children?.find(child => child.rating === (stars === current ? 0 : stars));
        return <IconButton key={stars} icon={stars <= current ? 'star.fill' : 'star'} selected={stars <= current}
          accessibilityLabel={starsLabel(stars)} accessibilityHint={stars === current ? 'Takes the rating away' : `Rates the song ${starsLabel(stars)}`}
          disabled={!choice} onPress={() => choice && onRate(choice)} />;
      })}
    </View>}
  </>;
}

/**
 * Who wrote, produced and played on a song, from its menu's Credits: each credited artist with
 * their role (and instrument), opening their page.
 */
export const TrackCreditsSheet = inOpenerScheme(function TrackCreditsSheet({ id, albumId }: { id: string; albumId?: string }) {
  const control = useSheetControl();
  const { height } = useWindowDimensions();
  const { bottom } = useSafeAreaInsets();
  const track = useTrack(id, albumId || null);
  const { open } = useTrackActionRunner(true);
  return <Sheet title="Credits" control={control}>
    <SheetHeader artwork={track?.album?.artwork} headline="Credits" title={track?.title ?? 'Credits'} subtitle={track?.artistCredit} />
    <Divider />
    {/* Compose's sheet draws under the gesture bar: the list's end scrolls above it. */}
    <ScrollView style={{ maxHeight: height * 0.6 }} contentContainerStyle={[styles.rows, { paddingBottom: sheetEnd(bottom) }]}>
      {creditEntries(track ?? {}).map(credit => <ListItem key={credit.key} headline={credit.name} supporting={credit.role}
        leading={{ icon: 'music.mic' }} onPress={() => control.leave(() =>
          open({ id: 'artist', title: credit.name, icon: 'music.mic', page: { page: 'artist', id: credit.artistId } }))} />)}
    </ScrollView>
  </Sheet>;
});

/**
 * Track info for the song playing: where it plays, its file, how it reaches that device and the
 * normalization applied, its tempo and key, then the versions of the song the server holds. The
 * audio facts are the playing device's own report; before the song has played (a restored
 * queue, paused), its file is described from the server, and only how it plays waits for it.
 */
export const TrackInfoSheet = inOpenerScheme(function TrackInfoSheet() {
  const control = useSheetControl();
  const { height } = useWindowDimensions();
  const { bottom } = useSafeAreaInsets();
  const { track, signal, output, session, current } = usePlaybackState();
  const { offline } = useRealtime();
  const capabilities = useCapabilities();
  const where = { signal, output: session.activeDeviceId ? output : null };
  const reported = trackInfoSections(where);
  const file = useTrackFile(track?.id, current?.albumId, { enabled: !signal && !offline }).data;
  const sections = signal || !file ? reported : [...reported, fileSection(file)];
  const note = trackInfoNote(where);
  const sonic = useTrackSonic(capabilities.sonicAnalysis ? track?.id : undefined);
  const analysis = capabilities.sonicAnalysis ? analysisRows(sonic.data) : [];
  return <Sheet title="Track info" control={control}>
    <SheetHeader artwork={track?.album?.artwork} headline="Track info" title={track?.title ?? 'Not playing'}
      subtitle={track ? [track.artistCredit, track.album?.title].filter(Boolean).join(' · ') : undefined} />
    <Divider />
    <ScrollView style={{ maxHeight: height * 0.65 }} contentContainerStyle={[styles.rows, { paddingBottom: sheetEnd(bottom) }]}>
      {sections.map(section => <Facts key={section.title} title={section.title} rows={section.rows} />)}
      {note && <Note>{note}</Note>}
      {analysis.length > 0 && <Facts title="Analysis" rows={analysis} />}
      {current && capabilities.formatPicker && <TrackVersionsSection open={control.open} trackId={current.trackId} albumId={current.albumId ?? null}
        playing={signal?.trackId === current.trackId ? signal.source.versionId ?? undefined : undefined} />}
    </ScrollView>
  </Sheet>;
});

/**
 * A section of label and value pairs, such as the song's file and how it plays: 48 dp rows, the
 * label at the start in `onSurfaceVariant`, the value at the end in `onSurface` and a step
 * heavier, so the column of values is what the eye runs down. A long value wraps under itself.
 */
function Facts({ title, rows }: { title: string; rows: readonly { label: string; value: string }[] }) {
  const colors = useM3Colors();
  return <View>
    <SectionHeader variant="list" title={title} />
    {rows.map(row => <View key={row.label} style={styles.fact} accessible accessibilityLabel={`${row.label}: ${row.value}`}>
      <Text variant="bodyLarge" color={colors.onSurfaceVariant} style={styles.factLabel}>{row.label}</Text>
      <Text variant="bodyLargeEmphasized" style={styles.factValue}>{row.value}</Text>
    </View>)}
  </View>;
}

/**
 * The versions of the song playing, when the server holds two or more: which one plays by
 * default for this user, on every device. A pick reaches the song the next time it starts; the
 * play under way goes on. Nothing offline. (SessionSheets.tsx has iOS's; the logic is the same.)
 */
function TrackVersionsSection({ trackId, albumId, playing, open }: {
  trackId: string; albumId: string | null; playing: string | undefined; open: RefObject<boolean>;
}) {
  const colors = useM3Colors();
  const { offline } = useRealtime();
  const versions = useTrackVersions(trackId, albumId, { enabled: !offline });
  const pickVersion = useVersionPick();
  // The row being picked: it waits for the server with a spinner in place of its check mark.
  const [picking, setPicking] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  // Another song started under the sheet: what failed was about the last one.
  useEffect(() => setFailure(null), [trackId]);
  const rows = trackVersionRows(versions.data, { albumId, playing });
  if (offline || !rows.length) return null;
  const choose = (row: VersionRow) => {
    if (picking || row.picked) return;
    setPicking(row.key);
    setFailure(null);
    pickVersion('track', trackId, row.versionId).then(() => {
      if (!open.current) return;
      setPicking(null);
      haptics.confirm();
    }, () => {
      if (!open.current) return;
      setPicking(null);
      setFailure(versionPickFailure);
      haptics.reject();
      announce(versionPickFailure);
    });
  };
  return <View>
    <SectionHeader variant="list" title="Versions" />
    {rows.map(row => <ListItem key={row.key} headline={row.title} supporting={row.subtitle} leading={{ icon: row.icon }}
      selected={row.picked} style={styles.choice} onPress={() => choose(row)}
      trailing={picking === row.key ? <CircularProgress progress={null} />
        : row.picked ? <Icon name="checkmark" size={list.icon} color={colors.onSecondaryContainer} /> : undefined} />)}
    <Note error={Boolean(failure)}>{failure ?? versionsNote}</Note>
  </View>;
}

/**
 * The songs a playlist sheet adds: one track, or with no `trackId` every song `albumId` lists,
 * which wait for the album. Undefined until they are known. (A copy of SessionSheets.tsx's.)
 */
function useSongsToAdd(trackId: string | undefined, albumId: string | undefined) {
  const track = useTrack(trackId || null, albumId || null);
  const wholeAlbum = !trackId && albumId ? albumId : '';
  const album = useAlbum(wholeAlbum, { enabled: Boolean(wholeAlbum) }).query.data;
  if (!wholeAlbum) return { songs: track ? [track] : undefined, track, album: undefined };
  const songs = album && !awaitsTrackList(album) ? album.discs.flatMap(disc => disc.tracks) : undefined;
  return { songs, track: undefined, album };
}

/** Songs the playlist has already, and what to ask before they go in again. */
type Repeated = {
  playlist: PlaylistSummary; all: readonly Track[]; repeated: readonly Track[];
  title: string; message: string; skip: string | null;
};

/**
 * Opened from a track's or an album's actions: adds the songs to one of the user's playlists,
 * most recently changed first, or to a new one. Many playlists get a search field.
 */
export const AddToPlaylistSheet = inOpenerScheme(function AddToPlaylistSheet({ trackId, albumId }: { trackId?: string; albumId?: string }) {
  const control = useSheetControl();
  const router = useRouter();
  const colors = useM3Colors();
  const { height, width } = useWindowDimensions();
  const { bottom } = useSafeAreaInsets();
  const { songs, track, album } = useSongsToAdd(trackId, albumId);
  const { state } = useAccount();
  const userId = state.status === 'signedIn' ? state.user.id : null;
  const all = useAllPlaylists();
  const owned = all.items.filter(playlist => playlist.ownerId === userId || playlist.collaboratorRole);
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const playlists = usePlaylistActions();
  // The playlist being added to: the sheet waits for the server with a spinner on its row.
  const [adding, setAdding] = useState<string | null>(null);
  const sending = useRef(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [question, setQuestion] = useState<Repeated | null>(null);
  // As in Apple Music, songs the playlist already has are added again only when asked to; for an
  // album, as on web, Skip adds only the others. The question is a step of this sheet rather than
  // a dialog over it: it has three answers, and Don't add comes back to the list, so another
  // playlist can be chosen instead.
  const ask = (playlist: PlaylistSummary, all: readonly Track[], repeated: readonly Track[]) => {
    const prompt = repeatedAddPrompt(playlist.name, all, repeated);
    if (!prompt) return send(playlist, all, false);
    setQuestion({ playlist, all, repeated, ...prompt });
  };
  // The sheet closes once the server has the songs: the playlist's new count is the confirmation.
  // A refusal is said here, and the sheet stays to try again.
  const send = (playlist: PlaylistSummary, tracks: readonly Track[], anyway: boolean) => {
    if (sending.current) return;
    sending.current = true;
    setQuestion(null);
    setAdding(playlist.id);
    setFailed(null);
    playlists.add(playlist, tracks, { anyway }).then(({ skipped }) => {
      sending.current = false;
      if (!control.open.current) return;
      setAdding(null);
      // The server left out a duplicate the phone didn't know of (its copy of the playlist was
      // old). One song is asked about again; of many, the others are in, which is what was meant.
      if (skipped && tracks.length === 1) return ask(playlist, tracks, tracks);
      haptics.confirm();
      control.leave();
    }, () => {
      sending.current = false;
      if (!control.open.current) return;
      setAdding(null);
      const message = playlistAddFailure(playlist.name);
      setFailed(message);
      haptics.reject();
      announce(message);
    });
  };
  // What the playlist has already is looked up first, with the row's spinner, as on web.
  const add = (playlist: PlaylistSummary) => {
    if (!songs?.length || sending.current) return;
    const known = songs.length === 1 ? playlists.has(playlist.id, songs[0]!.id) : undefined;
    if (known !== undefined) return ask(playlist, songs, known ? songs : []);
    sending.current = true;
    setAdding(playlist.id);
    void playlists.repeated(playlist.id, songs).then(repeated => {
      sending.current = false;
      if (!control.open.current) return;
      setAdding(null);
      ask(playlist, songs, repeated);
    });
  };
  const create = () => control.leave(() => router.replace({ pathname: '/name-playlist', params: {
    mode: 'create', name: album?.title ?? track?.title ?? '', trackId: trackId ?? '', albumId: albumId ?? '',
  } }));
  const many = owned.length > fittingPlaylists;
  const shown = many ? owned.filter(playlist => matches(query, playlist.name)) : owned;
  const what = album
    ? songs ? `${album.artistCredit} · ${plural(songs.length, 'song')}` : album.artistCredit
    : track?.artistCredit;

  if (question) {
    return <Sheet title={question.title} control={control}>
      <View style={styles.form}>
        <Text variant="headlineSmallEmphasized" accessibilityRole="header">{question.title}</Text>
        <Text variant="bodyMedium" color={colors.onSurfaceVariant}>{question.message}</Text>
        <View style={styles.actions}>
          <Button variant="text" label="Don’t add" onPress={() => setQuestion(null)} />
          {question.skip ? <Button variant="tonal" label={question.skip} onPress={() => {
            const there = new Set(question.repeated.map(song => song.id));
            send(question.playlist, question.all.filter(song => !there.has(song.id)), false);
          }} /> : null}
          <Button label="Add anyway" onPress={() => send(question.playlist, question.all, true)} />
        </View>
      </View>
    </Sheet>;
  }

  return <Sheet title="Add to playlist" control={control}>
    <SheetHeader headline="Add to playlist" title={album?.title ?? track?.title ?? ''} subtitle={what}
      artwork={album ? album.artwork : track?.album?.artwork} />
    {many && <SearchBar value={query} onChangeText={setQuery} placeholder="Find a playlist" style={styles.search}
      onFocus={() => setSearching(true)} onBlur={() => setSearching(false)} />}
    <Divider />
    {failed && <Note error>{failed}</Note>}
    {/* An album whose songs the server is still looking up has nothing to add yet. */}
    {album && !songs && <Note>Looking up the album’s songs…</Note>}
    {album && songs?.length === 0 && <Note>The server doesn’t know this album’s songs yet.</Note>}
    {/* With the keyboard up the list is shorter, so the sheet still fits above it. */}
    <FlatList data={shown} keyExtractor={playlist => playlist.id} extraData={adding}
      // As wide as the sheet, so a long name wraps (two lines) and ends in an ellipsis inside it rather than running off its edge.
      style={{ maxHeight: height * (searching ? 0.3 : 0.55), width }} contentContainerStyle={[styles.rows, { paddingBottom: sheetEnd(bottom) }]}
      // Rows going under the gesture bar fade out rather than being cut at the screen's foot. React
      // Native draws the fade whatever the scroll, so it is as long as the room under the last
      // row: at the end of the list the last row rests whole above it.
      fadingEdgeLength={{ start: 0, end: sheetEnd(bottom) }}
      keyboardShouldPersistTaps="handled"
      // The new playlist's tile is the sheet's own tonal colour, as its quick rows and chosen rows are, not a block of `primaryContainer`.
      ListHeaderComponent={query ? undefined : <ListItem headline="New playlist" onPress={create} leading={{ node:
        <View style={[styles.newPlaylist, { backgroundColor: colors.secondaryContainer }]}>
          <Icon name="plus" size={list.icon} color={colors.onSecondaryContainer} />
        </View> }} />}
      ListEmptyComponent={query ? <Note>No playlists match.</Note> : undefined}
      renderItem={({ item: playlist }) => <ListItem headline={playlist.name} headlineLines={2} supporting={plural(playlist.trackCount, 'song')}
        leading={{ node: <CollectionCover item={{ artworks: playlist.artworks, special: 'playlist', title: playlist.name }} size={list.image} radius={shape.small} /> }}
        trailing={adding === playlist.id ? <CircularProgress progress={null} /> : undefined}
        accessibilityHint={adding === playlist.id ? 'Adding' : undefined} onPress={() => add(playlist)} />} />
  </Sheet>;
});

/** Names a new playlist (adding the songs of `trackId` or, without one, of `albumId`, when given) or renames one. */
export const NamePlaylistSheet = inOpenerScheme(function NamePlaylistSheet({ mode, id, name, trackId, albumId, initialTracks }: {
  mode: 'create' | 'rename'; id?: string; name?: string; trackId?: string; albumId?: string; initialTracks?: Track[];
}) {
  const control = useSheetControl();
  const router = useRouter();
  const colors = useM3Colors();
  const link = usePageLinks();
  const capabilities = useCapabilities();
  const chosen = useSongsToAdd(trackId, albumId);
  const songs = initialTracks ?? chosen.songs;
  // Songs were chosen to start the playlist with, whether or not they have loaded yet.
  const withSongs = Boolean(initialTracks || trackId || albumId);
  const playlists = usePlaylistActions();
  // A new playlist is named after the song by default, and a song's title can be longer than a name may be.
  const [value, setValue] = useState((name ?? '').slice(0, PLAYLIST_NAME_MAX_LENGTH));
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  // Made, but the songs not added to it: trying again adds them to this one rather than making another.
  const created = useRef<PlaylistSummary | null>(null);
  const input = useRef<TextFieldHandle>(null);
  // `autoFocus` would run while the field is mounting, before the sheet has put it in its window,
  // and the keyboard would not open. Focus it once the sheet has come up.
  useEffect(() => {
    const timer = setTimeout(() => input.current?.focus(), 350);
    return () => clearTimeout(timer);
  }, []);
  // An album's songs are waited for; a song not found here makes the playlist empty, as before.
  const waiting = !trackId && Boolean(albumId) && songs === undefined;
  const ready = Boolean(value.trim()) && (mode === 'create' || value.trim() !== name) && !saving && !waiting;
  // The sheet closes once the server has the name (and the songs), so a refusal leaves the text
  // here to try again, and says so under the field.
  const save = () => {
    if (!ready) return;
    setSaving(true);
    setFailed(null);
    const fail = (message: string) => () => {
      if (!control.open.current) return;
      setSaving(false);
      setFailed(message);
      haptics.reject();
      announce(message);
    };
    if (mode === 'rename' && id) {
      playlists.rename(id, value.trim()).then(() => {
        if (!control.open.current) return;
        haptics.confirm();
        control.leave();
      }, fail('Couldn’t rename the playlist. Try again.'));
      return;
    }
    const made = created.current ? Promise.resolve(created.current) : playlists.create(value.trim()).then(playlist => {
      created.current = playlist;
      return playlist;
    });
    made.then(playlist => {
      const added = songs?.length ? playlists.add(playlist, songs) : Promise.resolve();
      added.then(() => {
        if (!control.open.current) return;
        haptics.confirm();
        control.leave(() => {
          closeSheet(router);
          // Made from the Library, the new playlist opens, ready for songs; made while adding songs, the person stays where they were.
          if (!withSongs) router.navigate(link('playlist', playlist.id));
        });
      }, fail(`Made “${playlist.name}”, but couldn’t add ${songs?.length === 1 ? 'the song' : 'the songs'}. Try again.`));
    }, fail('Couldn’t create the playlist. Try again.'));
  };
  return <Sheet title={mode === 'rename' ? 'Rename playlist' : 'New playlist'} control={control}>
    <View style={styles.form}>
      <Text variant="headlineSmallEmphasized" accessibilityRole="header">{mode === 'rename' ? 'Rename playlist' : 'New playlist'}</Text>
      <TextField label="Playlist name" value={value} onChangeText={setValue} ref={input} maxLength={PLAYLIST_NAME_MAX_LENGTH} counter
        error={Boolean(failed)} supportingText={failed} disabled={saving} returnKeyType="done" onSubmitEditing={save} />
      <View style={styles.actions}>
        {saving ? <CircularProgress progress={null} /> : null}
        <Button variant="text" label="Cancel" onPress={() => control.leave()} />
        <Button label={mode === 'rename' ? 'Save' : withSongs ? 'Create and add' : 'Create'} disabled={!ready} onPress={save} />
      </View>
    </View>
    {/* Made from the Library, the list can be a mix instead: songs the server picks, made again on a schedule. */}
    {mode === 'create' && !withSongs && capabilities.customMixes && <>
      <Divider />
      <ListItem headline="New mix" supporting="Songs picked for you, refreshed on a schedule"
        leading={{ icon: 'waveform', color: colors.onSurfaceVariant }}
        onPress={() => control.leave(() => router.replace('/custom-mix'))} />
    </>}
  </Sheet>;
});

/** A song sheet that hit an error, in place of what it shows: a way to try again, or close it. */
export function TrackSheetError({ error, retry }: ErrorBoundaryProps) {
  const control = useSheetControl();
  const colors = useM3Colors();
  useEffect(() => logRenderError('A sheet', error), [error]);
  return <Sheet title="Something went wrong" control={control}>
    <View style={styles.form}>
      <Text variant="headlineSmallEmphasized" accessibilityRole="header">Something went wrong</Text>
      <Text variant="bodyMedium" color={colors.onSurfaceVariant}>This hit an error. Try again, or close it.</Text>
      <View style={styles.actions}>
        <Button variant="text" label="Close" onPress={() => control.leave()} />
        <Button label="Try again" onPress={() => void retry()} />
      </View>
    </View>
  </Sheet>;
}

const styles = StyleSheet.create({
  headerBlock: { paddingBottom: 16, gap: 12 },
  headline: { paddingHorizontal: 24 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 24 },
  subject: { gap: 12 },
  headerText: { flex: 1, gap: 2 },
  divider: { height: 1, marginVertical: 8 },
  rows: { paddingBottom: 8 },
  loading: { alignItems: 'center', paddingVertical: 24 },
  // Under the Rating row's text, each star a 48 dp target.
  stars: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingLeft: list.padding + list.icon + list.gap - 8, paddingBottom: 8 },
  note: { paddingHorizontal: gutter, paddingVertical: 8 },
  fact: { flexDirection: 'row', gap: 16, paddingHorizontal: gutter, paddingVertical: 12, minHeight: 48, alignItems: 'center' },
  factLabel: { flexShrink: 0, maxWidth: '45%' },
  factValue: { flex: 1, textAlign: 'right' },
  choice: { marginHorizontal: 8 },
  // A submenu's rows sit under its text, as the rating's stars do.
  child: { paddingLeft: list.icon + list.gap },
  avatar: { width: artistAvatar, height: artistAvatar, borderRadius: artistAvatar / 2, alignItems: 'center', justifyContent: 'center' },
  search: { marginHorizontal: gutter, marginBottom: 8 },
  newPlaylist: { width: list.image, height: list.image, borderRadius: shape.small, alignItems: 'center', justifyContent: 'center' },
  form: { paddingHorizontal: 24, paddingBottom: 16, gap: 16 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', gap: 8 },
});
