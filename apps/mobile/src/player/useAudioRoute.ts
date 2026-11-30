import { useSyncExternalStore } from 'react';
import { AppState, Platform } from 'react-native';
import NowPlaying from '../../modules/now-playing';
import { audioRoute, type AudioRoute } from './audioRoute';

let route: AudioRoute | null = null;
let read = false;

function load(): AudioRoute | null {
  const native = NowPlaying;
  const next = native ? audioRoute(native.currentOutputs(), name => native.hasSymbol(name), Platform.isTV) : null;
  // Keep the same object while nothing changed, so the screens that show it do not redraw.
  if (next?.icon !== route?.icon || next?.name !== route?.name) route = next;
  read = true;
  return route;
}

function subscribe(changed: () => void): () => void {
  const refresh = () => {
    load();
    changed();
  };
  // AirPods put in an ear or a car connected while the app was away: read the route again on return.
  const routes = NowPlaying?.addListener('onRouteChange', refresh);
  const app = AppState.addEventListener('change', state => state === 'active' && refresh());
  return () => {
    routes?.remove();
    app.remove();
  };
}

function snapshot(): AudioRoute | null {
  return read ? route : load();
}

/** Where this phone's (or Apple TV's) own sound goes when it is not its speaker or television; null otherwise. */
export function useAudioRoute(): AudioRoute | null {
  return useSyncExternalStore(subscribe, snapshot);
}
