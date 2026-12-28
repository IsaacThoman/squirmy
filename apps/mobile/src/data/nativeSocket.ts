import { WebSocket as WebSocketTransport, XHR, type TransportCtor } from 'engine.io-client';
import { nativeWebSockets, type NativeWebSockets } from '../../modules/websocket';

const CONNECTING = 0;
const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;

type Listener<E> = ((event: E) => void) | null;
export type MessageEvent = { type: 'message'; data: string | ArrayBuffer };
export type CloseEvent = { type: 'close'; code: number; reason: string; wasClean: boolean };
export type ErrorEvent = { type: 'error'; message: string };

/** The part of the browser's `WebSocket` that engine.io uses. */
export type SocketLike = {
  readonly readyState: number;
  binaryType: string;
  onopen: Listener<{ type: 'open' }>;
  onmessage: Listener<MessageEvent>;
  onerror: Listener<ErrorEvent>;
  onclose: Listener<CloseEvent>;
  send(data: string | ArrayBuffer | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
};

const BASE64_CHUNK_SIZE = 0x2000;

export function toBase64(data: ArrayBuffer | ArrayBufferView): string {
  const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (bytes.length === 0) return '';
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_SIZE) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + BASE64_CHUNK_SIZE)));
  }
  return btoa(chunks.join(''));
}

function fromBase64(base64: string): ArrayBuffer {
  const text = atob(base64);
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index += 1) bytes[index] = text.charCodeAt(index);
  return bytes.buffer;
}

/**
 * A `WebSocket` on `native`, with the browser's states and events, for engine.io. Events for
 * every socket arrive through one set of listeners and are routed by the socket's number.
 */
export function webSocketOn(native: NativeWebSockets): new (url: string, protocols?: string | string[], headers?: Record<string, string>) => SocketLike {
  const sockets = new Map<number, Socket>();
  let serial = 0;
  let listening = false;
  // Each native event arrives as a task of its own. Those that arrive together (the session's
  // first answers, a burst of invalidations) are handed on together, in order, in one later
  // task, so what they change renders in one React commit rather than one commit each.
  const pending: (() => void)[] = [];
  let scheduled = false;
  const flush = () => {
    scheduled = false;
    for (const deliver of pending.splice(0)) deliver();
  };
  const later = (deliver: () => void) => {
    pending.push(deliver);
    if (scheduled) return;
    scheduled = true;
    setTimeout(flush, 0);
  };
  const listen = () => {
    if (listening) return;
    listening = true;
    native.addListener('open', ({ id, protocol }) => later(() => sockets.get(id)?.opened(protocol)));
    native.addListener('message', ({ id, data, binary }) => later(() => sockets.get(id)?.received(data, binary)));
    native.addListener('error', ({ id, message }) => later(() => sockets.get(id)?.failed(message)));
    native.addListener('close', ({ id, code, reason, clean }) => later(() => {
      const socket = sockets.get(id);
      sockets.delete(id);
      socket?.closed(code, reason, clean);
    }));
  };

  class Socket implements SocketLike {
    readyState = CONNECTING;
    binaryType = 'arraybuffer';
    protocol = '';
    onopen: Listener<{ type: 'open' }> = null;
    onmessage: Listener<MessageEvent> = null;
    onerror: Listener<ErrorEvent> = null;
    onclose: Listener<CloseEvent> = null;
    private readonly id = (serial += 1);

    constructor(readonly url: string, protocols?: string | string[], headers: Record<string, string> = {}) {
      listen();
      sockets.set(this.id, this);
      native.connect(this.id, url, protocols === undefined ? [] : typeof protocols === 'string' ? [protocols] : protocols, headers);
    }

    send(data: string | ArrayBuffer | ArrayBufferView): void {
      if (this.readyState === CONNECTING) throw new Error('The WebSocket is not open yet.');
      // As in a browser: what is sent after closing is dropped.
      if (this.readyState !== OPEN) return;
      if (typeof data === 'string') native.send(this.id, data);
      else native.sendBinary(this.id, toBase64(data));
    }

    close(code = 1000, reason = ''): void {
      if (this.readyState === CLOSING || this.readyState === CLOSED) return;
      this.readyState = CLOSING;
      native.close(this.id, code, reason);
    }

    opened(protocol: string): void {
      if (this.readyState !== CONNECTING) return;
      this.readyState = OPEN;
      this.protocol = protocol;
      this.onopen?.({ type: 'open' });
    }

    received(data: string | undefined, binary: string | undefined): void {
      if (this.readyState !== OPEN) return;
      if (data !== undefined) this.onmessage?.({ type: 'message', data });
      else if (binary !== undefined) this.onmessage?.({ type: 'message', data: fromBase64(binary) });
    }

    failed(message: string): void {
      this.onerror?.({ type: 'error', message });
    }

    closed(code: number, reason: string, wasClean: boolean): void {
      this.readyState = CLOSED;
      this.onclose?.({ type: 'close', code, reason, wasClean });
    }
  }
  return Socket;
}

/** engine.io's WebSocket transport on `native`, then long-polling. */
export function transportsOn(native: NativeWebSockets): TransportCtor[] {
  const NativeSocket = webSocketOn(native);
  class NativeWebSocketTransport extends WebSocketTransport {
    override createSocket(uri: string, protocols: string | string[] | undefined, opts: Record<string, unknown>) {
      return new NativeSocket(uri, protocols, opts.headers as Record<string, string> | undefined);
    }
  }
  return [NativeWebSocketTransport as unknown as TransportCtor, XHR as unknown as TransportCtor];
}

let shared: TransportCtor[] | null | undefined;

/**
 * The transports socket.io uses: WebSocket first, long-polling when it cannot open. On iOS the
 * WebSocket is `SquirmyWebSocket` rather than React Native's, whose module runs on the main
 * queue, so a message would wait behind whatever frame the main thread is busy with. Null where
 * the build has no such module; socket.io's own transports serve there.
 */
export function socketTransports(): TransportCtor[] | null {
  if (shared === undefined) shared = nativeWebSockets ? transportsOn(nativeWebSockets) : null;
  return shared;
}
