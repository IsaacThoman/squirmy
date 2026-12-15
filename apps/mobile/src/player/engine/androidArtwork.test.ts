import { afterEach, expect, it, vi } from 'vitest';
import { AndroidArtwork } from './androidArtwork';

it('shares only a local file and never shows a late cover for a different song', async () => {
  const refresh = vi.fn();
  const first = { uri: 'file:///one', remove: vi.fn() };
  const second = { uri: 'file:///two', remove: vi.fn() };
  const fetch = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
  const covers = new AndroidArtwork(refresh, fetch);
  expect(covers.uri('one', 'https://example.test/cover?ApiKey=key')).toBeUndefined();
  expect(covers.uri('two', 'https://example.test/art?ApiKey=key')).toBeUndefined();
  await Promise.resolve();
  expect(first.remove).toHaveBeenCalledOnce();
  expect(refresh).toHaveBeenCalledOnce();
  expect(covers.uri('two', 'https://example.test/art?ApiKey=key')).toBe(second.uri);
  expect(fetch).toHaveBeenCalledTimes(2);
  covers.clear();
  expect(second.remove).toHaveBeenCalledOnce();
});

afterEach(() => vi.useRealTimers());

it('retries a transient cover failure while the song is still selected', async () => {
  vi.useFakeTimers();
  const refresh = vi.fn();
  const cover = { uri: 'file:///cover', remove: vi.fn() };
  const fetch = vi.fn().mockRejectedValueOnce(new Error('disconnected')).mockResolvedValueOnce(cover);
  const covers = new AndroidArtwork(refresh, fetch);
  covers.uri('one', 'https://example.test/art');
  await vi.runAllTimersAsync();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(refresh).toHaveBeenCalledOnce();
  expect(covers.uri('one', 'https://example.test/art')).toBe(cover.uri);
});

it('cancels stale retries and limits repeated failures', async () => {
  vi.useFakeTimers();
  const refresh = vi.fn();
  const fetch = vi.fn().mockRejectedValue(new Error('disconnected'));
  const covers = new AndroidArtwork(refresh, fetch);
  covers.uri('one', 'https://example.test/one');
  await vi.advanceTimersByTimeAsync(0);
  covers.uri('two', 'https://example.test/two');
  await vi.runAllTimersAsync();
  expect(fetch.mock.calls.flat()).toEqual(['one', 'two', 'two', 'two'].map(id => 'https://example.test/' + id));
  expect(refresh).not.toHaveBeenCalled();
});
