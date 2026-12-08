import type { CustomMixRun } from '@squirmy/contracts'
import { ArchiveRestore, Check, History } from 'lucide-react'
import { useState } from 'react'
import { errorMessage } from '@/api/errors'
import { useMixRuns } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { EmptyState, Skeleton } from '@/components/ui/feedback'
import { LoadError } from '@/components/ui/query-state'
import { formatDate, formatRelative, formatTotalDuration, plural } from '@/lib/format'

type MixRunsDialogProps = {
  mix: { id: string; name: string } | null
  onOpenChange: (open: boolean) => void
  /** Resolves once the run is the mix's songs again; a rejection says why on its row. */
  onRestore: (run: CustomMixRun) => Promise<unknown>
}

/** A custom mix's past refreshes, newest first, each of which can be brought back. */
export function MixRunsDialog({ mix, onOpenChange, onRestore }: MixRunsDialogProps) {
  return (
    <Dialog open={mix !== null} onOpenChange={onOpenChange}>
      {mix && (
        <DialogContent title="Past runs" description={`Bring back the songs of an earlier refresh of “${mix.name}”.`} className="sm:max-w-lg">
          <Runs id={mix.id} onRestore={onRestore} />
          <DialogFooter>
            <DialogClose asChild><Button variant="outline">Done</Button></DialogClose>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  )
}

type RowState = { id: string; state: 'pending' | 'done' } | { id: string; state: 'failed'; message: string }

function Runs({ id, onRestore }: { id: string; onRestore: MixRunsDialogProps['onRestore'] }) {
  const runs = useMixRuns(id)
  const [row, setRow] = useState<RowState | null>(null)
  if (runs.isPending) {
    return (
      <div aria-hidden className="flex flex-col gap-2">
        {Array.from({ length: 3 }, (_, index) => <Skeleton key={index} className="h-14" />)}
      </div>
    )
  }
  if (runs.isError) return <LoadError title="Past runs didn’t load" error={runs.error} onRetry={() => void runs.refetch()} retrying={runs.isFetching} />
  if (!runs.data.items.length) {
    return <EmptyState icon={<History />} title="No past runs yet" description="Each refresh keeps the songs it replaced here, to bring back later." className="py-8" />
  }
  const restore = async (run: CustomMixRun) => {
    setRow({ id: run.id, state: 'pending' })
    try {
      await onRestore(run)
      setRow({ id: run.id, state: 'done' })
    } catch (error) {
      setRow({ id: run.id, state: 'failed', message: errorMessage(error) })
    }
  }
  return (
    <ol aria-label="Past runs" className="-mx-2 flex max-h-[min(24rem,60dvh)] flex-col overflow-y-auto">
      {runs.data.items.map(run => {
        const state = row?.id === run.id ? row : null
        return (
          <li key={run.id} className="flex items-center gap-3 rounded-md px-2 py-2.5 hover:bg-accent/40">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium"><time dateTime={run.createdAt} title={formatDate(run.createdAt)}>{formatRelative(run.createdAt)}</time></p>
              <p className="truncate text-xs text-muted-foreground">{[plural(run.trackCount, 'song'), formatTotalDuration(run.durationMs), run.description].filter(Boolean).join(' · ')}</p>
              {state?.state === 'failed' && <p role="alert" className="mt-1 text-xs text-destructive">{state.message}</p>}
            </div>
            {state?.state === 'done'
              ? <span role="status" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground"><Check aria-hidden className="size-4 text-primary" />Restored</span>
              : (
                  <Button size="sm" variant="outline" pending={state?.state === 'pending'} disabled={row?.state === 'pending' && !state} onClick={() => void restore(run)} aria-label={`Restore the run from ${formatRelative(run.createdAt)}`}>
                    <ArchiveRestore />Restore
                  </Button>
                )}
          </li>
        )
      })}
    </ol>
  )
}
