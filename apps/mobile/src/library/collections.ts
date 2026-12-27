/**
 * Anything the browse screens show as a tile or row, and how each kind of thing becomes one.
 * Plain data, so it is shared by the phone and TV screens and tested without React Native.
 */
import type { AlbumSummary, ArtistSummary, Artwork, HomeItem, MixSummary, PlaylistSummary } from '@squirmy/contracts';
import type { Href } from 'expo-router';
import type { PagePreview } from '../data/handoff';
import type { Page } from './links';
import { mixSubtitle } from './customMix';
import { similarSongsId } from './similarSongs';

/** Anything the browse screens show as a tile or row: an album, artist, playlist, or one of the built-in lists. */
export type Collection = {
  key: string;
  kind: 'album' | 'artist' | 'playlist' | 'liked' | 'recent' | 'mix';
  title: string;
  subtitle: string;
  href: Href;
  /** The songs page an album tile's Similar songs action opens. */
  similarSongsHref?: Href;
  artwork?: Artwork | null;
  /** A playlist's covers, shown as a mosaic. */
  artworks?: readonly Artwork[];
  special?: 'liked' | 'recent' | 'playlist' | 'mix';
  round?: boolean;
  /** Nothing on it plays for this viewer, or not downloaded while offline: drawn gray, cover and title alike. */
  dim?: boolean;
  /** A playlist or mix the server says has no songs yet. It can still be opened and edited. */
  empty?: boolean;
  /** An album's availability, which `useCollectionDim` reads with the viewer's rights. */
  availability?: AlbumSummary['availability'];
  /** An album's credited artists, for its menu's "Go to artist". */
  artists?: readonly { id: string; name: string; href: Href }[];
  /** `artists` leaves out the artist whose page the tile is on, so its menu names each one left. */
  otherArtists?: boolean;
  /** Pinned to the top of the Library; known only for the Library's own list, whose first page starts with the pins. */
  pinned?: boolean;
  /** What the tile hands the page it opens, which draws its header from it at once (`handOff`). */
  preview?: PagePreview;
  /** A mix the user made (a custom mix), which its menu can refresh, edit and delete. */
  custom?: boolean;
  /**
   * A list made from songs rather than drawn (Top Songs, a Home section): a cover of its name
   * and art (`madeCover`), as every mix's is.
   */
  made?: boolean;
};

type Link = (page: Page, id: string) => Href;

/**
 * The built-in lists' symbols, and the colours a page without a cover sits on, on every device
 * (`collectionBackdrop`). Their covers are client-core's fixed ones (`SpecialCover`, `madeCover`).
 */
export const specialCovers = {
  // Liked Songs' page around its cover's flat tone (client-core's `likedCoverTone`), the rest
  // around the made cover's deep neutral (`blankTone`).
  liked: { colors: ['#C6B4FA', '#7862B4', '#30274A'], icon: 'heart.fill' },
  recent: { colors: ['#4A4850', '#2E2C33', '#1C1B20'], icon: 'clock.arrow.circlepath' },
  playlist: { colors: ['#4A4850', '#2E2C33', '#1C1B20'], icon: 'music.note.list' },
  mix: { colors: ['#4A4850', '#2E2C33', '#1C1B20'], icon: 'waveform' },
} as const satisfies Record<NonNullable<Collection['special']>, { colors: readonly string[]; icon: string }>;

export const likedId = 'liked';
export const recentId = 'recent';

/** An album as a tile. Gray when nothing on it plays for anyone; `useCollectionDim` adds what the viewer can't fetch. */
export function albumCollection(album: AlbumSummary, link: Link, subtitle = album.artistCredit): Collection {
  return {
    key: album.id, kind: 'album', title: album.title, subtitle, href: link('album', album.id), artwork: album.artwork,
    similarSongsHref: link('songs', similarSongsId('album', album.id)),
    dim: album.availability === 'none', availability: album.availability,
    artists: album.artists.map(artist => ({ id: artist.id, name: artist.name, href: link('artist', artist.id) })),
    preview: { kind: 'album', summary: album },
  };
}

/** An artist as a tile. Never gray online: an artist's page lists their music whether or not it is in the library. */
export function artistCollection(artist: ArtistSummary, link: Link): Collection {
  return {
    key: artist.id, kind: 'artist', title: artist.name, subtitle: 'Artist', href: link('artist', artist.id),
    similarSongsHref: link('songs', similarSongsId('artist', artist.id)), artwork: artist.image, round: true,
    preview: { kind: 'artist', summary: artist },
  };
}

export function playlistCollection(playlist: PlaylistSummary, link: Link): Collection {
  return {
    key: playlist.id, kind: 'playlist', title: playlist.name, subtitle: `Playlist · ${playlist.ownerName}`, href: link('playlist', playlist.id),
    artworks: playlist.artworks, special: 'playlist', preview: { kind: 'playlist', summary: playlist }, ...playlist.trackCount === 0 && { empty: true },
  };
}

export function likedCollection(link: Link): Collection {
  return { key: likedId, kind: 'liked', title: 'Liked Songs', subtitle: 'Playlist', href: link('playlist', likedId), special: 'liked' };
}

/** A mix made for the user (Home's Made for you, discoverable preset, artist mix, or custom): opens as a page of its songs. */
export function mixCollection(mix: MixSummary, link: Link): Collection {
  const href = mix.presetSlug
    ? link('songs', `preset~${mix.presetSlug}`)
    : mix.seed?.type === 'artist' && mix.trackCount === 0
      ? link('songs', similarSongsId('artist', mix.seed.id))
      : link('songs', `mix~${mix.id}`);
  const lazy = Boolean(mix.presetSlug) || mix.seed?.type === 'artist';
  return {
    key: mix.id, kind: 'mix', title: mix.name, subtitle: mixSubtitle(mix), href,
    artworks: mix.artworks, special: 'mix', preview: { kind: 'mix', summary: mix }, ...mix.custom && { custom: true }, ...mix.trackCount === 0 && !lazy && { empty: true },
  };
}

/** A card of a Home rail of several kinds (Jump back in, Made for you) as a tile. */
export function homeItemCollection(item: HomeItem, link: Link): Collection | null {
  switch (item.kind) {
    case 'album': return albumCollection(item.album, link);
    case 'artist': return artistCollection(item.artist, link);
    case 'playlist': return playlistCollection(item.playlist, link);
    case 'liked': return likedCollection(link);
    case 'mix': return mixCollection(item.mix, link);
    default: return null; // A kind from a newer server than this app.
  }
}

export function recentCollection(link: Link): Collection {
  return { key: recentId, kind: 'recent', title: 'Recently Played', subtitle: 'Listening history', href: link('playlist', recentId), special: 'recent' };
}
