import { describe, expect, it } from 'vitest';
import { splitQuick } from './splitQuick';

const entry = (title: string, quick?: boolean) => ({ title, quick });

describe('splitQuick', () => {
  it('lifts the quick entries into the row and keeps the rest in order', () => {
    const entries = [entry('Play', true), entry('Go to artist'), entry('Shuffle', true), entry('Share')];
    expect(splitQuick(entries)).toEqual({ quick: [entries[0], entries[2]], rest: [entries[1], entries[3]] });
  });

  it('leaves a lone quick entry in the list', () => {
    const entries = [entry('Play', true), entry('Share')];
    expect(splitQuick(entries)).toEqual({ quick: [], rest: entries });
  });

  it('has nothing for the row when no entry is quick', () => {
    expect(splitQuick([entry('Share')]).quick).toEqual([]);
  });
});
