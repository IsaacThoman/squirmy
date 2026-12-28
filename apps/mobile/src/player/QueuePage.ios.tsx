import MaskedViewClass from '@react-native-masked-view/masked-view';
import { LinearGradient } from 'expo-linear-gradient';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type ReactElement } from 'react';
import { Alert, Platform, StyleSheet, useWindowDimensions, View, type ViewProps } from 'react-native';
import Animated, { useAnimatedProps, useAnimatedReaction } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { addedByName, queueBehind } from '@squirmy/client-core';
import type { QueueEntry, TrackSummary } from '@squirmy/contracts';
import { Lists, NativeList, type ListItem, type ListMenuEntry, type NativeListProps } from '../../modules/lists';
import { useAccount, useSharingEnabled, useWantlistEnabled } from '../account/AccountProvider';
import { useArtworkImage, useArtworkSources } from '../data/artwork';
import { useLikeChanges, useLikeFailures, useLiked, useLikeFailure, useTrack, useTrackStore, useWanted, useWantFailure } from '../data/library';
import { useRatingsEnabled } from '../data/queries';
import { useRealtime } from '../data/realtime';
import { useAvailability, useCanPlay, useTrackDownload, useViewer } from '../downloads/DownloadsProvider';
import { useCapabilities } from '../library/capabilities';
import { trackLinks } from '../library/trackActionList';
import {
  trackActionKey, trackActions, useDownloadedOnItsOwn, useRunTrackAction, useTrackActionRunner, type TrackAction,
} from '../library/trackActions';
import { quickActions } from '../library/songListItems';
import { runTrackEntry } from '../native/menuEntries';
import { useListData } from '../native/nativeList';
import {
  useCurrentEntryId, useCurrentTrack, useCurrentTrackState, useJam, usePlaybackActions, usePlaybackModes, useSessionQueue, useSlowLoading,
} from '../playback';
import { unavailableOpacity, useColors } from '../theme';
import { selectionFeedback } from './design';
import { tabletArtworkLimit, tabletPaneTextStep, tabletPaneWidth } from './layout';
import { listHeart } from './liked';
import { playerMenuEntries } from './playerMenu';
import { useNowPlayingMenu } from './useNowPlayingMenu';
import { STILL_LOADING_LABEL } from './loading';
import {
  isUpcoming, queueAcross, queueDropTarget, queueHistoryPrompt, QueueItemCache, queueItemEntry, queueListSnapshot, queueMoveNotice, queueNear, queuePartEntries, queuePosition, queueStep,
  upcomingLists, type QueuePart, type QueueSwipe, type QueueTarget,
} from './queueList';
import type { QueueProps } from './QueuePage';
import { queuedEntryActions, queuePlacement, queuePlacementEntries, runQueuedEntry, type QueuePosition } from './session';
import { useCurrentTrackHeart } from './useCurrentTrackHeart';
import { useStatusLines } from './usePlaybackStatus';
import { usePlayerTransition } from './transition';
import { usePlayerShown } from './visibility';
import type { HeartButton } from '../library/heart';

/** The page lays out the song playing itself, which scrolls with the queue. */
export const queueShowsNowPlaying = true;

/** A queue row's cover, in points: the rendition `Cover` would load for it. */
const rowCover = 48;
/** Rows whose songs are loaded around the view: a chunk either side of what the list reports. */
const firstRows = 25;

type Ranges = Readonly<Record<string, readonly [number, number]>>;
type MenuRequest = { request: number; item: string; menu: 'row' | 'links' };
/** What choosing an entry of a menu that was opened does, kept by row until its menu opens again. */
type Selector = (id: string) => void;

const AnimatedList = NativeList && Animated.createAnimatedComponent(NativeList);

