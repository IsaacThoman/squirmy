import { opendir, realpath, stat } from 'node:fs/promises'
import { and, eq, isNull } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { mediaFiles } from '../../database/schema.js'
import { walk } from './walk.js'

export async function hasPresentFiles(rootId: string): Promise<boolean> {
  const [file] = await db.select({ id: mediaFiles.id }).from(mediaFiles)
    .where(and(eq(mediaFiles.rootId, rootId), isNull(mediaFiles.missingSince))).limit(1)
  return !!file
}

export async function findRootAudio(rootPath: string): Promise<string | null> {
  for await (const entry of walk('', { root: rootPath, onError: () => {} })) return entry.relPath
  return null
}

export type OpenLibraryRoot = { path: string; dev: number; ino: number; audioPath: string | null }

/**
 * An unmounted drive can leave a readable directory behind. When the catalog expects
 * files, look for at least one scannable audio file before trusting that directory.
 */
export async function openLibraryRoot(rootPath: string, expectAudio: boolean): Promise<OpenLibraryRoot | null> {
  try {
    const resolved = await realpath(rootPath)
    const info = await stat(resolved)
    if (!info.isDirectory()) return null
    const directory = await opendir(resolved)
    await directory.close()
    const audioPath = expectAudio ? await findRootAudio(resolved) : null
    if (expectAudio && audioPath === null) return null
    return { path: resolved, dev: info.dev, ino: info.ino, audioPath }
  } catch {
    return null
  }
}
