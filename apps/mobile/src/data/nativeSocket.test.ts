import { createServer, type Server as HttpServer } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { Server } from 'socket.io';
import { io, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NativeWebSockets } from '../../modules/websocket';
import { toBase64, transportsOn, webSocketOn } from './nativeSocket';

vi.mock('../../modules/websocket', () => ({ nativeWebSockets: null }));

type Listeners = { [event: string]: ((payload: never) => void)[] };

/** `SquirmyWebSocket` for tests: records calls, and lets a test raise its events. */
class FakeNative {
  readonly listeners: Listeners = {};
  readonly calls: unknown[][] = [];
  connect(...args: unknown[]) { this.calls.push(['connect', ...args]); }
  send(...args: unknown[]) { this.calls.push(['send', ...args]); }
  sendBinary(...args: unknown[]) { this.calls.push(['sendBinary', ...args]); }
  close(...args: unknown[]) { this.calls.push(['close', ...args]); }
  addListener(event: string, listener: (payload: never) => void) {
    (this.listeners[event] ??= []).push(listener);
    return { remove: () => undefined };
  }
  emit(event: string, payload: object) {
    for (const listener of this.listeners[event] ?? []) listener(payload as never);
  }
}

/** `SquirmyWebSocket` on Node's own WebSocket, so socket.io can run over it against a real server. */
function nodeNative(): NativeWebSockets {
  const fake = new FakeNative();
  const open = new Map<number, WebSocket>();
  return Object.assign(fake, {
    connect(id: number, url: string, protocols: string[]) {
      const socket = new WebSocket(url, protocols);
      socket.binaryType = 'arraybuffer';
      open.set(id, socket);
      socket.onopen = () => fake.emit('open', { id, protocol: socket.protocol });
      socket.onmessage = event => fake.emit('message', typeof event.data === 'string'
        ? { id, data: event.data } : { id, binary: Buffer.from(event.data as ArrayBuffer).toString('base64') });
      socket.onerror = () => fake.emit('error', { id, message: 'failed' });
      socket.onclose = event => {
        open.delete(id);
        fake.emit('close', { id, code: event.code, reason: event.reason, clean: event.wasClean });
      };
    },
    send(id: number, text: string) { open.get(id)?.send(text); },
    sendBinary(id: number, base64: string) { open.get(id)?.send(Buffer.from(base64, 'base64')); },
    close(id: number, code: number, reason: string) { open.get(id)?.close(code, reason); },
  }) as unknown as NativeWebSockets;
}