/**
 * Laid out and scrolled as Apple Music's queue, in a native list (`modules/lists`): it rests on
 * the song playing, with Shuffle, Repeat and Autoplay below it as one row of toggles, then Next
 * in queue (the songs queued by hand, while there are any), Next from (the rest of what plays,
 * under its name) and the Autoplay suggestions as headed lists whose rows carry reorder handles. The history is above, out of view: scrolled into and let go of partway, the
 * page settles back on the song playing or a full screen into the history. The heading of the
 * part in view pins to the top, under the toggles once the song playing has scrolled away. A
 * row is the song, its heart (filled in the accent while liked, as everywhere) and the handle; a swipe
 * to the left removes it and a press and hold opens its menu, as in Apple Music. Nothing in the
 * list is a React view: rows are UIKit cells drawn from data
 * (`queueListSnapshot`), and only rows near the view load their songs.
 */
export default function QueuePage({ listId = 'queue', selected = true, nowPlaying = false, nowPlayingShift, nowPlayingArtwork }: QueueProps) {
  const colors = useColors();
  const modes = usePlaybackModes();
  const queue = useSessionQueue();
  const actions = usePlaybackActions();
  const jam = useJam();
  const { state: auth } = useAccount();
  const userId = auth.status === 'signedIn' ? auth.user.id : null;
  const shown = usePlayerShown();
  const active = selected && shown;
  const store = useTrackStore();
  const summaries = useSummariesVersion(active);
  const availability = useAvailability();
  const artworkSource = useArtworkSources();
  const heart = useCurrentTrackHeart();
  const nowItem = useNowPlayingItem(nowPlaying, heart.heart);
  const status = useStatusLines().line;
  const { runQueued, run } = useQueueHandlers(queue.manual.length);
  const likes = useLikeChanges();
  const likeFailures = useLikeFailures();
  const [ranges, setRanges] = useState<Ranges | null>(null);
  const rangesRef = useRef<Ranges | null>(null);
  const [itemCache] = useState(() => new QueueItemCache());
  const [requests, setRequests] = useState<MenuRequest[]>([]);
  const [homeRequest, setHomeRequest] = useState(0);
  const selectors = useRef(new Map<string, Selector>());
  const lastBuilt = useRef<{ snapshot: ReturnType<typeof queueListSnapshot>['snapshot']; items: ReturnType<typeof queueListSnapshot>['items'] } | null>(null);

  const { snapshot, items } = useMemo(() => {
    // Keep the previous snapshot while Queue is hidden or Now Playing is collapsed so background
    // broadcasts and Frame 0 of opening Cover never rebuild and JSON-stringify the full queue.
    if (!active && lastBuilt.current) return lastBuilt.current;
    void summaries;
    const behind = queueBehind(queue.history, queue.playedInCycle);
    const counts = {
      history: behind.history.length,
      previous: behind.previous.length,
      manual: queue.manual.length,
      upNext: queue.queue.length,
      autoplay: queue.autoplayQueue.length,
    };
    const near = queueNear(counts, ranges);
    const fetchNear = queueNear(counts, ranges, firstRows);
    const built = queueListSnapshot({
      queue, modes, nowPlaying: nowItem,
      near,
      cache: itemCache,
      // Only rows immediately around the viewport trigger network fetches; the wider ±75 window reads cached summaries.
      track: (entry, part, index) => fetchNear(part, index, counts[part])
        ? store.get(entry.trackId, entry.albumId) : store.peek(entry.trackId, entry.albumId),
      canPlay: availability.canPlay,
      offline: availability.offline,
      viewer: availability.viewer,
      addedBy: entry => jam ? addedByName({ jam }, entry, userId) : null,
      cover: artwork => artworkSource(artwork, rowCover),
      heart: track => listHeart(likes.get(`track:${track.id}`) ?? track.liked ?? false, track.title, likeFailures.get(`track:${track.id}`)),
    });
    lastBuilt.current = built;
    return built;
  }, [active, artworkSource, availability, itemCache, jam, likeFailures, likes, modes, nowItem, queue, ranges, store, summaries, userId]);
  const { resync } = useListData(listId, snapshot, items);

  // What the handlers read when an event comes, without making them new on every render.
  const latest = useRef({ items, queue, heart, status, likes, modes });
  latest.current = { items, queue, heart, status, likes, modes };

  // Opened again, the page is back on the song playing, as Apple Music's queue is. Left, the
  // player's own artwork and lines start from where the page has them: read once, now.
  const readShift = useCallback(() => {
    const shift = Lists?.homeShift(listId);
    if (shift != null) nowPlayingShift?.set(shift);
  }, [listId, nowPlayingShift]);
  // Collapsing the whole player leaves Queue selected. Read once as the gesture
  // starts in case the list is still coasting and hasn't sent onRest yet.
  const { motion } = usePlayerTransition();
  useAnimatedReaction(
    () => selected && nowPlaying && motion.active.value && (motion.dragging.value || !motion.expanding.value),
    (leaving, before) => {
      if (leaving && !before) scheduleOnRN(readShift);
    },
  );
  // Made again on the page while open (an unfolded iPhone closes, an iPad's window narrows), the
  // list takes its place back: the player's own artwork goes to where the song playing is in it.
  useLayoutEffect(() => {
    if (selected) readShift();
  }, []);
  const wasSelected = useRef(selected);
  useLayoutEffect(() => {
    if (selected === wasSelected.current) return;
    wasSelected.current = selected;
    if (selected) {
      setHomeRequest(count => count + 1);
      nowPlayingShift?.set(0);
    } else {
      readShift();
    }
  }, [nowPlayingShift, readShift, selected]);

  // A song moved into another part of what plays next can be taken back with Undo on the player.
  const moveTo = useCallback((item: string, entry: { part: QueuePart; entryId: string }, target: QueueTarget) => {
    if (target.part === entry.part) return actions.moveInQueue(entry.entryId, target.index);
    const row = latest.current.items[item];
    const title = row?.kind === 'queue' && row.titleTone !== 'pending' ? row.title : undefined;
    return actions.moveInQueue(entry.entryId, target.index, upcomingLists[target.part], queueMoveNotice(target.part, latest.current.modes.context, title));
  }, [actions]);

  const select = useCallback((item: string, id: string) => {
    const entry = queueItemEntry(item);
    const placement = queuePlacement(id);
    if (entry && placement) {
      const position = queuePosition(latest.current, entry.part, entry.entryId);
      if (!position || !isUpcoming(entry.part)) return;
      if (placement === 'up' || placement === 'down') {
        // Up from the top of a part, or down from its end, crosses into the part shown next to it.
        const target = queueStep(latest.current.queue, latest.current.modes.autoplay, entry.part, entry.entryId, placement);
        return target ? moveTo(item, entry, target) : undefined;
      }
      const row = latest.current.items[item];
      return actions.removeWithUndo(entry.entryId, row?.kind === 'queue' && row.titleTone !== 'pending' ? row.title : undefined);
    }
    selectors.current.get(item)?.(id);
  }, [actions, moveTo]);

  /** The song of a row, if its summary is in. */
  const rowTrack = useCallback((item: string): TrackSummary | undefined => {
    const entry = queueItemEntry(item);
    const found = entry && findEntry(latest.current.queue, entry.part, entry.entryId);
    return found ? store.peek(found.trackId, found.albumId) : undefined;
  }, [store]);

  const onAction = useCallback<NativeListProps['onAction']>(({ nativeEvent: event }) => {
    switch (event.type) {
      case 'play': {
        const entry = queueItemEntry(event.item);
        const row = latest.current.items[event.item];
        // A gray or loading row has nothing to play.
        if (!entry || row?.kind !== 'queue' || row.titleTone) return;
        if (entry.part === 'history') {
          const found = latest.current.queue.history.find(item => item.id === entry.entryId);
          const track = found && store.peek(found.trackId, found.albumId);
          if (track) actions.playNow(track);
        } else {
          actions.playQueueEntry(entry.entryId);
        }
        return;
      }
      case 'select': return select(event.item, event.id);
      case 'header':
        if (event.item === 'heading:history') {
          Alert.alert(`${queueHistoryPrompt.label}?`, queueHistoryPrompt.detail, [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Clear history', style: 'destructive', onPress: actions.clearHistory },
          ]);
        } else if (event.item === 'heading:manual') {
          actions.clearQueue();
        }
        return;
      case 'toggle':
        selectionFeedback();
        if (event.id === 'shuffle') actions.toggleShuffle();
        else if (event.id === 'repeat') actions.cycleRepeat();
        else if (event.id === 'autoplay') actions.toggleAutoplay();
        return;
      case 'heart': {
        if (event.item === 'now') return latest.current.heart.toggle();
        const track = rowTrack(event.item);
        if (!track) return;
        selectionFeedback();
        const saved = latest.current.likes.get(`track:${track.id}`) ?? track.liked ?? false;
        return run(track, saved ? quickActions.unlike : quickActions.like);
      }
      case 'swipe': {
        const entry = queueItemEntry(event.item);
        const row = latest.current.items[event.item];
        // Only what the row offers: the snapshot may have changed since it was swiped.
        if (!entry || row?.kind !== 'queue' || ![...row.leading ?? [], ...row.trailing ?? []].includes(event.id)) return;
        const title = row.titleTone !== 'pending' ? row.title : undefined;
        switch (event.id as QueueSwipe) {
          case 'remove': return actions.removeWithUndo(entry.entryId, title);
          case 'removeHistory': return actions.removeWithUndo(entry.entryId, title, 'history');
          case 'end': {
            const end = latest.current.queue.manual.length - 1;
            if (end >= 0 && actions.moveInQueue(entry.entryId, end)) selectionFeedback();
            return;
          }
          case 'last': {
            // The song joins the end of Next in queue; the row it was swiped on stays where it is.
            const track = rowTrack(event.item);
            if (!track) return;
            if (actions.enqueue([track], 'last')) selectionFeedback();
            return;
          }
        }
        return;
      }
      case 'status': return latest.current.status?.action?.run();
    }
  }, [actions, rowTrack, run, select, store]);

  // The list says which part the moved row is in now (its own, or another of what plays next) and
  // which row it now follows; its place is worked out against the queue as it is now, which may
  // have changed (a song ended) since the drag began.
  const onMove = useCallback<NativeListProps['onMove']>(({ nativeEvent: { item, section, after } }) => {
    resync();
    const entry = queueItemEntry(item);
    if (!entry || !isUpcoming(section)) return;
    const neighbour = after ? queueItemEntry(after)?.entryId ?? null : null;
    if (after && !neighbour) return;
    const target = queueDropTarget(latest.current.queue, entry, section, neighbour);
    if (!target) return;
    selectionFeedback();
    moveTo(item, entry, target);
  }, [moveTo, resync]);

  const onMenuRequest = useCallback<NativeListProps['onMenuRequest']>(({ nativeEvent }) => {
    const entry = queueItemEntry(nativeEvent.item);
    // A row that has left the queue since it was drawn has nothing to offer.
    if (nativeEvent.item !== 'now' && (!entry || !findEntry(latest.current.queue, entry.part, entry.entryId))) {
      void Lists?.provideMenu(nativeEvent.request, '[]');
      return;
    }
    setRequests(current => [...current, nativeEvent]);
  }, []);

  const answer = useCallback((request: MenuRequest, entries: readonly ListMenuEntry[], selector: Selector) => {
    selectors.current.set(request.item, selector);
    void Lists?.provideMenu(request.request, JSON.stringify(entries));
    setRequests(current => current.filter(other => other.request !== request.request));
  }, []);

  // A menu whose row left the queue between asking and this render closes empty at once.
  useEffect(() => {
    const gone = requests.filter(request => {
      if (request.item === 'now') return false;
      const entry = queueItemEntry(request.item);
      return !entry || !findEntry(queue, entry.part, entry.entryId);
    });
    if (!gone.length) return;
    for (const request of gone) void Lists?.provideMenu(request.request, '[]');
    setRequests(current => current.filter(request => !gone.includes(request)));
  }, [queue, requests]);

  // What a row's last menu offered goes with the row.
  useEffect(() => {
    for (const item of selectors.current.keys()) if (!(item in items)) selectors.current.delete(item);
  }, [items]);

  const onVisibleRange = useCallback<NativeListProps['onVisibleRange']>(({ nativeEvent: { ranges: next } }) => {
    if (sameRanges(rangesRef.current, next)) return;
    rangesRef.current = next;
    setRanges(next);
    // Trigger summary fetches for rows entering the window immediately;
    // arriving summaries bump `useSummariesVersion` on their own.
    const current = latest.current.queue;
    const behind = queueBehind(current.history, current.playedInCycle);
    const parts: readonly (readonly [QueuePart, readonly QueueEntry[]])[] = [
      ['history', behind.history],
      ['previous', behind.previous],
      ['manual', current.manual],
      ['upNext', current.queue],
      ['autoplay', current.autoplayQueue],
    ];
    for (const [part, entries] of parts) {
      const range = next[part];
      if (!range || !entries.length) continue;
      const from = Math.max(0, range[0] - firstRows);
      const to = Math.min(entries.length - 1, range[1] + firstRows);
      for (let index = from; index <= to; index++) {
        const entry = entries[index]!;
        store.get(entry.trackId, entry.albumId);
      }
    }
  }, [store]);

  const onRest = useCallback<NativeListProps['onRest']>(({ nativeEvent }) => {
    // A fling may finish after we picked up the cover. Keep its departure
    // point fixed while it travels, even if the list settles underneath it.
    if (selected && nowPlayingArtwork?.value) nowPlayingShift?.set(nativeEvent.shift);
  }, [nowPlayingArtwork, nowPlayingShift, selected]);

  const theme = useMemo(() => JSON.stringify({
    text: colors.text, muted: colors.muted, quiet: colors.quiet, accent: colors.accent, onAccent: colors.onAccent, danger: colors.danger,
    chip: colors.chip, surface: colors.surface, fadedTitle: colors.fadedTitle, fadedCredit: colors.fadedCredit, fadedOpacity: unavailableOpacity,
    stroke: colors.stroke, liked: colors.liked,
  }), [colors]);

  // In an iPad's side pane (where the player doesn't hand its song to the list) the rows are set
  // larger, as the player's own type is there, and read from as far away (`tabletPaneTextStep`).
  // An unfolded iPhone's pane keeps the reader's size, as its player does.
  const dimensions = useWindowDimensions();
  const paneTextStep = Platform.OS === 'ios' && Platform.isPad && !nowPlaying
    ? tabletPaneTextStep(tabletPaneWidth(dimensions.width, dimensions.height, dimensions.fontScale)) : 0;

  // The song playing is the player's own (its artwork and compact header) while they are on their way
  // to or from the list: the row shows only once they have landed, so the two are never drawn at
  // once. Set on the animation's own thread, so the hand-over re-renders nothing here.
  const listProps = useAnimatedProps(() => ({
    nowPlayingRowShown: nowPlayingArtwork ? nowPlayingArtwork.value === 1 : true,
  }));

  if (!AnimatedList) return null;
  return <View style={styles.page}>
    {/* The rows fade out over the last few points above the transport, rather than be cut through
        their text there. A mask on the list's content, not a scroll edge effect (those stay off). */}
    <MaskedView style={styles.page} maskElement={bottomFade}>
      <AnimatedList style={styles.page} listId={listId} theme={theme} headerMode="soft" homeRequest={homeRequest} textStep={paneTextStep}
        animatedProps={listProps}
        onAction={onAction} onMove={onMove} onMenuRequest={onMenuRequest} onVisibleRange={onVisibleRange} onRest={onRest} />
    </MaskedView>
    {requests.map(request => {
      if (request.item === 'now') return <NowPlayingMenu key={request.request} request={request} onAnswer={answer} />;
      const entry = queueItemEntry(request.item);
      const found = entry && findEntry(queue, entry.part, entry.entryId);
      if (!entry || !found) return null;
      return <QueueRowMenu key={request.request} request={request} entry={found}
        position={queuePosition({ queue }, entry.part, entry.entryId)}
        across={queueAcross(queue, modes.autoplay, entry.part)}
        onAnswer={answer} runQueued={runQueued} run={run} />;
    })}
  </View>;
}

