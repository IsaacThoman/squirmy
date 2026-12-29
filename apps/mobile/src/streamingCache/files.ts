import { uuid } from 'expo';
import { Directory, DownloadTask, File, Paths } from 'expo-file-system';
import { fileSizes } from '../../modules/folders';
import { fetchCoverFile, transferTotalTracker, verifyMedia } from '../downloads/mediaFile';
import type { CacheFiles } from './manager';

/**
 * The cache lives in the app's Caches folder: it is not backed up, and the system may
 * empty it when the device runs short of room, which the index notices at the next launch.
 */
function folder(): Directory {
  return new Directory(Paths.cache, 'streaming');
}

function ensureFolder(directory: Directory): Directory {
  if (!directory.exists) directory.create({ idempotent: true, intermediates: true });
  return directory;
}

/**
 * The cache folder on `expo-file-system`. Fetches run in the foreground session: the
 * cache only fills while the app runs (music playing in the background keeps it running),
 * so nothing has to survive a suspension, and a file is moved into the folder only when
 * it is complete.
 */
export function cacheFiles({ external = false } = {}): CacheFiles {
  const directory = folder();
  const file = (name: string) => new File(directory, name);
  const ensuredFile = (name: string) => new File(ensureFolder(directory), name);
  return {
    fetch: (url, name) => {
      const trackTotal = transferTotalTracker();
      let total = -1;
      const task = new DownloadTask(url, ensuredFile(name), {
        sessionType: 'foreground',
        // The native events carry 64-bit integers, which arrive as BigInt whatever the types say.
        onProgress: ({ bytesWritten, totalBytes }) => {
          total = trackTotal(Number(bytesWritten), Number(totalBytes));
        },
      });
      const done = task.downloadAsync().then(result => {
        if (!result) throw new Error('The fetch stopped.');
        return { written: Number(file(name).size), total };
      });
      return { done, cancel: () => task.cancel() };
    },
    verifyAudio: external ? name => verifyMedia(file(name), 'audio') : undefined,
    fetchSmall: (url, name) => fetchCoverFile(url, ensuredFile(name), external),
    remove: name => {
      const target = file(name);
      if (target.exists) target.delete();
    },
    exists: name => file(name).exists,
    list: async () => await fileSizes(directory.uri) ?? new Map(directory.exists
      ? directory.list().flatMap(entry => entry instanceof File ? [[entry.name, Number(entry.size)] as const] : []) : []),
    uri: name => file(name).uri,
    newName: extension => `${uuid.v4()}.${extension}`,
    freeBytes: () => Paths.availableDiskSpace,
    // A rename on the same volume: a player reading the file reads on through its open descriptor.
    adopt: (uri, name) => {
      const target = ensuredFile(name);
      new File(uri).moveSync(target);
      return Number(target.size);
    },
    discardOutside: uri => {
      const target = new File(uri);
      if (target.exists) target.delete();
    },
  };
}
