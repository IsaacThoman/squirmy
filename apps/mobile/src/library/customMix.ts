import {
  activeMixVibes, adjustAdjacentSourceWeights, artTone, defaultMixSchedule, defaultMixSource, describeMixSources, discoveryBalanceOf,
  isSeedSimpleSources, madeCoverCount, MIX_ERA_DECADES, MIX_ORDER_OPTIONS, MIX_SOURCE_INFO, MIX_TEMPLATES, MIX_VIBE_OPTIONS, mixRefreshPhrase,
  mosaicCovers, requestFromSeeds, requestFromTemplate, selectedEraDecades, songCountLabel, sourcesForDiscoveryBalance, templateCaption,
  toggleEraDecade, toggleMixVibe, WEEKDAY_SHORT,
  type EraDecadeId, type MixDiscoveryBalance, type MixTemplate, type MixTemplateId, type MixVibeId,
} from '@squirmy/client-core';
import {
  CUSTOM_MIX_MAX_SOURCES, CUSTOM_MIX_MAX_TRACKS, CUSTOM_MIX_MIN_TRACKS, CUSTOM_MIX_NAME_MAX_LENGTH, CustomMixConfig,
  type Artwork, type CreateCustomMixRequest, type MixDetail, type MixFilters, type MixOrder, type MixPreview, type MixSchedule, type MixSource,
  type MixSourceKind, type MixSummary, type TrackSummary, type UpdateCustomMixRequest,
} from '@squirmy/contracts';
import type { MadeCover } from './madeArt';

/**
 * A custom mix as its editor holds it: the request's fields, each source with a key of its own
 * so a row keeps its place (and its slider) while others are added or removed. Pure, so the
 * phone's two editors (`CustomMixScreen`) and the tests share every rule.
 */
export type MixDraft = {
  name: string;
  description: string;
  sources: readonly DraftSource[];
  filters: MixFilters;
  trackCount: number;
  order: MixOrder;
  maxPerArtist: number;
  maxPerAlbum: number;
  cooldownRuns: number;
  excludeFromTaste: boolean;
  schedule: MixSchedule;
};

export type DraftSource = MixSource & { key: string };
export type SeedsSource = Extract<MixSource, { kind: 'seeds' }>;
/** What a seed is: the lists of `seeds` that hold ids. */
export type SeedKind = 'artists' | 'albums' | 'tracks';

let nextKey = 0;
const keyed = (source: MixSource): DraftSource => ({ ...source, key: `source-${++nextKey}` });
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** The device's time zone, which a new mix's schedule runs in. */
export function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** The templates a new mix starts from, the blank one last. */
export const mixTemplates: readonly MixTemplate[] = MIX_TEMPLATES;

export function findTemplate(id: string | undefined): MixTemplate | undefined {
  return id ? MIX_TEMPLATES.find(template => template.id === id) : undefined;
}

function fromRequest(request: CreateCustomMixRequest): MixDraft {
  const { config } = request;
  return {
    name: request.name,
    description: request.description ?? '',
    sources: config.sources.map(keyed),
    filters: copy(config.filters),
    trackCount: config.trackCount,
    order: config.order,
    maxPerArtist: config.maxPerArtist,
    maxPerAlbum: config.maxPerAlbum,
    cooldownRuns: config.cooldownRuns,
    excludeFromTaste: config.excludeFromTaste,
    schedule: { ...request.schedule, daysOfWeek: [...request.schedule.daysOfWeek] },
  };
}

/** A new mix's draft from a template (the blank one when none is named), in `timeZone`. */
export function draftFromTemplate(id: MixTemplateId | undefined, timeZone: string): MixDraft {
  const template = findTemplate(id) ?? findTemplate('blank')!;
  return fromRequest(requestFromTemplate(template, timeZone));
}

/** One picked seed from the Start Canvas (artist, album, or song). */
export type StarterSeed = { kind: SeedKind; id: string; name: string; artwork?: Artwork | null };

/** A new mix's draft sparked from picked seeds (artists, albums, songs, and/or genres). */
export function draftFromSeeds(seeds: readonly StarterSeed[], genres: readonly string[], timeZone: string): MixDraft {
  const artists = seeds.filter(seed => seed.kind === 'artists').map(seed => seed.id);
  const albums = seeds.filter(seed => seed.kind === 'albums').map(seed => seed.id);
  const tracks = seeds.filter(seed => seed.kind === 'tracks').map(seed => seed.id);
  const names = [...seeds.map(seed => seed.name), ...genres];
  return fromRequest(requestFromSeeds({ artists, albums, tracks, genres }, names, timeZone));
}

