import type { TrackSummary } from '@squirmy/contracts';
import { createContext, useContext } from 'react';
import type { WatchStatus } from '../../modules/watch-connectivity';

export type WatchDownload = (tracks: readonly TrackSummary[], title: string, scope?: 'song' | 'collection') => void;
export type WatchDownloadStatus = WatchStatus & { preparing: number; preparationFailed: number };

export const WatchDownloadsContext = createContext<WatchDownload | null>(null);
export const WatchStatusContext = createContext<WatchDownloadStatus | null>(null);

export const useWatchDownload = () => useContext(WatchDownloadsContext);
export const useWatchStatus = () => useContext(WatchStatusContext);
