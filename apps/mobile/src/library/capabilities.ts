import { searchFilters, type ApiClient, type SearchFilter } from '@squirmy/client-core';
import { useMemo } from 'react';
import { useAccount } from '../account/AccountProvider';
import type { Collection } from './collections';
import type { LibraryCategory } from './libraryView';

const allLibraryCategories: readonly LibraryCategory[] = ['Library', 'Playlists', 'Mixes', 'Albums', 'Artists', 'Songs'];

/** External server metadata exposed on `useAccount().state.server?.external`. */
export type ExternalAccountLike = {
  kind: 'subsonic' | 'jellyfin';
  canDownload: boolean;
  serverName?: string;
  extensions?: readonly string[];
};

/** External backend adapters exposed on `api?.external`. */
export type ExternalBackendLike = {
  catalog?: Partial<ApiClient['catalog']>;
  userdata?: Partial<ApiClient['userdata']>;
  radio?: Partial<ApiClient['radio']>;
};

export type LibraryCapabilities = {
  /** Signed in to an external OpenSubsonic or Jellyfin server rather than a native Squirmy server. */
  external: boolean;
  /** The external server protocol, or null for native Squirmy accounts. */
  externalKind: 'subsonic' | 'jellyfin' | null;
  /** Whether this account may start new offline downloads from the server. */
  canDownload: boolean;
  /** Server-generated mixes, custom mixes, and the Library Mixes category. */
  customMixes: boolean;
  /** Blocking and unblocking artists and songs. */
  blocks: boolean;
  /** Public share links and Squirmy web app URLs. */
  sharing: boolean;
  /** Wantlist actions for unavailable catalog items. */
  wantlist: boolean;
  /** Personal playlist folders. */
  playlistFolders: boolean;
  /** Collaborative playlist labels and added-by credits. */
  playlistCollaborators: boolean;
  /** Creating, renaming, deleting, and editing playlists. */
  playlists: boolean;
  /** Only playlist owners may reorder tracks (Subsonic overwrites the playlist atomically). */
  playlistReorderOwnerOnly: boolean;
  /** Star ratings (1-5 stars). Native follows user settings; Subsonic supports ratings; Jellyfin does not. */
  ratings: boolean;
  /** Album format/edition picker and track version switching. */
  formatPicker: boolean;
  /** Audio analysis (tempo, key, moods) in Track info. */
  sonicAnalysis: boolean;
  /** Apple Watch downloads and companion actions. */
  watch: boolean;
  /** Similar songs mixes per seed type. */
  similarTrack: boolean;
  similarAlbum: boolean;
  similarArtist: boolean;
  /** Saving a mix snapshot as a static playlist. */
  mixSnapshot: boolean;
  /** Saving a mix to the library with the heart. */
  saveMix: boolean;
  /** Recommended albums on genre pages. */
  genreRecommendations: boolean;
  /** Library pins (`Pin to top` / `Unpin`). */
  pins: boolean;
};

const nativeCapabilities: LibraryCapabilities = {
  external: false,
  externalKind: null,
  canDownload: true,
  customMixes: true,
  blocks: true,
  sharing: true,
  wantlist: true,
  playlistFolders: true,
  playlistCollaborators: true,
  playlists: true,
  playlistReorderOwnerOnly: false,
  ratings: true,
  formatPicker: true,
  sonicAnalysis: true,
  watch: true,
  similarTrack: true,
  similarAlbum: true,
  similarArtist: true,
  mixSnapshot: true,
  saveMix: true,
  genreRecommendations: true,
  pins: true,
};

/**
 * Derives UI and menu capabilities for the signed-in server. Native Squirmy accounts get the
 * full feature set; external accounts gate native-only features and check optional backend methods.
 */