/**
 * An existing custom mix's draft. A mix the server sent without its recipe (an older answer)
 * starts from the blank template's, under its own name.
 */
export function draftFromMix(mix: Pick<MixDetail, 'name' | 'description' | 'config' | 'schedule'>, timeZone: string): MixDraft {
  const blank = requestFromTemplate(findTemplate('blank')!, timeZone);
  return fromRequest({
    name: mix.name,
    description: mix.description || null,
    config: mix.config ? copy(mix.config) : blank.config,
    schedule: mix.schedule ? copy(mix.schedule) : defaultMixSchedule(timeZone),
  });
}

// ---------------------------------------------------------------------------
// Sources
// ---------------------------------------------------------------------------

export function canAddSource(draft: Pick<MixDraft, 'sources'>): boolean {
  return draft.sources.length < CUSTOM_MIX_MAX_SOURCES;
}

/** Adds a source of `kind`, weighted like the average of the others so it starts as an equal share. */
export function addSource(draft: MixDraft, kind: MixSourceKind): MixDraft {
  if (!canAddSource(draft)) return draft;
  const weight = draft.sources.length
    ? Math.round(draft.sources.reduce((sum, source) => sum + source.weight, 0) / draft.sources.length)
    : 100;
  return { ...draft, sources: [...draft.sources, keyed(defaultMixSource(kind, clamp(weight, 1, 100)))] };
}

/** Removes a source; the last one stays, as a mix needs one. */
export function removeSource(draft: MixDraft, key: string): MixDraft {
  if (draft.sources.length <= 1) return draft;
  return { ...draft, sources: draft.sources.filter(source => source.key !== key) };
}

/** Changes one source's options. Its kind stays: another kind is a new source. */
export function updateSource(draft: MixDraft, key: string, patch: Partial<MixSource>): MixDraft {
  return {
    ...draft,
    sources: draft.sources.map(source => (source.key === key ? { ...source, ...patch, kind: source.kind } as DraftSource : source)),
  };
}

export function setSourceWeight(draft: MixDraft, key: string, weight: number): MixDraft {
  return updateSource(draft, key, { weight: clamp(Math.round(weight), 1, 100) });
}

/** Adds a seed (an artist, album or track id, or a genre) to a seeds source; at most ten of each. */
export function addSeed(draft: MixDraft, key: string, kind: SeedKind | 'genres', value: string): MixDraft {
  const source = draft.sources.find(item => item.key === key);
  if (!source || source.kind !== 'seeds') return draft;
  const list = source[kind];
  if (list.includes(value) || list.length >= 10) return draft;
  return updateSource(draft, key, { [kind]: [...list, value] } as Partial<SeedsSource>);
}

export function removeSeed(draft: MixDraft, key: string, kind: SeedKind | 'genres', value: string): MixDraft {
  const source = draft.sources.find(item => item.key === key);
  if (!source || source.kind !== 'seeds') return draft;
  return updateSource(draft, key, { [kind]: source[kind].filter(item => item !== value) } as Partial<SeedsSource>);
}

export function seedCount(source: SeedsSource): number {
  return source.artists.length + source.albums.length + source.tracks.length + source.genres.length;
}

/** Each kind of source's symbol (an SF Symbol name, drawn as its Material Symbol on Android), monochrome. */
export const sourceIcons: Record<MixSourceKind, string> = {
  discover: 'dot.radiowaves.left.and.right', library: 'music.note.list', releases: 'opticaldisc', trending: 'chart.bar',
  history: 'clock.arrow.circlepath', seeds: 'music.mic', recentlyAdded: 'plus.square.on.square',
};

/** Each starting point's symbol, drawn in the list a new mix starts from. */
export const templateIcons: Record<MixTemplateId, string> = {
  'new-to-you': 'dot.radiowaves.left.and.right', 'new-releases': 'opticaldisc', trending: 'chart.bar', 'daily-library': 'music.note.list',
  rediscover: 'clock.arrow.circlepath', 'wind-down': 'moon.zzz', 'new-on-server': 'plus.square.on.square', blank: 'plus',
};

/** A kind of source's name: "Discover", "New releases". */
export function sourceLabel(kind: MixSourceKind): string {
  return MIX_SOURCE_INFO[kind].label;
}

