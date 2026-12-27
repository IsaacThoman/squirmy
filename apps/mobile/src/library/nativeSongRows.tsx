import { isOtherContext } from '@squirmy/client-core';
import { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Lists, type ListAction, type ListItem, type ListMenuEntry } from '../../modules/lists';
import { useSharingEnabled, useWantlistEnabled } from '../account/AccountProvider';
import { useArtworkSources } from '../data/artwork';
import { useLikeChanges, useLikeFailures, useLiked, useLikeFailure, useWanted, useWantFailure } from '../data/library';
import { useRatingsEnabled } from '../data/queries';
import { useRealtime } from '../data/realtime';
import { useAvailability, useCanPlay, useDownloadManager, useTrackDownload, useViewer } from '../downloads/DownloadsProvider';
import { markKey, trackMark, unavailableReason } from '../downloads/model';
import { runTrackEntry, trackMenuEntries } from '../native/menuEntries';
import { useCurrentTrackState, usePlaybackActions, useSessionSelection, useTrackLoading } from '../playback';
import { useCapabilities } from './capabilities';
import type { SongListProps } from './SongList';
import { playSongRow, sameRow, songRows, type SongRowItem } from './rows';
import { tapFeedback } from './shared';
import { nearRows, quickActions, songListItem, songRowId, songRowOfId, songSwipes, type SongRowState } from './songListItems';
import { trackActions, useDownloadedOnItsOwn, useTrackActionRunner, type TrackAction, type TrackActionOptions } from './trackActions';
import { useShownSubscription } from '../screenVisibility';

/** A section of songs in a native list: its rows come from `songs`, as a `SongList`'s do. */
export type NativeSongSection = { id: string; songs: SongListProps };

/** A row's cover, in points: the rendition `Cover` would load for it (`TrackCover`). */
const rowCover = 42;
/** Rows from the end of the last section at which the next page is asked for. */
const endRows = 25;
const noUnsubscribe = () => undefined;
const noSubscription = () => noUnsubscribe;
const noVersion = () => 0;

type MenuRequest = { request: number; item: string; menu: 'row' | 'links' };
type Selector = (id: string) => void;
type Ranges = Readonly<Record<string, readonly [number, number]>>;
/** A section's rows and their ids; its props (`songs`, which pages make anew on every render) are read from `songsOf` when an event comes. */
type SectionRows = { id: string; listSection: string; noSwipes: boolean; rows: readonly SongRowItem[]; ids: readonly string[]; appendedFrom: number };

/**
 * Song rows for a native list (`modules/lists`, `song` rows): their ids by section, what the rows
 * near the view show, and what the list's events do to them. Only rows near the view (what the
 * list last reported, and `songRowsAhead` either side) are built, sent and held by the list, and
 * one is built again (and sent) when its song or its state (heart, availability, download, the
 * song playing) changed, so a heart toggled sends that one row. Menus are worked out only as they open, from the song's
 * state then, by a component mounted for that one render (`menus`).
 *
 * `listSection` maps a section to the id the list's snapshot gives it.
 */