function findEntry(queue: ReturnType<typeof useSessionQueue>, part: QueuePart, entryId: string): QueueEntry | undefined {
  return queuePartEntries(queue, part).find(entry => entry.id === entryId);
}

function sameRanges(a: Ranges | null, b: Ranges): boolean {
  if (!a) return false;
  const keys = Object.keys(b);
  return keys.length === Object.keys(a).length && keys.every(key => a[key]?.[0] === b[key]![0] && a[key]?.[1] === b[key]![1]);
}

/** Re-renders when song summaries arrive while Now Playing is shown, so rows that were loading show their songs. */
function useSummariesVersion(active: boolean): number {
  const store = useTrackStore();
  const [version, setVersion] = useState(0);
  const wasActive = useRef(active);
  useEffect(() => {
    if (!active) {
      wasActive.current = false;
      return;
    }
    if (!wasActive.current) {
      wasActive.current = true;
      setVersion(count => count + 1);
    }
    return store.subscribe(() => setVersion(count => count + 1));
  }, [active, store]);
  return version;
}

/**
 * The song playing as the list's first row below the history: its artwork, title and artist
 * (or what playback has to say, with its Undo), heart and menu, as Now Playing's compact lines
 * draw them. The artwork is the same rendition as the player's, so it is already decoded.
 */
