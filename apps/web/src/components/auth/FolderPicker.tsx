import type { DirectoryListing } from '@squirmy/contracts'
import { ArrowUp, ChevronRight, Folder, FolderOpen } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/feedback'
import { IconButton } from '@/components/ui/icon-button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { cn } from '@/lib/utils'

type FolderPickerProps = {
  /** The folder asked for, shown in the path field even when it cannot be listed. */
  path: string | undefined
  /** Its contents. Undefined while loading or after an error. */
  listing: DirectoryListing | undefined
  error?: string
  onBrowse: (path: string) => void
  /** Synchronously mirrors edits typed into the path input so form submits never race blur. */
  onPathChange?: (path: string | null) => void
  /** Opens a native OS folder picker when running locally against the desktop tray app. */
  onPickNative?: () => Promise<void> | void
  pickingNative?: boolean
  /** True while checking whether the desktop native picker is available; reserves button space. */
  checkingNative?: boolean
  /** Height override for the scrollable directory list (defaults to `h-48`). */
  listClassName?: string
}

/** Browses the server's directories. The folder on screen is the selection. */
export function FolderPicker({ path, listing, error, onBrowse, onPathChange, onPickNative, pickingNative, checkingNative, listClassName }: FolderPickerProps) {
  const [draft, setDraft] = useState<{ base: string | undefined; value: string } | null>(null)
  const typed = draft && draft.base === path ? draft.value : null
  // A path longer than the field keeps its end in sight: the last folders are what tell paths apart.
  const field = useRef<HTMLInputElement>(null)
  const showEnd = () => {
    const input = field.current
    if (input && input !== document.activeElement) input.scrollLeft = input.scrollWidth
  }
  useLayoutEffect(showEnd, [path, typed])
  const browseTo = (next: string) => {
    setDraft(null)
    onPathChange?.(null)
    onBrowse(next)
  }
  const go = () => {
    const next = typed?.trim()
    setDraft(null)
    onPathChange?.(null)
    if (next && next !== path) onBrowse(next)
  }
  return (
    <div className="overflow-hidden rounded-lg border">
      <div className="flex items-center gap-1 border-b bg-muted/40 p-1">
        <IconButton label="Parent folder" size="sm" disabled={!listing?.parent} onClick={() => listing?.parent && browseTo(listing.parent)}><ArrowUp /></IconButton>
        <input
          ref={field}
          aria-label="Folder path"
          value={typed ?? path ?? ''}
          onChange={event => {
            const next = event.target.value
            setDraft({ base: path, value: next })
            onPathChange?.(next)
          }}
          onKeyDown={event => {
            if (event.key !== 'Enter') return
            event.preventDefault()
            go()
          }}
          onBlur={event => {
            const related = event.relatedTarget as Element | null
            const toSubmit = Boolean(related?.closest('button[type="submit"]'))
            if (toSubmit && onPathChange) {
              // Keep the typed path committed without triggering a listing re-fetch that could
              // race or swallow the submit button click.
              if (typed !== null) onPathChange(typed.trim())
            } else {
              go()
            }
            requestAnimationFrame(showEnd)
          }}
          spellCheck={false}
          autoCapitalize="none"
          className="h-8 min-w-0 flex-1 rounded-md bg-transparent px-2 font-mono text-base text-foreground outline-none focus-visible:bg-background focus-visible:ring-2 focus-visible:ring-ring md:text-xs"
        />
        {onPickNative ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="shrink-0"
            pending={pickingNative}
            onClick={() => {
              setDraft(null)
              onPathChange?.(null)
              void onPickNative()
            }}
          >
            <FolderOpen />
            Choose folder…
          </Button>
        ) : checkingNative ? (
          <Skeleton aria-hidden className="h-8 w-34 shrink-0 rounded-md" />
        ) : null}
      </div>
      <ScrollArea className={cn('h-48', listClassName)}>
        {error && <p role="alert" className="px-3 py-2.5 text-sm text-destructive">{error}</p>}
        {!error && !listing && (
          <div className="flex flex-col gap-3 px-3.5 py-3">{[0, 1, 2, 3].map(index => <Skeleton key={index} className="h-4" style={{ width: `${[45, 60, 35, 50][index]}%` }} />)}</div>
        )}
        {!error && listing?.directories.length === 0 && <p className="px-3 py-2.5 text-sm text-muted-foreground">No folders inside this one.</p>}
        {!error && listing && listing.directories.length > 0 && (
          <ul className="p-1">
            {listing.directories.map(directory => (
              <li key={directory.path}>
                <button
                  type="button"
                  onClick={() => browseTo(directory.path)}
                  className="flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-sm outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring pointer-coarse:h-11"
                >
                  <Folder aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{directory.name}</span>
                  <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground/60" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </ScrollArea>
    </div>
  )
}
