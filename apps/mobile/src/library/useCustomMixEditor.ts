import { mosaicCovers, type EraDecadeId, type MixDiscoveryBalance, type MixTemplateId, type MixVibeId } from '@squirmy/client-core';
import type { Artwork, MixDetail, MixFilters, MixSchedule, MixSource, MixSourceKind } from '@squirmy/contracts';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { useSignedInApi } from '../account/AccountProvider';
import { loadFailure } from '../data/errors';
import { useCustomMixActions } from '../data/library';
import { useHome, useLibraryList } from '../data/queries';
import {
  addSeed, addSource, adjustBlendDivider, applyDiscoveryBalance, canAddSource, deviceTimeZone, draftFromMix, draftFromSeeds, draftFromTemplate,
  excludeGenreFromDraft, previewLabel, recipeProblem, removeSeed, removeSource, saveProblem, setSourceWeight, titleCase, toConfig,
  toggleDecade, toggleVibe, toggleWeekday, toRequest, updateFilters, updateSchedule, updateSource, type MixDraft, type SeedKind, type StarterSeed,
} from './customMix';

/** `value`, once it has stayed the same for `ms`. */
function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [ms, value]);
  return settled;
}

/**
 * A custom mix's editor, shared by the iOS form and Android's full-screen dialog: the draft and
 * its changes (`customMix.ts`), a preview of what the recipe finds (asked once editing stops for
 * a moment, the request before it cancelled), and saving. `mix` is the one being edited; without
 * it the editor makes one, from `template` (the blank one unless named) or one chosen from the
 * starting points. `preview`: false while the starting points show, before there is a mix to preview.
 */