export function useNativeSongRows(sections: readonly NativeSongSection[], { listSection = defaultListSection, onEndReached }: {
  listSection?: (id: string) => string;
  onEndReached?: () => void;
} = {}) {
  const playback = usePlaybackActions();
  const { run } = useTrackActionRunner();
  const availability = useAvailability();
  const likes = useLikeChanges();
  const likeFailures = useLikeFailures();
  const manager = useDownloadManager();
  const [ranges, setRanges] = useState<Ranges>({});
  const shaped = useSectionRows(sections, listSection);
  // Subscribe to structural download state changes (add/remove/finish/pause) globally, and only
  // subscribe to 4 Hz progress ticks for visible near rows that are actively downloading.
  const stateVersion = useSyncExternalStore(
    useShownSubscription(manager?.subscribeState ?? noSubscription),
    manager?.getStateVersion ?? noVersion,
  );
  const activeTrackIds = useMemo(() => {
    if (!manager) return '';
    const ids: string[] = [];
    for (const section of shaped) {
      const [from, to] = nearRows(ranges[section.listSection], section.rows.length);
      for (let index = from; index <= to; index++) {
        const trackId = section.rows[index]!.track.id;
        if (manager.track(trackId)?.state === 'downloading') ids.push(trackId);
      }
    }
    return ids.join(',');
    // Re-evaluate which visible rows are downloading whenever download state changes.
  }, [manager, ranges, shaped, stateVersion]);
  const progressSubscribe = useCallback((listener: () => void) => {
    if (!manager || !activeTrackIds) return noUnsubscribe;
    const unsubs = activeTrackIds.split(',').map(id => manager.subscribeTrack(id, listener));
    return () => { for (const stop of unsubs) stop(); };
  }, [activeTrackIds, manager]);
  const progressVersion = useSyncExternalStore(
    useShownSubscription(progressSubscribe),
    () => (activeTrackIds && manager ? manager.getVersion() : 0),
  );
  const downloads = stateVersion + progressVersion;
  // The context by its kind and id, what `isOtherContext` compares: the session's hello after a
  // reconnect brings an equal context as a new object, which redrew every list for nothing.
  const session = useSessionSelection(snapshot => ({
    trackId: snapshot.session.current?.trackId ?? null, playing: snapshot.session.playing,
    context: snapshot.session.context && { type: snapshot.session.context.type, id: snapshot.session.context.id ?? null },
  }), (a, b) => a.trackId === b.trackId && a.playing === b.playing
    && a.context?.type === b.context?.type && a.context?.id === b.context?.id);
  const loading = useTrackLoading(session.trackId ?? undefined);
  const artwork = useArtworkSources();
  const [requests, setRequests] = useState<MenuRequest[]>([]);
  const selectors = useRef(new Map<string, Selector>());
  const built = useRef(new Map<string, { row: SongRowItem; key: string; item: ListItem }>());

  const songsById = useRef(new Map<string, SongListProps>());
  songsById.current.clear();
  for (const section of sections) songsById.current.set(section.id, section.songs);
  const songsOf = useCallback((sectionId: string): SongListProps | undefined => songsById.current.get(sectionId), []);
  const byIdState = useRef<{ shaped: readonly SectionRows[]; map: Map<string, { sectionId: string; row: SongRowItem }> }>({
    shaped: [], map: new Map(),
  });
  const byId = useMemo(() => {
    const prev = byIdState.current;
    const map = prev.map;
    // Incremental append fast path: when pagination only appended rows to the same sections,
    // insert only the newly added rows instead of rebuilding the entire 10k-entry Map.
    const incremental = prev.shaped.length === shaped.length && shaped.every((section, index) => {
      const before = prev.shaped[index]!;
      return section.id === before.id && (
        section.rows === before.rows
        || (section.appendedFrom === before.rows.length && section.rows.length >= before.rows.length)
      );
    });
    if (incremental) {
      for (let s = 0; s < shaped.length; s++) {
        const section = shaped[s]!;
        const before = prev.shaped[s]!;
        if (section.rows === before.rows) continue;
        for (let i = before.rows.length; i < section.rows.length; i++) {
          map.set(section.ids[i]!, { sectionId: section.id, row: section.rows[i]! });
        }
      }
      prev.shaped = shaped;
      return map;
    }
    map.clear();
    for (const section of shaped) {
      for (let index = 0; index < section.rows.length; index++) {
        map.set(section.ids[index]!, { sectionId: section.id, row: section.rows[index]! });
      }
    }
    prev.shaped = shaped;
    return map;
  }, [shaped]);

  const stateOf = useCallback((row: SongRowItem): SongRowState => {
    const { track } = row;
    const playable = !row.forceUnavailable && availability.canPlay(track);
    const current = session.trackId === track.id ? (session.playing ? 'playing' : 'paused') : null;
    return {
      liked: likes.get(`track:${track.id}`) ?? track.liked ?? false,
      likeFailure: likeFailures.get(`track:${track.id}`),
      playable,
      reason: playable ? undefined : unavailableReason(track, availability.offline, availability.viewer),
      mark: trackMark(manager?.track(track.id)),
      local: playable && availability.offline ? (availability.downloaded(track.id) ? 'Downloaded' : 'Cached') : undefined,
      current,
      loading: current ? loading : 'none',
      elsewhere: current !== null && isOtherContext(row.context, session.context),
      cover: row.number === undefined && track.album?.artwork ? artwork(track.album.artwork, rowCover) : undefined,
    };
    // `downloads` changes when `manager.track` answers differently.
  }, [artwork, availability, likeFailures, likes, loading, manager, session, downloads]);

  const items = useMemo(() => {
    const next: Record<string, ListItem> = {};
    const cache = built.current;
    const seen = new Set<string>();
    for (const section of shaped) {
      const range = ranges[section.listSection];
      const { noSwipes } = section;
      // Only the rows near the view are looked at: a section can be ten thousand songs.
      const [from, to] = nearRows(range, section.rows.length);
      for (let index = from; index <= to; index++) {
        const row = section.rows[index]!;
        const id = section.ids[index]!;
        const state = stateOf(row);
        const key = stateKey(state, noSwipes);
        const known = cache.get(id);
        const item = known && known.key === key && (known.row === row || sameRow(known.row, row)) ? known.item : songListItem(row, state, { noSwipes });
        if (item !== known?.item) cache.set(id, { row, key, item });
        next[id] = item;
        seen.add(id);
      }
    }
    // Rows far from the view are dropped here as the list drops them (`useListData` says so): what
    // the list holds is what is kept up to date, and as much however far a long list is scrolled.
    for (const id of cache.keys()) if (!seen.has(id)) cache.delete(id);
    return next;
  }, [byId, ranges, shaped, stateOf]);

  // What the handlers read when an event comes, without making them new on every render.
  const latest = useRef({ byId, sections: shaped, playback, run, availability, likes, onEndReached, session });
  latest.current = { byId, sections: shaped, playback, run, availability, likes, onEndReached, session };

  /** The options a row's actions run with: its playlist, album and artist, and whether it continues from here. */
  const optionsOf = useCallback((sectionId: string, row: SongRowItem, playable: boolean): TrackActionOptions => {
    const elsewhere = latest.current.session.trackId === row.track.id && isOtherContext(row.context, latest.current.session.context);
    return {
      playlist: row.playlist && { ...row.playlist, onRemove: (itemId: string) => songsOf(sectionId)?.playlist?.onRemove(itemId) },
      album: row.album, artist: row.artist, continueHere: elsewhere && playable,
    };
  }, [songsOf]);

  const continueFrom = useCallback((sectionId: string, index: number) => {
    const songs = songsOf(sectionId);
    if (!songs) return;
    if (songs.onContinue) songs.onContinue(index);
    else if (songs.context) latest.current.playback.continueFrom(songs.tracks, index, songs.context);
  }, [songsOf]);

  /** Runs one of the row's actions, as its menu or a swipe would. */
  const perform = useCallback((id: string, action: TrackAction) => {
    const found = latest.current.byId.get(id);
    if (!found) return;
    const { sectionId, row } = found;
    if (action.id === 'continue') return continueFrom(sectionId, row.index);
    const playable = !row.forceUnavailable && latest.current.availability.canPlay(row.track);
    latest.current.run(row.track, action, optionsOf(sectionId, row, playable));
  }, [continueFrom, optionsOf]);

  const onAction = useCallback((event: ListAction): boolean => {
    const found = latest.current.byId.get(event.item);
    if (!found) return songRowOfId(event.item) !== null;
    const { sectionId, row } = found;
    const { track } = row;
    const songs = songsOf(sectionId);
    if (!songs) return true;
    switch (event.type) {
      case 'play': {
        const playable = !row.forceUnavailable && latest.current.availability.canPlay(track);
        if (!playable) {
          if (row.opens) songs.onUnavailable?.(row.index);
          return true;
        }
        playSongRow(songs, row.index, latest.current.playback);
        return true;
      }
      case 'heart': {
        const liked = latest.current.likes.get(`track:${track.id}`) ?? track.liked ?? false;
        tapFeedback();
        perform(event.item, liked ? quickActions.unlike : quickActions.like);
        return true;
      }
      case 'continue':
        continueFrom(sectionId, row.index);
        return true;
      case 'swipe':
        if (event.id === songSwipes.remove.id) {
          if (row.playlist) songs.playlist?.onRemove(row.playlist.itemId);
        } else {
          perform(event.item, event.id === songSwipes.next.id ? quickActions.next : quickActions.last);
        }
        return true;
      case 'select':
        selectors.current.get(event.item)?.(event.id);
        return true;
      default:
        return false;
    }
  }, [continueFrom, perform, songsOf]);

  const onMenuRequest = useCallback((request: MenuRequest): boolean => {
    if (songRowOfId(request.item) === null) return false;
    if (!latest.current.byId.has(request.item)) {
      // A row that has left the list since it was drawn has nothing to offer.
      void Lists?.provideMenu(request.request, '[]');
      return true;
    }
    setRequests(current => [...current, request]);
    return true;
  }, []);

  const onVisibleRange = useCallback((next: Ranges) => {
    setRanges(current => sameRanges(current, next) ? current : next);
    // The next page, as the end of the last section comes near.
    const last = latest.current.sections.at(-1);
    const range = last && next[last.listSection];
    if (last && range && range[1] >= last.rows.length - endRows) latest.current.onEndReached?.();
  }, []);

  const answer = useCallback((request: MenuRequest, entries: readonly ListMenuEntry[], selector: Selector) => {
    selectors.current.set(request.item, selector);
    void Lists?.provideMenu(request.request, JSON.stringify(entries));
    setRequests(current => current.filter(other => other.request !== request.request));
  }, []);

  // What a row's last menu offered goes with the row; a menu whose row left the list closes empty.
  useLayoutEffect(() => {
    for (const item of selectors.current.keys()) if (!byId.has(item)) selectors.current.delete(item);
    const gone = requests.filter(request => !byId.has(request.item));
    if (!gone.length) return;
    for (const request of gone) void Lists?.provideMenu(request.request, '[]');
    setRequests(current => current.filter(request => !gone.includes(request)));
  }, [byId, requests, shaped]);

  const menus = requests.map(request => {
    const found = byId.get(request.item);
    return found && <SongRowMenu key={request.request} request={request} row={found.row}
      options={playable => optionsOf(found.sectionId, found.row, playable)}
      perform={action => perform(request.item, action)} onAnswer={answer} />;
  });

  const ids = useMemo(() => new Map(shaped.map(section => [section.id, section.ids])), [shaped]);
  // Whether the song playing is one of the rows: only then do its bars need to know when Now Playing covers them.
  const playingHere = useMemo(() => session.trackId !== null && shaped.some(section => section.rows.some(row => row.track.id === session.trackId)),
    [session.trackId, shaped]);
  const rowOf = useCallback((id: string) => {
    const found = latest.current.byId.get(id);
    return found && { row: found.row, songs: songsOf(found.sectionId) };
  }, [songsOf]);
  return { ids, items, onAction, onMenuRequest, onVisibleRange, menus, rowOf, playingHere };
}

