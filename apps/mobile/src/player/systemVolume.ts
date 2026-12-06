import type { SessionClientSnapshot } from '@squirmy/client-core';
import type { SessionCommand } from '@squirmy/contracts';

/** This device's output volume, as the native module gives it. */
export type SystemVolumePort = {
  get: () => number;
  set: (volume: number) => void;
  subscribe: (listener: (volume: number) => void) => () => void;
  /**
   * Whether the current audio route exposes controllable system volume. Defaults to true when
   * omitted (iOS). On Apple TV this follows the route: true for HomePod, AirPlay and Bluetooth,
   * false for fixed-level HDMI.
   */
  isAvailable?: () => boolean;
  subscribeAvailability?: (listener: (available: boolean) => void) => () => void;
};

type Session = { getSnapshot: () => SessionClientSnapshot; subscribe: (listener: () => void) => () => void };
type Timers = { now: () => number; setTimeout: (run: () => void, ms: number) => unknown; clearTimeout: (timer: unknown) => void };

const systemTimers: Timers = {
  now: () => Date.now(),
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: timer => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

/** iOS moves the volume in sixteenths; closer than this is the same level. */
const sameLevel = 0.02;
/** Button presses in a row reach the session at most this often, the last one always. */
export const reportIntervalMs = 150;
/**
 * After this phone reports a level, the session's answers to earlier reports are still on
 * their way; for this long they must not pull the system volume back.
 */
export const settleMs = 1000;

const same = (a: number, b: number) => Math.abs(a - b) < sameLevel;

/**
 * Keeps the session's volume for this device and its system output volume in step while
 * system volume control is available (the player itself stays at full volume):
 *
 * - Hardware buttons, Control Center or the slider change the system volume: the new level
 *   goes to the session (throttled), so other devices show what this device really plays at.
 * - Another device changes this device's volume in the session while it plays: the system
 *   volume moves to match.
 * - This device becomes the playing device, or its audio route gains system volume control:
 *   the session takes the system level, which may have changed while something else played.
 * - When the current route has no controllable system volume (fixed-level HDMI on Apple TV),
 *   sync pauses and `onAvailabilityChange(false)` lets the engine apply session volume instead.
 *
 * Returns a function that stops following.
 */
export function syncSystemVolume({ system, session, deviceId, send, onAvailabilityChange, timers = systemTimers }: {
  system: SystemVolumePort;
  session: Session;
  deviceId: string;
  send: (command: SessionCommand) => void;
  onAvailabilityChange?: (available: boolean) => void;
  timers?: Timers;
}): () => void {
  let pending: number | null = null;
  let timer: unknown = null;
  let reportedAt = -Infinity;
  let active = session.getSnapshot().isActiveDevice;
  let available = true;

  const cancelPending = () => {
    pending = null;
    if (timer !== null) {
      timers.clearTimeout(timer);
      timer = null;
    }
  };
  const sessionLevel = () => session.getSnapshot().session.volumes[deviceId];
  const flush = () => {
    timer = null;
    if (!available || pending === null) return;
    const value = pending;
    pending = null;
    reportedAt = timers.now();
    send({ type: 'setVolume', deviceId, value });
  };
  const report = (volume: number) => {
    if (!available) return;
    const known = sessionLevel();
    if (pending === null && known !== undefined && same(known, volume)) return;
    pending = volume;
    reportedAt = timers.now();
    if (timer === null) {
      flush();
      timer = timers.setTimeout(flush, reportIntervalMs);
    }
  };
  const setAvailable = (next: boolean) => {
    if (next === available) return;
    available = next;
    if (!available) cancelPending();
    else if (active) reportedAt = timers.now();
    onAvailabilityChange?.(available);
    if (available && active) report(system.get());
  };

  // Subscribe before reading the initial state so a route transition in between is never missed.
  const stopAvailability = system.subscribeAvailability?.(setAvailable) ?? (() => undefined);
  available = system.isAvailable?.() ?? true;
  onAvailabilityChange?.(available);

  const stopSystem = system.subscribe(report);
  const stopSession = session.subscribe(() => {
    const snapshot = session.getSnapshot();
    const becameActive = snapshot.isActiveDevice && !active;
    active = snapshot.isActiveDevice;
    if (!available) return;
    if (becameActive) return report(system.get());
    if (!active || pending !== null || timers.now() - reportedAt < settleMs) return;
    const wanted = sessionLevel();
    if (wanted !== undefined && !same(wanted, system.get())) system.set(wanted);
  });
  if (available && active) report(system.get());

  return () => {
    stopAvailability();
    stopSystem();
    stopSession();
    cancelPending();
  };
}