function useNowPlayingItem(enabled: boolean, heart: HeartButton): Extract<ListItem, { kind: 'nowPlaying' }> | null {
  const track = useCurrentTrack();
  const currentId = useCurrentEntryId();
  const slowLoading = useSlowLoading();
  const status = useStatusLines().line;
  const artwork = useArtworkImage(track?.album?.artwork, Platform.OS === 'ios' && Platform.isPad ? tabletArtworkLimit : 440);
  return useMemo(() => {
    if (!enabled) return null;
    const title = track?.title ?? (currentId ? '' : 'Not Playing');
    const subtitle = slowLoading ? STILL_LOADING_LABEL : track?.artistCredit ?? '';
    const statusLabel = status ? (status.detail ? `${status.message}. ${status.detail}` : status.message) : undefined;
    const uri = typeof artwork?.source === 'object' && artwork.source && 'uri' in artwork.source ? artwork.source.uri : undefined;
    const key = typeof artwork?.source === 'object' && artwork.source && 'cacheKey' in artwork.source ? artwork.source.cacheKey : undefined;
    const thumbhash = track?.album?.artwork?.thumbhash ?? undefined;
    return {
      kind: 'nowPlaying',
      title,
      detail: subtitle,
      ...status ? { status: status.message } : {},
      ...status?.action ? { statusAction: status.action.label } : {},
      label: [title, statusLabel ?? subtitle].filter(Boolean).join(', '),
      ...uri ? { cover: { uri, ...key ? { key } : {}, ...thumbhash ? { thumbhash } : {} } } : {},
      ...track ? {
        heart: { icon: heart.icon, label: heart.label, selected: heart.selected, ...heart.failed ? { tone: 'danger' as const } : heart.selected ? { tone: 'liked' as const } : {} },
        menu: true,
        menuLabel: 'Song options',
      } : {},
      ...track && trackLinks(track).length ? { links: true, linksHint: 'Shows the album and artist' } : {},
    };
  }, [artwork, currentId, enabled, heart, slowLoading, status, track]);
}