/**
 * A label in Apple's title case, for iOS: the shared labels here and in client-core are written
 * in sentence case, as Android and the web show them. Short joining words stay lower case between
 * the first and last words; numbers and words already holding capitals (BPM) stay as they are.
 */
export function titleCase(label: string): string {
  const words = label.split(' ');
  return words.map((word, index) => {
    if (index > 0 && index < words.length - 1 && minorWords.has(word)) return word;
    return word.charAt(0).toUpperCase() + word.slice(1);
  }).join(' ');
}

const minorWords = new Set(['a', 'an', 'and', 'as', 'at', 'but', 'by', 'for', 'from', 'in', 'into', 'of', 'on', 'or', 'per', 'the', 'to', 'with', '&']);

// ---------------------------------------------------------------------------
// Options each source offers, as choices for pickers. Labels are sentence case (`titleCase` on iOS).
// ---------------------------------------------------------------------------

export type Choice<T extends string | number> = { value: T; label: string };

export const familiarityChoices: readonly Choice<'new' | 'balanced' | 'familiar'>[] = [
  { value: 'new', label: 'New artists' }, { value: 'balanced', label: 'Similar artists' }, { value: 'familiar', label: 'Artists you know' },
];
export const libraryFocusChoices: readonly Choice<'all' | 'favorites' | 'deepCuts' | 'unheard'>[] = [
  { value: 'all', label: 'Everything' }, { value: 'favorites', label: 'Favorites' }, { value: 'deepCuts', label: 'Deep cuts' }, { value: 'unheard', label: 'Not played yet' },
];
export const libraryScopeChoices: readonly Choice<'library' | 'server'>[] = [
  { value: 'library', label: 'My library' }, { value: 'server', label: 'Whole server' },
];
export const historyModeChoices: readonly Choice<'rediscover' | 'mostPlayed' | 'recentFavorites'>[] = [
  { value: 'rediscover', label: 'Old favorites' }, { value: 'mostPlayed', label: 'Most played' }, { value: 'recentFavorites', label: 'Recent favorites' },
];
export const trendingScopeChoices: readonly Choice<'global' | 'genre'>[] = [
  { value: 'global', label: 'Global' }, { value: 'genre', label: 'One genre' },
];
export const seedModeChoices: readonly Choice<'balanced' | 'sonic' | 'strict'>[] = [
  { value: 'balanced', label: 'Similar' }, { value: 'sonic', label: 'Sounds like these' }, { value: 'strict', label: 'Only these' },
];
export const windowChoices: readonly Choice<'14' | '30' | '45' | '60' | '90' | '180' | '365'>[] = (
  [14, 30, 45, 60, 90, 180, 365] as const
).map(days => ({ value: String(days) as `${typeof days}`, label: days === 365 ? 'Last year' : `Last ${days} days` }));
export const lookbackChoices: readonly Choice<'90' | '180' | '365' | '730' | '1095'>[] = [
  { value: '90', label: '3 months' }, { value: '180', label: '6 months' }, { value: '365', label: '1 year' }, { value: '730', label: '2 years' }, { value: '1095', label: '3 years' },
];
export const quietChoices: readonly Choice<'0' | '30' | '60' | '90' | '180'>[] = [
  { value: '0', label: 'Any time' }, { value: '30', label: '30 days' }, { value: '60', label: '60 days' }, { value: '90', label: '90 days' }, { value: '180', label: '6 months' },
];
export const availabilityChoices: readonly Choice<'playable' | 'owned'>[] = [
  { value: 'playable', label: 'Everything playable' }, { value: 'owned', label: 'On this server only' },
];
export const notPlayedChoices: readonly Choice<'0' | '7' | '30' | '90' | '180' | '365'>[] = [
  { value: '0', label: 'Off' }, { value: '7', label: '1 week' }, { value: '30', label: '30 days' }, { value: '90', label: '90 days' }, { value: '180', label: '6 months' }, { value: '365', label: '1 year' },
];
export const trackCountChoices: readonly Choice<number>[] = [10, 20, 30, 40, 50, 75, 100, 150, 200]
  .filter(count => count >= CUSTOM_MIX_MIN_TRACKS && count <= CUSTOM_MIX_MAX_TRACKS)
  .map(count => ({ value: count, label: `${count} songs` }));
