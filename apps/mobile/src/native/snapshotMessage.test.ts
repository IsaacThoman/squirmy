import { describe, expect, it } from 'vitest';
import type { ListSnapshot } from '../../modules/lists';
import { snapshotMessage } from './snapshotMessage';

const ids = (count: number, from = 0) => Array.from({ length: count }, (_, index) => `songs|${from + index}`);
const snapshot = (items: readonly string[], inset = 8): ListSnapshot => ({
  sections: [{ id: 'header', kind: 'song', items: [], slot: 'header' }, { id: 'section:songs', kind: 'song', items, inset }],
});
const sent = (json: string) => JSON.parse(json) as {
  sections: { id: string; items?: string[]; append?: string[]; dropFirst?: number; splice?: { at: number; delete: number; insert?: string[] } }[];
};

function applyDelta(before: readonly string[], section: ReturnType<typeof sent>['sections'][number]): string[] {
  if (section.items !== undefined) return [...section.items];
  let out = [...before];
  if (section.dropFirst) out = out.slice(section.dropFirst);
  if (section.splice) out.splice(section.splice.at, section.splice.delete, ...(section.splice.insert ?? []));
  if (section.append) out.push(...section.append);
  return out;
}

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

  it('emits dropFirst on track advance, dropFirst + append on rolling windows, and splice on middle edits in long sections', () => {
    const sentIds = new Map<string, readonly string[]>();
    const initial = ids(100);
    const first = snapshotMessage(snapshot(initial), sentIds, '')!;

    // Popping 1 item from the front (track advance in upNext).
    const popped = initial.slice(1);
    const adv = snapshotMessage(snapshot(popped), sentIds, first.rest)!;
    const advSection = sent(adv.json).sections[1]!;
    expect(advSection.items).toBeUndefined();
    expect(advSection.dropFirst).toBe(1);
    expect(advSection.append).toBeUndefined();
    expect(applyDelta(initial, advSection)).toEqual(popped);

    // Rolling window (capped history/previous: drop 2 from front, append 2 at tail).
    const rolled = [...popped.slice(2), 'songs|100', 'songs|101'];
    const rollMsg = snapshotMessage(snapshot(rolled), sentIds, adv.rest)!;
    const rollSection = sent(rollMsg.json).sections[1]!;
    expect(rollSection.items).toBeUndefined();
    expect(rollSection.dropFirst).toBe(2);
    expect(rollSection.append).toEqual(['songs|100', 'songs|101']);
    expect(applyDelta(popped, rollSection)).toEqual(rolled);

    // Removing 1 item from the middle of a long section emits a compact splice.
    const removed = [...rolled.slice(0, 40), ...rolled.slice(41)];
    const rmMsg = snapshotMessage(snapshot(removed), sentIds, rollMsg.rest)!;
    const rmSection = sent(rmMsg.json).sections[1]!;
    expect(rmSection.items).toBeUndefined();
    expect(rmSection.splice).toEqual({ at: 40, delete: 1 });
    expect(applyDelta(rolled, rmSection)).toEqual(removed);

    // Inserting 2 items into the middle emits splice with insert.
    const inserted = [...removed.slice(0, 25), 'songs|x', 'songs|y', ...removed.slice(25)];
    const insMsg = snapshotMessage(snapshot(inserted), sentIds, rmMsg.rest)!;
    const insSection = sent(insMsg.json).sections[1]!;
    expect(insSection.items).toBeUndefined();
    expect(insSection.splice).toEqual({ at: 25, delete: 0, insert: ['songs|x', 'songs|y'] });
    expect(applyDelta(removed, insSection)).toEqual(inserted);
  });
});
