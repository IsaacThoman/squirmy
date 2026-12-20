import type { EqualizerProfile, ParametricFilter, ParametricFilterType } from '@squirmy/contracts';
import { isParametricEqualizerProfile, MAX_PARAMETRIC_FILTERS } from '@squirmy/contracts/runtime';
import { useSyncExternalStore } from 'react';
import { accountItem } from '../../data/accountStorage';
import { defaultEqualizer, readEqualizer, type EqualizerSetting } from './equalizer';

export type OutputPort = { uid: string; name: string; icon: string };
export type SavedOutput = OutputPort & { color: string; setting: EqualizerSetting };
type Preferences = { fallback: EqualizerSetting; devices: SavedOutput[]; profiles: EqualizerProfile[] };
type State = Preferences & { account: string | null; port: OutputPort | null };

const legacy = accountItem<EqualizerSetting>('equalizer', 'device');
const listeners = new Set<() => void>();
let state: State | undefined;
let preview: EqualizerSetting | null = null;

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const labelPattern = /^[^\p{Cc}\p{Cs}]+$/u;
const filterTypes = new Set<string>(['peaking', 'lowshelf', 'highshelf']);

function inRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

function parseLabel(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length >= 1 && trimmed.length <= maxLength && labelPattern.test(trimmed) ? trimmed : null;
}

function parseParametricFilter(raw: unknown): ParametricFilter | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { type, frequencyHz, gainDb, q, enabled } = raw as Record<string, unknown>;
  if (typeof type !== 'string' || !filterTypes.has(type)) return null;
  if (!inRange(frequencyHz, 10, 24_000) || !inRange(gainDb, -24, 24) || !inRange(q, 0.1, 20)) return null;
  if (enabled !== undefined && typeof enabled !== 'boolean') return null;
  return {
    type: type as ParametricFilterType,
    frequencyHz,
    gainDb,
    q,
    ...(typeof enabled === 'boolean' ? { enabled } : {}),
  };
}

function parseEqualizerProfile(raw: unknown): EqualizerProfile | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.id !== 'string' || !uuidPattern.test(record.id)) return null;
  const name = parseLabel(record.name, 60);
  if (name === null) return null;
  if (record.mode === 'parametric') {
    if (!Array.isArray(record.filters) || record.filters.length > MAX_PARAMETRIC_FILTERS) return null;
    const filters: ParametricFilter[] = [];
    for (const item of record.filters) {
      const filter = parseParametricFilter(item);
      if (!filter) return null;
      filters.push(filter);
    }
    const preampDb = record.preampDb;
    if (preampDb !== null && !inRange(preampDb, -24, 12)) return null;
    let source: string | null | undefined;
    if (record.source === null) {
      source = null;
    } else if (record.source !== undefined) {
      const parsedSource = parseLabel(record.source, 80);
      if (parsedSource === null) return null;
      source = parsedSource;
    }
    return {
      id: record.id,
      name,
      mode: 'parametric',
      filters,
      preampDb,
      ...(source !== undefined ? { source } : {}),
    };
  }
  if (!Array.isArray(record.bandsDb) || record.bandsDb.length !== 10 || !record.bandsDb.every(gain => inRange(gain, -12, 12))) return null;
  const preampDb = record.preampDb;
  if (preampDb !== null && !inRange(preampDb, -12, 6)) return null;
  return { id: record.id, name, bandsDb: [...record.bandsDb], preampDb };
}

function parseEqualizerProfiles(raw: unknown[]): EqualizerProfile[] {
  const parsed: EqualizerProfile[] = [];
  for (const item of raw) {
    const profile = parseEqualizerProfile(item);
    if (!profile) return [];
    parsed.push(profile);
  }
  return parsed;
}

