import { useSyncExternalStore } from 'react';
import { AppState, Platform } from 'react-native';
import NowPlaying, { type AudioOutput } from '../../modules/now-playing';
import { deviceNoun } from '../thisDevice';
import type { OutputPort } from './engine/equalizerStore';
import { audioRoute, type AudioRoute } from './audioRoute';

let route: AudioRoute | null = null;
let port: OutputPort | null = null;
let read = false;
let pending: Promise<void> | null = null;
const listeners = new Set<() => void>();
const symbolCache = new Map<string, boolean>();
let stopNative: (() => void) | null = null;

function hasSymbol(name: string): boolean {
  const known = symbolCache.get(name);
  if (known !== undefined) return known;
  const available = NowPlaying ? NowPlaying.hasSymbol(name) : false;
  symbolCache.set(name, available);
  return available;
}

function applyOutputs(outputs: AudioOutput[] | undefined): boolean {
  const next = audioRoute(outputs, hasSymbol, Platform.isTV);
  const output = outputs?.find(o => o.type !== 'Speaker' && o.type !== 'Receiver') ?? outputs?.[0];
  const uid = !Platform.isTV && output?.uid;
  read = true;
  // Keep the same object while nothing changed, so the screens that show it do not redraw.
  if (next?.icon === route?.icon && next?.name === route?.name && (uid || undefined) === port?.uid) return false;
  port = uid ? { uid, icon: next?.icon ?? (deviceNoun() === 'iPad' ? 'ipad' : 'iphone'), name: next?.name ?? `${deviceNoun()} Speaker` } : null;
  route = next;
  return true;
}

function notify() {
  for (const listener of listeners) listener();
}

function loadSync(): boolean {
  return applyOutputs(NowPlaying?.currentOutputs());
}

/**
 * Reads the current audio route off the JS thread when the async native API is available so cold
 * launch never blocks on AVAudioSession XPC; falls back to the synchronous call otherwise.
 */
function loadAsync(): void {
  const native = NowPlaying;
  if (!native?.currentOutputsAsync) {
    if (loadSync()) notify();
    return;
  }
  if (pending) return;
  pending = native.currentOutputsAsync().then(outputs => {
    pending = null;
    if (applyOutputs(outputs)) notify();
  }, () => {
    pending = null;
  });
}

function refresh() {
  if (NowPlaying?.currentOutputsAsync) {
    loadAsync();
    return;
  }
  if (!loadSync()) return;
  notify();
}

function startListening() {
  if (stopNative) return;
  // AirPods put in an ear or a car connected while the app was away: read the route again on return.
  const routes = NowPlaying?.addListener('onRouteChange', refresh);
  const app = AppState.addEventListener('change', state => state === 'active' && refresh());
  stopNative = () => {
    routes?.remove();
    app.remove();
    stopNative = null;
    read = false;
    pending = null;
  };
}

function subscribe(changed: () => void): () => void {
  if (listeners.size === 0) startListening();
  listeners.add(changed);
  if (!read) loadAsync();
  return () => {
    listeners.delete(changed);
    if (listeners.size === 0) stopNative?.();
  };
}

function snapshot(): AudioRoute | null {
  if (!read && !NowPlaying?.currentOutputsAsync) loadSync();
  return route;
}

/** Where this phone's (or Apple TV's) own sound goes when it is not its speaker or television; null otherwise. */
export function useAudioRoute(): AudioRoute | null {
  return useSyncExternalStore(subscribe, snapshot);
}

/** Includes the built-in speaker. Only a real port identifier is safe to bind an EQ to. */
export function followOutputPort(apply: (output: OutputPort | null) => void) {
  const stop = subscribe(() => apply(port));
  if (read) apply(port);
  return stop;
}
