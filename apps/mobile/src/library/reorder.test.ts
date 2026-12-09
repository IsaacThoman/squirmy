import { describe, expect, it } from 'vitest';
import { edgeScrollStep, heldRow, restoreMoves, rowShift } from './reorder';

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
  /** The order after the moves, each one an item taken out and put back before its anchor. */
  const apply = (order: readonly string[], moves: ReturnType<typeof restoreMoves>) => moves.reduce((list, move) => {
    const rest = list.filter(itemId => itemId !== move.itemId);
    rest.splice(rest.indexOf(move.anchor.itemId), 0, move.itemId);
    return rest;
  }, [...order]);

  it('makes no move when nothing moved', () => {
    expect(restoreMoves(['a', 'b', 'c'], ['a', 'b', 'c'])).toEqual([]);
  });

  it('puts a dragged item back with one move', () => {
    const moves = restoreMoves(['a', 'b', 'c', 'd'], ['b', 'c', 'a', 'd']);
    expect(moves).toEqual([{ itemId: 'a', toIndex: 0, anchor: { itemId: 'b', side: 'before' } }]);
    expect(apply(['b', 'c', 'a', 'd'], moves)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('undoes several drags, and leaves removed items out', () => {
    const original = ['a', 'b', 'c', 'd', 'e', 'f'];
    const current = ['f', 'c', 'a', 'e', 'b'];
    expect(apply(current, restoreMoves(original, current))).toEqual(['a', 'b', 'c', 'e', 'f']);
  });
});
