import { File, FileMode } from 'expo-file-system';
import { isErrorDocument } from './model';

/**
 * The native transfers give us a file without its Content-Type. A proxy sign-in page
 * or a Subsonic error can arrive with HTTP 200 and the expected transfer length.
 */
export async function verifyMedia(file: File, kind: 'audio' | 'artwork'): Promise<void> {
  const handle = file.open(FileMode.ReadOnly);
  try {
    const prefix = await handle.readBytes(128);
    if (!prefix.length || isErrorDocument(prefix)) throw new Error(`The server didn’t send ${kind} for this song.`);
  } finally {
    handle.close();
  }
}

export async function fetchCoverFile(url: string, file: File, external: boolean): Promise<void> {
  try {
    await File.downloadFileAsync(url, file, { idempotent: true });
    if (external) await verifyMedia(file, 'artwork');
  } catch {
    // Android may have written part of a failed transfer directly to its destination.
    try {
      if (file.exists) file.delete();
    } catch {
      // The next cache sweep can remove the unreferenced file.
    }
    // Native errors may include the request URL and its credentials.
    throw new Error('Couldn’t download the cover.');
  }
}

/**
 * Tracks the server-announced length of a `DownloadTask` across progress events.
 *
 * `expo-file-system` emits a terminal progress event with `bytesWritten === totalBytes` equal
 * to the bytes on disk once the transfer finishes (both in Android's `FileSystemDownloadTask`
 * and in the JS wrapper), which would otherwise overwrite an earlier `Content-Length` and make
 * a truncated transcode look complete, or replace an unknown length (`-1`) with the final size.
 */
export function transferTotalTracker(): (written: number, total: number) => number {
  let announced = -1;
  let seen = false;
  return (written, total) => {
    if (Number.isFinite(total) && total > 0) {
      if (written !== total) {
        if (total > announced) announced = total;
      } else if (!seen) {
        announced = total;
      }
    }
    seen = true;
    return announced;
  };
}