const defaultListSection = (id: string) => `section:${id}`;

/** Each section's rows and their ids, the same arrays while what they show is the same. */
function useSectionRows(sections: readonly NativeSongSection[], listSection: (id: string) => string): readonly SectionRows[] {
  const cache = useRef(new Map<string, { inputs: readonly unknown[]; rows: readonly SongRowItem[]; ids: readonly string[] }>());
  const previous = useRef<readonly SectionRows[]>([]);
  const next = sections.map(({ id, songs }): SectionRows => {
    const inputs = rowInputs(songs);
    const known = cache.current.get(id);
    const noSwipes = Boolean(songs.noSwipes);
    if (known && known.inputs.length === inputs.length && known.inputs.every((value, index) => value === inputs[index])) {
      return { id, listSection: listSection(id), noSwipes, rows: known.rows, ids: known.ids, appendedFrom: known.rows.length };
    }
    // A page added at the end (the same songs, and more after them) builds only the new rows.
    const from = !songs.only && known && grewByPage(known.inputs, inputs) ? known.rows.length : 0;
    const added = songRows({
      tracks: songs.tracks, only: songs.only, numbered: songs.numbered, album: songs.album, artist: songs.artist, kind: songs.kind, addedByNames: songs.addedByNames,
      forceUnavailable: songs.forceUnavailable, context: songs.context, opens: Boolean(songs.onUnavailable),
      playlist: songs.playlist && { id: songs.playlist.id, itemIds: songs.playlist.itemIds },
    }, from);
    const addedIds = added.map(row => songRowId(id, row.key));
    const rows = from ? known!.rows.concat(added) : added;
    const ids = from ? known!.ids.concat(addedIds) : addedIds;
    cache.current.set(id, { inputs, rows, ids });
    return { id, listSection: listSection(id), noSwipes, rows, ids, appendedFrom: from };
  });
  for (const id of cache.current.keys()) if (!sections.some(section => section.id === id)) cache.current.delete(id);
  // The same array while every section is the same, so what is built from it is kept.
  const same = next.length === previous.current.length && next.every((section, index) => {
    const before = previous.current[index]!;
    return section.rows === before.rows && section.listSection === before.listSection && section.noSwipes === before.noSwipes;
  });
  if (!same) previous.current = next;
  return previous.current;
}

