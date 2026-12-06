import { acquirableFormatDetail, acquirableFormatLabel } from '@squirmy/client-core'
import { queryKeys, type AcquirableFormat } from '@squirmy/contracts'
import { useQuery } from '@tanstack/react-query'
import { Check, Download } from 'lucide-react'
import { useApi } from '@/api/services'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Spinner } from '@/components/ui/feedback'

type Props = {
  albumId: string
  open: boolean
  onOpenChange: (open: boolean) => void
  requesting: boolean
  onSelect: (format: AcquirableFormat) => void
}

export function AcquireFormatsDialog({ albumId, open, onOpenChange, requesting, onSelect }: Props) {
  const api = useApi()
  const formats = useQuery({
    queryKey: queryKeys.albumFormats(albumId),
    queryFn: () => api.acquisition.albumFormats(albumId),
    enabled: open,
    networkMode: 'always',
    staleTime: 30_000,
    retry: false,
  })
  const items = formats.data?.items ?? []
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Get another format">
        {formats.isPending || (formats.isError && formats.isFetching) ? (
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner label={null} className="size-4" /> Checking available formats…
          </p>
        ) : formats.isError ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p role="alert" className="text-sm text-muted-foreground">Couldn’t check available formats.</p>
            <Button variant="outline" onClick={() => void formats.refetch()}>Retry</Button>
          </div>
        ) : items.length === 0 ? (
          <p className="text-sm text-muted-foreground">No additional formats are available from your providers for this album.</p>
        ) : (
          <ul aria-label="Available formats" className="space-y-1">
            {items.map(format => (
              <li key={format.tier}>
                <Button variant="ghost" className="h-auto min-h-11 w-full justify-between whitespace-normal px-3 py-2 text-left disabled:opacity-70"
                  disabled={format.missingTrackCount === 0 || format.inFlight || requesting || formats.isFetching}
                  onClick={() => onSelect(format)}>
                  <span className="flex flex-col gap-0.5">
                    <span>{acquirableFormatLabel(format)}</span>
                    <span className="text-xs font-normal text-muted-foreground">{acquirableFormatDetail(format)}</span>
                  </span>
                  {format.inFlight ? <Spinner label={null} className="size-4" /> : format.missingTrackCount === 0 ? <Check /> : <Download />}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  )
}
