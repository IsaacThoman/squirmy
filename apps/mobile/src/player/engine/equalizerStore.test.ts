import { automaticParametricPreamp } from '@squirmy/client-core';
import type { ParametricEqualizerProfile } from '@squirmy/contracts';
import { describe, expect, it, vi } from 'vitest';
import { chooseEqualizer, defaultEqualizer, editableCurve, equalizerCurve, parametricPreview } from './equalizer';
import {
  activeDevice, connectEqualizer, equalizerState, forgetOutput, previewEqualizer, saveOutput, setEqualizerProfiles,
  setOutputPort, setStoredEqualizer, storedEqualizer,
} from './equalizerStore';
import { followOutputSettings } from './output';

const stored = vi.hoisted(() => new Map<string, unknown>());
vi.mock('../../data/accountStorage', () => ({
  accountItem: (name: string, account: string) => ({
    read: () => stored.get(name + account) ?? null,
    writeAsync: (value: unknown) => stored.set(name + account, value),
  }),
}));

const drive = { id: '01955032-ff35-7000-8000-5433a59dcd44', name: 'Drive', bandsDb: [5, 4, 3, 2, 1, 0, 1, 2, 3, 4], preampDb: null };
const quiet = { id: '01955032-ff35-7000-8000-5433a59dcd45', name: 'Quiet', bandsDb: [2, 1, 0, 0, 0, 1, 0, 0, 0, 0], preampDb: -4 };
const hd650: ParametricEqualizerProfile = {
  id: '01955032-ff35-7000-8000-5433a59dcd46',
  name: 'HD 650',
  mode: 'parametric',
  filters: [
    { type: 'lowshelf', frequencyHz: 105, gainDb: 5.5, q: 0.71 },
    { type: 'peaking', frequencyHz: 1403, gainDb: -2.8, q: 1.83 },
    { type: 'highshelf', frequencyHz: 10000, gainDb: 1.5, q: 0.71, enabled: false },
  ],
  preampDb: null,
  source: 'oratory1990',
};
const car = { uid: 'car', icon: 'car.fill', name: 'Stereo', color: '#BE406C' };
const buds = { uid: 'buds', icon: 'airpods', name: 'Stereo', color: '#138370' };

