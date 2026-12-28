import { CUSTOM_MIX_MAX_SOURCES, CustomMixConfig, MixSchedule, type MixDetail } from '@squirmy/contracts';
import { describe, expect, it, vi } from 'vitest';
import {
  addSeed, addSource, adjustBlendDivider, applyDiscoveryBalance, blueprintMadeCover, canAddSource, discoveryBalanceOf, draftFromMix, draftFromSeeds,
  draftFromTemplate, excludeGenreFromDraft, fromPercent, isSeedSimpleSources, mixInfo, mixMeta, mixTemplates, ordinal, parseWhole, percentText,
  previewArtistCount, previewLabel, previewMadeCover, recipeProblem, removeSeed, removeSource, saveProblem, setSourceWeight, sourceOptions,
  studioDockSummaries, titleCase, toConfig, toggleDecade, toggleVibe, toggleWeekday, toRequest, updatedLabel, updateFilters, updateSchedule,
  updateSource, weekdaysLabel, type MixDraft,
} from './customMix';
import { mixCollection } from './collections';
import { collectionActions } from './collectionMenu';
import { mixActions, runChoice } from './mixActions';

const draft = (patch: Partial<MixDraft> = {}): MixDraft => ({ ...draftFromTemplate('blank', 'Europe/Berlin'), name: 'Mine', ...patch });
const kinds = (value: MixDraft) => value.sources.map(source => source.kind);