export function useCustomMixEditor({ mix, template, onSaved, preview: previewing = true, titleNames = false }: {
  mix?: MixDetail;
  template?: MixTemplateId | null;
  onSaved: (mix: MixDetail, created: boolean) => void;
  preview?: boolean;
  /** iOS: a new mix takes its starting point's name in title case ("Your Library, Daily"), as the list of them shows it. */
  titleNames?: boolean;
}) {
  const api = useSignedInApi();
  const actions = useCustomMixActions();
  const timeZone = useMemo(() => deviceTimeZone(), []);
  const fromTemplate = (id: MixTemplateId | undefined) => {
    const made = draftFromTemplate(id, timeZone);
    return titleNames ? { ...made, name: titleCase(made.name) } : made;
  };
  const [draft, setDraft] = useState<MixDraft>(() => (mix ? draftFromMix(mix, timeZone) : fromTemplate(template ?? undefined)));
  // Names of the artists, albums and songs picked as seeds, from the search or starter bubbles that found them.
  const [seedNames, setSeedNames] = useState<ReadonlyMap<string, string>>(new Map());
  const [seedArtworks, setSeedArtworks] = useState<ReadonlyMap<string, Artwork | null>>(new Map());
  const [previewNonce, setPreviewNonce] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<MixDetail | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  // Whether anything was changed since the editor opened (or since a starting point was picked).
  const [changed, setChanged] = useState(false);

  // Closing can consult the rendered discard guard. Notify the caller after the clean draft commits.
  useEffect(() => {
    if (!saved) return;
    setSaved(null);
    try {
      onSaved(saved, !mix);
    } catch (error) {
      setFailure(loadFailure(error).description);
    }
  }, [saved, onSaved, mix]);

  const problem = recipeProblem(draft);
  const config = useMemo(() => toConfig(draft), [draft]);
  // Run the initial preview immediately when entering Studio (or opening an existing mix) instead
  // of making the user wait 500ms before the first preview request fires; subsequent edits debounce.
  const settledDelayed = useSettled(problem ? null : config, 500);
  const settled = previewing && !changed ? (problem ? null : config) : settledDelayed;
  const preview = useQuery({
    queryKey: ['mix-preview', settled, previewNonce],
    queryFn: ({ signal }) => api!.radio.previewMix(settled!, { signal }),
    enabled: Boolean(api) && previewing && settled !== null,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    retry: false,
  });
  // Until a change has settled, the preview shown is the last one's: it says it is finding songs.
  const stale = !problem && settled !== config;
  const change = (edit: (draft: MixDraft) => MixDraft) => {
    setChanged(true);
    setDraft(current => edit(current));
  };

  return {
    draft,
    editing: Boolean(mix),
    /** Something was changed that closing would lose (iOS asks before it discards). */
    changed,
    /** Starts a new mix over from a template: its recipe, schedule and name. */
    applyTemplate: (id: MixTemplateId) => {
      if (mix) return;
      setChanged(false);
      setDraft(fromTemplate(id));
    },
    /** Starts a new mix from picked seeds (artists, albums, songs, genres) on the Start Canvas. */
    applySeeds: (seeds: readonly StarterSeed[], genres: readonly string[] = []) => {
      if (mix) return;
      setSeedNames(current => {
        const next = new Map(current);
        for (const seed of seeds) next.set(seed.id, seed.name);
        return next;
      });
      setSeedArtworks(current => {
        const next = new Map(current);
        for (const seed of seeds) next.set(seed.id, seed.artwork ?? null);
        return next;
      });
      setChanged(false);
      setDraft(draftFromSeeds(seeds, genres, timeZone));
    },
    canAddSource: canAddSource(draft),
    setName: (name: string) => change(current => ({ ...current, name })),
    addSource: (kind: MixSourceKind) => change(current => addSource(current, kind)),
    removeSource: (key: string) => change(current => removeSource(current, key)),
    updateSource: (key: string, patch: Partial<MixSource>) => change(current => updateSource(current, key, patch)),
    setWeight: (key: string, weight: number) => change(current => setSourceWeight(current, key, weight)),
    setDiscoveryBalance: (balance: MixDiscoveryBalance) => change(current => applyDiscoveryBalance(current, balance)),
    adjustBlendDivider: (dividerIndex: number, deltaPercent: number) => change(current => adjustBlendDivider(current, dividerIndex, deltaPercent)),
    toggleVibe: (vibe: MixVibeId) => change(current => toggleVibe(current, vibe)),
    toggleDecade: (decade: EraDecadeId) => change(current => toggleDecade(current, decade)),
    excludeGenre: (genre: string) => change(current => excludeGenreFromDraft(current, genre)),
    addSeed: (key: string, kind: SeedKind | 'genres', id: string, name?: string, artwork?: Artwork | null) => {
      if (name) setSeedNames(current => new Map(current).set(id, name));
      if (artwork !== undefined) setSeedArtworks(current => new Map(current).set(id, artwork));
      change(current => addSeed(current, key, kind, id));
    },
    removeSeed: (key: string, kind: SeedKind | 'genres', id: string) => change(current => removeSeed(current, key, kind, id)),
    seedNames,
    seedArtworks,
    setFilters: (patch: Partial<MixFilters>) => change(current => updateFilters(current, patch)),
    setSchedule: (patch: Partial<MixSchedule>) => change(current => updateSchedule(current, patch)),
    toggleWeekday: (day: number) => change(current => toggleWeekday(current, day)),
    set: (patch: Partial<Pick<MixDraft, 'trackCount' | 'order' | 'maxPerArtist' | 'maxPerAlbum' | 'cooldownRuns' | 'excludeFromTaste'>>) =>
      change(current => ({ ...current, ...patch })),
    refreshPreview: () => {
      setPreviewNonce(count => count + 1);
    },
    preview: {
      label: previewLabel(stale ? undefined : preview.data, { failed: !stale && preview.isError, problem }),
      tracks: problem ? [] : preview.data?.tracks ?? [],
      trackCount: problem ? 0 : preview.data?.trackCount ?? 0,
      durationMs: problem ? 0 : preview.data?.durationMs ?? 0,
      loading: !problem && (stale || preview.isFetching),
      failed: !problem && !stale && preview.isError,
    },
    /** Why Save waits, or null. */
    blocker: saveProblem(draft),
    saving,
    failure,
    save: async () => {
      if (saving || saveProblem(draft)) return;
      setSaving(true);
      setFailure(null);
      try {
        const previewSeed = !stale && !preview.isFetching ? preview.data?.seed : undefined;
        const request = toRequest(draft, previewSeed);
        const result = mix ? await actions.update(mix.id, request) : await actions.create(request);
        // Saved, nothing is lost by closing.
        setChanged(false);
        setSaved(result);
      } catch (error) {
        setFailure(loadFailure(error).description);
      } finally {
        setSaving(false);
      }
    },
  };
}

export type CustomMixEditor = ReturnType<typeof useCustomMixEditor>;

/** An artist, album or song found to start a seeds source from. */
export type SeedResult = { kind: SeedKind; id: string; title: string; subtitle: string; artwork?: Artwork | null };

/**
 * Artists, albums and songs on the server whose names match `query`, for a seeds source's
 * search: a few of each, asked once typing stops.
 */