/** `rowInputs` indexes of the arrays a page adds to: the songs, who added each, the playlist's item ids. */
const pagedInputs = [0, 6, 10];

/** Whether `next` is `before` with a page added: the same in all else, and those arrays the same up to where `before`'s end. */
function grewByPage(before: readonly unknown[], next: readonly unknown[]): boolean {
  if (before.length !== next.length) return false;
  return next.every((value, index) => {
    if (value === before[index]) return true;
    if (!pagedInputs.includes(index)) return false;
    const old = before[index] as readonly unknown[] | undefined;
    const now = value as readonly unknown[] | undefined;
    if (!old || !now || now.length <= old.length) return false;
    for (let item = 0; item < old.length; item++) if (now[item] !== old[item]) return false;
    return true;
  }) && (next[0] as readonly unknown[]).length > (before[0] as readonly unknown[]).length;
}

/** What a section's rows are made from: pages make their props on every render, so the rows follow their parts. */
function rowInputs(songs: SongListProps): readonly unknown[] {
  return [songs.tracks, songs.numbered, songs.album?.id, songs.album?.artistCredit, songs.artist, songs.kind, songs.addedByNames,
    songs.forceUnavailable, Boolean(songs.onUnavailable), songs.playlist?.id, songs.playlist?.itemIds, songs.noSwipes,
    songs.context?.type, songs.context?.id, songs.context?.title, songs.only];
}

