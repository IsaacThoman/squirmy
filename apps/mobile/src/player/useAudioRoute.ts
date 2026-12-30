import { useSyncExternalStore } from 'react';
import { AppState, Platform } from 'react-native';
import NowPlaying, { type AudioOutput } from '../../modules/now-playing';
import { deviceNoun } from '../thisDevice';
import { equalizerState, subscribeEqualizer, type OutputPort } from './engine/equalizerStore';
import { audioRoute, type AudioRoute } from './audioRoute';

let rawRoute: AudioRoute | null = null;
let route: AudioRoute | null = null;
let port: OutputPort | null = null;
let read = false;
let pending: { outdated: boolean } | null = null;
const routeListeners = new Set<() => void>();
const portListeners = new Set<() => void>();
const symbolCache = new Map<string, boolean>();
let stopNative: (() => void) | null = null;
let stopEqualizer: (() => void) | null = null;

function hasSymbol(name: string): boolean {
  const known = symbolCache.get(name);
  if (known !== undefined) return known;
  const available = NowPlaying ? NowPlaying.hasSymbol(name) : false;
  symbolCache.set(name, available);
  return available;
}

/**
 * Overlays any saved Equalizer customization (icon and name) onto an active external route.
 * Built-in speaker routes (`rawRoute === null`) stay null so callers never treat them as routed.
 */
function resolveRoute(): AudioRoute | null {
  if (!rawRoute) return null;
  const saved = port ? equalizerState().devices.find(device => device.uid === port!.uid) : undefined;
  if (!saved) return rawRoute;
  const icon = saved.icon.trim() || rawRoute.icon;
  const name = saved.name.trim() || rawRoute.name;
  if (icon === rawRoute.icon && name === rawRoute.name) return rawRoute;
  return { icon, name };
}

function syncRoute(): boolean {
  const next = resolveRoute();
  // Keep the same object while nothing changed, so the screens that show it do not redraw.
  if (next?.icon === route?.icon && next?.name === route?.name) return false;
  route = next;
  return true;
}

type RouteChange = { routeChanged: boolean; portChanged: boolean };

function applyOutputs(outputs: AudioOutput[] | undefined): RouteChange {
  const nextRaw = audioRoute(outputs, hasSymbol, Platform.isTV);
  const output = outputs?.find(o => o.type !== 'Speaker' && o.type !== 'Receiver') ?? outputs?.[0];
  const uid = !Platform.isTV && output?.uid;
  const nextPort: OutputPort | null = uid
    ? { uid, icon: nextRaw?.icon ?? (['iPad', 'tablet'].includes(deviceNoun()) ? 'ipad' : 'iphone'), name: nextRaw?.name ?? `${deviceNoun()} Speaker` }
    : null;
  if (nextRaw?.icon !== rawRoute?.icon || nextRaw?.name !== rawRoute?.name) rawRoute = nextRaw;
  const portChanged = !read || nextPort?.uid !== port?.uid || nextPort?.icon !== port?.icon || nextPort?.name !== port?.name;
  read = true;
  if (portChanged) port = nextPort;
  const routeChanged = syncRoute();
  return { routeChanged, portChanged };
}

function notifyRoute() {
  for (const listener of [...routeListeners]) listener();
}

function notifyPort() {
  for (const listener of [...portListeners]) listener();
}

function notify({ routeChanged, portChanged }: RouteChange) {
  if (portChanged) notifyPort();
  if (routeChanged) notifyRoute();
}

function loadSync(): RouteChange {
  return applyOutputs(NowPlaying?.currentOutputs());
}

/**
 * Reads the current audio route off the JS thread when the async native API is available so cold
 * launch never blocks on AVAudioSession XPC; falls back to the synchronous call otherwise.
 */
function loadAsync(): void {
  const native = NowPlaying;
  if (!native?.currentOutputsAsync) {
    notify(loadSync());
    return;
  }
  if (pending) return;
  const request = { outdated: false };
  pending = request;
  const finish = (outputs?: AudioOutput[]) => {
    if (pending !== request) return; // The last listener went away during the read.
    pending = null;
    if (request.outdated) loadAsync();
    else if (outputs) notify(applyOutputs(outputs));
  };
  void native.currentOutputsAsync().then(finish, () => finish());
}

function refresh() {
  // A Bluetooth-to-CarPlay handoff can change ports several times during one read.
  // Discard its stale result and read once more, even if the first request fails.
  if (pending) pending.outdated = true;
  else loadAsync();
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

function stopIfIdle() {
  if (routeListeners.size === 0 && portListeners.size === 0) stopNative?.();
}

function subscribeRoute(changed: () => void): () => void {
  if (routeListeners.size + portListeners.size === 0) startListening();
  if (!stopEqualizer && !Platform.isTV) {
    stopEqualizer = subscribeEqualizer(() => {
      if (syncRoute()) notifyRoute();
    });
  }
  routeListeners.add(changed);
  if (!read) loadAsync();
  return () => {
    routeListeners.delete(changed);
    if (routeListeners.size === 0) {
      stopEqualizer?.();
      stopEqualizer = null;
    }
    stopIfIdle();
  };
}

function subscribePort(changed: () => void): () => void {
  if (routeListeners.size + portListeners.size === 0) startListening();
  portListeners.add(changed);
  if (!read) loadAsync();
  return () => {
    portListeners.delete(changed);
    stopIfIdle();
  };
}

function snapshot(): AudioRoute | null {
  if (!read && !NowPlaying?.currentOutputsAsync) loadSync();
  else syncRoute();
  return route;
}

/** Where this phone's (or Apple TV's) own sound goes when it is not its speaker or television; null otherwise. */
export function useAudioRoute(): AudioRoute | null {
  return useSyncExternalStore(subscribeRoute, snapshot);
}

/** Includes the built-in speaker. Only a real port identifier is safe to bind an EQ to. */
export function followOutputPort(apply: (output: OutputPort | null) => void) {
  let delivered = false;
  const send = () => {
    delivered = true;
    apply(port);
  };
  const stop = subscribePort(send);
  if (read && !delivered) send();
  return stop;
}
