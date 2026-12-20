import { audioTierLabel } from '@squirmy/client-core';
import type { AudioFormatRule, AudioTier, UserSettings } from '@squirmy/contracts';
import { DEFAULT_AUDIO_FORMATS, normalizeAudioFormats } from '@squirmy/contracts/runtime';

/*
 * The account's audio format priority (`UserSettings.audioFormats`) on the phone and the TV: the
 * four formats in the order the user prefers them, each fetched on demand or not when an album
 * lacks it. Settings reorders and toggles it; playback, the streaming cache and downloads follow
 * it (`audioFormatsKey`).
 */

/** The user's formats in order, every tier once (settings from before the list are the default order). */
export function audioFormatRules(settings: Pick<UserSettings, 'audioFormats'> | undefined | null): AudioFormatRule[] {
  return normalizeAudioFormats(settings?.audioFormats);
}

/** The first format in the order: Settings' value for the Audio Format row. */
export function audioFormatSummary(rules: readonly AudioFormatRule[]): string {
  return audioTierLabel(rules[0]?.tier ?? DEFAULT_AUDIO_FORMATS[0]!.tier);
}

/** `rules` with the format at `from` moved to `to` (both indices into `rules`), or the same list when either is out of range. */
export function moveAudioFormat(rules: readonly AudioFormatRule[], from: number, to: number): AudioFormatRule[] {
  if (from === to || from < 0 || to < 0 || from >= rules.length || to >= rules.length) return [...rules];
  const next = [...rules];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved!);
  return next;
}

/** `rules` with `tier` one place up (`-1`) or down (`1`); null at either end, where it can't go further. */
export function nudgeAudioFormat(rules: readonly AudioFormatRule[], tier: AudioTier, delta: -1 | 1): AudioFormatRule[] | null {
  const from = rules.findIndex(rule => rule.tier === tier);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= rules.length) return null;
  return moveAudioFormat(rules, from, to);
}

/**
 * A SwiftUI list's move (`onMove`): the rows at `sources` go before the row that was at
 * `destination`, counted before they leave (so `rules.length` is the end).
 */
export function applyListMove(rules: readonly AudioFormatRule[], sources: readonly number[], destination: number): AudioFormatRule[] {
  const moving = new Set(sources.filter(index => index >= 0 && index < rules.length));
  if (!moving.size) return [...rules];
  const kept = rules.filter((_, index) => !moving.has(index));
  const at = destination - [...moving].filter(index => index < destination).length;
  kept.splice(Math.max(0, Math.min(at, kept.length)), 0, ...rules.filter((_, index) => moving.has(index)));
  return kept;
}

/** `rules` with `tier` fetched on demand or not. */
export function setAcquireOnDemand(rules: readonly AudioFormatRule[], tier: AudioTier, acquireOnDemand: boolean): AudioFormatRule[] {
  return rules.map(rule => (rule.tier === tier ? { ...rule, acquireOnDemand } : rule));
}

const tierDetails: Record<AudioTier, string> = {
  dolby_atmos: 'Spatial audio',
  hi_res_lossless: '24-bit or above 48 kHz',
  lossless: '16-bit, CD quality',
  lossy: 'AAC, MP3 or Opus',
};

/** The line under a format's name: what it is, or that this device can't play Dolby Atmos (it is skipped there). */
export function audioFormatDetail(tier: AudioTier, atmosCapable: boolean, device: string): string {
  return tier === 'dolby_atmos' && !atmosCapable ? `Not supported on this ${device}` : tierDetails[tier];
}

/** Under the order. */
export function audioFormatOrderNote(device: string): string {
  return `Squirmy plays the highest format on this list that this ${device} supports, and falls back down the list when an album doesn’t have it.`;
}

/** Under the switches, for someone who may fetch music. */
export const acquireOnDemandNote = 'When an album doesn’t have a format that’s on here, Squirmy fetches it as you play instead of falling back.';

/** What VoiceOver and TalkBack say for a format in the order: its place, its name and what it is. */
export function audioFormatSpoken(rule: AudioFormatRule, index: number, count: number, detail: string): string {
  return `${audioTierLabel(rule.tier)}, ${index + 1} of ${count}, ${detail}`;
}

/** What VoiceOver and TalkBack say once a format moved. */
export function audioFormatMoved(rule: AudioFormatRule, index: number, count: number): string {
  return `${audioTierLabel(rule.tier)} moved to ${index + 1} of ${count}`;
}

/**
 * The order and switches as one string, so a change to either (moving Lossy above Lossless,
 * fetching Dolby Atmos) is noticed where files were chosen by it. Null before settings load.
 */
export function audioFormatsKey(formats: readonly AudioFormatRule[] | undefined | null): string | null {
  if (!formats) return null;
  return normalizeAudioFormats(formats).map(rule => `${rule.tier}:${rule.acquireOnDemand ? 1 : 0}`).join(',');
}

const defaultKey = audioFormatsKey(DEFAULT_AUDIO_FORMATS)!;

/**
 * Whether files the streaming cache or downloads keep must be checked again after the formats
 * became `next`: when they changed since `previous`, or the first time when they aren't the
 * default (which the files were chosen by).
 */
export function audioFormatsChanged(previous: string | null, next: string): boolean {
  return previous === null ? next !== defaultKey : previous !== next;
}

/** Whether a device decodes Dolby Atmos itself: its codecs (`supportedCodecs`) include E-AC-3. */
export function atmosCapable(codecs: ReadonlySet<string>): boolean {
  return codecs.has('eac3');
}
