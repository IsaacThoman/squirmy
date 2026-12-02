import { describe, expect, it } from 'vitest';
import type { ListSnapshot } from '../../modules/lists';
import { snapshotMessage } from './snapshotMessage';

const ids = (count: number, from = 0) => Array.from({ length: count }, (_, index) => `songs|${from + index}`);
const snapshot = (items: readonly string[], inset = 8): ListSnapshot => ({
  sections: [{ id: 'header', kind: 'song', items: [], slot: 'header' }, { id: 'section:songs', kind: 'song', items, inset }],
});
const sent = (json: string) => JSON.parse(json) as { sections: { id: string; items?: string[]; append?: string[] }[] };

describe('snapshotMessage', () => {
  it('sends every id the first time, then only the ids a page added, then nothing when nothing changed', () => {
    const sentIds = new Map<string, readonly string[]>();
    const first = snapshotMessage(snapshot(ids(300)), sentIds, '')!;
    expect(sent(first.json).sections[1]!.items).toHaveLength(300);

    const second = snapshotMessage(snapshot(ids(600)), sentIds, first.rest)!;
    const songs = sent(second.json).sections[1]!;
    expect(songs.items).toBeUndefined();
    expect(songs.append).toEqual(ids(300, 300));
    // A section whose ids are the same goes without them.
    expect(sent(second.json).sections[0]).toEqual({ id: 'header', kind: 'song', slot: 'header' });

    expect(snapshotMessage(snapshot(ids(600)), sentIds, second.rest)).toBeNull();
  });

  it('sends a section whose settings changed without its ids, and one reordered in full', () => {
    const sentIds = new Map<string, readonly string[]>();
    const first = snapshotMessage(snapshot(ids(3)), sentIds, '')!;
    const inset = snapshotMessage(snapshot(ids(3), 16), sentIds, first.rest)!;
    expect(sent(inset.json).sections[1]).toEqual({ id: 'section:songs', kind: 'song', inset: 16 });

    const moved = ['songs|1', 'songs|0', 'songs|2'];
    const reordered = snapshotMessage(snapshot(moved, 16), sentIds, inset.rest)!;
    expect(sent(reordered.json).sections[1]!.items).toEqual(moved);
    // Fewer ids (a song unliked) go in full too.
    const fewer = snapshotMessage(snapshot(['songs|1', 'songs|2'], 16), sentIds, reordered.rest)!;
    expect(sent(fewer.json).sections[1]!.items).toEqual(['songs|1', 'songs|2']);
  });

  it('forgets a section the snapshot no longer has, so one coming back goes in full', () => {
    const sentIds = new Map<string, readonly string[]>();
    const first = snapshotMessage(snapshot(ids(3)), sentIds, '')!;
    const without = snapshotMessage({ sections: [{ id: 'header', kind: 'song', items: [] }] }, sentIds, first.rest)!;
    const back = snapshotMessage(snapshot(ids(3)), sentIds, without.rest)!;
    expect(sent(back.json).sections[1]!.items).toEqual(ids(3));
  });
});
