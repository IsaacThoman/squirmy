import { once } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { watchSupervisor } from './supervisor.js'

const nextTick = () => new Promise<void>((resolve) => setImmediate(resolve))

describe('watchSupervisor', () => {
  it('triggers shutdown on a shutdown line with LF or CRLF', () => {
    const lf = new PassThrough()
    const onLf = vi.fn()
    watchSupervisor(lf, onLf)
    lf.write('ping\n')
    expect(onLf).not.toHaveBeenCalled()
    lf.write('shutdown\n')
    expect(onLf).toHaveBeenCalledTimes(1)

    const crlf = new PassThrough()
    const onCrlf = vi.fn()
    watchSupervisor(crlf, onCrlf)
    crlf.write('shutdown\r\n')
    expect(onCrlf).toHaveBeenCalledTimes(1)
  })

  it('handles shutdown split across chunks and ignores partial matches', () => {
    const input = new PassThrough()
    const onShutdown = vi.fn()
    watchSupervisor(input, onShutdown)

    input.write('shutdown-not-really\n')
    input.write(`${'x'.repeat(100)}shutdown\n`)
    expect(onShutdown).not.toHaveBeenCalled()

    input.write('shut')
    expect(onShutdown).not.toHaveBeenCalled()
    input.write('down\r')
    expect(onShutdown).not.toHaveBeenCalled()
    input.write('\n')
    expect(onShutdown).toHaveBeenCalledTimes(1)
  })

  it('triggers shutdown once when stdin reaches EOF (end)', async () => {
    const input = new PassThrough()
    const onShutdown = vi.fn()
    watchSupervisor(input, onShutdown)

    input.end()
    await nextTick()
    expect(onShutdown).toHaveBeenCalledTimes(1)
  })

  it('triggers shutdown once when stdin closes abruptly', async () => {
    const input = new PassThrough()
    const onShutdown = vi.fn()
    watchSupervisor(input, onShutdown)

    input.destroy()
    await nextTick()
    expect(onShutdown).toHaveBeenCalledTimes(1)
  })

  it('fires only once when shutdown line is followed by EOF and close', async () => {
    const input = new PassThrough()
    const onShutdown = vi.fn()
    watchSupervisor(input, onShutdown)

    input.write('shutdown\n')
    input.end()
    input.destroy()
    await nextTick()
    expect(onShutdown).toHaveBeenCalledTimes(1)
  })

  it('triggers immediately if stdin is already ended', async () => {
    const input = new PassThrough()
    input.resume()
    input.end()
    await once(input, 'end')
    const onShutdown = vi.fn()
    watchSupervisor(input, onShutdown)
    expect(onShutdown).toHaveBeenCalledTimes(1)
  })

  it('stops watching when the returned cleanup function is called', async () => {
    const input = new PassThrough()
    const onShutdown = vi.fn()
    const stop = watchSupervisor(input, onShutdown)

    stop()
    input.write('shutdown\n')
    input.end()
    await nextTick()
    expect(onShutdown).not.toHaveBeenCalled()
  })
})