/** What queue rows do: a queued row's menu moves its entry, rather than queue the song again. */
function useQueueHandlers(manualLength: number) {
  const actions = usePlaybackActions();
  const { run } = useTrackActionRunner();
  const manualCount = useRef(manualLength);
  manualCount.current = manualLength;
  return useMemo(() => ({
    run,
    runQueued: (entry: QueueEntry, track: TrackSummary, action: TrackAction, position: QueuePosition) => {
      if (!runQueuedEntry(actions, entry, track, action.id, position, manualCount.current)) run(track, action);
    },
  }), [actions, run]);
}

type Answer = (request: MenuRequest, entries: readonly ListMenuEntry[], select: Selector) => void;

/**
 * A queue row's menu, worked out as it opens from the song's state now: the song's actions
 * (Move to end for Add to queue, and no Play next on the first row), then Move up, Move down
 * and Remove from queue. Mounted for the one render that answers, then gone.
 */
function QueueRowMenu({ request, entry, position, across, onAnswer, runQueued, run }: {
  request: MenuRequest; entry: QueueEntry; position: QueuePosition | undefined; across: { above: boolean; below: boolean }; onAnswer: Answer;
  runQueued: ReturnType<typeof useQueueHandlers>['runQueued']; run: ReturnType<typeof useQueueHandlers>['run'];
}) {
  const track = useTrack(entry.trackId, entry.albumId);
  const liked = useLiked('track', track?.id, track?.liked);
  const likeFailure = useLikeFailure('track', track?.id);
  const { offline } = useRealtime();
  const download = useTrackDownload(entry.trackId);
  const onItsOwn = useDownloadedOnItsOwn(track?.id, download);
  const playable = useCanPlay(track);
  const current = useCurrentTrackState(track?.id);
  const capabilities = useCapabilities();
  const wantlist = useWantlistEnabled() && capabilities.wantlist;
  const sharing = useSharingEnabled() && capabilities.sharing;
  const ratings = useRatingsEnabled() && capabilities.ratings;
  const wanted = useWanted(track?.id);
  const wantFailure = useWantFailure(track?.id);
  const viewer = useViewer();
  useLayoutEffect(() => {
    const listed = track ? trackActions(track, {
      liked, likeFailure, playable, offline, current, download, onItsOwn, wantlist, wanted, wantFailure, viewer, sharing, ratings,
      canDownload: capabilities.canDownload, blocks: capabilities.blocks, similarSongs: capabilities.similarTrack, playlists: capabilities.playlists,
    }) : [];
    const actions = position ? queuedEntryActions(listed, position) : listed;
    const extra = position ? queuePlacementEntries(position, across) : [];
    const entries = playerMenuEntries(actions, { extra });
    onAnswer(request, entries, id => runTrackEntry(actions, id, action => {
      if (!track) return;
      if (position) runQueued(entry, track, action, position);
      else run(track, action);
    }));
    // Answered once, as the menu opens.
  }, []);
  return null;
}

