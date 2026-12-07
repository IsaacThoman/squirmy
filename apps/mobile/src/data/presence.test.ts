import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BackgroundPresence, PARK_DELAY_MS } from './presence';
import { offlineAt, offlineTiming, type SocketLink } from './reachability';

function setup(foreground = true) {
  const socket = { connected: true, connect: vi.fn(() => { socket.connected = true; }), disconnect: vi.fn(() => { socket.connected = false; }) };
  return { socket, presence: new BackgroundPresence(socket, foreground) };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('BackgroundPresence', () => {
  it('closes the socket shortly after the app goes to the background with nothing playing, and opens it on return', () => {
    const { socket, presence } = setup();
    presence.setForeground(false);
    vi.advanceTimersByTime(PARK_DELAY_MS - 1);
    expect(socket.disconnect).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(socket.disconnect).toHaveBeenCalledTimes(1);
    expect(presence.parked).toBe(true);

    presence.setForeground(true);
    expect(socket.connect).toHaveBeenCalledTimes(1);
    expect(presence.parked).toBe(false);
  });

  it('stays connected in the background while this phone plays', () => {
    const { socket, presence } = setup();
    presence.setPlaying(true);
    presence.setForeground(false);
    vi.advanceTimersByTime(PARK_DELAY_MS * 10);
    expect(socket.disconnect).not.toHaveBeenCalled();
  });

  it('closes once playback here stops in the background, and opens again when it starts from the lock screen', () => {
    const { socket, presence } = setup();
    presence.setPlaying(true);
    presence.setForeground(false);
    presence.setPlaying(false);
    vi.advanceTimersByTime(PARK_DELAY_MS);
    expect(socket.disconnect).toHaveBeenCalledTimes(1);

    presence.setPlaying(true);
    expect(socket.connect).toHaveBeenCalledTimes(1);
    expect(presence.parked).toBe(false);
  });

  it('does not close when the app is back before the delay, or when playback resumes in time', () => {
    const { socket, presence } = setup();
    presence.setForeground(false);
    presence.setForeground(true);
    presence.setForeground(false);
    presence.setPlaying(true);
    vi.advanceTimersByTime(PARK_DELAY_MS * 2);
    expect(socket.disconnect).not.toHaveBeenCalled();
    expect(socket.connect).not.toHaveBeenCalled();
  });

  it('is not put off by the same news over and over, as session updates repeat it', () => {
    const { socket, presence } = setup();
    presence.setForeground(false);
    for (let tick = 0; tick < 10; tick += 1) {
      vi.advanceTimersByTime(PARK_DELAY_MS / 5);
      presence.setPlaying(false);
      presence.setForeground(false);
    }
    expect(socket.disconnect).toHaveBeenCalledTimes(1);
  });

  it('never opens a socket it did not close', () => {
    const { socket, presence } = setup();
    presence.setForeground(true);
    presence.setPlaying(true);
    presence.setPlaying(false);
    expect(socket.connect).not.toHaveBeenCalled();
  });

  it('closes a socket of an app that starts in the background with nothing to play', () => {
    const { socket, presence } = setup(false);
    vi.advanceTimersByTime(PARK_DELAY_MS);
    expect(socket.disconnect).toHaveBeenCalledTimes(1);
    presence.dispose();
  });

  it('opens a parked socket for a request from Siri or a widget, and parks it again once every hold is released', () => {
    const { socket, presence } = setup(false);
    vi.advanceTimersByTime(PARK_DELAY_MS);
    expect(presence.parked).toBe(true);

    const first = presence.hold();
    const second = presence.hold();
    expect(socket.connect).toHaveBeenCalledTimes(1);
    first();
    first();
    vi.advanceTimersByTime(PARK_DELAY_MS * 4);
    expect(socket.disconnect).toHaveBeenCalledTimes(1);

    second();
    vi.advanceTimersByTime(PARK_DELAY_MS);
    expect(socket.disconnect).toHaveBeenCalledTimes(2);
    expect(presence.parked).toBe(true);
    presence.dispose();
  });

  it('leaves its socket alone once disposed, when a hold taken on it is released later', () => {
    const { socket, presence } = setup(false);
    const release = presence.hold();
    presence.dispose();
    release();
    vi.advanceTimersByTime(PARK_DELAY_MS * 2);
    expect(socket.disconnect).not.toHaveBeenCalled();
  });

  it('keeps an app that starts in the background for a request connected while it is held', () => {
    const { socket, presence } = setup(false);
    const release = presence.hold();
    vi.advanceTimersByTime(PARK_DELAY_MS * 4);
    expect(socket.disconnect).not.toHaveBeenCalled();
    release();
    vi.advanceTimersByTime(PARK_DELAY_MS);
    expect(socket.disconnect).toHaveBeenCalledTimes(1);
    presence.dispose();
  });

  it('lets the caller mark the link down on unpark so a failed reconnect still reaches offline', () => {
    let link: SocketLink = { connected: true, downSince: 0, everConnected: true };
    const reach = { answeredAt: undefined, failedAt: undefined };
    let offline = false;
    let goingOffline: ReturnType<typeof setTimeout> | undefined;
    const updateOffline = () => {
      clearTimeout(goingOffline);
      if (presence.parked) return;
      const at = offlineAt(link, reach);
      const wait = at === null ? null : at - Date.now();
      offline = wait !== null && wait <= 0;
      if (wait !== null && wait > 0) goingOffline = setTimeout(updateOffline, wait);
    };
    const presence = new BackgroundPresence({
      connect: () => {
        link = { ...link, connected: false, downSince: Date.now() };
        updateOffline();
      },
      disconnect: () => {
        clearTimeout(goingOffline);
      },
    }, true);

    presence.setForeground(false);
    vi.advanceTimersByTime(PARK_DELAY_MS);
    expect(presence.parked).toBe(true);
    expect(offline).toBe(false);

    const release = presence.hold();
    expect(presence.parked).toBe(false);
    expect(offline).toBe(false);
    vi.advanceTimersByTime(offlineTiming.afterMs - 1);
    expect(offline).toBe(false);
    vi.advanceTimersByTime(1);
    expect(offline).toBe(true);

    release();
    presence.dispose();
    clearTimeout(goingOffline);
  });
});