export const perArtistChoices: readonly Choice<number>[] = [1, 2, 3, 4, 5, 10].map(count => ({ value: count, label: `At most ${count}` }));
export const cooldownChoices: readonly Choice<number>[] = [0, 1, 2, 3, 4, 6, 8, 12]
  .map(runs => ({ value: runs, label: runs === 0 ? 'Off' : runs === 1 ? 'Last refresh' : `Last ${runs} refreshes` }));
export const orderChoices: readonly Choice<MixOrder>[] = MIX_ORDER_OPTIONS.map(({ value, label }) => ({ value, label }));
export const cadenceChoices: readonly Choice<MixSchedule['cadence']>[] = [
  { value: 'manual', label: 'Manually' }, { value: 'daily', label: 'Every day' }, { value: 'weekly', label: 'Every week' }, { value: 'monthly', label: 'Every month' },
];
export const weekdayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;
/** The days of the week as the editor lists them, from Monday (the schedule numbers them from Sunday, 0). */
export const weekOrder: readonly number[] = [1, 2, 3, 4, 5, 6, 0];
export const hourChoices: readonly Choice<number>[] = Array.from({ length: 24 }, (_, hour) => ({ value: hour, label: hourLabel(hour) }));
export const dayOfMonthChoices: readonly Choice<number>[] = Array.from({ length: 28 }, (_, index) => ({ value: index + 1, label: ordinal(index + 1) }));

/** The days a weekly mix refreshes on, in a few words: "Monday", "Mon, Fri", "Every day". */
export function weekdaysLabel(days: readonly number[]): string {
  const sorted = [...new Set(days)].sort((a, b) => a - b);
  if (sorted.length === 7) return 'Every day';
  if (sorted.length === 1) return weekdayNames[sorted[0]!] ?? '';
  return weekOrder.filter(day => sorted.includes(day)).map(day => WEEKDAY_SHORT[day]).join(', ');
}

/** The choice nearest a number of days the server holds, so a value set elsewhere still shows. */
export function closest<T extends string>(days: number, options: readonly Choice<T>[]): T {
  return options.reduce((best, option) => (Math.abs(Number(option.value) - days) < Math.abs(Number(best.value) - days) ? option : best)).value;
}

/**
 * The few choices a source of the editor offers, in order: the first is its main one, which the
 * source's own row shows and changes; the rest are rows under it. A trending source's genre and a
 * seeds source's picks are drawn by each editor, which knows its genre pickers and search.
 */
export type SourceOption =
  | { type: 'choice'; id: string; label: string; value: string; options: readonly Choice<string>[]; patch: (value: string) => Partial<MixSource> }
  | { type: 'toggle'; id: string; label: string; value: boolean; patch: (value: boolean) => Partial<MixSource> };

export function sourceOptions(source: MixSource): SourceOption[] {
  const choice = (id: string, label: string, value: string, options: readonly Choice<string>[], patch: (value: string) => Partial<MixSource>): SourceOption =>
    ({ type: 'choice', id, label, value, options, patch });
  switch (source.kind) {
    case 'discover':
      return [choice('familiarity', 'Artists', source.familiarity, familiarityChoices, familiarity => ({ familiarity } as Partial<MixSource>))];
    case 'library':
      return [
        choice('focus', 'Songs', source.focus, libraryFocusChoices, focus => ({ focus } as Partial<MixSource>)),
        choice('scope', 'From', source.scope, libraryScopeChoices, scope => ({ scope } as Partial<MixSource>)),
      ];
    case 'releases':
      return [
        choice('window', 'Released', closest(source.windowDays, windowChoices), windowChoices, days => ({ windowDays: Number(days) })),
        { type: 'toggle', id: 'singles', label: 'Include singles', value: source.includeSingles, patch: includeSingles => ({ includeSingles } as Partial<MixSource>) },
      ];
    case 'recentlyAdded':
      return [choice('window', 'Added', closest(source.windowDays, windowChoices), windowChoices, days => ({ windowDays: Number(days) }))];
    case 'trending':
      return [choice('scope', 'Charts', source.scope, trendingScopeChoices, scope => ({ scope } as Partial<MixSource>))];
    case 'history':
      return [
        choice('mode', 'Songs', source.mode, historyModeChoices, mode => ({ mode } as Partial<MixSource>)),
        choice('lookback', 'Looking back', closest(source.lookbackDays, lookbackChoices), lookbackChoices, days => ({ lookbackDays: Number(days) })),
        // Only Old favorites leaves out what was played lately.
        ...source.mode === 'rediscover'
          ? [choice('quiet', 'Not played in', closest(source.notPlayedInDays ?? 0, quietChoices), quietChoices, days => ({ notPlayedInDays: Number(days) || null }))]
          : [],
      ];
    case 'seeds':
      return [choice('mode', 'Songs', source.mode, seedModeChoices, mode => ({ mode } as Partial<MixSource>))];
  }
}

