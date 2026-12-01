import { describe, expect, it, vi } from 'vitest';
import { KeyedValues } from './keyedValues';

describe('KeyedValues', () => {
  it('tells readers only about changes', () => {
    const values = new KeyedValues<boolean>();
    const listener = vi.fn();
    values.subscribe(listener);
    const empty = values.all();

    values.set('track:a', undefined);
    expect(listener).not.toHaveBeenCalled();
    expect(values.all()).toBe(empty);

    values.set('track:a', true);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(values.get('track:a')).toBe(true);
    const one = values.all();
    expect(one).not.toBe(empty);

    values.set('track:a', true);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(values.all()).toBe(one);

    values.set('track:a', false);
    values.set('track:a', undefined);
    expect(listener).toHaveBeenCalledTimes(3);
    expect(values.get('track:a')).toBeUndefined();
  });

  it('replaces every value, quietly when they are the same', () => {
    const values = new KeyedValues<boolean>();
    const listener = vi.fn();
    const stop = values.subscribe(listener);
    values.replace([['album:x', false]]);
    const before = values.all();
    values.replace([['album:x', false]]);
    expect(values.all()).toBe(before);
    expect(listener).toHaveBeenCalledTimes(1);
    values.replace([]);
    expect(values.all().size).toBe(0);
    expect(listener).toHaveBeenCalledTimes(2);
    stop();
    values.set('album:y', true);
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
