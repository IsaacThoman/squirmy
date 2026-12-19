import { EqualizerProfile } from '@squirmy/contracts';
import { isParametricEqualizerProfile } from '@squirmy/contracts/runtime';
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

function read(account: string | null): State {
  const saved = account && accountItem<Preferences>('equalizerOutputs', account).read();
  const devices = saved && Array.isArray(saved.devices) ? saved.devices.filter(device =>
    device && typeof device.uid === 'string' && typeof device.icon === 'string' && typeof device.name === 'string'
    && typeof device.color === 'string' && /^#[0-9a-f]{6}$/i.test(device.color),
  ).map(device => ({ ...device, setting: readEqualizer(device.setting) })) : [];
  const rawProfiles = saved && Array.isArray(saved.profiles) && saved.profiles.length > 0 ? saved.profiles : null;
  const profiles = rawProfiles ? EqualizerProfile.array().safeParse(rawProfiles) : null;
  return {
    account, port: null, devices, profiles: profiles?.success ? profiles.data : [],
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
