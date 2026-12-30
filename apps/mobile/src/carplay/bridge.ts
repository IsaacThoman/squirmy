import { requireOptionalNativeModule, type EventSubscription } from 'expo';
import { useSyncExternalStore } from 'react';
import { getCarPlayState, publishCarPlayState, setCarPlayBridge, subscribeCarPlay, type CarPlayState } from './state';
import type { CarPlayList } from './templates';

export type { CarPlayState };
export type CarPlaySelection = { templateId: string; itemId: string; requestId: string; generation: number };
export type MediaIntent = {
  id: string; expiresAt: number; query?: string; mediaType?: string; mediaId?: string;
  resolve: boolean; shuffle?: boolean; resume?: boolean;
  placement?: 'next' | 'last'; repeatMode?: 'off' | 'one' | 'all'; libraryOnly?: boolean;
};
export type MediaMatch = { id: string; type: string; title: string };

type CarPlayModule = {
  getInitialState?(): CarPlayState;
  getState(): Promise<CarPlayState>;
  setRoot(tabs: CarPlayList[], reset?: boolean): Promise<boolean>;
  setRootJson?(json: string, reset?: boolean): Promise<boolean>;
  push(list: CarPlayList, finishRequestId?: string): Promise<boolean>;
  pushJson?(json: string, finishRequestId?: string): Promise<boolean>;
  update(list: CarPlayList): Promise<void>;
  updateJson?(json: string): Promise<void>;
  showNowPlaying(): Promise<boolean>;
  finishSelection(requestId: string): Promise<void>;
  setNowPlaying(state: {
    shuffle: boolean; repeat: 'off' | 'all' | 'one'; liked: boolean | null;
    hasTrack: boolean; upNext: boolean; album: boolean;
  }): Promise<void>;
  showAlert(title: string, detail?: string): Promise<boolean>;
  dismissAlert?(): Promise<boolean>;
  pop(): Promise<boolean>;
  popToRoot(): Promise<boolean>;
  takeMediaIntents(): Promise<MediaIntent[]>;
  completeMediaIntent(id: string, success: boolean, match?: MediaMatch): Promise<void>;
  addListener(event: 'onStateChange', listener: (state: CarPlayState) => void): EventSubscription;
  addListener(event: 'onSelect', listener: (selection: CarPlaySelection) => void): EventSubscription;
  addListener(event: 'onTemplateAppear', listener: (event: { templateId: string; stack: string[]; generation: number }) => void): EventSubscription;
  addListener(event: 'onMediaIntent', listener: (intent: MediaIntent) => void): EventSubscription;
};

export const CarPlay = requireOptionalNativeModule<CarPlayModule>('SquirmyCarPlay');

if (CarPlay) {
  let initial = getCarPlayState();
  try {
    initial = CarPlay.getInitialState?.() ?? initial;
  } catch {
    // Keep default disconnected state if native module cannot answer synchronously.
  }
  setCarPlayBridge(initial, () => {
    let active = true;
    let receivedEvent = false;
    const subscription = CarPlay.addListener('onStateChange', next => {
      receivedEvent = true;
      publishCarPlayState(next);
    });
    void CarPlay.getState().then(next => {
      if (active && !receivedEvent) publishCarPlayState(next);
    }).catch(() => undefined);
    return () => {
      active = false;
      subscription.remove();
    };
  });
}

export { getCarPlayState, subscribeCarPlay };

export function useCarPlayState(): CarPlayState {
  return useSyncExternalStore(subscribeCarPlay, getCarPlayState);
}
