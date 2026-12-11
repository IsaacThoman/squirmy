import { DEFAULT_AUDIO_FORMATS, defaultAudioFormats, type AudioFormatRule } from '@squirmy/contracts';
import { describe, expect, it } from 'vitest';
import {
  applyListMove, atmosCapable, audioFormatDetail, audioFormatMoved, audioFormatRules, audioFormatsChanged, audioFormatsKey, audioFormatSpoken,
  audioFormatSummary, moveAudioFormat, nudgeAudioFormat, setAcquireOnDemand,
} from './audioFormats';

const tiers = (rules: readonly AudioFormatRule[]) => rules.map(rule => rule.tier);
const atmosFirst = defaultAudioFormats(true);

describe('audio format settings', () => {
  it('reads every format in order, the default for settings without the list, and names the first', () => {
    expect(audioFormatRules(undefined)).toEqual(DEFAULT_AUDIO_FORMATS);
    expect(audioFormatRules({ audioFormats: [{ tier: 'lossy', acquireOnDemand: false }] }).map(rule => rule.tier))
      .toEqual(['lossy', 'hi_res_lossless', 'lossless', 'dolby_atmos']);
    expect(audioFormatSummary(DEFAULT_AUDIO_FORMATS)).toBe('Hi-Res Lossless');
    expect(audioFormatSummary(atmosFirst)).toBe('Dolby Atmos');
  });

  it('moves a format a place up or down, and nowhere past either end', () => {
    expect(tiers(nudgeAudioFormat(DEFAULT_AUDIO_FORMATS, 'dolby_atmos', -1)!)).toEqual(['hi_res_lossless', 'lossless', 'dolby_atmos', 'lossy']);
    expect(tiers(nudgeAudioFormat(DEFAULT_AUDIO_FORMATS, 'lossless', 1)!)).toEqual(['hi_res_lossless', 'lossy', 'lossless', 'dolby_atmos']);
    expect(nudgeAudioFormat(DEFAULT_AUDIO_FORMATS, 'hi_res_lossless', -1)).toBeNull();
    expect(nudgeAudioFormat(DEFAULT_AUDIO_FORMATS, 'dolby_atmos', 1)).toBeNull();
    expect(tiers(moveAudioFormat(DEFAULT_AUDIO_FORMATS, 3, 0))).toEqual(['dolby_atmos', 'hi_res_lossless', 'lossless', 'lossy']);
    expect(moveAudioFormat(DEFAULT_AUDIO_FORMATS, 0, 9)).toEqual(DEFAULT_AUDIO_FORMATS);
  });

  it('follows a SwiftUI list\'s move, whose destination counts the rows before they leave', () => {
    // Dragging Dolby Atmos (last) to the top, and Hi-Res Lossless (first) to the end.
    expect(tiers(applyListMove(DEFAULT_AUDIO_FORMATS, [3], 0))).toEqual(['dolby_atmos', 'hi_res_lossless', 'lossless', 'lossy']);
    expect(tiers(applyListMove(DEFAULT_AUDIO_FORMATS, [0], 4))).toEqual(['lossless', 'lossy', 'dolby_atmos', 'hi_res_lossless']);
    // Lossless one down: before the row that was at 3.
    expect(tiers(applyListMove(DEFAULT_AUDIO_FORMATS, [1], 3))).toEqual(['hi_res_lossless', 'lossy', 'lossless', 'dolby_atmos']);
    expect(applyListMove(DEFAULT_AUDIO_FORMATS, [1], 1)).toEqual(DEFAULT_AUDIO_FORMATS);
    expect(applyListMove(DEFAULT_AUDIO_FORMATS, [7], 0)).toEqual(DEFAULT_AUDIO_FORMATS);
  });

  it('turns fetching on demand on or off for one format only', () => {
    const next = setAcquireOnDemand(DEFAULT_AUDIO_FORMATS, 'dolby_atmos', true);
    expect(next.map(rule => rule.acquireOnDemand)).toEqual([true, true, true, true]);
    expect(setAcquireOnDemand(next, 'lossy', false).find(rule => rule.tier === 'lossy')!.acquireOnDemand).toBe(false);
  });

  it('describes each format, and Dolby Atmos as unsupported on a device without E-AC-3', () => {
    expect(audioFormatDetail('lossy', true, 'iPhone')).toBe('AAC, MP3 or Opus');
    expect(audioFormatDetail('dolby_atmos', true, 'iPhone')).toBe('Spatial audio');
    expect(audioFormatDetail('dolby_atmos', false, 'phone')).toBe('Not supported on this phone');
    expect(audioFormatSpoken(DEFAULT_AUDIO_FORMATS[1]!, 1, 4, '16-bit, CD quality')).toBe('Lossless, 2 of 4, 16-bit, CD quality');
    expect(audioFormatMoved(DEFAULT_AUDIO_FORMATS[3]!, 2, 4)).toBe('Dolby Atmos moved to 3 of 4');
  });

  it('reports Dolby Atmos where the device decodes E-AC-3', () => {
    expect(atmosCapable(new Set(['flac', 'alac', 'aac', 'mp3', 'eac3', 'ac3']))).toBe(true);
    expect(atmosCapable(new Set(['flac', 'aac', 'mp3', 'opus', 'wav']))).toBe(false);
  });
});

describe('audio format changes for the streaming cache and downloads', () => {
  it('keys the order and the switches alike', () => {
    expect(audioFormatsKey(undefined)).toBeNull();
    expect(audioFormatsKey(DEFAULT_AUDIO_FORMATS)).toBe('hi_res_lossless:1,lossless:1,lossy:1,dolby_atmos:0');
    expect(audioFormatsKey(setAcquireOnDemand(DEFAULT_AUDIO_FORMATS, 'dolby_atmos', true))).not.toBe(audioFormatsKey(DEFAULT_AUDIO_FORMATS));
    expect(audioFormatsKey(nudgeAudioFormat(DEFAULT_AUDIO_FORMATS, 'lossy', -1))).toBe('hi_res_lossless:1,lossy:1,lossless:1,dolby_atmos:0');
  });

  it('rechecks kept files when the formats change, and the first time only when they are not the default', () => {
    const standard = audioFormatsKey(DEFAULT_AUDIO_FORMATS)!;
    const atmos = audioFormatsKey(atmosFirst)!;
    expect(audioFormatsChanged(null, standard)).toBe(false);
    expect(audioFormatsChanged(null, atmos)).toBe(true);
    expect(audioFormatsChanged(standard, atmos)).toBe(true);
    expect(audioFormatsChanged(atmos, standard)).toBe(true);
    expect(audioFormatsChanged(atmos, atmos)).toBe(false);
  });
});
