import type { HostLogEntry } from '@squirmy/contracts'
import { getConfig } from '../../config.js'

const MAX_ENTRIES = 2000
const MAX_LENGTH = 8000

const entries: { at: number; text: string }[] = []
let next = 0
let release: (() => void) | null = null

function record(chunk: unknown) {
  const text = (typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('utf8')).trimEnd()
  if (!text) return
  entries[next] = { at: Date.now(), text: text.slice(0, MAX_LENGTH) }
  next = (next + 1) % MAX_ENTRIES
}

/**
 * Keeps the last lines this process prints, for Admin → Logs. Everything still goes to the
 * container's log as before. In memory only: a restart starts over.
 */
export function captureLogs(): void {
  if (release) return
  const streams = [process.stdout, process.stderr]
  const originals = streams.map(stream => stream.write)
  streams.forEach((stream, index) => {
    const write = originals[index]!
    stream.write = function (this: typeof stream, ...args: unknown[]) {
      record(args[0])
      return Reflect.apply(write, stream, args) as boolean
    } as typeof stream.write
  })
  release = () => {
    streams.forEach((stream, index) => { stream.write = originals[index]! })
    entries.length = 0
    next = 0
    release = null
  }
}

/** Undoes `captureLogs`, for tests. */
export function releaseLogs(): void {
  release?.()
}

/** Where the request logger writes while logs are kept: by default it bypasses `process.stdout`. */
export function capturedOutput(): { write(line: string): void } | undefined {
  return release ? process.stdout : undefined
}

/** The newest `limit` entries, oldest first, readable and without credentials. */
export function recentLogs(limit: number): HostLogEntry[] {
  const ordered = [...entries.slice(next), ...entries.slice(0, next)].slice(-limit)
  return ordered.map(({ at, text }) => ({
    timestamp: new Date(at).toISOString(),
    source: 'server',
    line: redact(readable(text)),
  }))
}

const levels: Record<number, string> = { 10: 'TRACE', 20: 'DEBUG', 30: 'INFO', 40: 'WARN', 50: 'ERROR', 60: 'FATAL' }

type RequestLog = {
  level?: number
  msg?: string
  reqId?: string
  req?: { method?: string; url?: string; remoteAddress?: string }
  res?: { statusCode?: number }
  responseTime?: number
  err?: { message?: string; stack?: string }
} & Record<string, unknown>

/** A request logger's JSON line as a sentence; anything else as it was printed. */
function readable(text: string): string {
  if (!text.startsWith('{')) return text
  let parsed: RequestLog
  try {
    parsed = JSON.parse(text) as RequestLog
  } catch {
    return text
  }
  const { level, msg, reqId, req, res, responseTime, err, time: _time, pid: _pid, hostname: _hostname, ...rest } = parsed
  const parts = [
    levels[level ?? 0], reqId, msg,
    req && [req.method, req.url, req.remoteAddress].filter(Boolean).join(' '),
    res?.statusCode,
    responseTime !== undefined && `${Math.round(responseTime)} ms`,
    Object.keys(rest).length > 0 && JSON.stringify(rest),
  ]
  const line = parts.filter(Boolean).join(' ')
  return err ? `${line}\n${err.stack ?? err.message ?? ''}`.trimEnd() : line
}

const patterns: [RegExp, string][] = [
  // user:password@host in any address.
  [/([a-z][a-z0-9+.-]*:\/\/[^:/\s@]*:)[^@\s/]+@/gi, '$1[redacted]@'],
  [/(bearer\s+)[a-z0-9._\-+/=]+/gi, '$1[redacted]'],
  // The credential parameters lib/log.ts knows, in addresses that were printed some other way.
  [/([?&](?:p|t|s|sig|code|state|key)=)[^&\s"'#]+/gi, '$1[redacted]'],
  [/(\/jam\/)(?!\[)[^/?#\s"']+/gi, '$1[redacted]'],
  [/((?:token|secret|password|passwd|api_?key|authorization|cookie)["']?\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s"',&;]+)/gi, '$1[redacted]'],
]

/** Text without credentials, for showing outside the server's own log. */
export function redact(text: string): string {
  const secret = getConfig().SQUIRMY_SECRET
  let clean = secret ? text.replaceAll(secret, '[redacted]') : text
  for (const [pattern, replacement] of patterns) clean = clean.replace(pattern, replacement)
  return clean
}
