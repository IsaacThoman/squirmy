import { describe, expect, it } from 'vitest';
import { recycledWindow, slotItems } from './recycling';

describe('recycledWindow', () => {
  it('holds the rows on screen and the overscan on each side', () => {
    expect(recycledWindow(5000, 0, 10, 10)).toEqual({ start: 0, capacity: 21 });
    expect(recycledWindow(5000, 100, 110, 10)).toEqual({ start: 90, capacity: 31 });
    expect(recycledWindow(0, 0, 0, 10)).toEqual({ start: 0, capacity: 0 });
  });

  it('grows the pool with headroom, never shrinks it, and never past the items', () => {
    expect(recycledWindow(5000, 100, 140, 10, 21)).toEqual({ start: 90, capacity: 71 });
    expect(recycledWindow(5000, 0, 5, 10, 71)).toEqual({ start: 0, capacity: 71 });
    expect(recycledWindow(30, 0, 29, 10, 21)).toEqual({ start: 0, capacity: 30 });
  });

  it('keeps the window inside the items at the end of the list', () => {
    expect(recycledWindow(50, 45, 49, 10, 30)).toEqual({ start: 20, capacity: 30 });
  });
});

describe('slotItems', () => {
  it('puts each item of the window in slot index % capacity', () => {
    const items = slotItems(23, 10);
    expect([...items].sort((a, b) => a - b)).toEqual([23, 24, 25, 26, 27, 28, 29, 30, 31, 32]);
    items.forEach((item, slot) => expect(item % 10).toBe(slot));
    expect(slotItems(0, 0)).toEqual([]);
  });
});
