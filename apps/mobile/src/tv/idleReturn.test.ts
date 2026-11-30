import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../data/accountStorage', () => ({ accountItem: () => ({ read: () => null, write: () => undefined }) }));

const { IdleTimer, readIdleReturn, shouldReturn } = await import('./idleReturn');

describe('the idle return setting', () => {
  it('is two minutes until it is changed, and two minutes for a value this build does not offer', () => {
    expect(readIdleReturn(null)).toBe(120_000);
    expect(readIdleReturn(90_000)).toBe(120_000);
    expect(readIdleReturn(30_000)).toBe(30_000);
    expect(readIdleReturn(0)).toBe(0);
  });
});

describe('shouldReturn', () => {
  const calm = { playing: true, onNowPlaying: false, busy: false };

  it('goes back while music plays somewhere else in the app', () => {
    expect(shouldReturn(30_000, calm)).toBe(true);
  });

  it('stays put when set to Never, paused, already there, or in the middle of something', () => {
    expect(shouldReturn(0, calm)).toBe(false);
    expect(shouldReturn(30_000, { ...calm, playing: false })).toBe(false);
    expect(shouldReturn(30_000, { ...calm, onNowPlaying: true })).toBe(false);
    expect(shouldReturn(30_000, { ...calm, busy: true })).toBe(false);
  });
});

describe('IdleTimer', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('asks once the time has passed without the remote', () => {
    const due = vi.fn(() => true);
    new IdleTimer(30_000, due);
    vi.advanceTimersByTime(29_999);
    expect(due).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(due).toHaveBeenCalledTimes(1);
  });

  it('starts the count again at every touch of the remote', () => {
    const due = vi.fn(() => true);
    const timer = new IdleTimer(30_000, due);
    vi.advanceTimersByTime(20_000);
    timer.touch();
    vi.advanceTimersByTime(20_000);
    expect(due).not.toHaveBeenCalled();
    vi.advanceTimersByTime(10_000);
    expect(due).toHaveBeenCalledTimes(1);
  });

  it('counts the time already idle when music starts later', () => {
    let playing = false;
    const due = vi.fn(() => playing);
    const timer = new IdleTimer(30_000, due);
    vi.advanceTimersByTime(45_000);
    expect(due).toHaveBeenCalledTimes(1);
    playing = true;
    timer.recheck();
    vi.advanceTimersByTime(0);
    expect(due).toHaveBeenCalledTimes(2);
  });

  it('waits a full count again after going back', () => {
    const due = vi.fn(() => true);
    const timer = new IdleTimer(30_000, due);
    vi.advanceTimersByTime(30_000);
    timer.recheck();
    vi.advanceTimersByTime(29_000);
    expect(due).toHaveBeenCalledTimes(1);
  });

  it('never asks when set to Never, and follows a new setting', () => {
    const due = vi.fn(() => true);
    const timer = new IdleTimer(0, due);
    vi.advanceTimersByTime(600_000);
    expect(due).not.toHaveBeenCalled();
    timer.setAfter(45_000);
    vi.advanceTimersByTime(0);
    expect(due).toHaveBeenCalledTimes(1);
  });
});
