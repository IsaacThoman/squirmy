import type { MixTemplateId } from '@squirmy/client-core';
import type { MixDetail, MixFilters, MixSchedule, MixSource, MixSourceKind } from '@squirmy/contracts';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { useSignedInApi } from '../account/AccountProvider';
import { loadFailure } from '../data/errors';
import { useCustomMixActions } from '../data/library';
import {
  addSeed, addSource, canAddSource, deviceTimeZone, draftFromMix, draftFromTemplate, previewLabel, recipeProblem, removeSeed, removeSource, titleCase,
  saveProblem, setSourceWeight, toConfig, toggleWeekday, toRequest, updateFilters, updateSchedule, updateSource, type MixDraft, type SeedKind,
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
  // Names of the artists, albums and songs picked as seeds, from the search that found them.
  const [seedNames, setSeedNames] = useState<ReadonlyMap<string, string>>(new Map());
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
  const settled = useSettled(problem ? null : config, 500);
  const preview = useQuery({
    queryKey: ['mix-preview', settled],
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
    canAddSource: canAddSource(draft),
    setName: (name: string) => change(current => ({ ...current, name })),
    addSource: (kind: MixSourceKind) => change(current => addSource(current, kind)),
    removeSource: (key: string) => change(current => removeSource(current, key)),
    updateSource: (key: string, patch: Partial<MixSource>) => change(current => updateSource(current, key, patch)),
    setWeight: (key: string, weight: number) => change(current => setSourceWeight(current, key, weight)),
    addSeed: (key: string, kind: SeedKind | 'genres', id: string, name?: string) => {
      if (name) setSeedNames(current => new Map(current).set(id, name));
      change(current => addSeed(current, key, kind, id));
    },
    removeSeed: (key: string, kind: SeedKind | 'genres', id: string) => change(current => removeSeed(current, key, kind, id)),
    seedNames,
    setFilters: (patch: Partial<MixFilters>) => change(current => updateFilters(current, patch)),
    setSchedule: (patch: Partial<MixSchedule>) => change(current => updateSchedule(current, patch)),
    toggleWeekday: (day: number) => change(current => toggleWeekday(current, day)),
    set: (patch: Partial<Pick<MixDraft, 'trackCount' | 'order' | 'maxPerArtist' | 'maxPerAlbum' | 'cooldownRuns' | 'excludeFromTaste'>>) =>
      change(current => ({ ...current, ...patch })),
    preview: {
      label: previewLabel(stale ? undefined : preview.data, { failed: !stale && preview.isError, problem }),
      tracks: problem ? [] : preview.data?.tracks ?? [],
      loading: !problem && (stale || preview.isFetching),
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
        const request = toRequest(draft);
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
export type SeedResult = { kind: SeedKind; id: string; title: string; subtitle: string };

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
        ...found.artists.map((artist): SeedResult => ({ kind: 'artists', id: artist.id, title: artist.name, subtitle: 'Artist' })),
        ...found.albums.map((album): SeedResult => ({ kind: 'albums', id: album.id, title: album.title, subtitle: `Album · ${album.artistCredit}` })),
        ...found.tracks.map((track): SeedResult => ({ kind: 'tracks', id: track.id, title: track.title, subtitle: `Song · ${track.artistCredit}` })),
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
