import { requireOptionalNativeModule, type EventSubscription } from 'expo';
import { Platform } from 'react-native';

/** `SquirmyWebSocket`: WebSockets whose messages reach JavaScript without waiting for the main thread. */
export type NativeWebSockets = {
  connect(id: number, url: string, protocols: string[], headers: Record<string, string>): void;
  send(id: number, text: string): void;
  sendBinary(id: number, base64: string): void;
  close(id: number, code: number, reason: string): void;
  addListener(event: 'open', listener: (event: { id: number; protocol: string }) => void): EventSubscription;
  /** `data` for a text message, `binary` (base64) for a binary one. */
  addListener(event: 'message', listener: (event: { id: number; data?: string; binary?: string }) => void): EventSubscription;
  addListener(event: 'error', listener: (event: { id: number; message: string }) => void): EventSubscription;
  addListener(event: 'close', listener: (event: { id: number; code: number; reason: string; clean: boolean }) => void): EventSubscription;
};

/** Null where the build has no `SquirmyWebSocket` module (Android, the web): React Native's WebSocket serves there. */
export const nativeWebSockets = Platform.OS === 'ios' ? requireOptionalNativeModule<NativeWebSockets>('SquirmyWebSocket') : null;
