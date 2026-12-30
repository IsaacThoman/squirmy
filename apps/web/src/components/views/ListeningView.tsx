import type { Artwork, Listening } from '@squirmy/contracts'
import { ChartNoAxesColumn, Play } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { Cover } from '@/components/music/Cover'
import { SectionHeader } from '@/components/music/SectionHeader'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/feedback'
import { formatTotalDuration, plural } from '@/lib/format'
import { cn } from '@/lib/utils'

type Slot = Listening['timeline'][number]

const hour = 3_600_000
const listened = (ms: number) => (ms > 0 ? formatTotalDuration(ms) : '0 min')

/** A calendar date as written, not moved by the browser's zone. */
const formatSlot = (date: string, options: Intl.DateTimeFormatOptions) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en', { ...options, timeZone: 'UTC' })
const slotName: Record<Listening['unit'], Intl.DateTimeFormatOptions> = {
  day: { weekday: 'short', month: 'short', day: 'numeric' },
  month: { month: 'long', year: 'numeric' },
  year: { year: 'numeric' },
}

function tickLabel(date: string, unit: Listening['unit'], count: number) {
  if (unit === 'year') return date.slice(0, 4)
  if (unit === 'month') return `${formatSlot(date, { month: 'short' })}${count > 12 ? ` ’${date.slice(2, 4)}` : ''}`
  return formatSlot(date, count > 7 ? { month: 'short', day: 'numeric' } : { weekday: 'short' })
}

/** The axis top: the next whole step over the longest bar, so its label is a round number. */
function axisTop(max: number) {
  const steps = [0.25, 0.5, 1, 2, 3, 4, 6, 8, 10, 15, 20, 30, 40, 60, 80, 100, 150, 200, 300, 400, 600, 800, 1000]
  const hours = max / hour
  return (steps.find(step => step >= hours) ?? Math.ceil(hours / 500) * 500) * hour
}

/** Time listened per day, month or year. The bar pointed at, or tapped, is read out above; a table says it all to a screen reader. */
function Timeline({ stats }: { stats: Listening }) {
  const [active, setActive] = useState<string | null>(null)
  const { timeline, unit } = stats
  const slot = timeline.find(({ date }) => date === active)
  const shown: Pick<Slot, 'plays' | 'msPlayed'> = slot ?? stats
  const top = axisTop(Math.max(...timeline.map(({ msPlayed }) => msPlayed)))
  // At most seven labels, counted back from the newest so today or this month always has one.
  const every = Math.ceil(timeline.length / 7)
  return (
    <section aria-label="Listening over time">
      <p className="flex flex-wrap items-baseline gap-x-2">
        <span className="text-2xl font-semibold tracking-tight tabular">{listened(shown.msPlayed)}</span>
        <span className="text-sm text-muted-foreground tabular">{plural(shown.plays, 'play')}{slot && ` · ${formatSlot(slot.date, slotName[unit])}`}</span>
      </p>
      <div aria-hidden className="mt-4 flex gap-2">
        <div className="relative min-w-0 flex-1">
          <div className="absolute inset-x-0 top-0 h-36 border-y"><div className="absolute inset-x-0 top-1/2 border-t border-border/60" /></div>
          <div className="relative flex h-36" onPointerLeave={() => setActive(null)}>
            {timeline.map(({ date, msPlayed }) => (
              <div key={date} data-date={date} onPointerEnter={() => setActive(date)} onPointerDown={() => setActive(date)} className="flex min-w-0 flex-1 items-end justify-center px-px">
                <div
                  className={cn('w-full max-w-10 rounded-t-[4px] bg-primary transition-opacity', active && active !== date && 'opacity-45')}
                  style={{ height: `${msPlayed / top * 100}%`, minHeight: msPlayed > 0 ? 2 : 0 }}
                />
              </div>
            ))}
          </div>
          <div className="mt-1.5 flex h-4 text-[11px] text-muted-foreground">
            {timeline.map(({ date }, index) => (
              <div key={date} className="flex min-w-0 flex-1 justify-center">
                {(timeline.length - 1 - index) % every === 0 && <span className="whitespace-nowrap tabular">{tickLabel(date, unit, timeline.length)}</span>}
              </div>
            ))}
          </div>
        </div>
        <div className="flex h-36 shrink-0 flex-col justify-between text-[11px] leading-none text-muted-foreground tabular">
          <span>{formatTotalDuration(top)}</span><span>{formatTotalDuration(top / 2)}</span><span>0</span>
        </div>
      </div>
      <table className="sr-only">
        <caption>Time listened by {unit}</caption>
        <thead><tr><th scope="col">{unit}</th><th scope="col">Time listened</th><th scope="col">Plays</th></tr></thead>
        <tbody>{timeline.map(({ date, msPlayed, plays }) => <tr key={date}><th scope="row">{formatSlot(date, slotName[unit])}</th><td>{listened(msPlayed)}</td><td>{plays}</td></tr>)}</tbody>
      </table>
    </section>
  )
}