export function hourLabel(hour: number): string {
  const h = ((hour % 24) + 24) % 24;
  return h === 0 ? '12 AM' : h < 12 ? `${h} AM` : h === 12 ? '12 PM' : `${h - 12} PM`;
}

export function ordinal(day: number): string {
  const tens = day % 100;
  const suffix = tens >= 11 && tens <= 13 ? 'th' : day % 10 === 1 ? 'st' : day % 10 === 2 ? 'nd' : day % 10 === 3 ? 'rd' : 'th';
  return `${day}${suffix}`;
}

/** The label of a choice's value, or nothing. */
export function choiceLabel<T extends string | number>(options: readonly Choice<T>[], value: T): string {
  return options.find(option => option.value === value)?.label ?? '';
}

// ---------------------------------------------------------------------------
// Filters and schedule
// ---------------------------------------------------------------------------

export function updateFilters(draft: MixDraft, patch: Partial<MixFilters>): MixDraft {
  return { ...draft, filters: { ...draft.filters, ...patch } };
}

export function updateSchedule(draft: MixDraft, patch: Partial<MixSchedule>): MixDraft {
  return { ...draft, schedule: { ...draft.schedule, ...patch } };
}

/** Turns a weekday on or off for a weekly mix; the last one stays on. */
export function toggleWeekday(draft: MixDraft, day: number): MixDraft {
  const days = draft.schedule.daysOfWeek;
  if (days.includes(day)) {
    if (days.length <= 1) return draft;
    return updateSchedule(draft, { daysOfWeek: days.filter(item => item !== day) });
  }
  return updateSchedule(draft, { daysOfWeek: [...days, day].sort((a, b) => a - b) });
}

/** A whole number typed in a field, or null for an empty one (or one that is not a number yet). */
export function parseWhole(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  return Number(trimmed);
}

/** A 0–1 feature (energy, danceability) as the whole percent a field shows. */
export function percentText(value: number | null | undefined): string {
  return value == null ? '' : String(Math.round(value * 100));
}

/** A typed percent back to the 0–1 the server takes; null when empty. */
export function fromPercent(text: string): number | null {
  const value = parseWhole(text);
  return value === null ? null : clamp(value, 0, 100) / 100;
}

// ---------------------------------------------------------------------------
// Validation, the request, and what the preview says
// ---------------------------------------------------------------------------

/** The config the server takes, without the editor's keys. */
export function toConfig(draft: MixDraft): CustomMixConfig {
  return {
    sources: draft.sources.map(({ key: _key, ...source }) => source as MixSource),
    filters: draft.filters,
    trackCount: draft.trackCount,
    order: draft.order,
    maxPerArtist: draft.maxPerArtist,
    maxPerAlbum: draft.maxPerAlbum,
    cooldownRuns: draft.cooldownRuns,
    excludeFromTaste: draft.excludeFromTaste,
  };
}

export function toRequest(draft: MixDraft, seed?: string): CreateCustomMixRequest & UpdateCustomMixRequest {
  return {
    name: draft.name.trim(),
    description: draft.description.trim() || null,
    config: toConfig(draft),
    schedule: draft.schedule,
    ...seed ? { seed } : {},
  };
}

/**
 * Why the recipe can't be previewed or saved, in words, or null when it can: a seeds source with
 * nothing picked, a range whose ends cross, a year out of range. The name is `saveProblem`'s.
 */
export function recipeProblem(draft: MixDraft): string | null {
  if (!draft.sources.length) return 'Add a source';
  if (draft.sources.some(source => source.kind === 'seeds' && seedCount(source) === 0)) return 'Pick an artist, album, song or genre to start from';
  if (draft.sources.some(source => source.kind === 'trending' && source.scope === 'genre' && !source.genre && !draft.filters.includeGenres.length)) {
    return 'Choose a genre for Trending';
  }
  const { yearFrom, yearTo } = draft.filters;
  if ([yearFrom, yearTo].some(year => year != null && (year < 1900 || year > 2100))) return 'Years run from 1900 to 2100';
  const { bpmMin, bpmMax } = draft.filters;
  if ([bpmMin, bpmMax].some(bpm => bpm != null && (bpm < 30 || bpm > 260))) return 'Tempo runs from 30 to 260 BPM';
  const parsed = CustomMixConfig.safeParse(toConfig(draft));
  if (!parsed.success) return parsed.error.issues[0]?.message ?? 'Check the mix’s settings';
  return null;
}

