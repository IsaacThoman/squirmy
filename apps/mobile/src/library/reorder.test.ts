import { describe, expect, it } from 'vitest';
import { edgeScrollStep, heldRow, moveInTurn, PlaylistReorder, restoreMoves, rowShift } from './reorder';

const row = 64;

describe('heldRow', () => {
  it('drops into the place the row is nearest', () => {
    expect(heldRow(2, 0, 9, row)).toEqual({ offset: 0, destination: 2 });
    expect(heldRow(2, 31, 9, row).destination).toBe(2);
    expect(heldRow(2, 33, 9, row).destination).toBe(3);
    expect(heldRow(2, -100, 9, row).destination).toBe(0);
  });

  it('keeps the row within the list', () => {
    expect(heldRow(0, -500, 9, row)).toEqual({ offset: 0, destination: 0 });
    expect(heldRow(8, 500, 9, row)).toEqual({ offset: row, destination: 9 });
  });
});

describe('rowShift', () => {
  it('moves the rows between the held row and its place a row towards where it came from', () => {
    // Row 2 held over place 4: rows 3 and 4 move up.
    expect([0, 1, 2, 3, 4, 5].map(index => rowShift(index, 2, 4, row))).toEqual([0, 0, 0, -row, -row, 0]);
    // Row 4 held over place 1: rows 1 to 3 move down.
    expect([0, 1, 2, 3, 4, 5].map(index => rowShift(index, 4, 1, row))).toEqual([0, row, row, row, 0, 0]);
  });

  it('moves nothing while no row is held', () => {
    expect(rowShift(3, -1, -1, row)).toBe(0);
  });
});

describe('edgeScrollStep', () => {
  it('scrolls faster the nearer the edge, up to its speed', () => {
    expect(edgeScrollStep(400, 200, 600, 100, 14)).toBe(0);
    expect(edgeScrollStep(150, 200, 600, 100, 14)).toBe(-7);
    expect(edgeScrollStep(-50, 200, 600, 100, 14)).toBe(-14);
    expect(edgeScrollStep(650, 200, 600, 100, 14)).toBe(7);
    expect(edgeScrollStep(900, 200, 600, 100, 14)).toBe(14);
  });

  it('stops once the row is let go', () => {
    expect(edgeScrollStep(Number.NaN, 200, 600, 100, 14)).toBe(0);
  });
});

describe('restoreMoves', () => {
  /** The order after the moves, each made as the server makes it: the item taken out and put next to its anchor. */
  const apply = (order: readonly string[], moves: ReturnType<typeof restoreMoves>) => moves.reduce((list, move) => {
    const from = list.indexOf(move.itemId);
    expect(move.expectedSource).toEqual({ previousId: list[from - 1], nextId: list[from + 1] });
    const rest = list.filter(itemId => itemId !== move.itemId);
    const to = rest.indexOf(move.anchor.itemId) + Number(move.anchor.side === 'after');
    // The guessed index is the one the server lands on.
    expect(move.toIndex).toBe(to);
    rest.splice(to, 0, move.itemId);
    return rest;
  }, [...order]);
  const ids = (count: number) => Array.from({ length: count }, (_, index) => `s${index + 1}`);

  it('makes no move when nothing moved', () => {
    expect(restoreMoves(['a', 'b', 'c'], ['a', 'b', 'c'])).toEqual([]);
  });

  it('puts a dragged item back with one move', () => {
    const moves = restoreMoves(['a', 'b', 'c', 'd'], ['b', 'c', 'a', 'd']);
    expect(moves).toEqual([{
      itemId: 'a', toIndex: 0, anchor: { itemId: 'b', side: 'before' }, expectedSource: { previousId: 'c', nextId: 'd' },
    }]);
    expect(apply(['b', 'c', 'a', 'd'], moves)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('puts the last song dragged to the top back with one move', () => {
    const original = ids(100);
    const current = [original[99]!, ...original.slice(0, 99)];
    const moves = restoreMoves(original, current);
    expect(moves).toEqual([{
      itemId: 's100', toIndex: 99, anchor: { itemId: 's99', side: 'after' }, expectedSource: { nextId: 's1' },
    }]);
    expect(apply(current, moves)).toEqual(original);
  });

  it('takes one move per drag', () => {
    const original = ids(8);
    // s8 dragged to the top, then s1 to the end.
    const current = ['s8', 's2', 's3', 's4', 's5', 's6', 's7', 's1'];
    const moves = restoreMoves(original, current);
    expect(moves).toHaveLength(2);
    expect(apply(current, moves)).toEqual(original);
  });

  it('undoes several drags, and leaves removed items out', () => {
    const original = ['a', 'b', 'c', 'd', 'e', 'f'];
    const current = ['f', 'c', 'a', 'e', 'b'];
    expect(apply(current, restoreMoves(original, current))).toEqual(['a', 'b', 'c', 'e', 'f']);
  });

  it('leaves items added meanwhile where they are, even before the first', () => {
    const original = ['a', 'b', 'c', 'd'];
    const current = ['x', 'b', 'a', 'y', 'c', 'd'];
    const moves = restoreMoves(original, current);
    expect(moves).toHaveLength(1);
    expect(apply(current, moves)).toEqual(['x', 'a', 'b', 'y', 'c', 'd']);
  });

  it('puts back a reversed list', () => {
    const original = ids(6);
    const current = [...original].reverse();
    const moves = restoreMoves(original, current);
    expect(moves).toHaveLength(5);
    expect(apply(current, moves)).toEqual(original);
  });

  it('makes no changes when another listener was the only person to drag', () => {
    const draft = new PlaylistReorder([...'abcdef']);
    expect(draft.restores([...'bcdaef'])).toEqual([]);
  });

  it('preserves a newer move of the same item, including an ambiguous adjacent swap', () => {
    const draft = new PlaylistReorder([...'abcdef']);
    draft.drop([...'abcdef'], [...'bcdaef']);
    expect(draft.restores([...'bcdefa'])).toEqual([]);
    expect(draft.restores([...'bcdeaf'])).toEqual([]);
  });

  it('keeps a remote reorder, insert and removal between local drops', () => {
    const draft = new PlaylistReorder([...'abcdef']);
    draft.drop([...'abcdef'], [...'bcdefa']);
    // Another listener removed c, moved e before d and added x at the start.
    draft.drop([...'xbedfa'], [...'fxbeda']);
    const current = [...'fxbeda'];
    expect(apply(current, draft.restores(current))).toEqual([...'xabedf']);
  });
});

describe('moveInTurn', () => {
  it('makes each move once the one before is made', async () => {
    const made: number[] = [];
    let pending = 0;
    const done = await moveInTurn([1, 2, 3], async move => {
      expect(pending).toBe(0);
      pending += 1;
      await Promise.resolve();
      pending -= 1;
      made.push(move);
    });
    expect(done).toBe(true);
    expect(made).toEqual([1, 2, 3]);
  });

  it('stops at the first refusal', async () => {
    const sent: number[] = [];
    const done = await moveInTurn([1, 2, 3], async move => {
      sent.push(move);
      if (move === 2) throw new Error('playlist_changed');
    });
    expect(done).toBe(false);
    expect(sent).toEqual([1, 2]);
  });

  it('sends nothing more once told to stop', async () => {
    const sent: number[] = [];
    const done = await moveInTurn([1, 2, 3], async move => { sent.push(move); }, () => sent.length === 1);
    expect(done).toBe(false);
    expect(sent).toEqual([1]);
  });
});
