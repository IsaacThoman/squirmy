import { requireOptionalNativeModule } from 'expo';

type NativeFolders = {
  fileSizes(directoryUri: string): Promise<Record<string, number>>;
};

const native = requireOptionalNativeModule<NativeFolders>('SquirmyFolders');

/**
 * The files directly in a folder with their sizes, read off the JavaScript thread, or null
 * where the build has no `SquirmyFolders` module (Android); the caller lists the folder itself.
 */
export async function fileSizes(directoryUri: string): Promise<Map<string, number> | null> {
  if (!native) return null;
  return new Map(Object.entries(await native.fileSizes(directoryUri)));
}
