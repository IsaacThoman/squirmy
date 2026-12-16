import { afterEach, describe, expect, it } from 'vitest'
import { createAccountStorage, restoreIds, restoreRecents, savedIds, savedRecents } from './external-storage'

afterEach(() => localStorage.clear())

describe('external account storage', () => {
  it('reopens recent results in a fresh session without saving unrelated or signed IDs', () => {
    const storage = createAccountStorage('first')
    const id = '00000000-0000-8000-8000-000000000001'
    const imageId = '00000000-0000-8000-8000-000000000002'
    const artist = {
      id, name: 'Nocturne', mbid: null, blocked: false, inLibrary: true, liked: false,
      image: { id: imageId, color: null, thumbhash: null },
    }
    storage.set('id.' + id, '434')
    storage.set('id.' + imageId, '/library/metadata/434/thumb/2?X-Plex-Token=secret')
    storage.set('id.00000000-0000-8000-8000-000000000003', 'unrelated')
    const json = savedRecents(storage, [{ type: 'artist', artist }])
    expect(json).not.toMatch(/secret|unrelated/)
    const next = createAccountStorage('first')
    expect(restoreRecents(next, json)).toEqual([{ type: 'artist', artist }])
    expect(next.get('id.' + id)).toBe('434')
    expect(next.get('id.' + imageId)).toBeNull()
    expect(restoreRecents(next, 'invalid')).toEqual([])
  })

  it.each(['X-Plex-Token', 'x-plex-token', 'X%2DPlex%2DToken', 'api_key', 'X-Emby-Token'])('refuses %s in both saved and restored artwork paths', key => {
    const id = '00000000-0000-8000-8000-000000000002'
    const storage = createAccountStorage('first')
    const unsafe = `/library/metadata/41/thumb/1?width=600&${key}=secret`
    restoreIds(storage, { [id]: unsafe })
    expect(storage.get('id.' + id)).toBeNull()
    storage.set('id.' + id, unsafe)
    expect(savedIds(storage, { id })).toEqual({})
    const safe = '/library/metadata/41/thumb/1'
    storage.set('id.' + id, safe)
    expect(savedIds(storage, { id })).toEqual({ [id]: safe })
  })

  it('keeps pin previews and their own mappings together across reloads, scoped to the current user and library', () => {
    const storage = createAccountStorage('first')
    const artist = '00000000-0000-8000-8000-000000000001'
    const image = '00000000-0000-8000-8000-000000000002'
    const preview = {
      kind: 'artist', playedAt: null, pinned: true,
      artist: {
        id: artist, name: 'Nocturne', mbid: null, blocked: false, inLibrary: true,
        image: { id: image, color: null, thumbhash: null },
      },
    }
    storage.set('id.' + artist, 'artist:4')
    storage.set('id.' + image, 'artwork:5')
    storage.set('id.00000000-0000-8000-8000-000000000003', 'unrelated')
    storage.set('token', 'password')
    storage.set('pinPreviews', JSON.stringify([{ ...preview, url: 'https://music.example?apiKey=secret' }]))
    expect(JSON.stringify({ ...localStorage })).not.toMatch(/unrelated|password|secret/)
    expect(createAccountStorage('second').get('pinPreviews')).toBeNull()
    const restored = createAccountStorage('first')
    expect(JSON.parse(restored.get('pinPreviews')!)).toEqual([preview])
    expect(restored.get('id.' + image)).toBe('artwork:5')
    expect(restored.get('id.' + artist)).toBe('artist:4')
    restored.set('pinPreviews', '[]')
    expect(JSON.stringify({ ...localStorage })).not.toMatch(/artwork:5|artist:4/)
  })
})
