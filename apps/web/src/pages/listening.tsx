import type { ListeningPeriod } from '@squirmy/contracts'
import { Link, useSearchParams } from 'react-router'
import { useListening } from '@/api/queries'
import { Page, PageHeader } from '@/components/layout/Page'
import { Spinner } from '@/components/ui/feedback'
import { QueryState } from '@/components/ui/query-state'
import { pillClass } from '@/components/ui/tabs'
import { ListeningView } from '@/components/views/ListeningView'
import { isPlayable } from '@/lib/catalog'
import { usePageTitle } from '@/lib/document-title'
import { cn } from '@/lib/utils'
import { useViewer } from '@/player/on-demand-context'
import { usePlayerControls } from '@/player/player-context'

const periods: Record<ListeningPeriod, string> = { week: 'Last 7 days', month: 'Last 30 days', year: 'Last 12 months', all: 'All time' }
const context = { type: 'other', id: null, title: 'Your listening' } as const

/** `/listening`: the user's own top music and time listened. The period is in the address; its default is the bare one. */
export function ListeningPage() {
  usePageTitle('Your listening')
  const [params] = useSearchParams()
  const chosen = params.get('period')
  const period: ListeningPeriod = chosen && Object.hasOwn(periods, chosen) ? chosen as ListeningPeriod : 'month'
  const query = useListening(period)
  const viewer = useViewer()
  const controls = usePlayerControls()
  const songs = query.data?.tracks.flatMap(({ track }) => (track && isPlayable(track, viewer) ? [track] : [])) ?? []
  return (
    <>
      <PageHeader
        title="Your listening"
        navLabel="Period"
        nav={(Object.keys(periods) as ListeningPeriod[]).map(name => (
          <Link key={name} to={name === 'month' ? '/listening' : `/listening?period=${name}`} replace aria-current={name === period ? 'page' : undefined} className={pillClass}>{periods[name]}</Link>
        ))}
      />
      <Page>
        <QueryState query={query} errorTitle="Your listening didn’t load" loading={<div className="flex justify-center pt-24"><Spinner /></div>}>
          {stats => (
            <div inert={query.isPlaceholderData} className={cn(query.isPlaceholderData && 'opacity-60')}>
              <ListeningView key={period} stats={stats} onPlaySongs={songs.length ? () => controls.playTracks(songs, 0, context) : undefined} />
            </div>
          )}
        </QueryState>
      </Page>
    </>
  )
}