function Ranking({ id, title, action, children }: { id: string; title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="min-w-0">
      <SectionHeader id={id} title={title} action={action} className="mb-1" />
      <ol aria-labelledby={id}>{children}</ol>
    </section>
  )
}

function Ranked({ rank, name, credit, to, plays, artwork, round }: {
  rank: number; name: string; credit?: string | null; to?: string; plays: number; artwork: Artwork | null; round?: boolean
}) {
  const row = (
    <>
      <span className="w-5 shrink-0 text-right text-xs text-muted-foreground tabular">{rank}</span>
      <Cover artwork={artwork} size={96} round={round} className="size-10" />
      <span className="min-w-0 flex-1">
        <span dir="auto" className="block truncate text-sm font-medium">{name}</span>
        {credit && <span dir="auto" className="block truncate text-xs text-muted-foreground">{credit}</span>}
      </span>
      <span className="shrink-0 text-xs text-muted-foreground tabular">{plural(plays, 'play')}</span>
    </>
  )
  const className = '-mx-2 flex min-h-13 items-center gap-3 rounded-md px-2 py-1.5'
  return (
    <li>
      {to
        ? <Link to={to} className={cn(className, 'outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring')}>{row}</Link>
        : <div className={className}>{row}</div>}
    </li>
  )
}

/** What the user played in a period: the time over it, and their most played artists, albums and songs. */
export function ListeningView({ stats, onPlaySongs }: { stats: Listening; onPlaySongs?: () => void }) {
  if (stats.plays === 0) return <EmptyState icon={<ChartNoAxesColumn />} title="Nothing played in this time" headingLevel={2} />
  return (
    <div className="flex flex-col gap-8">
      <Timeline stats={stats} />
      <div className="grid gap-x-10 gap-y-7 lg:grid-cols-3">
        <Ranking id="top-artists" title="Artists">
          {stats.artists.map(({ key, name, plays, artist }, index) => (
            <Ranked key={key} rank={index + 1} name={name} plays={plays} to={artist ? `/artist/${artist.id}` : undefined} artwork={artist?.image ?? null} round />
          ))}
        </Ranking>
        <Ranking id="top-albums" title="Albums">
          {stats.albums.map(({ key, name, credit, plays, album }, index) => (
            <Ranked key={key} rank={index + 1} name={name} credit={credit} plays={plays} to={album ? `/album/${album.id}` : undefined} artwork={album?.artwork ?? null} />
          ))}
        </Ranking>
        <Ranking id="top-songs" title="Songs" action={onPlaySongs && <Button variant="ghost" size="sm" onClick={onPlaySongs}><Play />Play</Button>}>
          {stats.tracks.map(({ key, name, credit, plays, track }, index) => (
            <Ranked key={key} rank={index + 1} name={name} credit={credit} plays={plays} to={track?.album ? `/album/${track.album.id}` : undefined} artwork={track?.album?.artwork ?? null} />
          ))}
        </Ranking>
      </div>
    </div>
  )
}
