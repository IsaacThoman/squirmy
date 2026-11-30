import { releaseSubtitle } from '@squirmy/client-core';
import type { AlbumSummary } from '@squirmy/contracts';
import type { Href } from 'expo-router';
import { appearsOnKey } from '../data/artists';
import { besideArtist } from './collectionMenu';
import { albumCollection } from './collections';
import type { Page } from './links';

/**
 * A release tile on an artist's pages, on the phone and the TV: its year and type, or for
 * another artist's release its year and who made it (web says both too). The year leads, so a
 * long credit cut short does not take it. Its menu names only the album's other artists. A
 * blocked artist's releases are all gray.
 */
export function releaseTile(album: AlbumSummary, group: string, link: (page: Page, id: string) => Href, artistId: string, blocked = false) {
  const subtitle = group === appearsOnKey ? [album.year, album.artistCredit].filter(Boolean).join(' · ') : releaseSubtitle(album);
  const item = besideArtist(albumCollection(album, link, subtitle), artistId);
  return blocked ? { ...item, dim: true } : item;
}
