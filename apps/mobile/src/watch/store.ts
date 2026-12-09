import { useSyncExternalStore } from 'react';
import Watch, { type PhoneMessage, type WatchState } from '../../modules/watch';

const listeners = new Set<() => void>();
let snapshot: WatchState | null = null;
let started = false;

/** The paired watch and its outbox. The native bridge keeps them across phone launches. */
export const watchStore = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    if (!started && Watch?.isAvailable) {
      started = true;
      Watch.addListener('onState', update);
      void Watch.getState().then(watch => {
        if (snapshot === null) update(watch);
      }, () => undefined);
    }
    return () => listeners.delete(listener);
  },
  get: () => snapshot,

  async request(message: PhoneMessage) {
    if (!Watch) throw new Error('No Apple Watch');
    await Watch.send(message);
  },

  async retry(deliveryId: string) {
    if (!Watch) throw new Error('No Apple Watch');
    await Watch.retryDelivery(deliveryId);
  },
};

export function useWatchSnapshot(): WatchState | null {
  return useSyncExternalStore(watchStore.subscribe, watchStore.get);
}

function update(watch: WatchState) {
  snapshot = watch;
  listeners.forEach(listener => listener());
}