describe('equalizer assignments', () => {
  it('follows the port UID across identical names, reconnects, previews, edits and deletions', () => {
    connectEqualizer('alice');
    setEqualizerProfiles('alice', [drive, quiet]);
    const setEqualizer = vi.fn();
    const stop = followOutputSettings({ equalizer: true, setEqualizer } as never);
    setStoredEqualizer(chooseEqualizer(defaultEqualizer, 'vocal'));
    const fallback = equalizerCurve(storedEqualizer());
    saveOutput({ ...car, setting: chooseEqualizer(defaultEqualizer, drive.id) });
    saveOutput({ ...buds, setting: chooseEqualizer(defaultEqualizer, quiet.id) });
    expect(setEqualizer).toHaveBeenLastCalledWith(fallback);
    setOutputPort(car);
    expect(setEqualizer).toHaveBeenLastCalledWith({ bandsDb: drive.bandsDb, preampDb: -5 });
    previewEqualizer(defaultEqualizer);
    expect(setEqualizer).toHaveBeenLastCalledWith(null);
    setOutputPort(buds);
    expect(setEqualizer).toHaveBeenLastCalledWith({ bandsDb: quiet.bandsDb, preampDb: -4 });
    setOutputPort(null);
    expect(setEqualizer).toHaveBeenLastCalledWith(fallback);
    setOutputPort({ ...car, name: 'Renamed' });
    expect(activeDevice(equalizerState())).toMatchObject(car);
    const updated = { ...drive, name: 'Motorway', preampDb: -7 };
    setEqualizerProfiles('alice', [updated, quiet]);
    expect(setEqualizer).toHaveBeenLastCalledWith({ bandsDb: drive.bandsDb, preampDb: -7 });
    setEqualizerProfiles('alice', []);
    expect(setEqualizer).toHaveBeenLastCalledWith(null);
    setOutputPort(buds);
    expect(storedEqualizer()).toEqual(defaultEqualizer);
    forgetOutput(buds.uid);
    expect(setEqualizer).toHaveBeenLastCalledWith(fallback);
    stop();
  });

  it('keeps the old custom curve, caches profiles offline and isolates each account on the same phone', () => {
    const old = { preset: 'custom' as const, custom: { bandsDb: quiet.bandsDb, preampDb: 1 } };
    stored.set('equalizerdevice', old);
    connectEqualizer('mira');
    expect(storedEqualizer()).toEqual(old);
    setEqualizerProfiles('mira', [drive]);
    const chosen = chooseEqualizer(old, drive.id);
    saveOutput({ ...car, setting: chosen });
    connectEqualizer('someone-else');
    setOutputPort(car);
    setEqualizerProfiles('mira', []);
    expect(equalizerState().devices).toEqual([]);
    expect(equalizerState().profiles).toEqual([]);
    connectEqualizer('mira');
    setOutputPort(car);
    expect(storedEqualizer()).toEqual(chosen);
    expect(editableCurve(chosen, equalizerState().profiles)).toEqual({ bandsDb: drive.bandsDb, preampDb: null });
    expect(chooseEqualizer(chosen, 'custom')).toEqual(old);
  });

  it('plays parametric profiles and parametric previews, caches them offline and switches back cleanly', () => {
    connectEqualizer('parametric-user');
    setEqualizerProfiles('parametric-user', [drive, hd650]);
    const setEqualizer = vi.fn();
    const stop = followOutputSettings({ equalizer: true, setEqualizer } as never);

    saveOutput({ ...buds, setting: chooseEqualizer(defaultEqualizer, hd650.id) });
    setOutputPort(buds);
    expect(setEqualizer).toHaveBeenLastCalledWith({
      bandsDb: [],
      preampDb: automaticParametricPreamp(hd650.filters),
      filters: [
        { type: 'lowshelf', frequencyHz: 105, gainDb: 5.5, q: 0.71 },
        { type: 'peaking', frequencyHz: 1403, gainDb: -2.8, q: 1.83 },
      ],
    });

    // Auditioning an AutoEq preview overrides the port until cleared or port changes.
    previewEqualizer(parametricPreview([{ type: 'peaking', frequencyHz: 3000, gainDb: -4, q: 2 }], -1));
    expect(setEqualizer).toHaveBeenLastCalledWith({
      bandsDb: [],
      preampDb: -1,
      filters: [{ type: 'peaking', frequencyHz: 3000, gainDb: -4, q: 2 }],
    });
    previewEqualizer(null);
    expect(setEqualizer).toHaveBeenLastCalledWith({
      bandsDb: [],
      preampDb: automaticParametricPreamp(hd650.filters),
      filters: [
        { type: 'lowshelf', frequencyHz: 105, gainDb: 5.5, q: 0.71 },
        { type: 'peaking', frequencyHz: 1403, gainDb: -2.8, q: 1.83 },
      ],
    });

    // Cached parametric profiles reload cleanly after reconnecting.
    connectEqualizer('other-user');
    connectEqualizer('parametric-user');
    expect(equalizerState().profiles).toEqual([drive, hd650]);
    stop();
  });

  it('rejects malformed cached equalizer profiles while accepting valid graphic and parametric curves', () => {
    const validGraphic = { ...drive, name: '  Studio  ' };
    const validParametric = { ...hd650, source: '  AutoEq  ' };
    stored.set('equalizerOutputsvalid-cache', { fallback: defaultEqualizer, devices: [], profiles: [validGraphic, validParametric] });
    connectEqualizer('valid-cache');
    expect(equalizerState().profiles).toEqual([
      { ...drive, name: 'Studio' },
      { ...hd650, source: 'AutoEq' },
    ]);

    const cases = [
      [{ ...drive, id: 'not-a-uuid' }],
      [{ ...drive, name: '   ' }],
      [{ ...drive, bandsDb: [0, 0, 0] }],
      [{ ...drive, bandsDb: [13, 0, 0, 0, 0, 0, 0, 0, 0, 0] }],
      [{ ...drive, preampDb: 7 }],
      [{ ...hd650, filters: [{ type: 'peaking', frequencyHz: 5, gainDb: 0, q: 1 }] }],
      [{ ...hd650, filters: Array.from({ length: 21 }, () => ({ type: 'peaking', frequencyHz: 1000, gainDb: 0, q: 1 })) }],
      [{ ...hd650, source: 'bad\u0000source' }],
    ];
    cases.forEach((profiles, i) => {
      const account = `bad-cache-${i}`;
      stored.set(`equalizerOutputs${account}`, { fallback: defaultEqualizer, devices: [], profiles });
      connectEqualizer(account);
      expect(equalizerState().profiles).toEqual([]);
    });
  });
});
