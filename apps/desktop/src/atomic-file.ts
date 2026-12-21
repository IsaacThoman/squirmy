import { randomBytes } from 'node:crypto'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

const fileQueues = new Map<string, Promise<void>>()

/** Runs read-modify-write file operations sequentially per target path so concurrent IPC calls never race. */
export function serializeByFile<T>(file: string, task: () => Promise<T>): Promise<T> {
  const key = path.resolve(file)
  const previous = fileQueues.get(key) ?? Promise.resolve()
  const run = previous.catch(() => undefined).then(task)
  const marker = run.then(() => undefined, () => undefined)
  fileQueues.set(key, marker)
  void marker.finally(() => {
    if (fileQueues.get(key) === marker) fileQueues.delete(key)
  })
  return run
}

/** Writes to a uniquely named sibling temp file with owner-only permissions, renames atomically, and cleans up on error. */
export async function writeFileAtomic(file: string, content: string, mode = 0o600): Promise<void> {
  const temporary = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  await mkdir(path.dirname(file), { recursive: true })
  try {
    await writeFile(temporary, content, { encoding: 'utf8', mode })
    await rename(temporary, file)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
}
