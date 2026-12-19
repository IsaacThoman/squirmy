import { parseEqualizerApo } from '@squirmy/client-core';
import type { AutoEqForm } from '@squirmy/client-core/autoeq';
import { EqualizerProfileInput, MAX_PARAMETRIC_FILTERS, queryKeys, type EqualizerProfile, type EqualizerProfileChange, type UserSettings } from '@squirmy/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { chooseEqualizer, defaultEqualizer, parametricPreview, type EqualizerSetting, type ParametricSetting } from '../player/engine/equalizer';
import {
  equalizerState, previewEqualizer, setEqualizerProfiles, setStoredEqualizer, storedEqualizer, useEqualizerState,
} from '../player/engine/equalizerStore';
import { useSignedInApi } from './AccountProvider';
import { saveFailure } from './settings';

type Catalog = typeof import('@squirmy/client-core/autoeq');
export const headphoneForms = [
  { label: 'All', value: 'all' }, { label: 'Over-ear', value: 'over-ear' },
  { label: 'In-ear', value: 'in-ear' }, { label: 'Earbud', value: 'earbud' },
] as const;

// Load the bundled catalog only on demand. Once the headphone list has it, a preset opened
// from the list can draw its curve on the first frame instead of flashing a spinner.
let loadedCatalog: Catalog | undefined;

export function useAutoEqCatalog() {
  const [catalog, setCatalog] = useState(() => loadedCatalog);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (catalog) return;
    let active = true;
    void import('@squirmy/client-core/autoeq').then(
      data => {
        loadedCatalog = data;
        if (active) setCatalog(data);
      },
      () => { if (active) setFailed(true); },
    );
    return () => { active = false; };
  }, [catalog]);
  return { catalog, failed };
}

export function useAutoEqSearch() {
  const { catalog, failed } = useAutoEqCatalog();
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [form, setForm] = useState<AutoEqForm | 'all'>('all');
  const output = useEqualizerState().port?.name;
  const suggestions = useMemo(() => deferredSearch.trim() ? [] : catalog?.suggestAutoEqForOutput(output).matches
    .filter(entry => form === 'all' || entry.form === form) ?? [], [catalog, output, form, deferredSearch]);
  // Show a smaller initial slice before searching so opening AutoEq doesn't mount 40 Canvas plots at once.
  const limit = deferredSearch.trim() ? 40 : 20;
  const results = useMemo(() => catalog?.searchAutoEq(deferredSearch, { form, limit })
    .filter(entry => !suggestions.some(match => match.id === entry.id)) ?? [], [catalog, deferredSearch, form, limit, suggestions]);
  return { catalog, failed, search, setSearch, form, setForm, suggestions, output, results };
}

export function useApoText() {
  const [text, setText] = useState('');
  const result = useMemo(() => text.trim() ? parseEqualizerApo(text) : null, [text]);
  const curve = result?.ok ? result.value : null;
  const error = result && !result.ok ? result.error : null;
  const note = curve?.truncated ? `Only the first ${MAX_PARAMETRIC_FILTERS} filters will be used.` : null;
  return { text, setText, curve, error, note };
}

export function parametricGain(db: number) {
  const rounded = Math.round(db * 10) / 10;
  if (rounded === 0) return '0 dB';
  return `${rounded > 0 ? '+' : '−'}${Math.abs(rounded).toFixed(rounded % 1 ? 1 : 0)} dB`;
}

type Curve = EqualizerSetting['custom'] | ParametricSetting;

/** One preview and save path for the graphic editor, parametric editor and both importers. */
export function useProfileEditor(curve: Curve | null, initialName: string, close: () => void, profile?: EqualizerProfile) {
  const api = useSignedInApi();
  const query = useQueryClient();
  const state = useEqualizerState();
  const [opened] = useState(() => ({ account: state.account, uid: state.port?.uid }));
  const { account } = opened;
  const samePort = account === state.account && opened.uid === state.port?.uid;
  const [name, setName] = useState(initialName);
  const [preview, setPreview] = useState(() => !profile || profile.id === storedEqualizer().profileId);
  const [bypass, setBypass] = useState(false);
  const duplicate = state.profiles.some(p => p.id !== profile?.id && p.name.toLowerCase() === name.trim().toLowerCase());
  const input = EqualizerProfileInput.safeParse(curve && ('filters' in curve
    ? { ...curve, mode: 'parametric', name } : { ...curve, name }));
  // Parsing strips the saved ID and puts the two curves in the same field order.
  const unchanged = profile && input.success && JSON.stringify(EqualizerProfileInput.parse(profile)) === JSON.stringify(input.data);
  useEffect(() => () => previewEqualizer(null), []);
  useEffect(() => {
    if (!preview || !samePort || !curve) return previewEqualizer(null);
    previewEqualizer(bypass ? defaultEqualizer : 'filters' in curve
      ? parametricPreview(curve.filters, curve.preampDb, curve.source)
      : { preset: 'custom', custom: curve });
  }, [curve, preview, bypass, samePort]);
  const change = useMutation({
    networkMode: 'always',
    mutationFn: (action: EqualizerProfileChange) => {
      if (action.kind === 'delete') return api!.userdata.deleteEqualizerProfile(action.id);
      if (action.kind === 'update') return api!.userdata.updateEqualizerProfile(action.id, action.input);
      return api!.userdata.createEqualizerProfile(action.input);
    },
    onSuccess: async settings => {
      if (!account || equalizerState().account !== account) return;
      await query.cancelQueries({ queryKey: queryKeys.settings() });
      if (equalizerState().account !== account) return;
      query.setQueryData<UserSettings>(queryKeys.settings(), current => current ? { ...current, equalizerProfiles: settings.equalizerProfiles } : settings);
      setEqualizerProfiles(account, settings.equalizerProfiles ?? []);
    },
  });
  const canSave = Boolean(api && account && account === state.account && input.success && !unchanged && !duplicate && !change.isPending);
  const save = () => {
    if (!input.success || !canSave) return;
    change.mutate(profile ? { kind: 'update', id: profile.id, input: input.data } : { kind: 'create', input: input.data }, {
      onSuccess: settings => {
        const created = settings.equalizerProfiles?.at(-1);
        if (!profile && created && account === equalizerState().account && opened.uid === equalizerState().port?.uid) {
          setStoredEqualizer(chooseEqualizer(storedEqualizer(), created.id));
        }
        close();
      },
    });
  };
  const remove = () => {
    if (profile && !change.isPending) change.mutate({ kind: 'delete', id: profile.id }, { onSuccess: close });
  };
  return {
    name, setName, duplicate, preview, setPreview, bypass, setBypass, samePort, canSave, save, remove,
    pending: change.isPending, error: change.isError ? saveFailure(change.error) : null, external: Boolean(api?.external),
  };
}

export type ProfileEditor = ReturnType<typeof useProfileEditor>;
