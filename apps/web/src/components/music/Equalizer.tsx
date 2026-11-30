import { cn } from '@/lib/utils'

/**
 * Each bar's height at rest, as a share of the whole, and its own pace and start, in ms: four
 * bars bouncing out of step, as on iOS (`PlayingBars`), not one motion repeated.
 */
const bars = [
  { rest: 0.55, pace: 870, start: 0 },
  { rest: 0.9, pace: 1130, start: 420 },
  { rest: 0.4, pace: 740, start: 180 },
  { rest: 0.7, pace: 990, start: 610 },
]

/**
 * Bars that bounce for the track that is playing. They stand still at their resting heights while
 * it is paused, and under reduced motion.
 */
export function Equalizer({ playing, className }: { playing: boolean; className?: string }) {
  return (
    <span role="img" aria-label={playing ? 'Playing' : 'Paused'} className={cn('flex h-3.5 items-end gap-0.5 text-primary', className)}>
      {bars.map(bar => (
        <span
          key={bar.pace}
          data-slot="equalizer-bar"
          className={cn('h-full w-0.5 origin-bottom rounded-full bg-current', playing && 'motion-safe:equalizer-bar')}
          style={{ transform: `scaleY(${bar.rest})`, animationDuration: `${bar.pace}ms`, animationDelay: `-${bar.start}ms` }}
        />
      ))}
    </span>
  )
}
