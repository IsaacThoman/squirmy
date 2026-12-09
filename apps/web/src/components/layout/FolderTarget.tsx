import { useState, type ComponentProps } from 'react'
import { errorMessage } from '@/api/errors'
import { FormError } from '@/components/ui/input'
import { draggedMusic } from '@/lib/drag'
import { cn } from '@/lib/utils'

type FolderTargetProps = ComponentProps<'button'> & {
  folderId: string | null
  canMove: (id: string) => boolean
  onMove: (id: string, folderId: string | null) => Promise<unknown>
}

/** The same drop target works with playlist cards and with the sidebar's links. */
export function FolderTarget({ folderId, canMove, onMove, className, children, ...button }: FolderTargetProps) {
  const [over, setOver] = useState(false)
  const [failure, setFailure] = useState<string>()
  const candidate = (event: Parameters<NonNullable<ComponentProps<'button'>['onDrop']>>[0]) => {
    const drag = draggedMusic(event)
    return drag?.kind === 'collection' && drag.collection.kind === 'playlist' && canMove(drag.collection.id) ? drag.collection.id : null
  }
  return <div className="min-w-0">
    <button type="button" {...button} className={cn(className, over && 'bg-accent ring-2 ring-primary')}
      onDragOver={event => {
        if (!candidate(event)) return
        event.preventDefault()
        // Playlist drags also work as copies onto the queue and other playlists.
        event.dataTransfer.dropEffect = 'copy'
        setOver(true)
      }}
      onDragLeave={event => {
        if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setOver(false)
      }}
      onDrop={event => {
        setOver(false)
        const id = candidate(event)
        if (!id) return
        event.preventDefault()
        setFailure(undefined)
        void onMove(id, folderId).catch(error => setFailure(errorMessage(error)))
      }}>{children}</button>
    <FormError message={failure} />
  </div>
}
