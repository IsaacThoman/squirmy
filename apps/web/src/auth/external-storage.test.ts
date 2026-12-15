import { afterEach, describe, expect, it } from 'vitest'
import { createAccountStorage } from './external-storage'

afterEach(() => localStorage.clear())

describe('external account storage', () => {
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
