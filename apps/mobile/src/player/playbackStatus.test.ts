import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eventShownMs, PlaybackStatusStore, spokenStatus } from './playbackStatus';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const message = (store: PlaybackStatusStore) => store.current()?.message ?? null;

describe('PlaybackStatusStore', () => {
  it('retains a newer event over a reconnect and drops only the offline explanation below it', () => {
    const store = new PlaybackStatusStore();
    store.report({ message: 'Only downloads play' }, { lasting: true, aside: true });
    store.report({ message: 'Added to queue' });
    store.reconnected();
    expect(store.current()?.message).toBe('Added to queue');
    vi.advanceTimersByTime(eventShownMs);
    expect(store.current()).toBeNull();

    store.report({ message: 'The server could not fetch music' }, { lasting: true });
    store.reconnected();
    expect(store.current()?.message).toBe('The server could not fetch music');
  });

  it('shows a one-off event for a few seconds, and announces it', () => {
    const announce = vi.fn();
    const store = new PlaybackStatusStore(announce);
    store.report({ message: 'Skipped “Roygbiv” — not available' });
    expect(message(store)).toBe('Skipped “Roygbiv” — not available');
    expect(announce).toHaveBeenCalledWith('Skipped “Roygbiv” — not available');
    vi.advanceTimersByTime(eventShownMs - 1);
    expect(message(store)).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(store.current()).toBeNull();
  });

  it('keeps the action an event offers, and withdraws it once taken', () => {
    const store = new PlaybackStatusStore();
    const run = vi.fn();
    const id = store.report({ message: 'Removed from queue', detail: 'Roygbiv', action: { label: 'Undo', run } });
    expect(store.current()).toMatchObject({ message: 'Removed from queue', detail: 'Roygbiv', action: { label: 'Undo' } });
    store.current()!.action!.run();
    expect(run).toHaveBeenCalledOnce();
    store.withdraw(id);
    expect(store.current()).toBeNull();
    store.report({ message: 'Skipped “A” — not available' });
    expect(store.current()).not.toHaveProperty('action');
  });

  it('shows the newest event, for its own full time', () => {
    const store = new PlaybackStatusStore();
    store.report({ message: 'Skipped “A” — not available' });
    vi.advanceTimersByTime(eventShownMs - 1000);
    store.report({ message: 'Skipped 2 songs — not available' });
    vi.advanceTimersByTime(eventShownMs - 1);
    expect(message(store)).toBe('Skipped 2 songs — not available');
    vi.advanceTimersByTime(1);
    expect(store.current()).toBeNull();
  });

  it('keeps a lasting status until playback resumes, and announces both lines', () => {
    const announce = vi.fn();
    const store = new PlaybackStatusStore(announce);
    store.report({ message: 'Can’t load music right now', detail: 'Playback is paused.' }, { lasting: true });
    expect(announce).toHaveBeenCalledWith('Can’t load music right now. Playback is paused.');
    vi.advanceTimersByTime(eventShownMs * 10);
    expect(store.current()).toMatchObject({ message: 'Can’t load music right now', detail: 'Playback is paused.', lasting: true });
    store.resume();
    expect(store.current()).toBeNull();
  });

  it('marks an aside, which the iPhone keeps out of the artist line, and only that', () => {
    const store = new PlaybackStatusStore();
    store.report({ message: 'Only downloaded or cached songs play offline.' }, { lasting: true, aside: true });
    expect(store.current()).toMatchObject({ lasting: true, aside: true });
    store.report({ message: 'Added to queue' });
    expect(store.current()).not.toHaveProperty('aside');
  });

  it('shows an event over a lasting status, then the lasting one again', () => {
    const store = new PlaybackStatusStore();
    store.report({ message: 'Only downloaded or cached songs play offline.' }, { lasting: true });
    store.report({ message: 'This phone is playing with your other devices again.' });
    expect(message(store)).toBe('This phone is playing with your other devices again.');
    vi.advanceTimersByTime(eventShownMs);
    expect(message(store)).toBe('Only downloaded or cached songs play offline.');
  });

  it('lets a newer lasting status replace an event', () => {
    const store = new PlaybackStatusStore();
    store.report({ message: 'Couldn’t play “A”', detail: 'Skipped.' });
    store.report({ message: 'Several songs in a row aren’t available', detail: 'Playback is paused.' }, { lasting: true });
    expect(message(store)).toBe('Several songs in a row aren’t available');
    // The event's timer is gone with it, so nothing changes when it would have run out.
    vi.advanceTimersByTime(eventShownMs);
    expect(message(store)).toBe('Several songs in a row aren’t available');
  });

  it('takes an event away early when withdrawn, and nothing newer', () => {
    const store = new PlaybackStatusStore();
    store.report({ message: 'Can’t load music right now' }, { lasting: true });
    const starting = store.report({ message: 'Starting radio…' });
    store.withdraw(starting);
    expect(message(store)).toBe('Can’t load music right now');
    const next = store.report({ message: 'Starting radio…' });
    store.withdraw(starting);
    expect(store.current()?.id).toBe(next);
    store.withdraw(next);
    expect(message(store)).toBe('Can’t load music right now');
  });

  it('keeps an event shown when playback resumes', () => {
    const store = new PlaybackStatusStore();
    store.report({ message: 'Can’t load music right now' }, { lasting: true });
    store.report({ message: 'Couldn’t play “A”', detail: 'Skipped.' });
    store.resume();
    expect(message(store)).toBe('Couldn’t play “A”');
    vi.advanceTimersByTime(eventShownMs);
    expect(store.current()).toBeNull();
  });

  it('tells subscribers of each change, and keeps the same object between them', () => {
    const store = new PlaybackStatusStore();
    const listener = vi.fn();
    const stop = store.subscribe(listener);
    store.report({ message: 'A' });
    const shown = store.current();
    expect(store.current()).toBe(shown);
    vi.advanceTimersByTime(eventShownMs);
    expect(listener).toHaveBeenCalledTimes(2);
    store.resume();
    expect(listener).toHaveBeenCalledTimes(2);
    store.report({ message: 'B' }, { lasting: true });
    store.clear();
    expect(store.current()).toBeNull();
    expect(listener).toHaveBeenCalledTimes(4);
    stop();
    store.report({ message: 'C' });
    expect(listener).toHaveBeenCalledTimes(4);
  });

  it('speaks a status with its second line', () => {
    expect(spokenStatus({ message: 'Couldn’t play “A”', detail: 'Skipped.' })).toBe('Couldn’t play “A”. Skipped.');
    expect(spokenStatus({ message: 'Skipped 3 songs — not available' })).toBe('Skipped 3 songs — not available');
  });

  it('clears a per-entry lasting error when the current entry changes while paused', () => {
    const store = new PlaybackStatusStore();
    store.report({ message: 'Couldn’t play “A”', detail: 'File missing' }, { lasting: true, entryId: 'e1' });
    store.sync({ currentEntryId: 'e1', playing: false, inJam: false });
    expect(message(store)).toBe('Couldn’t play “A”');
    store.sync({ currentEntryId: 'e2', playing: false, inJam: false });
    expect(store.current()).toBeNull();
  });

  it('keeps a Listen Together sit-out notice across playing ticks and clears it when the song or jam ends', () => {
    const store = new PlaybackStatusStore();
    store.report(
      { message: '“Curse” isn’t playing for you', detail: 'Explicit content is off for you. You’ll hear the next song with everyone.' },
      { lasting: true, entryId: 'e1', sitOut: true },
    );
    vi.advanceTimersByTime(eventShownMs * 10);
    store.sync({ currentEntryId: 'e1', playing: true, inJam: true });
    store.resume();
    expect(message(store)).toBe('“Curse” isn’t playing for you');

    // Moving to the next song clears the sit-out notice.
    store.sync({ currentEntryId: 'e2', playing: true, inJam: true });
    expect(store.current()).toBeNull();

    // Ending the jam clears the sit-out notice even if the session pauses on the same entry.
    store.report({ message: '“Curse” isn’t playing for you' }, { lasting: true, entryId: 'e1', sitOut: true });
    store.sync({ currentEntryId: 'e1', playing: false, inJam: false });
    expect(store.current()).toBeNull();
  });
});
