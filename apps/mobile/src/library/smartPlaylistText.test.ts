import { emptyDraft, newCondition, newGroup } from '@squirmy/client-core';
import { describe, expect, it } from 'vitest';
import { conditionCount, conditionHints, matchCountLabel, saveBlocker } from './smartPlaylistText';

describe('smart playlist editor', () => {
  it('says how many songs the rules find, as the web does', () => {
    const rules = { source: 'library' as const, match: 'all' as const, conditions: [], sort: 'random' as const, limit: null };
    expect(matchCountLabel(null, undefined, false)).toBe('Finish the rules to see what matches');
    expect(matchCountLabel(rules, { trackCount: 0, durationMs: 0 }, false)).toBe('No songs match yet');
    expect(matchCountLabel(rules, { trackCount: 2, durationMs: 3_600_000 }, false)).toMatch(/^2 songs, /);
    expect(matchCountLabel(rules, undefined, true)).toBe('Couldn’t count the songs');
    expect(matchCountLabel(rules, undefined, false)).toBe('Counting songs…');
  });

  it('counts a group\'s conditions toward the limit', () => {
    const group = { ...newGroup(), conditions: [newCondition(), newCondition()] };
    expect(conditionCount({ ...emptyDraft(), rules: [newCondition(), group] })).toBe(3);
  });

  it('says at the field what an unfinished rule needs', () => {
    expect(conditionHints({ ...newCondition('genre'), value: 'Jazz' })).toEqual({});
    expect(conditionHints(newCondition('genre'))).toEqual({ value: { text: 'Needed to finish this rule', error: false } });
    expect(conditionHints({ ...newCondition('playCount'), value: 'lots' }).value).toEqual({ text: 'Enter a number', error: true });
    expect(conditionHints({ ...newCondition('playCount'), op: 'between', value: '5' }).to?.error).toBe(false);
    expect(conditionHints({ ...newCondition('playCount'), op: 'between', value: '5', to: '2' }).to).toEqual({ text: 'At least the first number', error: true });
    expect(conditionHints({ ...newCondition('addedAt'), op: 'before', value: 'May' }).value?.text).toBe('Enter a date as YYYY-MM-DD');
  });

  it('says why Save waits, by the rules\' numbers', () => {
    const first = newCondition();
    const group = { ...newGroup(), conditions: [newCondition(), newCondition()] };
    const draft = { ...emptyDraft(), rules: [first, group] };
    expect(saveBlocker(draft, { name: '', incomplete: new Set(), badLimit: false })).toBe('Name the playlist to save');
    expect(saveBlocker(draft, { name: 'Mix', incomplete: new Set([first.key]), badLimit: false })).toBe('Finish rule 1 to save');
    expect(saveBlocker(draft, { name: 'Mix', incomplete: new Set([first.key, group.conditions[1]!.key]), badLimit: false }))
      .toBe('Finish rules 1 and 2.2 to save');
    expect(saveBlocker(draft, { name: 'Mix', incomplete: new Set(), badLimit: true })).toBe('Make the limit a whole number to save');
    expect(saveBlocker(draft, { name: 'Mix', incomplete: new Set(), badLimit: false })).toBeNull();
  });
});