describe('the WebSocket on SquirmyWebSocket', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('opens, sends and receives text and binary, and closes once, as a browser WebSocket does', () => {
    const native = new FakeNative();
    const NativeSocket = webSocketOn(native as unknown as NativeWebSockets);
    const socket = new NativeSocket('wss://music.test/socket.io/?EIO=4&transport=websocket', undefined, { 'X-Test': '1' });
    const events: unknown[] = [];
    socket.onopen = () => events.push('open');
    socket.onmessage = event => events.push(event.data);
    socket.onclose = event => events.push(['close', event.code, event.wasClean]);
    expect(native.calls[0]).toEqual(['connect', 1, 'wss://music.test/socket.io/?EIO=4&transport=websocket', [], { 'X-Test': '1' }]);
    expect(() => socket.send('early')).toThrow();

    native.emit('open', { id: 1, protocol: '' });
    vi.runAllTimers();
    expect(socket.readyState).toBe(1);
    socket.send('2probe');
    socket.send(new Uint8Array([1, 2, 255]));
    expect(native.calls.slice(1)).toEqual([['send', 1, '2probe'], ['sendBinary', 1, 'AQL/']]);
    native.emit('message', { id: 1, data: '3probe' });
    native.emit('message', { id: 1, binary: 'AQL/' });
    // Another socket's events are not this one's.
    native.emit('message', { id: 2, data: 'not mine' });
    vi.runAllTimers();
    expect(events[0]).toBe('open');
    expect(events[1]).toBe('3probe');
    expect([...new Uint8Array(events[2] as ArrayBuffer)]).toEqual([1, 2, 255]);
    expect(events).toHaveLength(3);

    socket.close();
    socket.close();
    socket.send('dropped');
    expect(native.calls.filter(call => call[0] === 'close')).toEqual([['close', 1, 1000, '']]);
    native.emit('close', { id: 1, code: 1000, reason: '', clean: true });
    native.emit('close', { id: 1, code: 1000, reason: '', clean: true });
    vi.runAllTimers();
    expect(events.slice(3)).toEqual([['close', 1000, true]]);
    expect(socket.readyState).toBe(3);
  });

  it('reports a failed connection as an error, then a close', () => {
    const native = new FakeNative();
    const NativeSocket = webSocketOn(native as unknown as NativeWebSockets);
    const socket = new NativeSocket('wss://music.test/socket.io/');
    const events: string[] = [];
    socket.onerror = event => events.push(`error ${event.message}`);
    socket.onclose = event => events.push(`close ${event.code}`);
    native.emit('error', { id: 1, message: 'refused' });
    native.emit('close', { id: 1, code: 1006, reason: 'refused', clean: false });
    vi.runAllTimers();
    expect(events).toEqual(['error refused', 'close 1006']);
  });

  it('hands on the events that arrive together in one later task, in order', () => {
    const native = new FakeNative();
    const NativeSocket = webSocketOn(native as unknown as NativeWebSockets);
    const socket = new NativeSocket('wss://music.test/socket.io/');
    const events: string[] = [];
    socket.onopen = () => events.push('open');
    socket.onmessage = event => events.push(String(event.data));
    native.emit('open', { id: 1, protocol: '' });
    native.emit('message', { id: 1, data: 'hello' });
    native.emit('message', { id: 1, data: 'queue' });
    native.emit('message', { id: 1, data: 'state' });
    expect(events).toEqual([]);
    vi.advanceTimersByTime(0);
    expect(events).toEqual(['open', 'hello', 'queue', 'state']);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('toBase64', () => {
  it('encodes empty inputs, every byte value, sliced views, and large multi-chunk buffers', () => {
    expect(toBase64(new Uint8Array(0))).toBe('');
    expect(toBase64(new ArrayBuffer(0))).toBe('');

    const allBytes = new Uint8Array(256);
    for (let i = 0; i < 256; i += 1) allBytes[i] = i;
    expect(toBase64(allBytes)).toBe(Buffer.from(allBytes).toString('base64'));
    expect(toBase64(allBytes.buffer)).toBe(Buffer.from(allBytes).toString('base64'));

    // Sliced view with non-zero byteOffset and shorter byteLength.
    const slice = new Uint8Array(allBytes.buffer, 10, 37);
    expect(toBase64(slice)).toBe(Buffer.from(allBytes.subarray(10, 47)).toString('base64'));
    const dataView = new DataView(allBytes.buffer, 50, 25);
    expect(toBase64(dataView)).toBe(Buffer.from(allBytes.subarray(50, 75)).toString('base64'));

    // Large payload spanning many 8 KiB chunks.
    const large = new Uint8Array(100_003);
    for (let i = 0; i < large.length; i += 1) large[i] = (i * 31) & 0xff;
    const encoded = toBase64(large);
    expect(encoded).toBe(Buffer.from(large).toString('base64'));

    // Round-trips large binary frames through Socket.send without overflowing stack arguments.
    const native = new FakeNative();
    const NativeSocket = webSocketOn(native as unknown as NativeWebSockets);
    const socket = new NativeSocket('wss://music.test/socket.io/');
    vi.useFakeTimers();
    native.emit('open', { id: 1, protocol: '' });
    vi.runAllTimers();
    socket.send(large);
    expect(native.calls.at(-1)).toEqual(['sendBinary', 1, encoded]);
    vi.useRealTimers();
  });
});

describe('socket.io over SquirmyWebSocket', () => {
  let http: HttpServer;
  let server: Server;
  let url: string;
  const clients: Socket[] = [];

  beforeEach(async () => {
    http = createServer();
    server = new Server(http, { pingInterval: 200, pingTimeout: 400 });
    await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    for (const client of clients.splice(0)) client.disconnect();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  it('connects over the WebSocket, exchanges events both ways, and outlives heartbeats', async () => {
    server.on('connection', socket => {
      socket.emit('hello', { token: socket.handshake.auth.token, transport: socket.conn.transport.name });
      socket.on('echo', (value, ack) => ack(value));
    });
    const client = io(url, { auth: { token: 't' }, transports: transportsOn(nodeNative()), tryAllTransports: true });
    clients.push(client);
    const hello = await new Promise(resolve => client.once('hello', resolve));
    expect(hello).toEqual({ token: 't', transport: 'websocket' });
    expect(client.io.engine.transport.name).toBe('websocket');
    // A few heartbeats go by without the connection dropping.
    await new Promise(resolve => setTimeout(resolve, 700));
    expect(client.connected).toBe(true);
    await expect(client.emitWithAck('echo', { queue: 'x'.repeat(100_000) })).resolves.toEqual({ queue: 'x'.repeat(100_000) });

    const disconnected = new Promise(resolve => client.once('disconnect', resolve));
    server.disconnectSockets();
    await expect(disconnected).resolves.toBe('io server disconnect');
  });

  it('falls back to long-polling when the WebSocket cannot open', async () => {
    // React Native has XMLHttpRequest; Node does not, so engine.io's own Node one stands in.
    vi.stubGlobal('XMLHttpRequest', createRequire(import.meta.url)('xmlhttprequest-ssl').XMLHttpRequest);
    server.on('connection', socket => socket.emit('hello', socket.conn.transport.name));
    const refused = new FakeNative();
    refused.connect = (id: unknown) => queueMicrotask(() => {
      refused.emit('error', { id: id as number, message: 'refused' });
      refused.emit('close', { id: id as number, code: 1006, reason: '', clean: false });
    });
    const client = io(url, { transports: transportsOn(refused as unknown as NativeWebSockets), tryAllTransports: true });
    clients.push(client);
    await expect(new Promise(resolve => client.once('hello', resolve))).resolves.toBe('polling');
    vi.unstubAllGlobals();
  });
});
