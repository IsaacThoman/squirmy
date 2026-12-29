import { uuid } from 'expo';
import { Directory, DownloadTask, File, Paths } from 'expo-file-system';
import * as Network from 'expo-network';
import { fileSizes } from '../../modules/folders';
import type { DownloadFiles, DownloadNetwork, Transfer } from './manager';
import { fetchCoverFile, transferTotalTracker, verifyMedia } from './mediaFile';
import type { NetworkKind } from './model';

/** Downloads live in the app's documents, where the system never clears them. */
function folder(): Directory {
  return new Directory(Paths.document, 'downloads');
}

function ensureFolder(directory: Directory): Directory {
  if (!directory.exists) directory.create({ idempotent: true, intermediates: true });
  return directory;
}

/**
 * The downloads folder on `expo-file-system`. Transfers use a background session, so they
 * continue while the app is suspended, and pause with resume data.
 */
export function downloadFiles({ external = false } = {}): DownloadFiles {
  const directory = folder();
  const file = (name: string) => new File(directory, name);
  const ensuredFile = (name: string) => new File(ensureFolder(directory), name);
  return {
    verifyAudio: external ? name => verifyMedia(file(name), 'audio') : undefined,
    transfer: (url, name, onProgress): Transfer => {
      let task: DownloadTask | null = null;
      const trackTotal = transferTotalTracker();
      const done = (result: File | null) => result ? Number(file(name).size) : null;
      return {
        run: async () => {
          if (task) return done(await task.resumeAsync());
          task = new DownloadTask(url, ensuredFile(name), {
            sessionType: 'background',
            deferBackgroundSessionCompletion: true,
            // The native events carry 64-bit integers, which arrive as BigInt whatever the types say.
            onProgress: ({ bytesWritten, totalBytes }) => {
              const written = Number(bytesWritten);
              onProgress(written, trackTotal(written, Number(totalBytes)));
            },
          });
          return done(await task.downloadAsync());
        },
        pause: async () => {
          if (task?.state === 'active') await task.pauseAsync();
        },
        cancel: () => task?.cancel(),
        finish: () => void task?.acknowledgeBackgroundCompletionAsync().catch(() => undefined),
      };
    },
    fetch: (url, name) => fetchCoverFile(url, ensuredFile(name), external),
    remove: name => {
      const target = file(name);
      if (target.exists) target.delete();
    },
    list: async () => await fileSizes(directory.uri)
      ?? new Map(directory.exists ? directory.list().flatMap(entry => entry instanceof File ? [[entry.name, Number(entry.size)] as const] : []) : []),
    uri: name => file(name).uri,
    newName: extension => `${uuid.v4()}.${extension}`,
    // From the streaming cache's folder: a rename on the same volume, which a player reading the file does not notice.
    adopt: (uri, name) => {
      const target = ensuredFile(name);
      new File(uri).moveSync(target);
      return Number(target.size);
    },
  };
}

function kindOf(state: Network.NetworkState): NetworkKind {
  if (state.isConnected === false || state.type === Network.NetworkStateType.NONE) return 'none';
  if (state.type === Network.NetworkStateType.WIFI) return 'wifi';
  if (state.type === Network.NetworkStateType.CELLULAR) return 'cellular';
  return 'other';
}

/** The network type, kept current by `expo-network`. Starts listening lazily on first subscribe. */
export function downloadNetwork(): DownloadNetwork & { dispose: () => void } {
  let kind: NetworkKind = 'none';
  let disposed = false;
  let started = false;
  let subscription: { remove(): void } | null = null;
  const listeners = new Set<() => void>();
  const set = (state: Network.NetworkState) => {
    if (disposed) return;
    const next = kindOf(state);
    if (next === kind) return;
    kind = next;
    for (const listener of [...listeners]) listener();
  };
  const start = () => {
    if (started || disposed) return;
    started = true;
    void Network.getNetworkStateAsync().then(set, () => undefined);
    subscription = Network.addNetworkStateListener(set);
  };
  return {
    kind: () => kind,
    subscribe: listener => {
      start();
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose: () => {
      disposed = true;
      subscription?.remove();
      subscription = null;
      listeners.clear();
    },
  };
}

/** Bytes free on the device. */
export function freeSpace(): number {
  return Paths.availableDiskSpace;
}

/** The size of the device's storage, for the share of it downloads take. */
export function totalSpace(): number {
  return Paths.totalDiskSpace;
}