export function useSeedSearch(query: string): { results: readonly SeedResult[]; loading: boolean } {
  const api = useSignedInApi();
  const settled = useSettled(query.trim(), 300);
  const search = useQuery({
    queryKey: ['mix-seed-search', settled],
    queryFn: async ({ signal }) => {
      const found = await api!.search.library({ q: settled, limit: 4, scope: 'server' }, { signal });
      return [
        ...found.artists.map((artist): SeedResult => ({ kind: 'artists', id: artist.id, title: artist.name, subtitle: 'Artist', artwork: artist.image })),
        ...found.albums.map((album): SeedResult => ({ kind: 'albums', id: album.id, title: album.title, subtitle: `Album · ${album.artistCredit}`, artwork: album.artwork })),
        ...found.tracks.map((track): SeedResult => ({ kind: 'tracks', id: track.id, title: track.title, subtitle: `Song · ${track.artistCredit}`, artwork: track.album?.artwork ?? null })),
      ];
    },
    enabled: Boolean(api) && settled.length >= 2,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });
  const shown = settled.length >= 2 && query.trim().length >= 2;
  return { results: shown ? search.data ?? [] : [], loading: shown && search.isFetching };
}

/** A picked seed's name: from the search that found it, else asked of the server once. */
export function useSeedName(kind: SeedKind, id: string, known: string | undefined): string {
  const api = useSignedInApi();
  const name = useQuery({
    queryKey: ['mix-seed-name', kind, id],
    queryFn: async () => kind === 'artists' ? (await api!.catalog.artist(id)).name
      : kind === 'albums' ? (await api!.catalog.album(id)).title
        : (await api!.catalog.track(id)).title,
    enabled: Boolean(api) && !known,
    staleTime: Infinity,
  });
  return known ?? name.data ?? '…';
}

export type StarterArtist = { id: string; name: string; artwork: Artwork | null };

/**
 * Top artists and album covers already cached for Home (falling back to the library) so the
 * Start Canvas renders artist bubbles and `MadeCover` blueprints on its first frame.
 */
export function useMixStarterData(enabled = true): { artists: readonly StarterArtist[]; covers: readonly Artwork[]; loading: boolean } {
  const home = useHome(enabled, { subscribed: false });
  const homeData = useMemo(() => {
    const artistMap = new Map<string, StarterArtist>();
    const rawCovers: Artwork[] = [];
    for (const section of home.data?.sections ?? []) {
      if (section.kind === 'artists') {
        for (const artist of section.artists) {
          if (!artistMap.has(artist.id)) artistMap.set(artist.id, { id: artist.id, name: artist.name, artwork: artist.image });
        }
      } else if (section.kind === 'albums') {
        for (const album of section.albums) {
          if (album.artwork) rawCovers.push(album.artwork);
        }
      } else if (section.kind === 'tracks') {
        for (const track of section.tracks) {
          if (track.album?.artwork) rawCovers.push(track.album.artwork);
        }
      } else if (section.kind === 'items') {
        for (const item of section.items) {
          if (item.kind === 'artist' && !artistMap.has(item.artist.id)) {
            artistMap.set(item.artist.id, { id: item.artist.id, name: item.artist.name, artwork: item.artist.image });
          } else if (item.kind === 'album' && item.album.artwork) {
            rawCovers.push(item.album.artwork);
          } else if (item.kind === 'mix') {
            for (const art of item.mix.artworks) rawCovers.push(art);
          }
        }
      }
    }
    return { artists: [...artistMap.values()], covers: mosaicCovers(rawCovers) };
  }, [home.data]);

  const needArtists = enabled && homeData.artists.length < 8;
  const needCovers = enabled && homeData.covers.length < 12;
  const libraryArtists = useLibraryList('artists', 'recent', needArtists);
  const libraryAlbums = useLibraryList('albums', 'recent', needCovers);

  return useMemo(() => {
    const artistMap = new Map<string, StarterArtist>();
    for (const artist of homeData.artists) artistMap.set(artist.id, artist);
    for (const page of libraryArtists.data?.pages ?? []) {
      for (const artist of page.items) {
        if (!artistMap.has(artist.id)) artistMap.set(artist.id, { id: artist.id, name: artist.name, artwork: artist.image });
      }
    }
    const rawCovers: Artwork[] = [...homeData.covers];
    for (const page of libraryAlbums.data?.pages ?? []) {
      for (const album of page.items) {
        if (album.artwork) rawCovers.push(album.artwork);
      }
    }
    return {
      artists: [...artistMap.values()].slice(0, 8),
      covers: mosaicCovers(rawCovers).slice(0, 24),
      loading: home.isLoading && libraryArtists.isLoading,
    };
  }, [homeData, libraryArtists.data, libraryAlbums.data, home.isLoading, libraryArtists.isLoading]);
}
