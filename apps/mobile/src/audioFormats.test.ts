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
    expect(audioFormatRules({ audioFormats: [{ tier: 'lossless', acquireOnDemand: true }] }).map(rule => rule.tier))
      .toEqual(['lossless', 'lossy', 'dolby_atmos', 'hi_res_lossless']);
    expect(audioFormatSummary(DEFAULT_AUDIO_FORMATS)).toBe('Lossy');
    expect(audioFormatSummary(atmosFirst)).toBe('Dolby Atmos');
  });

  it('moves a format a place up or down, and nowhere past either end', () => {
    expect(tiers(nudgeAudioFormat(DEFAULT_AUDIO_FORMATS, 'dolby_atmos', -1)!)).toEqual(['dolby_atmos', 'lossy', 'lossless', 'hi_res_lossless']);
    expect(tiers(nudgeAudioFormat(DEFAULT_AUDIO_FORMATS, 'lossless', 1)!)).toEqual(['lossy', 'dolby_atmos', 'hi_res_lossless', 'lossless']);
    expect(nudgeAudioFormat(DEFAULT_AUDIO_FORMATS, 'lossy', -1)).toBeNull();
    expect(nudgeAudioFormat(DEFAULT_AUDIO_FORMATS, 'hi_res_lossless', 1)).toBeNull();
    expect(tiers(moveAudioFormat(DEFAULT_AUDIO_FORMATS, 3, 0))).toEqual(['hi_res_lossless', 'lossy', 'dolby_atmos', 'lossless']);
    expect(moveAudioFormat(DEFAULT_AUDIO_FORMATS, 0, 9)).toEqual(DEFAULT_AUDIO_FORMATS);
  });

  it('follows a SwiftUI list\'s move, whose destination counts the rows before they leave', () => {
    // Dragging Hi-Res Lossless (last) to the top, and Lossy (first) to the end.
    expect(tiers(applyListMove(DEFAULT_AUDIO_FORMATS, [3], 0))).toEqual(['hi_res_lossless', 'lossy', 'dolby_atmos', 'lossless']);
    expect(tiers(applyListMove(DEFAULT_AUDIO_FORMATS, [0], 4))).toEqual(['dolby_atmos', 'lossless', 'hi_res_lossless', 'lossy']);
    // Dolby Atmos one down: before the row that was at 3.
    expect(tiers(applyListMove(DEFAULT_AUDIO_FORMATS, [1], 3))).toEqual(['lossy', 'lossless', 'dolby_atmos', 'hi_res_lossless']);
    expect(applyListMove(DEFAULT_AUDIO_FORMATS, [1], 1)).toEqual(DEFAULT_AUDIO_FORMATS);
    expect(applyListMove(DEFAULT_AUDIO_FORMATS, [7], 0)).toEqual(DEFAULT_AUDIO_FORMATS);
  });

  it('turns fetching on demand on or off for one format only', () => {
    const next = setAcquireOnDemand(DEFAULT_AUDIO_FORMATS, 'lossless', true);
    expect(next.map(rule => rule.acquireOnDemand)).toEqual([true, true, true, false]);
    expect(setAcquireOnDemand(next, 'lossy', false).find(rule => rule.tier === 'lossy')!.acquireOnDemand).toBe(false);
  });

  it('describes each format, and Dolby Atmos as unsupported on a device without E-AC-3', () => {
    expect(audioFormatDetail('lossy', true, 'iPhone')).toBe('AAC, MP3 or Opus');
    expect(audioFormatDetail('dolby_atmos', true, 'iPhone')).toBe('Spatial audio');
    expect(audioFormatDetail('dolby_atmos', false, 'phone')).toBe('Not supported on this phone');
    expect(audioFormatSpoken(DEFAULT_AUDIO_FORMATS[2]!, 2, 4, '16-bit, CD quality')).toBe('Lossless, 3 of 4, 16-bit, CD quality');
    expect(audioFormatMoved(DEFAULT_AUDIO_FORMATS[1]!, 2, 4)).toBe('Dolby Atmos moved to 3 of 4');
  });

  it('reports Dolby Atmos where the device decodes E-AC-3', () => {
    expect(atmosCapable(new Set(['flac', 'alac', 'aac', 'mp3', 'eac3', 'ac3']))).toBe(true);
    expect(atmosCapable(new Set(['flac', 'aac', 'mp3', 'opus', 'wav']))).toBe(false);
  });
});

describe('audio format changes for the streaming cache and downloads', () => {
  it('keys the order and the switches alike', () => {
    expect(audioFormatsKey(undefined)).toBeNull();
    expect(audioFormatsKey(DEFAULT_AUDIO_FORMATS)).toBe('lossy:1,dolby_atmos:1,lossless:0,hi_res_lossless:0');
    expect(audioFormatsKey(setAcquireOnDemand(DEFAULT_AUDIO_FORMATS, 'lossless', true))).not.toBe(audioFormatsKey(DEFAULT_AUDIO_FORMATS));
    expect(audioFormatsKey(nudgeAudioFormat(DEFAULT_AUDIO_FORMATS, 'lossless', -1))).toBe('lossy:1,lossless:0,dolby_atmos:1,hi_res_lossless:0');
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