/**
 * The song playing's menus: its ⋯ (Now Playing's own, `nowPlayingMenuEntries`, with the player's
 * controls), or the title's links to its album and artists.
 */
function NowPlayingMenu({ request, onAnswer }: { request: MenuRequest; onAnswer: Answer }) {
  const track = useCurrentTrack();
  const runAction = useRunTrackAction(false);
  const menu = useNowPlayingMenu(track);
  useLayoutEffect(() => {
    if (request.menu === 'links') {
      const links = track ? trackLinks(track) : [];
      onAnswer(request, links.map(link => ({
        id: trackActionKey(link), title: link.id === 'album' ? 'Go to Album' : 'Go to Artist',
        ...link.subtitle ? { subtitle: link.subtitle } : {}, ...link.icon ? { icon: link.icon } : {},
      })), id => runTrackEntry(links, id, runAction));
      return;
    }
    onAnswer(request, menu.entries, menu.select);
    // Answered once, as the menu opens.
  }, []);
  return null;
}

/** How far the rows fade out above the transport. */
const fadeHeight = 28;

/** The package's own types predate this React Native's (they extend `NativeMethods`); its props are these. */
const MaskedView = MaskedViewClass as unknown as ComponentType<ViewProps & { maskElement: ReactElement }>;

const styles = StyleSheet.create({
  page: { flex: 1 },
  solid: { flex: 1, backgroundColor: '#000' },
  fade: { height: fadeHeight },
});

const bottomFade = <View style={styles.page}>
  <View style={styles.solid} />
  <LinearGradient colors={['#000000', '#00000000']} style={styles.fade} />
</View>;
