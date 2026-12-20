import type { SquirmySocket } from '@squirmy/client-core/socket';
import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import { offerVisualizer, receiveVisualizer } from './visualizerTelemetry';

const status = { state: 'playing' as const, entryId: 'entry1', positionMs: 1000 };
const engine = { getStatus: () => status };
const demand = { entryId: 'entry1', generation: 1 };

afterEach(() => { vi.useRealTimers(); });

it('runs the native tap only on demand, feeds a TV and clears it on transfer', () => {
  vi.useFakeTimers();
  const wire = new EventEmitter();
  const socket = Object.assign(wire, { connected: true, volatile: wire }) as unknown as SquirmySocket;
  const setVisualizerPublishing = vi.fn();
  const setRemoteVisualizer = vi.fn();
  const values = Array.from({ length: 40 }, (_, i) => (i + 1) / 40);
  const readVisualizer = vi.fn(() => values);
  const stop = offerVisualizer(socket, { setVisualizerPublishing, readVisualizer }, engine);
  const close = receiveVisualizer(socket, { setRemoteVisualizer });
  let sent: Uint8Array | undefined;
  wire.on('visualizer:frame', bytes => { sent = bytes; });
  vi.advanceTimersByTime(120);
  expect(readVisualizer).not.toHaveBeenCalled();

  wire.emit('visualizer:demand', demand);
  expect(setVisualizerPublishing).toHaveBeenCalledWith(true);
  vi.advanceTimersByTime(40);
  expect(readVisualizer).toHaveBeenCalledOnce();
  expect(sent).toHaveLength(48);
  wire.emit('visualizer:demand', null);
  expect(setVisualizerPublishing).toHaveBeenLastCalledWith(false);
  // Stamp the frame the way the server does, then let the remote's jitter buffer drain.
  new DataView(sent!.buffer).setFloat64(40, Date.now());
  wire.emit('visualizer:frame', sent);
  vi.advanceTimersByTime(110);
  const received = setRemoteVisualizer.mock.lastCall![0] as number[];
  expect(received).toHaveLength(40);
  values.forEach((v, i) => expect(received[i]).toBeCloseTo(v, 2));
  wire.emit('visualizer:demand', { entryId: 'entry2', generation: 2 });
  vi.advanceTimersByTime(80);
  expect(readVisualizer).toHaveBeenCalledOnce();
  close?.();
  expect(setRemoteVisualizer).toHaveBeenLastCalledWith(null);
  wire.emit('visualizer:demand', demand);
  stop?.();
  vi.advanceTimersByTime(500);
  expect(readVisualizer).toHaveBeenCalledOnce();
  expect(setVisualizerPublishing).toHaveBeenLastCalledWith(false);
  expect(wire.listenerCount('visualizer:demand')).toBe(0);
});

it('does not advertise builds without the optional native tap', () => {
  const socket = {} as SquirmySocket;
  expect(offerVisualizer(socket, null, engine)).toBeUndefined();
  expect(receiveVisualizer(socket, {})).toBeUndefined();
});
