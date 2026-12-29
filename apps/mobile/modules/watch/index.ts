import { requireOptionalNativeModule, type EventSubscription } from 'expo';

/** One item the watch keeps (or is fetching) for offline play, from its `watch.status`. */
export type WatchDownload = {
  kind: WatchDownloadKind;
  id: string;
  title: string;
  /** Songs saved so far, of `total`. */
  done: number;
  total: number;
  bytes: number;
  state: 'queued' | 'downloading' | 'done' | 'failed';
};

export type WatchDownloadKind = 'album' | 'playlist' | 'liked' | 'mix' | 'track';

/** `watch.status`: what the watch app last said about itself (its application context). */
export type WatchStatus = {
  t: 'watch.status';
  signedIn: boolean;
  /** `serverUrl|userId`, as `accountKey` on the phone. */
  accountKey?: string;
  serverUrl?: string;
  username?: string;
  deviceId?: string;
  deviceName?: string;
  downloads?: WatchDownload[];
  storageBytes?: number;
  /** When the watch sent it, in seconds since 1970: the phone keeps the newest. */
  sentAt?: number;
};

export type WatchState = {
  /** WatchConnectivity runs: the build embeds the watch app, on an iPhone. */
  supported: boolean;
  /** An Apple Watch is paired with this phone. */
  paired: boolean;
  /** Squirmy is installed on it. */
  installed: boolean;
  /** The watch app is running in the foreground and can be talked to now. */
  reachable: boolean;
  status?: WatchStatus;
  deliveries?: WatchDelivery[];
};

/** The watch asks JavaScript for `signIn.approve` (userCode and, on newer watches, accountKey) or `phone.wake`. */
export type WatchRequest = { id: string; message: { t: string } & Record<string, unknown> };

/** `phone.context`: the account the phone uses, sent whenever it changes. */
export type PhoneContext = {
  signedIn: boolean;
  accountKey?: string;
  serverUrl?: string;
  userId?: string;
  username?: string;
  displayName?: string;
  deviceId: string;
  deviceName: string;
};

/** For the watch app: downloads it should keep or drop, and a sign-out it follows. The bridge adds `sentAt`. */
export type PhoneMessage =
  | { t: 'download.add'; kind: WatchDownloadKind; id: string; title: string; accountKey: string }
  | { t: 'download.remove'; kind: WatchDownloadKind; id: string; title: string; accountKey: string }
  | { t: 'signOut'; accountKey: string };

export type WatchDelivery = PhoneMessage & {
  deliveryId: string;
  sentAt: number;
  state: 'queued' | 'unconfirmed' | 'failed' | 'held' | 'accepted' | 'ignored';
};

type WatchModule = {
  /** The build embeds the watch app. */
  isAvailable: boolean;
  getState(): Promise<WatchState>;
  setContext(context: PhoneContext): Promise<void>;
  /** Queues it, and sends it at once while the watch app is open. Rejects when no watch with Squirmy is paired. */
  send(message: PhoneMessage): Promise<void>;
  retryDelivery(id: string): Promise<void>;
  /** JavaScript answers requests now (`true`), or no longer does. */
  setListening(listening: boolean): void;
  respond(id: string, reply: Record<string, unknown>): void;
  addListener(event: 'onState', listener: (state: WatchState) => void): EventSubscription;
  addListener(event: 'onRequest', listener: (request: WatchRequest) => void): EventSubscription;
};

/** iOS only; `null` on the TV, Android, and where the app runs without its native modules. */
export default requireOptionalNativeModule<WatchModule>('SquirmyWatch');
