// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useMiniPlayerTitle } from './useMiniPlayerTitle';

const song = (key: string, art: string | null) => ({ key, title: key, subtitle: key, art });
const first = song('first', 'a');

afterEach(() => { cleanup(); vi.useRealTimers(); });

it('switches the title when the new cover loads and skips superseded songs', () => {
  const { result, rerender } = renderHook(next => useMiniPlayerTitle(next, 120), { initialProps: first });
  act(() => result.current.setLoaded('a'));
  rerender(song('second', 'b'));
  expect(result.current.line).toEqual(first);
  rerender(song('third', 'c'));
  act(() => result.current.setLoaded('b'));
  expect(result.current.line).toEqual(first);
  act(() => result.current.setLoaded('c'));
  expect(result.current.line.title).toBe('third');
  rerender(song('same album', 'c'));
  expect(result.current.line.title).toBe('same album');
  rerender(song('no cover', null));
  expect(result.current.line.title).toBe('no cover');
});

it('keeps the current title available when the cover is slow', () => {
  vi.useFakeTimers();
  const { result, rerender } = renderHook(next => useMiniPlayerTitle(next, 120), { initialProps: first });
  act(() => result.current.setLoaded('a'));
  rerender(song('slow', 'b'));
  act(() => vi.advanceTimersByTime(120));
  expect(result.current.line.title).toBe('slow');
});