/** Why Save waits, or null when the mix can be saved. */
export function saveProblem(draft: MixDraft): string | null {
  if (!draft.name.trim()) return 'Name the mix';
  if (draft.name.trim().length > CUSTOM_MIX_NAME_MAX_LENGTH) return `Names are at most ${CUSTOM_MIX_NAME_MAX_LENGTH} characters`;
  return recipeProblem(draft);
}

/** What the live preview says: how many songs and how long, or why there are none. */
export function previewLabel(preview: Pick<MixPreview, 'trackCount' | 'durationMs'> | undefined, state: { failed: boolean; problem: string | null }): string {
  if (state.problem) return state.problem;
  if (state.failed) return 'Couldn’t preview this mix';
  if (!preview) return 'Finding songs…';
  if (preview.trackCount === 0) return 'No songs fit this mix yet';
  return songCountLabel(preview.trackCount, { durationMs: preview.durationMs });
}

/**
 * The line under a mix's title on its page: a custom mix's own description, or else what it draws
 * from in one sentence ("Mostly new artists, plus deep cuts"), as a mix the server made names its
 * artists there.
 */
export function mixInfo(mix: Pick<MixDetail, 'custom' | 'description' | 'config'>): string {
  if (!mix.custom) return mix.description;
  return mix.description.trim() || (mix.config?.sources.length ? describeMixSources(mix.config.sources) : '');
}

/** A mix's line on its tile: a custom mix's description, or else when it refreshes ("Mix" for one refreshed by hand). */
export function mixSubtitle(mix: Pick<MixSummary, 'custom' | 'description' | 'schedule'>): string {
  if (!mix.custom) return mix.description;
  return mix.description.trim() || mixRefreshPhrase(mix.schedule) || 'Mix';
}

/** What a custom mix's page adds to its song count: "Updated today", "Refreshes Mondays". Nothing for other mixes. */
export function mixMeta(mix: Pick<MixSummary, 'custom' | 'generatedAt' | 'schedule'>, now = new Date()): string[] {
  if (!mix.custom) return [];
  return [updatedLabel(mix.generatedAt, now), mixRefreshPhrase(mix.schedule)].filter((line): line is string => Boolean(line));
}