describe('a new mix from a template', () => {
  it('takes the template’s recipe, schedule and name, in the device’s time zone', () => {
    const weekly = draftFromTemplate('new-to-you', 'America/New_York');
    expect(weekly.name).toBe('New to you');
    expect(weekly.description).toBe('');
    expect(kinds(weekly)).toEqual(['discover', 'library']);
    expect(weekly.filters.notPlayedInDays).toBe(90);
    expect(weekly.schedule).toMatchObject({ cadence: 'weekly', daysOfWeek: [1], hour: 6, timezone: 'America/New_York' });
    expect(CustomMixConfig.safeParse(toConfig(weekly)).success).toBe(true);
  });

  it('starts blank, with no name and a manual schedule, when none is named', () => {
    const blank = draftFromTemplate(undefined, 'UTC');
    expect(blank.name).toBe('');
    expect(blank.description).toBe('');
    expect(kinds(blank)).toEqual(['library']);
    expect(blank.schedule.cadence).toBe('manual');
  });

  it('keys each source so a row keeps its place', () => {
    const blend = draftFromTemplate('daily-library', 'UTC');
    const keys = blend.sources.map(source => source.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('gives each draft its own copy, so editing one leaves the template alone', () => {
    const one = draftFromTemplate('new-releases', 'UTC');
    updateSchedule(one, { daysOfWeek: [2] }).schedule.daysOfWeek.push(3);
    expect(draftFromTemplate('new-releases', 'UTC').schedule.daysOfWeek).toEqual([5]);
  });
});

describe('an existing mix', () => {
  const config = CustomMixConfig.parse({ sources: [{ kind: 'releases', weight: 40 }, { kind: 'trending', weight: 60 }], trackCount: 50, order: 'shuffle' });
  const schedule = MixSchedule.parse({ cadence: 'daily', hour: 21, timezone: 'Asia/Tokyo' });

  it('opens with its own recipe and schedule', () => {
    const opened = draftFromMix({ name: 'Evening', description: 'Calm', config, schedule }, 'UTC');
    expect(opened).toMatchObject({ name: 'Evening', description: 'Calm', trackCount: 50, order: 'shuffle', schedule: { cadence: 'daily', timezone: 'Asia/Tokyo' } });
    expect(toConfig(opened)).toEqual(config);
  });

  it('starts from the blank recipe when the server sent none', () => {
    const opened = draftFromMix({ name: 'Old', description: '', config: null, schedule: null }, 'UTC');
    expect(kinds(opened)).toEqual(['library']);
    expect(opened.schedule.timezone).toBe('UTC');
  });
});

describe('sources', () => {
  it('adds one at the average weight, up to the most a mix blends', () => {
    let value = draft();
    value = setSourceWeight(value, value.sources[0]!.key, 60);
    value = addSource(value, 'discover');
    expect(value.sources[1]).toMatchObject({ kind: 'discover', weight: 60, familiarity: 'balanced' });
    while (canAddSource(value)) value = addSource(value, 'trending');
    expect(value.sources).toHaveLength(CUSTOM_MIX_MAX_SOURCES);
    expect(addSource(value, 'history')).toBe(value);
  });

  it('removes any but the last', () => {
    const two = addSource(draft(), 'releases');
    const one = removeSource(two, two.sources[0]!.key);
    expect(kinds(one)).toEqual(['releases']);
    expect(removeSource(one, one.sources[0]!.key)).toBe(one);
  });

  it('changes a source’s options but never its kind, and keeps weights whole from 1 to 100', () => {
    const value = draft();
    const key = value.sources[0]!.key;
    const changed = updateSource(value, key, { focus: 'deepCuts', kind: 'discover' } as never);
    expect(changed.sources[0]).toMatchObject({ kind: 'library', focus: 'deepCuts' });
    expect(setSourceWeight(value, key, 140).sources[0]!.weight).toBe(100);
    expect(setSourceWeight(value, key, 0.2).sources[0]!.weight).toBe(1);
    expect(setSourceWeight(value, key, 33.6).sources[0]!.weight).toBe(34);
  });

  it('adds and removes seeds once each, at most ten of a kind', () => {
    let value = addSource(draft(), 'seeds');
    const key = value.sources[1]!.key;
    value = addSeed(value, key, 'artists', 'a1');
    value = addSeed(value, key, 'artists', 'a1');
    value = addSeed(value, key, 'genres', 'Jazz');
    expect(value.sources[1]).toMatchObject({ artists: ['a1'], genres: ['Jazz'] });
    for (let index = 0; index < 12; index++) value = addSeed(value, key, 'tracks', `t${index}`);
    expect((value.sources[1] as { tracks: string[] }).tracks).toHaveLength(10);
    value = removeSeed(value, key, 'artists', 'a1');
    expect((value.sources[1] as { artists: string[] }).artists).toEqual([]);
    // Not a seeds source: nothing to add to.
    expect(addSeed(value, value.sources[0]!.key, 'artists', 'a2')).toBe(value);
  });
});

describe('filters and schedule', () => {
  it('says which days a weekly mix refreshes on', () => {
    expect(weekdaysLabel([1])).toBe('Monday');
    expect(weekdaysLabel([5, 1, 1])).toBe('Mon, Fri');
    expect(weekdaysLabel([0, 6])).toBe('Sat, Sun');
    expect(weekdaysLabel([0, 1, 2, 3, 4, 5, 6])).toBe('Every day');
  });

  it('turns weekdays on and off, in order, keeping one', () => {
    let value = updateSchedule(draft(), { cadence: 'weekly', daysOfWeek: [1] });
    value = toggleWeekday(value, 5);
    value = toggleWeekday(value, 0);
    expect(value.schedule.daysOfWeek).toEqual([0, 1, 5]);
    value = toggleWeekday(toggleWeekday(value, 0), 1);
    expect(value.schedule.daysOfWeek).toEqual([5]);
    expect(toggleWeekday(value, 5)).toBe(value);
  });

  it('reads typed numbers and percents', () => {
    expect(parseWhole(' 1994 ')).toBe(1994);
    expect(parseWhole('19a')).toBeNull();
    expect(parseWhole('')).toBeNull();
    expect(fromPercent('45')).toBe(0.45);
    expect(fromPercent('150')).toBe(1);
    expect(fromPercent('')).toBeNull();
    expect(percentText(0.456)).toBe('46');
    expect(percentText(null)).toBe('');
    expect(ordinal(1)).toBe('1st');
    expect(ordinal(22)).toBe('22nd');
    expect(ordinal(13)).toBe('13th');
  });
});

describe('a source’s choices', () => {
  it('leads with its main choice and changes only what it names', () => {
    const value = addSource(draft(), 'history');
    const history = value.sources[1]!;
    expect(sourceOptions(history).map(option => option.id)).toEqual(['mode', 'lookback', 'quiet']);
    const [mode] = sourceOptions(history);
    expect(mode!.type === 'choice' && mode!.patch('mostPlayed')).toEqual({ mode: 'mostPlayed' });
    // Only Old favorites leaves out what was played lately.
    const mostPlayed = updateSource(value, history.key, { mode: 'mostPlayed' }).sources[1]!;
    expect(sourceOptions(mostPlayed).map(option => option.id)).toEqual(['mode', 'lookback']);
    expect(sourceOptions(value.sources[0]!).map(option => option.label)).toEqual(['Songs', 'From']);
  });

  it('puts the shared sentence-case labels in iOS’s title case', () => {
    expect(titleCase('New on this server')).toBe('New on This Server');
    expect(titleCase('Artists, albums & genres')).toBe('Artists, Albums & Genres');
    expect(titleCase('Last 30 days')).toBe('Last 30 Days');
    expect(titleCase('Songs per artist')).toBe('Songs per Artist');
    expect(titleCase('Not played in')).toBe('Not Played In');
  });
});

describe('validation', () => {
  it('asks for a name before anything else', () => {
    expect(saveProblem(draft({ name: '  ' }))).toBe('Name the mix');
    expect(saveProblem(draft({ name: 'x'.repeat(121) }))).toMatch(/at most 120/);
    expect(saveProblem(draft())).toBeNull();
  });

  it('wants something to start a seeds source from, and a genre for genre charts', () => {
    const seeds = addSource(draft(), 'seeds');
    expect(recipeProblem(seeds)).toMatch(/Pick an artist/);
    expect(recipeProblem(addSeed(seeds, seeds.sources[1]!.key, 'genres', 'Jazz'))).toBeNull();
    const trending = addSource(draft(), 'trending');
    const genre = updateSource(trending, trending.sources[1]!.key, { scope: 'genre' });
    expect(recipeProblem(genre)).toBe('Choose a genre for Trending');
    expect(recipeProblem(updateFilters(genre, { includeGenres: ['Rock'] }))).toBeNull();
  });

  it('refuses years and tempos out of range, and ranges whose ends cross', () => {
    expect(recipeProblem(updateFilters(draft(), { yearFrom: 19 }))).toBe('Years run from 1900 to 2100');
    expect(recipeProblem(updateFilters(draft(), { bpmMax: 400 }))).toBe('Tempo runs from 30 to 260 BPM');
    expect(recipeProblem(updateFilters(draft(), { yearFrom: 2010, yearTo: 2000 }))).toBe('Start year must be on or before end year');
    expect(recipeProblem(updateFilters(draft(), { energyMin: 0.8, energyMax: 0.2 }))).toBe('Minimum energy must be no higher than maximum energy');
  });

  it('builds the request the server takes, trimmed and without the editor’s keys', () => {
    const request = toRequest(draft({ name: '  Weekend ', description: '  ' }));
    expect(request.name).toBe('Weekend');
    expect(request.description).toBeNull();
    expect(request.config.sources[0]).not.toHaveProperty('key');
    expect(CustomMixConfig.safeParse(request.config).success).toBe(true);
  });
});

describe('what the editor and the mix page say', () => {
  it('says what the preview found, or why there is none', () => {
    expect(previewLabel({ trackCount: 30, durationMs: 6_300_000 }, { failed: false, problem: null })).toMatch(/^30 songs · /);
    expect(previewLabel({ trackCount: 0, durationMs: 0 }, { failed: false, problem: null })).toBe('No songs fit this mix yet');
    expect(previewLabel(undefined, { failed: false, problem: null })).toBe('Finding songs…');
    expect(previewLabel(undefined, { failed: true, problem: null })).toBe('Couldn’t preview this mix');
    expect(previewLabel(undefined, { failed: false, problem: 'Add a source' })).toBe('Add a source');
  });

  it('says what a custom mix draws from where a mix the server made names its artists', () => {
    const config = CustomMixConfig.parse({ sources: [{ kind: 'discover', weight: 70, familiarity: 'new' }, { kind: 'library', weight: 30, focus: 'deepCuts' }] });
    expect(mixInfo({ custom: true, description: '', config })).toBe('Mostly new artists, plus deep cuts');
    expect(mixInfo({ custom: true, description: 'For the drive home', config })).toBe('For the drive home');
    expect(mixInfo({ custom: false, description: 'Ada, Ben', config: null })).toBe('Ada, Ben');
  });

  it('adds when a custom mix was made and when it refreshes to its count, and nothing for others', () => {
    const now = new Date(2026, 11, 8, 12);
    const generatedAt = new Date(2026, 11, 8, 6).toISOString();
    const schedule = MixSchedule.parse({ cadence: 'weekly', daysOfWeek: [1], hour: 7 });
    expect(mixMeta({ custom: true, generatedAt, schedule }, now)).toEqual(['Updated today', 'Refreshes Mondays']);
    expect(mixMeta({ custom: true, generatedAt, schedule: MixSchedule.parse({ cadence: 'manual' }) }, now)).toEqual(['Updated today']);
    expect(mixMeta({ custom: true, generatedAt: '1970-01-01T00:00:00.000Z', schedule }, now)).toEqual(['Refreshes Mondays']);
    expect(mixMeta({ custom: false, generatedAt, schedule: null }, now)).toEqual([]);
  });

  it('says when a mix was last made and omits unmaterialized epoch sentinels', () => {
    const now = new Date(2026, 11, 8, 12);
    expect(updatedLabel(new Date(2026, 11, 8, 6).toISOString(), now)).toBe('Updated today');
    expect(updatedLabel(new Date(2026, 11, 7, 23).toISOString(), now)).toBe('Updated yesterday');
    expect(updatedLabel(new Date(2026, 11, 4).toISOString(), now)).toBe('Updated 4 days ago');
    expect(updatedLabel(new Date(2026, 10, 2).toISOString(), now)).toBe('Updated Nov 2');
    expect(updatedLabel(new Date(2025, 0, 2).toISOString(), now)).toBe('Updated Jan 2, 2025');
    expect(updatedLabel('1970-01-01T00:00:00.000Z', now)).toBe('');
    expect(updatedLabel('1969-12-31T23:59:59.000Z', now)).toBe('');
    expect(updatedLabel('not-a-date', now)).toBe('');
  });

  it('names a past run by its day, songs and first artists', () => {
    const now = new Date(2026, 11, 8);
    expect(runChoice({ createdAt: new Date(2026, 11, 1, 6).toISOString(), trackCount: 30, description: 'Ada, Ben' }, now))
      .toEqual({ title: 'Tue, Dec 1', subtitle: '30 songs · Ada, Ben' });
  });
});

describe('a mix’s menus', () => {
  const runners = () => ({ refresh: vi.fn(), edit: vi.fn(), snapshot: vi.fn(), runs: vi.fn(), remove: vi.fn() });

  it('offers a custom mix’s own entries, Delete last, each running what it says', () => {
    const run = runners();
    const actions = mixActions({ custom: true }, { offline: false }, run);
    expect(actions.map(action => action.title)).toEqual(['Refresh now', 'Edit mix', 'Save as playlist', 'Past runs', 'Delete mix']);
    expect(actions.at(-1)!.destructive).toBe(true);
    actions.forEach(action => action.onPress());
    for (const fn of Object.values(run)) expect(fn).toHaveBeenCalledOnce();
  });

  it('is title case on iOS pages, leaves out what has no runner, and features Edit where asked', () => {
    const { runs: _runs, edit: _edit, remove: _remove, ...tv } = runners();
    expect(mixActions({ custom: true }, { offline: false, titleCase: true }, tv).map(action => action.title)).toEqual(['Refresh Now', 'Save as Playlist']);
    expect(mixActions({ custom: true }, { offline: false, featured: true }, runners()).find(action => action.featured)?.title).toBe('Edit mix');
  });

  it('only saves a mix the server made as a playlist, and offers nothing offline', () => {
    expect(mixActions({ custom: false }, { offline: false }, runners()).map(action => action.title)).toEqual(['Save as playlist']);
    expect(mixActions({ custom: true }, { offline: true }, runners())).toEqual([]);
  });

  it('plays a mix’s tile and offers its entries; without mix runners it only opens', () => {
    const summary = {
      id: 'm1', name: 'Weekend', description: 'Ada, Ben', artworks: [], trackCount: 30, durationMs: 1, generatedAt: '2026-12-01T00:00:00.000Z',
      seed: null, liked: true, custom: true, schedule: MixSchedule.parse({ cadence: 'daily', hour: 6 }),
    } satisfies Omit<MixDetail, 'tracks'>;
    const tile = mixCollection(summary, (page, id) => `/${page}/${id}`);
    expect(tile).toMatchObject({ subtitle: 'Ada, Ben', custom: true });
    expect(mixCollection({ ...summary, description: '' }, (page, id) => `/${page}/${id}`).subtitle).toBe('Refreshes daily');
    const play = vi.fn();
    const mixRuns = { ...runners(), runs: undefined };
    const run = { playAlbum: vi.fn(), enqueueAlbum: vi.fn(), addAlbumToPlaylist: vi.fn(), open: vi.fn(), pin: vi.fn(), mix: { play, actions: () => mixRuns } };
    const actions = collectionActions(tile, { offline: false, viewer: null }, run);
    expect(actions.map(action => action.title)).toEqual(['Play', 'Shuffle', 'Open', 'Refresh now', 'Edit mix', 'Save as playlist', 'Delete mix']);
    actions[1]!.onPress();
    expect(play).toHaveBeenCalledWith(tile, true);
    expect(collectionActions(tile, { offline: true, viewer: null }, run).map(action => action.title)).toEqual(['Open']);
    expect(collectionActions(tile, { offline: false, viewer: null }, { ...run, mix: undefined }).map(action => action.title)).toEqual(['Open']);
  });
});

describe('seed-first live studio helpers', () => {
  it('builds a seed-first draft, switches discovery balance, adjusts blend dividers, toggles vibes and summarizes dock tiles', () => {
    const seeded = draftFromSeeds([
      { kind: 'artists', id: '00000000-0000-4000-8000-000000000001', name: 'Beach House' },
      { kind: 'artists', id: '00000000-0000-4000-8000-000000000002', name: 'Alvvays' },
    ], ['Dream Pop'], 'America/New_York');
    expect(seeded.name).toBe('Beach House, Alvvays & More');
    expect(isSeedSimpleSources(seeded.sources)).toBe(true);
    expect(discoveryBalanceOf(seeded.sources)).toBe('balanced');

    const lib = applyDiscoveryBalance(seeded, 'library');
    expect(discoveryBalanceOf(lib.sources)).toBe('library');
    expect(lib.sources[0]?.key).toBe(seeded.sources[0]?.key);

    const shifted = adjustBlendDivider(lib, 0, 15);
    expect(shifted.sources.map(s => s.weight)).toEqual([75, 25]);

    const calm = toggleVibe(shifted, 'lowEnergy');
    expect(calm.filters.energyMax).toBe(0.5);
    const decade = toggleDecade(calm, '90s');
    expect(decade.filters.yearFrom).toBe(1990);
    expect(decade.filters.yearTo).toBe(1999);

    const excluded = excludeGenreFromDraft(decade, 'Metal');
    expect(excluded.filters.excludeGenres).toEqual(['Metal']);

    const dock = studioDockSummaries(excluded, { titleCased: true });
    expect(dock.map(tile => tile.id)).toEqual(['schedule', 'order', 'sound', 'filters']);
    expect(dock.find(tile => tile.id === 'sound')?.active).toBe(true);
    expect(dock.find(tile => tile.id === 'filters')?.active).toBe(true);

    const cover = previewMadeCover('Dream Pop Radio', []);
    expect(cover.name).toBe('Dream Pop Radio');
    expect(cover.covers).toEqual([]);

    const bp = blueprintMadeCover(mixTemplates[0]!, [], 0, { titleCased: true });
    expect(bp.name).toBe('New to You');
    expect(bp.tone).toMatch(/^#/);

    expect(previewArtistCount([])).toBe(0);
  });
});
