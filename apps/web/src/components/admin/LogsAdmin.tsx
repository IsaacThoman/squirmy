import { hostDiagnosticsUrl } from '@squirmy/client-core'
import { queryKeys } from '@squirmy/contracts/runtime'
import type { HostLogSource } from '@squirmy/contracts'
import { useQuery } from '@tanstack/react-query'
import { Download, RefreshCw, ScrollText } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useApi } from '@/api/services'
import { useSetupStatus } from '@/auth/session'
import { Button } from '@/components/ui/button'
import { EmptyState, Skeleton } from '@/components/ui/feedback'
import { loadFailure } from '@/components/ui/load-failure'
import { Switch } from '@/components/ui/switch'
import { pillClass } from '@/components/ui/tabs'
import { cn } from '@/lib/utils'
import { AdminHeader } from './AdminLayout'
import { cardClass } from './Panel'

type LogFilter = HostLogSource | 'providers' | `adapter:${string}`

const builtinSources: { value: HostLogSource; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'tray', label: 'Tray' },
  { value: 'server', label: 'Server' },
  { value: 'postgres', label: 'Postgres' },
  { value: 'relay', label: 'Relay' },
]

const builtinSet = new Set<string>(builtinSources.map(entry => entry.value))

const sourceColors: Record<string, string> = {
  tray: 'text-sky-600 dark:text-sky-400',
  server: 'text-emerald-600 dark:text-emerald-400',
  postgres: 'text-violet-600 dark:text-violet-400',
  relay: 'text-amber-600 dark:text-amber-400',
}

function sourceColor(source: string): string {
  if (source in sourceColors) return sourceColors[source]!
  if (source.startsWith('adapter:')) return 'text-fuchsia-600 dark:text-fuchsia-400'
  return 'text-muted-foreground'
}

const LOGS_POLL_MS = 3000

export function LogsAdmin() {
  const api = useApi()
  const setup = useSetupStatus()
  const supervised = setup.data?.supervised

  const [source, setSource] = useState<LogFilter>('all')
  const [knownAdapters, setKnownAdapters] = useState<string[]>([])
  const [autoRefresh, setAutoRefresh] = useState(false)
  const [autoScroll, setAutoScroll] = useState(true)
  const logBoxRef = useRef<HTMLDivElement>(null)

  // Managed provider logs (`adapter:<name>`) come through the `all` feed and are filtered locally
  // so `HostLogsQuery` stays within its built-in server enum.
  const querySource: HostLogSource = builtinSet.has(source) ? (source as HostLogSource) : 'all'

  const logs = useQuery({
    queryKey: [...queryKeys.admin(), 'host', 'logs', querySource],
    queryFn: () => api.admin.hostLogs({ source: querySource, limit: 500 }),
    enabled: supervised === true,
    refetchInterval: autoRefresh ? LOGS_POLL_MS : false,
  })

  const rawItems = logs.data?.items

  // Remember discovered `adapter:*` sources across built-in tab switches so their filter chips stay put.
  if (rawItems) {
    const discovered = rawItems
      .map(entry => entry.source)
      .filter(entry => entry.startsWith('adapter:'))
    if (discovered.some(adapter => !knownAdapters.includes(adapter))) {
      setKnownAdapters([...new Set([...knownAdapters, ...discovered])].sort((a, b) => a.localeCompare(b)))
    }
  }

  const items = useMemo(() => {
    if (!rawItems) return undefined
    if (source === 'providers') return rawItems.filter(entry => entry.source.startsWith('adapter:'))
    if (source.startsWith('adapter:')) return rawItems.filter(entry => entry.source === source)
    return rawItems
  }, [rawItems, source])

  const filterOptions = useMemo<{ value: LogFilter; label: string }[]>(() => {
    const adapterOptions = knownAdapters.map(adapter => ({ value: adapter as LogFilter, label: adapter }))
    if (knownAdapters.length > 1) {
      return [...builtinSources, { value: 'providers', label: 'Providers' }, ...adapterOptions]
    }
    return [...builtinSources, ...adapterOptions]
  }, [knownAdapters])

  useEffect(() => {
    if (!autoScroll || !logBoxRef.current) return
    logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight
  }, [items, autoScroll])

  if (setup.data && !supervised) {
    return (
      <div>
        <AdminHeader title="Logs & diagnostics" description="Inspect desktop supervisor, server, database, and relay logs." />
        <EmptyState
          className={cardClass}
          icon={<ScrollText />}
          title="Desktop tray app only"
          description="Live supervisor and embedded database logs are available when running the Squirmy desktop tray app."
        />
      </div>
    )
  }

  const failure = loadFailure(logs, 'Logs did not load')

  return (
    <div>
      <AdminHeader
        title="Logs & diagnostics"
        description="Inspect recent output from the desktop tray supervisor, Squirmy server, embedded Postgres, relay client, and managed providers."
      >
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex h-8 items-center gap-2 rounded-md border bg-background px-2.5 text-xs font-medium text-foreground">
            <span>Auto-refresh</span>
            <Switch aria-label="Auto-refresh" checked={autoRefresh} onCheckedChange={setAutoRefresh} />
          </label>
          <Button
            size="sm"
            variant="outline"
            pending={logs.isFetching && !logs.isLoading}
            onClick={() => void logs.refetch()}
          >
            <RefreshCw />
            Refresh
          </Button>
          <Button asChild size="sm" variant="outline">
            <a href={hostDiagnosticsUrl('')} download>
              <Download />
              Download diagnostics
            </a>
          </Button>
        </div>
      </AdminHeader>

      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div role="group" aria-label="Log source" className="flex flex-wrap items-center gap-1">
            {filterOptions.map(option => (
              <button
                key={option.value}
                type="button"
                aria-pressed={source === option.value}
                data-state={source === option.value ? 'active' : undefined}
                onClick={() => setSource(option.value)}
                className={pillClass}
              >
                {option.label}
              </button>
            ))}
          </div>

          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-muted-foreground select-none">
            <input
              type="checkbox"
              checked={autoScroll}
              onChange={event => setAutoScroll(event.target.checked)}
              className="size-3.5 rounded border-input accent-primary"
            />
            Auto-scroll
          </label>
        </div>

        {!items && (failure ?? <Skeleton className="h-80 w-full rounded-xl" />)}

        {items && (
          <div
            ref={logBoxRef}
            role="log"
            aria-label="Host log output"
            className="max-h-[540px] min-h-60 overflow-auto rounded-xl border bg-muted/40 p-4 font-mono text-xs leading-relaxed"
          >
            {items.length === 0 ? (
              <p className="text-muted-foreground">No log entries for this source yet.</p>
            ) : (
              <ul className="space-y-1">
                {items.map((entry, index) => (
                  <li key={`${entry.timestamp}-${entry.source}-${index}`} className="flex items-start gap-2">
                    <span className="shrink-0 tabular text-muted-foreground/75">{entry.timestamp}</span>
                    <span className={cn('shrink-0 font-semibold', sourceColor(entry.source))}>
                      [{entry.source}]
                    </span>
                    <span className="min-w-0 flex-1 whitespace-pre-wrap break-all text-foreground">{entry.line}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