/** When a custom mix was last made, in words: "Updated today", "Updated yesterday", "Updated Mar 4". */
export function updatedLabel(generatedAt: string, now = new Date()): string {
  const made = new Date(generatedAt);
  const time = made.getTime();
  if (Number.isNaN(time) || time <= 0) return '';
  const day = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((day(now) - day(made)) / 86_400_000);
  if (days <= 0) return 'Updated today';
  if (days === 1) return 'Updated yesterday';
  if (days < 7) return `Updated ${days} days ago`;
  const sameYear = made.getFullYear() === now.getFullYear();
  return `Updated ${made.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...sameYear ? {} : { year: 'numeric' } })}`;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

// ---------------------------------------------------------------------------
// Seed-first live studio helpers (shared by iOS & Android editors)
// ---------------------------------------------------------------------------

export {
  MIX_ERA_DECADES, MIX_VIBE_OPTIONS, activeMixVibes, discoveryBalanceOf, isSeedSimpleSources, selectedEraDecades, templateCaption,
  type EraDecadeId, type MixDiscoveryBalance, type MixVibeId,
};

export const discoveryBalanceChoices: readonly Choice<MixDiscoveryBalance>[] = [
  { value: 'library', label: 'My library' },
  { value: 'balanced', label: 'Balanced' },
  { value: 'discover', label: 'All new' },
];

/** Tonal shades of the single accent hue for the coupled source blend bar (up to 6 sources). */
export const SOURCE_SEGMENT_COLORS = ['#6A50C4', '#8B74F2', '#523C9E', '#7862C9', '#3F2D7A', '#9B87F5'] as const;

/** Replaces a seed-led draft's sources for the chosen Discovery Balance while keeping source keys stable. */
export function applyDiscoveryBalance(draft: MixDraft, balance: MixDiscoveryBalance): MixDraft {
  const next = sourcesForDiscoveryBalance(draft.sources, balance);
  return {
    ...draft,
    sources: next.map((source, index) => {
      const prev = draft.sources[index];
      return prev && prev.kind === source.kind ? { ...source, key: prev.key } as DraftSource : keyed(source);
    }),
  };
}

/** Shifts weight across the divider between `dividerIndex` and `dividerIndex + 1`, keeping every source >= 5%. */
export function adjustBlendDivider(draft: MixDraft, dividerIndex: number, deltaPercent: number): MixDraft {
  const weights = adjustAdjacentSourceWeights(draft.sources, dividerIndex, deltaPercent, 5);
  return {
    ...draft,
    sources: draft.sources.map((source, index) => ({ ...source, weight: clamp(weights[index] ?? source.weight, 1, 100) }) as DraftSource),
  };
}

/** Toggles a one-tap vibe chip against `draft.filters` and `draft.excludeFromTaste`. */
export function toggleVibe(draft: MixDraft, vibe: MixVibeId): MixDraft {
  const patch = toggleMixVibe(draft, vibe);
  return {
    ...draft,
    filters: patch.filters ? { ...draft.filters, ...patch.filters } : draft.filters,
    excludeFromTaste: patch.excludeFromTaste ?? draft.excludeFromTaste,
  };
}

/** Toggles an era decade chip against `draft.filters.yearFrom` and `yearTo`. */
export function toggleDecade(draft: MixDraft, decade: EraDecadeId): MixDraft {
  return updateFilters(draft, toggleEraDecade(draft.filters, decade));
}

/** Adds `genre` to `excludeGenres` once (used by Preview swipe-to-exclude). */
export function excludeGenreFromDraft(draft: MixDraft, genre: string): MixDraft {
  const trimmed = genre.trim();
  if (!trimmed || draft.filters.excludeGenres.some(item => item.toLowerCase() === trimmed.toLowerCase())) return draft;
  return updateFilters(draft, {
    includeGenres: draft.filters.includeGenres.filter(item => item.toLowerCase() !== trimmed.toLowerCase()),
    excludeGenres: [...draft.filters.excludeGenres, trimmed],
  });
}

/** Builds a live `MadeCover` for the Studio hero from the preview's current tracks. */
export function previewMadeCover(name: string, tracks: readonly TrackSummary[], fallbackTitle = 'New Mix'): MadeCover {
  const covers = mosaicCovers(tracks.map(track => track.album?.artwork).filter((art): art is Artwork => Boolean(art)));
  return {
    name: name.trim() || fallbackTitle,
    tone: artTone(covers[0] ?? null),
    covers: covers.slice(0, madeCoverCount),
  };
}

const blueprintFallbackTones: Record<MixTemplateId, string> = {
  'new-to-you': '#4B3984',
  'new-releases': '#245B66',
  trending: '#6E3249',
  'daily-library': '#6B364B',
  rediscover: '#6F4F2B',
  'wind-down': '#2E3E6B',
  'new-on-server': '#2D5743',
  blank: '#2E2C33',
};

/** Builds a `MadeCover` for a blueprint template card, borrowing up to 3 covers from the user's library. */
export function blueprintMadeCover(
  template: MixTemplate,
  libraryCovers: readonly Artwork[],
  index: number,
  options: { titleCased?: boolean } = {},
): MadeCover {
  const unique = mosaicCovers(libraryCovers);
  const picks: Artwork[] = [];
  if (unique.length > 0) {
    const start = (index * madeCoverCount) % unique.length;
    for (let offset = 0; offset < Math.min(madeCoverCount, unique.length); offset++) {
      picks.push(unique[(start + offset) % unique.length]!);
    }
  }
  const name = options.titleCased ? titleCase(template.name) : template.name;
  return {
    name,
    tone: picks[0] ? artTone(picks[0]) : blueprintFallbackTones[template.id],
    covers: picks,
  };
}

export type StudioDockId = 'schedule' | 'order' | 'sound' | 'filters';

export type StudioDockTile = {
  id: StudioDockId;
  title: string;
  badge: string;
  value: string;
  active: boolean;
};

/** Compact summary data for the Studio's 2×2 modifier dock, shared between iOS (title case) and Android (sentence case). */
export function studioDockSummaries(draft: MixDraft, options: { titleCased?: boolean } = {}): StudioDockTile[] {
  const fmt = (text: string) => (options.titleCased ? titleCase(text) : text);
  const { schedule, filters } = draft;

  const scheduleActive = schedule.cadence !== 'manual' && !schedule.paused;
  const scheduleValue = schedule.paused
    ? fmt('Paused')
    : schedule.cadence === 'manual'
      ? fmt('Manually')
      : schedule.cadence === 'daily'
        ? fmt('Every day')
        : schedule.cadence === 'weekly'
          ? fmt('Every week')
          : fmt('Every month');
  const scheduleBadge = schedule.cadence === 'manual'
    ? fmt('On demand')
    : schedule.cadence === 'weekly'
      ? `${weekdaysLabel(schedule.daysOfWeek).replace(/Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday/g, d => d.slice(0, 3))} ${hourLabel(schedule.hour)}`
      : schedule.cadence === 'monthly'
        ? `${ordinal(schedule.dayOfMonth)} · ${hourLabel(schedule.hour)}`
        : hourLabel(schedule.hour);

  const orderLabel = fmt(choiceLabel(orderChoices, draft.order) || 'Smooth flow');
  const orderValue = `${draft.trackCount} · ${orderLabel}`;
  const orderBadge = `${draft.maxPerArtist}/artist`;

  const soundParts: string[] = [];
  if (filters.energyMin != null || filters.energyMax != null) {
    const lo = Math.round((filters.energyMin ?? 0) * 100);
    const hi = Math.round((filters.energyMax ?? 1) * 100);
    soundParts.push(filters.energyMin == null ? `Energy ≤ ${hi}%` : filters.energyMax == null ? `Energy ≥ ${lo}%` : `Energy ${lo}–${hi}%`);
  }
  if (filters.bpmMin != null || filters.bpmMax != null) {
    soundParts.push(`${filters.bpmMin ?? 40}–${filters.bpmMax ?? 220} BPM`);
  }
  if (filters.danceabilityMin != null || filters.danceabilityMax != null) {
    const lo = Math.round((filters.danceabilityMin ?? 0) * 100);
    const hi = Math.round((filters.danceabilityMax ?? 1) * 100);
    soundParts.push(`Groove ${lo}–${hi}%`);
  }
  const soundActive = soundParts.length > 0;

  const filterParts: string[] = [];
  if (filters.includeGenres.length > 0) {
    filterParts.push(filters.includeGenres.length === 1 ? filters.includeGenres[0]! : `${filters.includeGenres.length} genres`);
  }
  if (filters.excludeGenres.length > 0) filterParts.push(`-${filters.excludeGenres.length} genres`);
  if (filters.yearFrom != null || filters.yearTo != null) {
    filterParts.push(`${filters.yearFrom ?? '…'}–${filters.yearTo ?? 'now'}`);
  }
  if (filters.likedOnly) filterParts.push(fmt('Liked'));
  if (filters.unplayedOnly) filterParts.push(fmt('Unplayed'));
  if (filters.losslessOnly) filterParts.push(fmt('Lossless'));
  if (filters.availability === 'owned') filterParts.push(fmt('On server'));
  if (draft.excludeFromTaste) filterParts.push(fmt('Private'));
  const filtersActive = filterParts.length > 0;

  return [
    { id: 'schedule', title: fmt('Refresh'), badge: scheduleBadge, value: scheduleValue, active: scheduleActive },
    { id: 'order', title: fmt('Order'), badge: orderBadge, value: orderValue, active: true },
    { id: 'sound', title: fmt('Sound'), badge: soundActive ? fmt('Active') : fmt('Any'), value: soundActive ? soundParts[0]! : fmt('Tempo & energy'), active: soundActive },
    { id: 'filters', title: fmt('Filters'), badge: filtersActive ? `${filterParts.length} on` : fmt('Defaults'), value: filtersActive ? filterParts.slice(0, 2).join(' · ') : fmt('Genres & era'), active: filtersActive },
  ];
}

/** Unique artist count across preview tracks, for the Preview Mix stats bar. */
export function previewArtistCount(tracks: readonly TrackSummary[]): number {
  const seen = new Set<string>();
  for (const track of tracks) {
    const first = track.artists[0]?.id ?? track.artistCredit;
    if (first) seen.add(first);
  }
  return seen.size;
}
