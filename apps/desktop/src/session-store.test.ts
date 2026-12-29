import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({
  userData: '',
  available: true,
  shouldReEncrypt: false,
  encryptStringAsync: vi.fn(async (value: string) => Buffer.from(value).reverse()),
  decryptStringAsync: vi.fn(async (value: Buffer) => ({
    result: Buffer.from(value).reverse().toString('utf8'),
    shouldReEncrypt: electron.shouldReEncrypt,
  })),
}))

vi.mock('electron', () => ({
  app: {
    getPath: () => electron.userData,
  },
  safeStorage: {
    isEncryptionAvailable: () => electron.available,
    encryptStringAsync: electron.encryptStringAsync,
    decryptStringAsync: electron.decryptStringAsync,
  },
}))

import { serializeByFile } from './atomic-file'
import {
  clearStoredSession,
  getActiveServerUrl,
  listSavedServers,
  loadAllStoredSessions,
  loadStoredSession,
  removeSavedServer,
  saveServer,
  setActiveServerUrl,
  storeSession,
} from './session-store'

const homeSession = {
  serverUrl: 'https://music.example.com',
  token: 'a'.repeat(43),
  userId: '01900000-0000-7000-8000-000000000001',
  username: 'isaac',
  savedAt: '2026-01-01T00:00:00.000Z',
}

const lanSession = {
  serverUrl: 'http://192.168.1.10:4747',
  token: 'b'.repeat(43),
  username: 'livingroom',
  savedAt: '2026-01-02T00:00:00.000Z',
}

describe('session-store', () => {
  beforeEach(async () => {
    electron.userData = await mkdtemp(path.join(os.tmpdir(), 'squirmy-session-'))
    electron.available = true
    electron.shouldReEncrypt = false
    electron.encryptStringAsync.mockClear()
    electron.decryptStringAsync.mockClear()
  })

  afterEach(async () => {
    await rm(electron.userData, { recursive: true, force: true })
  })

  it('encrypts multiple server sessions and restores by serverUrl or active server', async () => {
    await storeSession(homeSession)
    await storeSession(lanSession)
    await setActiveServerUrl('https://music.example.com/')

    const raw = await readFile(path.join(electron.userData, 'sessions.json'), 'utf8')
    expect(raw).not.toContain(homeSession.token)
    expect(raw).not.toContain(lanSession.token)

    await expect(getActiveServerUrl()).resolves.toBe('https://music.example.com')
    await expect(loadStoredSession()).resolves.toEqual(homeSession)
    await expect(loadStoredSession('http://192.168.1.10:4747/')).resolves.toEqual(lanSession)
    await expect(loadAllStoredSessions()).resolves.toHaveLength(2)
    expect(electron.decryptStringAsync).not.toHaveBeenCalled()
  })

  it('caches decrypted sessions across reads and invalidates when cleared or unavailable', async () => {
    await storeSession(homeSession)
    const coldDir = await mkdtemp(path.join(os.tmpdir(), 'squirmy-session-cold-'))
    try {
      await copyFile(path.join(electron.userData, 'sessions.json'), path.join(coldDir, 'sessions.json'))
      electron.userData = coldDir
      electron.decryptStringAsync.mockClear()

      await expect(loadStoredSession(homeSession.serverUrl)).resolves.toEqual(homeSession)
      await expect(loadStoredSession(homeSession.serverUrl)).resolves.toEqual(homeSession)
      expect(electron.decryptStringAsync).toHaveBeenCalledTimes(1)

      electron.available = false
      await expect(loadStoredSession(homeSession.serverUrl)).resolves.toBeNull()
      electron.available = true
      await expect(loadStoredSession(homeSession.serverUrl)).resolves.toEqual(homeSession)
      expect(electron.decryptStringAsync).toHaveBeenCalledTimes(1)

      await clearStoredSession(homeSession.serverUrl)
      await expect(loadStoredSession(homeSession.serverUrl)).resolves.toBeNull()
    } finally {
      await rm(coldDir, { recursive: true, force: true })
    }
  })

  it('clears a single server session without touching other servers, and clears all when omitted', async () => {
    await storeSession(homeSession)
    await storeSession(lanSession)

    await clearStoredSession(homeSession.serverUrl)
    await expect(loadStoredSession(homeSession.serverUrl)).resolves.toBeNull()
    await expect(loadStoredSession(lanSession.serverUrl)).resolves.toEqual(lanSession)

    await clearStoredSession()
    await expect(loadAllStoredSessions()).resolves.toEqual([])
  })

  it('fails closed when safeStorage is unavailable or URL is public HTTP', async () => {
    await expect(storeSession({ ...homeSession, serverUrl: 'http://public.example.com' }))
      .rejects.toThrow('Invalid desktop session.')

    electron.available = false
    await expect(storeSession(homeSession)).rejects.toThrow('Secure credential storage is unavailable.')
  })

  it('deduplicates, orders most-recently-used first, and removes saved servers', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-01-01T10:00:00.000Z'))
      await saveServer({ kind: 'squirmy', baseUrl: 'http://127.0.0.1:4747/', name: 'Local' })

      vi.setSystemTime(new Date('2026-01-01T11:00:00.000Z'))
      await saveServer({ kind: 'jellyfin', baseUrl: 'https://jf.example.com/media/', name: 'Jellyfin', username: 'alex' })

      vi.setSystemTime(new Date('2026-01-01T12:00:00.000Z'))
      const updated = await saveServer({ kind: 'squirmy', baseUrl: 'http://127.0.0.1:4747', name: 'Studio Mac' })

      expect(updated.map((server) => server.id)).toEqual([
        'squirmy:http://127.0.0.1:4747',
        'jellyfin:https://jf.example.com/media',
      ])
      expect(updated[0]?.name).toBe('Studio Mac')

      const remaining = await removeSavedServer('squirmy:http://127.0.0.1:4747')
      expect(remaining.map((server) => server.id)).toEqual(['jellyfin:https://jf.example.com/media'])
      await expect(listSavedServers()).resolves.toEqual(remaining)
    } finally {
      vi.useRealTimers()
    }
  })

  it('validates saveServer field types, serializes concurrent saves, and re-encrypts when requested', async () => {
    await expect(saveServer({
      kind: 'squirmy',
      baseUrl: 'https://music.example.com',
      name: 'Valid',
      username: 123 as unknown as string,
    })).rejects.toThrow('Invalid server username.')

    await Promise.all([
      saveServer({ kind: 'squirmy', baseUrl: 'http://127.0.0.1:4747', name: 'One' }),
      saveServer({ kind: 'squirmy', baseUrl: 'https://music.example.com', name: 'Two' }),
    ])
    const saved = await listSavedServers()
    expect(saved).toHaveLength(2)

    await storeSession(homeSession)
    const originalDir = electron.userData
    const coldDir = await mkdtemp(path.join(os.tmpdir(), 'squirmy-session-reencrypt-'))
    const file = path.join(coldDir, 'sessions.json')
    try {
      await copyFile(path.join(originalDir, 'sessions.json'), file)
      electron.userData = coldDir
      electron.shouldReEncrypt = true
      electron.encryptStringAsync.mockClear()

      await expect(loadStoredSession(homeSession.serverUrl)).resolves.toEqual(homeSession)
    } finally {
      electron.userData = originalDir
      // Re-encryption calls the mock before the atomic write finishes. Queue cleanup behind it.
      await serializeByFile(file, () => rm(coldDir, { recursive: true, force: true }))
    }
    expect(electron.encryptStringAsync).toHaveBeenCalledTimes(1)
  })
})