function stateKey(state: SongRowState, noSwipes: boolean): string {
  return `${state.liked}|${state.likeFailure}|${state.playable}|${state.local}|${state.reason}|${markKey(state.mark)}|${state.current}|${state.loading}|${state.elsewhere}|${
    state.cover?.uri}|${noSwipes}`;
}

function sameRanges(a: Ranges, b: Ranges): boolean {
  const keys = Object.keys(b);
  return keys.length === Object.keys(a).length && keys.every(key => a[key]?.[0] === b[key]![0] && a[key]?.[1] === b[key]![1]);
}

/**
 * A song row's menu, worked out as it opens from the song's state now (as the SwiftUI row's was):
 * mounted for the one render that answers, then gone.
 */
function SongRowMenu({ request, row, options, perform, onAnswer }: {
  request: MenuRequest; row: SongRowItem; options: (playable: boolean) => TrackActionOptions;
  perform: (action: TrackAction) => void; onAnswer: (request: MenuRequest, entries: readonly ListMenuEntry[], select: Selector) => void;
}) {
  const { track } = row;
  const liked = useLiked('track', track.id, track.liked);
  const likeFailure = useLikeFailure('track', track.id);
  const { offline } = useRealtime();
  const download = useTrackDownload(track.id);
  const onItsOwn = useDownloadedOnItsOwn(track.id, download);
  const canPlay = useCanPlay(track);
  const playable = !row.forceUnavailable && canPlay;
  const current = useCurrentTrackState(track.id);
  const capabilities = useCapabilities();
  const wantlist = useWantlistEnabled() && capabilities.wantlist;
  const sharing = useSharingEnabled() && capabilities.sharing;
  const ratings = useRatingsEnabled() && capabilities.ratings;
  const wanted = useWanted(track.id);
  const wantFailure = useWantFailure(track.id);
  const viewer = useViewer();
  useLayoutEffect(() => {
    const actions = trackActions(track, {
      liked, likeFailure, playable, offline, current, download, onItsOwn, wantlist, wanted, wantFailure, viewer, sharing, ratings,
      canDownload: capabilities.canDownload, blocks: capabilities.blocks, similarSongs: capabilities.similarTrack, playlists: capabilities.playlists,
    },
      options(playable));
    onAnswer(request, trackMenuEntries(actions), id => runTrackEntry(actions, id, perform));
    // Answered once, as the menu opens.
  }, []);
  return null;
}

export type NativeSongRows = ReturnType<typeof useNativeSongRows>;
