import type { CarPlayLimits } from './templates';

export type CarPlayState = CarPlayLimits & { maximumHeaderActions?: number; connected: boolean; active: boolean; generation: number };

const defaultState: CarPlayState = {
  connected: false, active: false, generation: 0,
  maximumItems: 100, maximumSections: 10, maximumTabCount: 4, maximumImageRowItems: 0, maximumHeaderActions: 0,
};

let state: CarPlayState = defaultState;
const listeners = new Set<() => void>();
let connectBridge: (() => () => void) | undefined;
let disconnectBridge: (() => void) | undefined;

function sameState(a: CarPlayState, b: CarPlayState): boolean {
  return a.connected === b.connected
    && a.active === b.active
    && a.generation === b.generation
    && a.maximumItems === b.maximumItems
    && a.maximumSections === b.maximumSections
    && a.maximumTabCount === b.maximumTabCount
    && a.maximumImageRowItems === b.maximumImageRowItems
    && a.maximumHeaderActions === b.maximumHeaderActions
    && a.listImagePixels === b.listImagePixels
    && a.chipImagePixels === b.chipImagePixels
    && a.imageRowImagePixels === b.imageRowImagePixels
    && a.headerImagePixels === b.headerImagePixels;
}

export function setCarPlayBridge(initial: CarPlayState, connect: () => () => void): void {
  disconnectBridge?.();
  disconnectBridge = undefined;
  connectBridge = connect;
  publishCarPlayState(initial);
  if (listeners.size && !disconnectBridge) {
    disconnectBridge = connect();
  }
}

export function publishCarPlayState(next: CarPlayState): void {
  if (sameState(state, next)) return;
  state = next;
  for (const listener of listeners) listener();
}

export function getCarPlayState(): CarPlayState {
  return state;
}

export function subscribeCarPlay(listener: () => void): () => void {
  listeners.add(listener);
  if (connectBridge && !disconnectBridge) {
    disconnectBridge = connectBridge();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    disconnectBridge?.();
    disconnectBridge = undefined;
  };
}
