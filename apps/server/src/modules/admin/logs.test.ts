import Fastify from 'fastify'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetConfig } from '../../config.js'
import { loggerOptions } from '../../lib/log.js'
import { capturedOutput, captureLogs, recentLogs, redact, releaseLogs } from './logs.js'

const savedEnv = { ...process.env }

beforeEach(() => {
  // What capturing wraps, so the tests stay quiet.
  vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  process.env.DATABASE_URL = 'postgres://localhost/none'
  process.env.SQUIRMY_SECRET = 'a-root-secret-of-32-characters!!'
  resetConfig()
})
afterEach(() => {
  releaseLogs()
  vi.restoreAllMocks()
  process.env = { ...savedEnv }
  resetConfig()
})

describe('recent logs', () => {
  it('keeps what the process prints, the newest entries, oldest first', () => {
    captureLogs()
    for (let i = 0; i < 2005; i++) process.stdout.write(`line ${i}\n`)
    process.stderr.write('a failure\n    at somewhere\n')
    expect(recentLogs(2).map(entry => entry.line)).toEqual(['line 2004', 'a failure\n    at somewhere'])
    expect(recentLogs(5000)).toHaveLength(2000)
    expect(recentLogs(5000)[0]!.line).toBe('line 6')
  })

  it('shows requests as sentences and errors with their stack', async () => {
    captureLogs()
    const app = Fastify({ logger: loggerOptions('info', capturedOutput()) })
    app.get('/rest/ping', async () => { throw new Error('broken') })
    await app.inject('/rest/ping?u=alex&p=hunter2')
    await app.close()
    const lines = recentLogs(10).map(entry => entry.line)
    expect(lines.some(line => /^INFO req-\w+ incoming request GET \/rest\/ping\?u=alex&p=\[redacted\] 127\.0\.0\.1$/.test(line)), lines.join('\n')).toBe(true)
    expect(lines.some(line => /^ERROR .*broken[\s\S]*at /.test(line))).toBe(true)
    expect(lines.some(line => /request completed 500 \d+ ms$/.test(line))).toBe(true)
    expect(lines.join('\n')).not.toContain('hunter2')
  })

  it('removes credentials', () => {
    for (const [text, clean] of [
      ['connect postgres://squirmy:hunter2@postgres:5432/squirmy', 'connect postgres://squirmy:[redacted]@postgres:5432/squirmy'],
      ['mqtts://user:hunter2@broker', 'mqtts://user:[redacted]@broker'],
      ['Authorization: Bearer hunter2.abc', 'Authorization: [redacted] [redacted]'],
      ['{"password":"hunter2 with spaces","user":"alex"}', '{"password":[redacted],"user":"alex"}'],
      ['GET https://x.test/rest/stream?u=alex&t=hunter2&s=hunter2', 'GET https://x.test/rest/stream?u=alex&t=[redacted]&s=[redacted]'],
      ['apiKey=hunter2, next', 'apiKey=[redacted], next'],
      ['POST /jam/hunter2', 'POST /jam/[redacted]'],
      ['key a-root-secret-of-32-characters!! leaked', 'key [redacted] leaked'],
      ['[library] scanned 12 files', '[library] scanned 12 files'],
    ]) expect(redact(text!)).toBe(clean)
  })
})
