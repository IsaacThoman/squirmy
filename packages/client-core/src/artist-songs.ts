import type { ArtistSongsQuery } from '@squirmy/contracts'

export const artistSongKinds = ['top', 'most-listened', 'liked'] as const satisfies readonly ArtistSongsQuery['kind'][]
export type ArtistSongKind = (typeof artistSongKinds)[number]

export const artistSongTitles: Record<ArtistSongKind, string> = {
  top: 'Top songs',
  'most-listened': 'Most listened',
  liked: 'Liked songs',
}

export const artistSongEmpty: Record<ArtistSongKind, string> = {
  top: 'No top songs for this artist yet.',
  'most-listened': 'You haven’t played any songs by this artist yet.',
  liked: 'You haven’t liked any songs by this artist yet.',
}