export function capabilitiesFor(
  external: ExternalAccountLike | undefined,
  backend?: ExternalBackendLike | undefined,
): LibraryCapabilities {
  if (!external) return nativeCapabilities;
  return {
    external: true,
    externalKind: external.kind,
    canDownload: external.canDownload,
    customMixes: false,
    blocks: false,
    sharing: false,
    wantlist: false,
    playlistFolders: false,
    playlistCollaborators: false,
    playlists: backend ? typeof backend.userdata?.createPlaylist === 'function' : true,
    playlistReorderOwnerOnly: external.kind === 'subsonic',
    ratings: external.kind === 'subsonic' && (!backend || typeof backend.userdata?.rate === 'function'),
    formatPicker: false,
    sonicAnalysis: backend ? typeof backend.catalog?.sonic === 'function' : external.kind === 'subsonic',
    watch: false,
    similarTrack: backend ? typeof backend.radio?.trackMix === 'function' : true,
    similarAlbum: backend ? typeof backend.radio?.albumMix === 'function' : true,
    similarArtist: backend ? typeof backend.radio?.artistMix === 'function' : true,
    mixSnapshot: backend ? typeof backend.radio?.snapshotMix === 'function' : false,
    saveMix: false,
    genreRecommendations: backend ? typeof backend.catalog?.genreRecommendations === 'function' : external.kind === 'jellyfin',
    pins: true,
  };
}

/** Library categories shown in the title menu / Android filter chips. */
export function visibleLibraryCategories(capabilities: Pick<LibraryCapabilities, 'customMixes'>): readonly LibraryCategory[] {
  return capabilities.customMixes ? allLibraryCategories : allLibraryCategories.filter(category => category !== 'Mixes');
}

const basicSearchFilters = searchFilters.filter(filter => filter !== 'lyrics' && filter !== 'credits');
const wordSearchFilters = ['lyrics', 'credits'] as const satisfies readonly SearchFilter[];

/** Search scopes available for this server. External servers omit native lyrics and credits search. */
export function visibleSearchFilters(capabilities: Pick<LibraryCapabilities, 'external'>): readonly SearchFilter[] {
  return capabilities.external ? basicSearchFilters : searchFilters;
}

export type SearchSection = { title?: string; options: readonly SearchFilter[] };

const nativeSearchSections: readonly SearchSection[] = [
  { options: basicSearchFilters },
  { title: 'Words in songs', options: wordSearchFilters },
];
const nativeSearchScopes: readonly SearchSection[] = [
  { options: basicSearchFilters },
  { title: 'Words in Songs', options: wordSearchFilters },
];
const externalSearchSections: readonly SearchSection[] = [{ options: basicSearchFilters }];

export function visibleSearchSections(capabilities: Pick<LibraryCapabilities, 'external'>, { titleCase = false }: { titleCase?: boolean } = {}): readonly SearchSection[] {
  if (capabilities.external) return externalSearchSections;
  return titleCase ? nativeSearchScopes : nativeSearchSections;
}

/**
 * Deduplicates collections across paged responses (keeping the first occurrence so pinned or
 * earlier entries win when a server's list shifts between pages).
 */
export function uniqueCollections(items: readonly Collection[]): Collection[] {
  const seen = new Set<string>();
  const unique: Collection[] = [];
  for (const item of items) {
    const id = `${item.kind}:${item.key}`;
    if (seen.has(id)) continue;
    seen.add(id);
    unique.push(item);
  }
  return unique;
}

/**
 * Lifts pinned collections ahead of unpinned ones in stable order. Needed when combining pages
 * from an external server that sorts pins per page rather than across the whole library.
 */
export function liftPinnedCollections(items: readonly Collection[]): Collection[] {
  let seenUnpinned = false;
  let needsLift = false;
  for (const item of items) {
    if (item.pinned) {
      if (seenUnpinned) {
        needsLift = true;
        break;
      }
    } else {
      seenUnpinned = true;
    }
  }
  if (!needsLift) return items as Collection[];
  const pinned: Collection[] = [];
  const rest: Collection[] = [];
  for (const item of items) (item.pinned ? pinned : rest).push(item);
  return [...pinned, ...rest];
}

/** Capabilities of the currently signed-in server. */
export function useCapabilities(): LibraryCapabilities {
  const { state, api } = useAccount();
  const external = state.status === 'signedIn' ? state.server.external : undefined;
  const backend = api?.external;
  return useMemo(() => capabilitiesFor(external, backend), [backend, external]);
}
