import { API_PREFIX, HISTORY_IMPORT_MAX_BYTES } from '@squirmy/contracts/runtime'
import { HistoryImportSource, type HistoryImport } from '@squirmy/contracts'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Download, FileUp } from 'lucide-react'
import { useRef, useState, type FormEvent } from 'react'
import { errorMessage } from '@/api/errors'
import { useApi } from '@/api/services'
import { Button } from '@/components/ui/button'
import { Badge, ProgressBar, Separator, Spinner } from '@/components/ui/feedback'
import { FormError, Input } from '@/components/ui/input'
import { QueryState } from '@/components/ui/query-state'
import { Row } from '@/components/ui/section'
import { Select, type SelectOption } from '@/components/ui/select'
import { plural } from '@/lib/format'

const sources = {
  listenbrainz: { name: 'ListenBrainz', accept: '.json,.jsonl,.ndjson,.listens', hint: 'Choose a JSON or JSON Lines listens file from your export.' },
  lastfm: { name: 'Last.fm', accept: '.csv', hint: 'Choose a CSV with artist, album, track and timestamp.' },
  spotify: { name: 'Spotify', accept: '.json', hint: 'Choose an extended streaming history audio JSON file.' },
}
const sourceOptions: SelectOption<HistoryImportSource>[] = HistoryImportSource.options.map(id => ({ value: id, label: sources[id].name }))

const jobsKey = ['history-imports'] as const
const pending = (job: HistoryImport) => job.status === 'queued' || job.status === 'running'

/** Settings → Listening history: import listens from another service, export them all, and the recent imports. */
export function HistoryTransfer() {
  const api = useApi()
  const cache = useQueryClient()
  const [source, setSource] = useState<HistoryImportSource>('listenbrainz')
  const [file, setFile] = useState<File>()
  const [progress, setProgress] = useState<number | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const jobs = useQuery({
    queryKey: jobsKey,
    queryFn: () => api.userdata.historyImports(),
    refetchInterval: query => query.state.data?.items.some(pending) ? 1500 : false,
    meta: { silent: true },
  })
  const upload = useMutation({
    mutationFn: (chosen: File) => api.userdata.importHistory(source, { data: chosen, name: chosen.name }, {
      onProgress: ({ loaded, total }) => setProgress(total === null ? null : loaded / total),
    }),
    onSuccess: job => {
      if (fileInput.current) fileInput.current.value = ''
      setFile(undefined)
      cache.setQueryData(jobsKey, (old: typeof jobs.data) => ({ items: [job, ...(old?.items ?? []).filter(item => item.id !== job.id)].slice(0, 10) }))
      void cache.invalidateQueries({ queryKey: jobsKey })
    },
    meta: { silent: true },
  })
  const tooLarge = (file?.size ?? 0) > HISTORY_IMPORT_MAX_BYTES
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (file && !tooLarge) {
      setProgress(null)
      upload.mutate(file)
    }
  }

  return (
    <>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Row htmlFor="history-source" label="Import history" description={`${sources[source].hint} Up to 128 MB per file. You can close Settings while the server works.`}>
          <Select id="history-source" label="Import source" className="w-40" disabled={upload.isPending} value={source} options={sourceOptions} onValueChange={next => {
            setSource(next)
            setFile(undefined)
            upload.reset()
            if (fileInput.current) fileInput.current.value = ''
          }} />
        </Row>
        <div className="flex min-w-0 items-center gap-2">
          <Input ref={fileInput} type="file" aria-label="History file" accept={sources[source].accept} disabled={upload.isPending} className="min-w-0 flex-1"
            onChange={event => { setFile(event.target.files?.[0]); upload.reset() }} />
          <Button size="sm" variant="primary" type="submit" disabled={!file || tooLarge} pending={upload.isPending}>{!upload.isPending && <FileUp />}Import</Button>
        </div>
        {upload.isPending && progress !== null && <ProgressBar value={progress} label="Uploading history" />}
        <FormError message={tooLarge ? 'Choose a file up to 128 MB.' : upload.error ? errorMessage(upload.error) : undefined} />
      </form>
      <QueryState query={jobs} loading={<Spinner label="Loading recent imports" />} errorTitle="Recent imports did not load">
        {({ items }) => items.length > 0 && <ul aria-label="Recent imports" className="divide-y rounded-lg border px-3 text-sm">
          {items.map(job => <li key={job.id} className="flex flex-wrap items-start gap-x-2.5 gap-y-1 py-2">
            <span className="font-medium">{sources[job.source].name}</span>
            <Badge tone={job.status === 'failed' ? 'danger' : job.status === 'completed' ? 'accent' : 'neutral'} className="capitalize">{job.status}</Badge>
            <span className="text-muted-foreground" role={pending(job) ? 'status' : undefined}>
              {plural(job.processed, 'row')} processed · {job.matched.toLocaleString()} matched · {job.unmatched.toLocaleString()} unmatched
              {job.duplicates > 0 && ` · ${plural(job.duplicates, 'duplicate')}`}
              {job.ignored > 0 && ` · ${job.ignored.toLocaleString()} ignored`}
            </span>
            {job.error && <p className="basis-full text-destructive">{job.error}</p>}
          </li>)}
        </ul>}
      </QueryState>
      <Separator />
      <Row label="Export history" description="Every listen, with skips and imported listens that matched nothing on this server.">
        {(['json', 'csv'] as const).map(format => <Button key={format} asChild size="sm" variant="outline">
          <a href={`${API_PREFIX}/me/history/export?format=${format}`} download><Download />{format.toUpperCase()}</a>
        </Button>)}
      </Row>
    </>
  )
}
