import type { ScrobbleService, UserSettings } from '@squirmy/contracts';
import { describe, expect, it } from 'vitest';
import { chooseEqualizer, defaultEqualizer, equalizerChoices, equalizerCurve, equalizerLabel } from '../player/engine/equalizer';
import {
  ambientBackdropNote, canToggleScrobbling, choiceSpec, isChoice, isDeviceChoice, onOff, optionLabel, scrobbleValue, visualizerModeNote,
} from './settingsModel';

const normalization = [{ value: 'auto', label: 'Automatic' }, { value: 'off', label: 'Off' }] as const;
const quality = [{ value: 'original', label: 'Original' }, { value: 'high', label: 'High' }] as const;
const target = [{ value: -14, label: 'Loud' }, { value: -18, label: 'Standard' }] as const;
const content = { normalization, target, quality, dolbyAtmos: normalization, dolbyAtmosNote: 'spatial audio', normalizationNote: 'note', targetNote: 'how loud' };

const service = (patch: Partial<ScrobbleService> = {}): ScrobbleService => ({
  target: 'listenbrainz', available: true, connected: true, needsAttention: false, enabled: true,
  account: 'squirm', pending: 0, failed: 0, lastError: null, ...patch,
} as ScrobbleService);

describe('choiceSpec', () => {
  const settings = { normalization: 'off', qualityWifi: 'high', qualityCellular: 'original' } as UserSettings;

  it('reads and changes normalization', () => {
    const spec = choiceSpec('normalization', content);
    expect(spec.title).toBe('Volume Normalization');
    expect(spec.note).toBe('note');
    expect(spec.current(settings)).toBe('off');
    expect(spec.change('auto')).toEqual({ normalization: 'auto' });
  });

  it('reads and changes the target as the strings its rows use', () => {
    const spec = choiceSpec('target', content);
    expect(spec.title).toBe('Target Loudness');
    expect(spec.note).toBe('how loud');
    expect(spec.options).toEqual([{ value: '-14', label: 'Loud' }, { value: '-18', label: 'Standard' }]);
    expect(spec.current({ ...settings, normalizationTarget: -14 })).toBe('-14');
    // Settings kept from before there was a target.
    expect(spec.current(settings)).toBe('-18');
    expect(spec.change('-14')).toEqual({ normalizationTarget: -14 });
  });

  it('uses the Wi-Fi quality, which the TV plays at on Ethernet too', () => {
    const spec = choiceSpec('quality', content);
    expect(spec.current(settings)).toBe('high');
    expect(spec.change('original')).toEqual({ qualityWifi: 'original' });
  });

  it('reads and changes the account’s Dolby Atmos preference', () => {
    const spec = choiceSpec('dolby-atmos', content);
    expect(spec.title).toBe('Dolby Atmos');
    expect(spec.options).toEqual([{ value: 'auto', label: 'Automatic' }, { value: 'off', label: 'Off' }]);
    expect(spec.current(settings)).toBe('off');
    expect(spec.current({ ...settings, dolbyAtmos: 'auto' })).toBe('auto');
    expect(spec.change('off')).toEqual({ dolbyAtmos: 'off' });
    expect(spec.change('auto')).toEqual({ dolbyAtmos: 'auto' });
  });
});

describe('isChoice', () => {
  it('knows only the settings it can open', () => {
    expect(isChoice('quality')).toBe(true);
    expect(isChoice('normalization')).toBe(true);
    expect(isChoice('target')).toBe(true);
    expect(isChoice('dolby-atmos')).toBe(true);
    expect(isChoice('volume')).toBe(false);
    expect(isChoice(undefined)).toBe(false);
    // The device's own are not the account's.
    expect(isChoice('equalizer')).toBe(false);
  });

  it('offers synced parametric EQ on Apple TV without the custom editor and resolves the selected filters', () => {
    const filters = [{ type: 'lowshelf' as const, frequencyHz: 105, gainDb: 5.5, q: 0.7 }];
    const profile = { id: '01955032-ff35-7000-8000-5433a59dcd46', name: 'Headphones', mode: 'parametric' as const, filters, preampDb: -6 };
    const choices = equalizerChoices([profile], false);
    expect(choices).toContainEqual({ label: profile.name, value: profile.id });
    expect(choices.some(choice => choice.value === 'custom')).toBe(false);
    const selected = chooseEqualizer(defaultEqualizer, profile.id);
    expect(equalizerLabel(selected, [profile])).toBe(profile.name);
    expect(equalizerCurve(selected, [profile])).toEqual({ bandsDb: [], filters, preampDb: -6 });
  });

  it('knows the settings that belong to the device', () => {
    expect(isDeviceChoice('equalizer')).toBe(true);
    expect(isDeviceChoice('crossfade')).toBe(true);
    expect(isDeviceChoice('idleReturn')).toBe(true);
    expect(isDeviceChoice('visualizer')).toBe(true);
    expect(isDeviceChoice('quality')).toBe(false);
  });

  it('describes visualizer mode and ambient backdrop settings', () => {
    expect(visualizerModeNote({ name: 'Liquid Aura', description: 'Fluid silk.' })).toContain('Liquid Aura: Fluid silk.');
    expect(ambientBackdropNote).toContain('live GPU fluid silk');
  });
});

describe('row values', () => {
  it('labels the chosen option', () => {
    expect(optionLabel(quality, 'high')).toBe('High');
    expect(optionLabel(quality, 'lossless')).toBe('');
    expect(optionLabel(target, -14)).toBe('Loud');
  });

  it('shows switches as On and Off', () => {
    expect(onOff(true)).toBe('On');
    expect(onOff(false)).toBe('Off');
  });

  it('shows a service’s switch once connected, or what it needs', () => {
    expect(scrobbleValue(service(), true)).toBe('On');
    expect(scrobbleValue(service(), false)).toBe('Off');
    expect(scrobbleValue(service({ needsAttention: true }), true)).toBe('Connect Again');
    expect(scrobbleValue(service({ connected: false }), true)).toBe('Not Connected');
    expect(scrobbleValue(service({ connected: false, available: false }), true)).toBe('Not Set Up');
  });

  it('toggles only a working connection', () => {
    expect(canToggleScrobbling(service())).toBe(true);
    expect(canToggleScrobbling(service({ needsAttention: true }))).toBe(false);
    expect(canToggleScrobbling(service({ connected: false }))).toBe(false);
  });

});
