import { parametricResponseDb, responseFrequencies } from '@squirmy/client-core'
import type { ParametricFilter } from '@squirmy/contracts'
import { useId } from 'react'
import { formatBand, formatGain } from './equalizer-curve'

const ticks = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]
const frequencies = responseFrequencies(96)
const x = (hz: number) => 100 * Math.log10(hz / 20) / 3

/** Keep labels and markers in screen pixels while the plot stretches with its container. */
export function EqualizerGraph({ filters, highlight }: { filters: ParametricFilter[]; highlight?: number }) {
  const gradient = useId()
  const active = highlight === undefined ? undefined : filters[highlight]
  // Include the centre of each filter so even narrow peaks meet their markers.
  const samples = [...frequencies, ...filters.filter(f => f.enabled !== false && f.frequencyHz >= 20 && f.frequencyHz <= 20000)
    .map(f => f.frequencyHz)].sort((a, b) => a - b)
  const response = parametricResponseDb(filters, samples)
  const individual = active && active.enabled !== false ? parametricResponseDb([active], samples) : null
  const peak = Math.max(12, ...response.map(Math.abs), ...(individual ?? []).map(Math.abs))
  const limit = Math.ceil((peak - 0.0001) / 6) * 6
  const y = (db: number) => 50 - 50 * db / limit
  const path = (values: number[]) => values.map((value, i) => `${i ? 'L' : 'M'}${x(samples[i]!)} ${y(value)}`).join(' ')
  const curve = path(response)
  return (
    <div className="@container py-2 pl-9 pr-2">
      <svg role="img" aria-label={`Frequency response from 20 Hz to 20 kHz, ±${limit} dB`}
        className="mb-5 h-32 w-full overflow-visible text-[10px] tabular text-muted-foreground @[24rem]:h-40">
        <defs>
          <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1" className="text-primary">
            <stop offset="0%" stopColor="currentColor" stopOpacity=".34" />
            <stop offset="50%" stopColor="currentColor" stopOpacity=".05" />
            <stop offset="100%" stopColor="currentColor" stopOpacity=".28" />
          </linearGradient>
        </defs>
        {ticks.map(hz => (
          <g key={hz}>
            <line x1={`${x(hz)}%`} x2={`${x(hz)}%`} y2="100%" stroke="currentColor" opacity=".15" />
            <text x={`${x(hz)}%`} y="100%" dy="17" fill="currentColor" textAnchor={hz === 20 ? 'start' : hz === 20000 ? 'end' : 'middle'}
              className={![20, 100, 500, 2000, 20000].includes(hz) ? 'hidden @[17rem]:block' : undefined}>{formatBand(hz)}</text>
          </g>
        ))}
        {[limit, limit / 2, 0, -limit / 2, -limit].map(db => (
          <g key={db}>
            <line y1={`${y(db)}%`} y2={`${y(db)}%`} x2="100%" stroke="currentColor" strokeDasharray={db ? undefined : '4 4'} opacity={db ? .18 : .65} />
            <text x="-6" y={`${y(db)}%`} dy=".35em" fill="currentColor" textAnchor="end">{db ? formatGain(db) : '0 dB'}</text>
          </g>
        ))}
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" overflow="visible" className="text-primary">
          <path d={`${curve} V50 H0 Z`} fill={`url(#${gradient})`} className="motion-safe:transition-[d]" />
          {individual && <path d={path(individual)} strokeDasharray="3 3" strokeWidth="1.5" className="stroke-foreground/70" vectorEffect="non-scaling-stroke" fill="none" />}
          <path d={curve} stroke="currentColor" strokeWidth="2" strokeLinejoin="round" className="motion-safe:transition-[d]" vectorEffect="non-scaling-stroke" fill="none" />
        </svg>
        {filters.map((filter, i) => {
          const index = samples.indexOf(filter.frequencyHz)
          if (filter.enabled === false || index < 0) return null
          return <circle key={i} cx={`${x(filter.frequencyHz)}%`} cy={`${y(response[index]!)}%`} r={i === highlight ? 4.5 : 3}
            className={i === highlight ? 'fill-primary stroke-background motion-safe:transition-[cy]' : 'fill-card stroke-primary motion-safe:transition-[cy]'} strokeWidth="1.5" />
        })}
      </svg>
    </div>
  )
}
