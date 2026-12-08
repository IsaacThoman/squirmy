import {
  defaultMixSchedule, defaultMixSource, describeMixSources, MIX_ORDER_OPTIONS, MIX_SOURCE_INFO, MIX_TEMPLATES, mixRefreshPhrase, requestFromTemplate,
  songCountLabel, WEEKDAY_SHORT, type MixTemplate, type MixTemplateId,
} from '@squirmy/client-core';
import {
  CUSTOM_MIX_MAX_SOURCES, CUSTOM_MIX_MAX_TRACKS, CUSTOM_MIX_MIN_TRACKS, CUSTOM_MIX_NAME_MAX_LENGTH, CustomMixConfig,
  type CreateCustomMixRequest, type MixDetail, type MixFilters, type MixOrder, type MixPreview, type MixSchedule, type MixSource,
  type MixSourceKind, type MixSummary, type UpdateCustomMixRequest,
} from '@squirmy/contracts';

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
  discover: 'sparkles', library: 'music.note.list', releases: 'opticaldisc', trending: 'chart.bar',
  history: 'clock.arrow.circlepath', seeds: 'music.mic', recentlyAdded: 'plus.square.on.square',
};

/** Each starting point's symbol, drawn in the list a new mix starts from. */
export const templateIcons: Record<MixTemplateId, string> = {
  'new-to-you': 'sparkles', 'new-releases': 'opticaldisc', trending: 'chart.bar', 'daily-library': 'music.note.list',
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

export function toRequest(draft: MixDraft): CreateCustomMixRequest & UpdateCustomMixRequest {
  return {
    name: draft.name.trim(),
    description: draft.description.trim() || null,
    config: toConfig(draft),
    schedule: draft.schedule,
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
  if (Number.isNaN(made.getTime())) return '';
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
