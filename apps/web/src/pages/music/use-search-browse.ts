import type { MixDiscoverResponse, MixPresetCategory } from '@squirmy/contracts'
import { useMemo } from 'react'
import { useArtistRecommendations, useDiscoverMixes, useGenres, useHome } from '@/api/queries'
import { useIsExternal } from '@/auth/external'
import type { BrowseLink, SearchBrowseProps } from '@/components/views/SearchBrowse'
import { mixPath } from '@/lib/mix-recipe'
import { usePlayCollections } from '@/player/use-play-collections'

/** The mixes of one kind, the listener's likeliest first, as plain names: "Chill", not "Chill Mix", under a heading that says what they are. */
function mixLinks(data: MixDiscoverResponse | undefined, category: MixPresetCategory): BrowseLink[] {
  const items = data?.sections.find(section => section.category === category)?.items ?? []
  return items.map(mix => ({ name: mix.name.replace(/ Mix$/, ''), href: mixPath(mix) }))
}

/**
 * What Search offers before anything is typed. Each part has its own request and shows when
 * it arrives; one that fails or has nothing is left out. New releases are read from Home's
 * answer and mixes from the Library's, so both are usually loaded already.
 */
export function useSearchBrowse(enabled: boolean): SearchBrowseProps {
  const native = !useIsExternal() && enabled
  const { playAlbum } = usePlayCollections()
  const home = useHome(native)
  const discover = useDiscoverMixes(native)
  const genres = useGenres(enabled)
  const artists = useArtistRecommendations(native)
  const settled = !genres.isPending && (!native || (!home.isPending && !discover.isPending))

  return useMemo(() => {
    const releases = home.data?.sections.find(section => section.id === 'new-releases')
    // Mixes are listed even on a server with no music, where they cannot be made. Home is empty until
    // there is music on the server or something was played.
    const mixes = home.data?.sections.length ? discover.data : undefined
    const own = [...(genres.data?.items ?? [])].sort((a, b) => b.albumCount - a.albumCount).map(({ name }) => ({ name, href: `/search/genre/${encodeURIComponent(name)}` }))
    return {
      releases: releases?.kind === 'albums' ? releases.albums : [],
      moods: mixLinks(mixes, 'mood'),
      decades: mixLinks(mixes, 'decade'),
      // Someone who saved nothing has no genres of their own: theirs are the server's, as mixes.
      genres: own.length || genres.isPending ? own : mixLinks(mixes, 'genre'),
      artists: artists.data ?? [],
      settled,
      onPlayAlbum: album => void playAlbum(album),
    }
  }, [home.data, discover.data, genres.data, genres.isPending, artists.data, settled, playAlbum])
}
