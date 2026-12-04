import { requireOptionalNativeModule, type EventSubscription } from 'expo';

export type WatchContext = {
  schema: 1;
  accountId?: string;
  knownAccountIds?: readonly string[];
  nowPlaying?: {
    title: string;
    artist: string;
    artworkURL?: string;
    isPlaying: boolean;
    canTogglePlay?: boolean;
    positionMs: number;
    durationMs?: number;
    updatedAtMs: number;
    rate?: number;
    deviceName?: string;
    canSkipBack: boolean;
    canSkipForward: boolean;
  };
  allowsExplicit?: boolean;
  blockedArtistIds?: readonly string[];
  blockedTrackIds?: readonly string[];
};

export type WatchTrack = {
  accountId: string;
  id: string;
  title: string;
  artist: string;
  album?: string;
  durationMs?: number;
  filenameExtension: string;
  byteCount: number;
  artistIds?: readonly string[];
  explicit?: boolean;
};

export type WatchTransfer = {
  transferId: string;
  id: string;
  accountId: string;
  state: 'queued' | 'sent' | 'downloaded' | 'failed';
  error?: string;
};

export type WatchStatus = {
  isPaired: boolean;
  isWatchAppInstalled: boolean;
  isReachable: boolean;
  transfers: WatchTransfer[];
};

export type WatchCommand = {
  requestId: string;
  expiresAtMs: number;
} & (
  | { action: 'refresh' }
  | { accountId: string; action: 'play' | 'pause' | 'previous' | 'next' }
);

type WatchConnectivityModule = {
  setContext(context: WatchContext): Promise<void>;
  getStatus(): Promise<WatchStatus>;
  /** Keeps its own copy after this resolves, so the caller can remove the source. */
  enqueueFile(fileUri: string, track: WatchTrack): Promise<string>;
  setListening(listening: boolean): void;
  respond(requestId: string, ok: boolean): void;
  addListener(event: 'onStatus', listener: (status: WatchStatus) => void): EventSubscription;
  addListener(event: 'onCommand', listener: (command: WatchCommand) => void): EventSubscription;
};

export default requireOptionalNativeModule<WatchConnectivityModule>('SquirmyWatchConnectivity');
