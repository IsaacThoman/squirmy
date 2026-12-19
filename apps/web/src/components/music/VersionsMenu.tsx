import { albumFormatChoices, canChooseAlbumFormat, canFetch, type AlbumFormatChoice } from '@squirmy/client-core'
import { queryKeys } from '@squirmy/contracts/runtime'
import type { AlbumDetail } from '@squirmy/contracts'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AudioLines, RefreshCw } from 'lucide-react'
import { useUserSettings } from '@/api/queries'
import { useApi } from '@/api/services'
import type { MenuEntry } from '@/components/ui/menu'
import { useViewer } from '@/player/on-demand-context'
import { usePlayerControls } from '@/player/player-context'

/**
 * Menu entry for choosing an album's audio format inside the album's `⋯` overflow menu.
 * Checks acquisition providers lazily once the menu opens.
 */
export function useAlbumFormatMenuEntries(
  album: Pick<AlbumDetail, 'id' | 'title' | 'ownedVersions' | 'versionId' | 'canAcquireFormats'>,
  menuOpen: boolean,
): MenuEntry[] {
  const api = useApi()
  const queryClient = useQueryClient()
  const controls = usePlayerControls()
  const viewer = useViewer()
  const settings = useUserSettings().data

  const canChoose = canChooseAlbumFormat(album, viewer)
  const canAcquire = Boolean(album.canAcquireFormats && canFetch(viewer))

  const formats = useQuery({
    queryKey: queryKeys.albumFormats(album.id),
    queryFn: () => api.acquisition.albumFormats(album.id),
    enabled: menuOpen && canAcquire,
    networkMode: 'always',
    staleTime: 30_000,
    retry: false,
  })

  if (!canChoose) return []

  const groups = albumFormatChoices(album, formats.data?.items, { audioFormats: settings?.audioFormats })

  // The menu stays open, busy, until the server has the pick and the page has the songs it lists.
  const choose = async (choice: AlbumFormatChoice) => {
    if (choice.checked) return
    await (choice.pick === null
      ? api.catalog.clearVersion('album', album.id)
      : api.catalog.pickVersion('album', album.id, choice.pick))
    controls.forgetPlayback(undefined, { reloadCurrent: true, albumId: album.id })
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.album(album.id) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.albumFormats(album.id) }),
    ])
  }

  const items: MenuEntry[] = []
  groups.forEach((group, groupIndex) => {
    if (groupIndex > 0) items.push({ kind: 'separator' })
    if (group.heading) {
      items.push({ kind: 'label', label: group.subheading ? `${group.heading} · ${group.subheading}` : group.heading })
    }
    for (const choice of group.choices) {
      items.push({
        label: choice.title,
        detail: choice.subtitle ? [choice.subtitle] : undefined,
        checked: choice.checked,
        onSelect: () => choose(choice),
      })
    }
  })

  if (canAcquire && (formats.isPending || (formats.isError && formats.isFetching))) {
    items.push({ kind: 'separator' }, { kind: 'label', label: 'Checking available formats…' })
  } else if (canAcquire && formats.isError) {
    items.push(
      { kind: 'separator' },
      {
        label: 'Couldn’t check other formats — Retry',
        icon: <RefreshCw />,
        keepOpen: true,
        onSelect: () => formats.refetch(),
      },
    )
  }

  return [{ kind: 'submenu', label: 'Audio format', icon: <AudioLines />, items }]
}
