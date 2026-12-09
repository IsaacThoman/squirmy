import type { MixSchedule } from '@squirmy/contracts'

const WEEKDAYS: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
}

type LocalParts = {
  year: number
  month: number
  day: number
  weekday: number
  hour: number
  minute: number
  second: number
}

/** Validates an IANA time zone name, falling back to `'UTC'` when the runtime does not know it. */
export function resolveTimeZone(timezone: string | null | undefined): string {
  const candidate = timezone?.trim()
  if (!candidate) return 'UTC'
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate })
    return candidate
  } catch {
    return 'UTC'
  }
}

function localParts(date: Date, timeZone: string): LocalParts {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? ''
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    weekday: WEEKDAYS[get('weekday')] ?? 0,
    hour: Number(get('hour')) % 24,
    minute: Number(get('minute')),
    second: Number(get('second')),
  }
}

/** Converts a local wall-clock `(year, month, day, hour:00:00)` in `timeZone` to its UTC `Date`. */
function zonedHourToUtc(year: number, month: number, day: number, hour: number, timeZone: string): Date {
  const targetAsUtc = Date.UTC(year, month - 1, day, hour, 0, 0, 0)
  let guess = targetAsUtc
  // Iterates to converge across DST offsets (and lands cleanly after a spring-forward gap).
  for (let pass = 0; pass < 3; pass++) {
    const parts = localParts(new Date(guess), timeZone)
    const localAsUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second, 0)
    const diff = targetAsUtc - localAsUtc
    if (diff === 0) break
    guess += diff
  }
  return new Date(guess)
}

function addCalendarDays(year: number, month: number, day: number, delta: number) {
  const next = new Date(Date.UTC(year, month - 1, day + delta))
  return {
    year: next.getUTCFullYear(),
    month: next.getUTCMonth() + 1,
    day: next.getUTCDate(),
    weekday: next.getUTCDay(),
  }
}

/**
 * Computes the next scheduled refresh time strictly after `from`, honoring `schedule.timezone`
 * (falling back to UTC if invalid). Returns `null` when the cadence is `'manual'` or `paused`.
 */
export function computeNextRunAt(schedule: MixSchedule, from = new Date()): Date | null {
  if (schedule.cadence === 'manual' || schedule.paused) return null
  const tz = resolveTimeZone(schedule.timezone)
  const now = localParts(from, tz)
  const hour = Math.max(0, Math.min(23, Math.floor(schedule.hour)))
  const fromMs = from.getTime()

  if (schedule.cadence === 'daily') {
    for (let offset = 0; offset <= 2; offset++) {
      const date = addCalendarDays(now.year, now.month, now.day, offset)
      const candidate = zonedHourToUtc(date.year, date.month, date.day, hour, tz)
      if (candidate.getTime() > fromMs) return candidate
    }
    return null
  }

  if (schedule.cadence === 'weekly') {
    const days = new Set(schedule.daysOfWeek.length > 0 ? schedule.daysOfWeek : [1])
    for (let offset = 0; offset <= 8; offset++) {
      const date = addCalendarDays(now.year, now.month, now.day, offset)
      if (!days.has(date.weekday)) continue
      const candidate = zonedHourToUtc(date.year, date.month, date.day, hour, tz)
      if (candidate.getTime() > fromMs) return candidate
    }
    return null
  }

  const dom = Math.max(1, Math.min(28, Math.floor(schedule.dayOfMonth)))
  for (let monthOffset = 0; monthOffset <= 2; monthOffset++) {
    const base = new Date(Date.UTC(now.year, now.month - 1 + monthOffset, 1))
    const candidate = zonedHourToUtc(base.getUTCFullYear(), base.getUTCMonth() + 1, dom, hour, tz)
    if (candidate.getTime() > fromMs) return candidate
  }
  return null
}