function read(account: string | null): State {
  const saved = account && accountItem<Preferences>('equalizerOutputs', account).read();
  const devices = saved && Array.isArray(saved.devices) ? saved.devices.filter(device =>
    device && typeof device.uid === 'string' && typeof device.icon === 'string' && typeof device.name === 'string'
    && typeof device.color === 'string' && /^#[0-9a-f]{6}$/i.test(device.color),
  ).map(device => ({ ...device, setting: readEqualizer(device.setting) })) : [];
  const rawProfiles = saved && Array.isArray(saved.profiles) && saved.profiles.length > 0 ? saved.profiles : null;
  return {
    account, port: null, devices, profiles: rawProfiles ? parseEqualizerProfiles(rawProfiles) : [],
    fallback: readEqualizer(saved ? saved.fallback : legacy.read()),
  };
}

export function equalizerState(): State {
  return state ??= read(null);
}

export function subscribeEqualizer(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function emit() {
  for (const listener of [...listeners]) listener();
}

function save(patch: Partial<Preferences>) {
  state = { ...equalizerState(), ...patch };
  const { account, fallback, devices, profiles } = state;
  if (account) accountItem<Preferences>('equalizerOutputs', account).writeAsync({ fallback, devices, profiles });
  else legacy.writeAsync(fallback);
  emit();
}

/** All route assignments stay on this installation, scoped to the server and user. */
export function connectEqualizer(account: string | null) {
  if (account === state?.account) return;
  preview = null;
  state = read(account);
  emit();
}

export function setOutputPort(port: OutputPort | null) {
  const current = equalizerState();
  if (port?.uid !== current.port?.uid) preview = null;
  state = { ...current, port };
  emit();
}

export function setEqualizerProfiles(account: string, profiles: EqualizerProfile[]) {
  const current = equalizerState();
  if (account !== current.account || JSON.stringify(current.profiles) === JSON.stringify(profiles)) return;
  // Deleted profiles turn off on every output, including ones that aren't connected.
  const reconcile = (setting: EqualizerSetting) => setting.profileId && !profiles.some(p => p.id === setting.profileId)
    ? { preset: 'off' as const, custom: setting.custom } : setting;
  save({ profiles, fallback: reconcile(current.fallback), devices: current.devices.map(d => ({ ...d, setting: reconcile(d.setting) })) });
}

export function saveOutput(output: SavedOutput) {
  const { devices } = equalizerState();
  save({ devices: [...devices.filter(d => d.uid !== output.uid), output] });
}

export function forgetOutput(uid: string) {
  save({ devices: equalizerState().devices.filter(d => d.uid !== uid) });
}

export function activeDevice(current: State) {
  return current.devices.find(d => d.uid === current.port?.uid);
}

export function storedEqualizer(): EqualizerSetting {
  const current = equalizerState();
  return activeDevice(current)?.setting ?? current.fallback;
}

export function setDefaultEqualizer(fallback: EqualizerSetting) {
  save({ fallback });
}

export function setStoredEqualizer(setting: EqualizerSetting) {
  const device = activeDevice(equalizerState());
  if (device) saveOutput({ ...device, setting });
  else setDefaultEqualizer(setting);
}

export function playingEqualizer(): EqualizerSetting {
  if (preview) return preview;
  const setting = storedEqualizer();
  if (!setting.profileId) return setting;
  const profile = equalizerState().profiles.find(p => p.id === setting.profileId);
  if (!profile) return defaultEqualizer;
  if (isParametricEqualizerProfile(profile)) {
    return {
      preset: 'custom',
      custom: defaultEqualizer.custom,
      parametric: { filters: profile.filters, preampDb: profile.preampDb, source: profile.source ?? null },
    };
  }
  return { preset: 'custom', custom: { bandsDb: profile.bandsDb, preampDb: profile.preampDb } };
}

/** A profile editor auditions its draft on just the port it opened on. */
export function previewEqualizer(setting: EqualizerSetting | null) {
  preview = setting;
  emit();
}

export function useEqualizerState() {
  return useSyncExternalStore(subscribeEqualizer, equalizerState);
}

export function useEqualizerSetting(): [EqualizerSetting, (next: EqualizerSetting) => void] {
  return [useSyncExternalStore(subscribeEqualizer, storedEqualizer), setStoredEqualizer];
}
