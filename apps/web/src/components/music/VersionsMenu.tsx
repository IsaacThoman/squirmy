import { albumFormat, albumFormatChoices, canChooseAlbumFormat, canFetch, type AlbumFormatChoice } from '@squirmy/client-core'
import { queryKeys, type AlbumDetail } from '@squirmy/contracts'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AudioLines, ChevronDown, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { useApi } from '@/api/services'
import { Button } from '@/components/ui/button'
import { DropdownMenu, type MenuEntry } from '@/components/ui/menu'
import { useViewer } from '@/player/on-demand-context'
import { usePlayerControls } from '@/player/player-context'

/**
 * The unified Format control of an album page: lets the user pick Automatic (best stereo by
 * default) or any format held on the server or available on demand from acquisition providers.
 * Picking a format sets it as the album's default on every device so playback plays (and
 * fetches on demand) tracks in that format.
 */
export function VersionsMenu({ album }: {
  album: Pick<AlbumDetail, 'id' | 'title' | 'ownedVersions' | 'versionId' | 'canAcquireFormats'>
}) {
  const api = useApi()
  const queryClient = useQueryClient()
  const controls = usePlayerControls()
  const viewer = useViewer()
  const [open, setOpen] = useState(false)

  const canChoose = canChooseAlbumFormat(album, viewer)
  const canAcquire = Boolean(album.canAcquireFormats && canFetch(viewer))

  const formats = useQuery({
    queryKey: queryKeys.albumFormats(album.id),
    queryFn: () => api.acquisition.albumFormats(album.id),
    enabled: open && canAcquire,
    networkMode: 'always',
    staleTime: 30_000,
    retry: false,
  })

  if (!canChoose) return null

  const groups = albumFormatChoices(album, formats.data?.items)
  const format = albumFormat(album)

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

  const entries: MenuEntry[] = []
  groups.forEach((group, groupIndex) => {
    if (groupIndex > 0) entries.push({ kind: 'separator' })
    if (group.heading) {
      entries.push({ kind: 'label', label: group.subheading ? `${group.heading} · ${group.subheading}` : group.heading })
    }
    for (const choice of group.choices) {
      entries.push({
        label: choice.title,
        detail: choice.subtitle ? [choice.subtitle] : undefined,
        checked: choice.checked,
        onSelect: () => choose(choice),
      })
    }
  })

  if (canAcquire && (formats.isPending || (formats.isError && formats.isFetching))) {
    entries.push({ kind: 'separator' }, { kind: 'label', label: 'Checking available formats…' })
  } else if (canAcquire && formats.isError) {
    entries.push(
      { kind: 'separator' },
      {
        label: 'Couldn’t check other formats — Retry',
        icon: <RefreshCw />,
        keepOpen: true,
        onSelect: () => formats.refetch(),
      },
    )
  }

  return (
    <DropdownMenu
      open={open}
      onOpenChange={setOpen}
      align="start"
      contentClassName="w-72"
      entries={entries}
      trigger={(
        <Button variant="ghost" size="lg" className="px-3 text-muted-foreground hover:text-foreground" aria-label={`Audio format for ${album.title}`}>
          <AudioLines className="size-4" />
          {format ? format.label : 'Format'}
          <ChevronDown className="opacity-60" />
        </Button>
      )}
    />
  )
}
