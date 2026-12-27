import { PLAYLIST_NAME_MAX_LENGTH } from '@squirmy/contracts/runtime'
import type { JamPlaylist, TrackSummary } from '@squirmy/contracts'
import { useInfiniteQuery } from '@tanstack/react-query'
import { ChevronLeft, Plus } from 'lucide-react'
import { useState } from 'react'
import { errorMessage, errorsFromApi, type FormErrors } from '@/api/errors'
import { PlaylistCover } from '@/components/music/CollectionArt'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogForm } from '@/components/ui/dialog'
import { EmptyState, Spinner } from '@/components/ui/feedback'
import { Field, FormError, Input } from '@/components/ui/input'
import { LoadError, QueryState } from '@/components/ui/query-state'
import { plural } from '@/lib/format'
import type { HostLibrary } from './actions'

type PickerProps = {
  library: HostLibrary
  edit: NonNullable<HostLibrary['edit']>
  tracks: TrackSummary[]
  close: () => void
}

/** Keep creation separate from adding songs. A failed second step can be retried
 * without making another playlist, and guests never choose account visibility. */
export function PlaylistPicker({ library, edit, tracks, close }: PickerProps) {
  const [creating, setCreating] = useState(!tracks.length)
  const [created, setCreated] = useState<JamPlaylist>()
  const [adding, setAdding] = useState<string>()
  const [error, setError] = useState<string>()
  const [name, setName] = useState('')
  const [formErrors, setFormErrors] = useState<FormErrors>({})
  const [saving, setSaving] = useState(false)
  const lists = useInfiniteQuery({
    queryKey: ['guest-library', 'playlists'],
    queryFn: ({ pageParam, signal }) => library.read.playlists({ cursor: pageParam, signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.nextCursor,
    enabled: !creating,
  })
  const add = async (id: string) => {
    const refs = tracks.map(track => ({ trackId: track.id, albumId: track.album?.id ?? null }))
    await edit.change(editor => editor.add(id, refs))
    close()
  }
  const savePlaylist = async () => {
    const trimmed = name.trim()
    if (trimmed.length < 1) {
      setFormErrors({ name: 'Required' })
      return
    }
    if (trimmed.length > PLAYLIST_NAME_MAX_LENGTH) {
      setFormErrors({ name: `At most ${PLAYLIST_NAME_MAX_LENGTH} characters` })
      return
    }
    setFormErrors({})
    setSaving(true)
    try {
      const playlist = created ?? await edit.change(editor => editor.create(trimmed))
      if (!tracks.length) return close()
      setCreated(playlist)
      await add(playlist.id)
    } catch (err) {
      setFormErrors(errorsFromApi(err))
    } finally {
      setSaving(false)
    }
  }
  const pick = async (id: string) => {
    setError(undefined)
    setAdding(id)
    try {
      await add(id)
    } catch (error) {
      setError(errorMessage(error))
      setAdding(undefined)
    }
  }
  const target = tracks.length === 1 ? tracks[0].title : plural(tracks.length, 'song')
  return (
    <Dialog open onOpenChange={open => { if (!open) close() }}>
      {creating ? (
        <DialogContent title="New playlist" description={created && !saving
          ? `“${created.name}” was created. Try adding the songs again.`
          : `This creates a private playlist in ${library.host}’s library.`}>
          <DialogForm onSubmit={() => void savePlaylist()} errors={formErrors} pending={saving}
            submitLabel={created && !saving ? 'Retry adding songs' : tracks.length ? 'Create and add' : 'Create'} disabled={!name.trim()}
            cancel={tracks.length && !created
              ? <Button variant="ghost" disabled={saving} onClick={() => setCreating(false)}><ChevronLeft />Back</Button>
              : undefined}>
            <Field label="Name" htmlFor="guest-playlist" error={formErrors.name}>
              <Input autoFocus id="guest-playlist" value={name} maxLength={PLAYLIST_NAME_MAX_LENGTH} placeholder="Late night drive"
                disabled={Boolean(created) || saving} onChange={event => setName(event.target.value)} />
            </Field>
          </DialogForm>
        </DialogContent>
      ) : (
        <DialogContent title="Add to playlist" description={`Add ${target} to one of ${library.host}’s playlists.`}>
          <Button disabled={Boolean(adding)} onClick={() => setCreating(true)}><Plus />New playlist</Button>
          <FormError message={error} />
          <QueryState query={lists} loading={<Spinner className="mx-auto" />} errorTitle="Couldn’t load playlists">
            {data => {
              const choices = data.pages.flatMap(page => page.items.filter(item => item.editable))
              return (
                <div className="min-h-0 overflow-y-auto overscroll-contain">
                  {choices.map(item => (
                    <button key={item.id} type="button" disabled={Boolean(adding)} onClick={() => void pick(item.id)}
                      className="flex w-full items-center gap-3 rounded-md p-2 text-left hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                      <PlaylistCover name={item.name} artworks={item.artworks} size={96} className="size-10 rounded-cover-sm" />
                      <span className="min-w-0 flex-1">
                        <span dir="auto" className="block truncate text-sm font-medium">{item.name}</span>
                        <span className="block text-xs text-muted-foreground">{plural(item.trackCount, 'song')}</span>
                      </span>
                      {adding === item.id && <Spinner label="Adding" />}
                    </button>
                  ))}
                  {lists.isFetchNextPageError
                    ? <LoadError title="More playlists didn’t load" onRetry={() => void lists.fetchNextPage()} />
                    : lists.hasNextPage
                      ? <Button className="mx-auto my-3 flex" pending={lists.isFetchingNextPage} onClick={() => void lists.fetchNextPage()}>Show more</Button>
                      : !choices.length && <EmptyState icon={<Plus />} title="No editable playlists yet" description="Make a new playlist to add these songs." />}
                </div>
              )
            }}
          </QueryState>
        </DialogContent>
      )}
    </Dialog>
  )
}
