import type { HomeSection, TrackSummary } from '@squirmy/contracts';
import type { Href } from 'expo-router';
import type { ReactElement, Ref } from 'react';
import type { SharedValue } from 'react-native-reanimated';
import { homeSeeAll } from './homeSeeAll';
import type { LibraryListHandle } from './LibraryList';
import { serverMusicHref, type Page } from './links';
import { albumCollection, artistCollection, homeItemCollection, playlistCollection, type Collection } from './collections';

export type HomeListProps = {
  handle: Ref<LibraryListHandle>;
  /** Above the sections: the page's title and buttons, and what says why there are none. */
  header: ReactElement;
  sections: readonly HomeSection[];
  link: (page: Page, id: string) => Href;
  onOpen: (href: Href) => void;
  onTrackMenu: (track: TrackSummary) => void;
  top: number;
  contentGap: number;
  bottomInset: number;
  /** iOS: the foot of the tab's title row where it is pinned beside the iPad's tabs, which the soft edge keeps clear (`ScrollEdge`'s `textRow`). */
  titleRow?: number;
  /** Android: where the list is scrolled, for the top app bar over it (`useTabScroll`). */
  scrollY?: SharedValue<number>;
};

/** A rail's tiles' width, by what the section holds (`recently-added`'s are larger). */
export function homeRailSize(section: HomeSection): number {
  if (section.kind === 'albums') return section.id === 'recently-added' ? 146 : 131;
  return section.kind === 'artists' ? 110 : 131;
}

/** What a section's rail shows: its collections. */
export function homeRailItems(section: HomeSection, link: HomeListProps['link']): readonly Collection[] {
  switch (section.kind) {
    case 'albums': return section.albums.map(album => albumCollection(album, link));
    case 'artists': return section.artists.map(artist => artistCollection(artist, link));
    case 'playlists': return section.playlists.map(playlist => playlistCollection(playlist, link));
    case 'items': return section.items.flatMap(item => homeItemCollection(item, link) ?? []);
    default: return [];
  }
}

/** Where a section's "See all" leads, if anywhere. */
export function homeSeeAllPress(section: HomeSection, { link, onOpen }: Pick<HomeListProps, 'link' | 'onOpen'>, feedback: () => void): (() => void) | undefined {
  // A song row shows its first five; the rest are a page away, since Play plays them all.
  // New on this server (`recently-added`) is the server's music, all of it On this server.
  const target = homeSeeAll(section);
  if (target === 'server') return () => { feedback(); onOpen(serverMusicHref('home')); };
  return target ? () => onOpen(link(target.page, target.id)) : undefined;
}
