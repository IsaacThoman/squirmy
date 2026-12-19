import { spawn } from 'node:child_process'
import { setPriority } from 'node:os'
import { Worker } from 'node:worker_threads'
import { getConfig } from '../../config.js'
import { audioInput } from '../../lib/ffmpeg.js'
import { SAMPLE_RATE, SonicAnalyzer, type SonicFeatures } from './dsp/analyzer.js'
import type { SonicWorkerRequest, SonicWorkerResponse } from './worker.js'

/** Longer tracks (DJ mixes, live sets) are analysed for their first half hour only. */
export const MAX_ANALYSIS_SECONDS = 30 * 60
/** The lowest scheduling priority: decoding gives way to everything else on the machine. */
const DECODER_NICENESS = 19
const WORKER_START_TIMEOUT_MS = 10_000

type AnalyzerWorker = {
  worker: Worker
  setErrorHandler: (handler: (error: Error) => void) => void
  setExitHandler: (handler: (code: number) => void) => void
}

/**
 * Starts the DSP worker thread when its module can be loaded (compiled `.js` in production,
 * or `.ts` via `tsx` in dev/tests). Returns null to fall back to in-process DSP if the
 * worker environment is unavailable.
 */
function startAnalyzerWorker(): Promise<AnalyzerWorker | null> {
  return new Promise((resolve) => {
    let worker: Worker
    try {
      if (import.meta.url.endsWith('.js')) {
        worker = new Worker(new URL('./worker.js', import.meta.url))
      } else {
        const hasTsx = process.execArgv.some((arg) => arg.includes('tsx'))
        const execArgv = hasTsx ? process.execArgv : ['--import', import.meta.resolve('tsx')]
        worker = new Worker(new URL('./worker.ts', import.meta.url), { execArgv })
      }
    } catch {
      resolve(null)
      return
    }
    let settled = false
    let exitedCode: number | null = null
    let runtimeError: ((error: Error) => void) | null = null
    let runtimeExit: ((code: number) => void) | null = null
    // Keep persistent error and exit listeners attached for the worker's entire lifetime so
    // errors or exits emitted during startup, handoff, or termination never crash or hang.
    const onError = (error: Error) => {
      if (!settled) done(null)
      else runtimeError?.(error)
    }
    const onExit = (code: number) => {
      exitedCode = code
      if (!settled) done(null)
      else runtimeExit?.(code)
    }
    const done = (ready: Worker | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      worker.off('message', onMessage)
      if (!ready) {
        void worker.terminate().catch(() => {})
        resolve(null)
        return
      }
      resolve({
        worker: ready,
        setErrorHandler: (handler) => { runtimeError = handler },
        setExitHandler: (handler) => {
          runtimeExit = handler
          if (exitedCode !== null) handler(exitedCode)
        },
      })
    }
    const onMessage = (message: SonicWorkerResponse) => {
      if (message.type === 'ready') done(worker)
    }
    const timer = setTimeout(() => done(null), WORKER_START_TIMEOUT_MS).unref()
    worker.on('message', onMessage)
    worker.on('error', onError)
    worker.once('exit', onExit)
  })
}

/**
 * Decodes the file's first audio stream to mono float PCM at the analyzer's rate and runs
 * the DSP analysis on a worker thread as chunks arrive (falling back to in-process if a
 * worker cannot start). ffmpeg runs at the lowest CPU priority.
 */
export async function analyzeAudioFile(file: string, options: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<SonicFeatures | null> {
  options.signal?.throwIfAborted()
  const handle = await startAnalyzerWorker()
  const worker = handle?.worker ?? null
  if (options.signal?.aborted) {
    await worker?.terminate().catch(() => {})
    options.signal.throwIfAborted()
  }
  return new Promise((resolve, reject) => {
    const child = spawn(getConfig().FFMPEG_PATH, [
      '-v', 'error', '-nostdin', ...audioInput(file),
      '-map', '0:a:0', '-vn', '-ac', '1', '-ar', String(SAMPLE_RATE), '-t', String(MAX_ANALYSIS_SECONDS),
      '-f', 'f32le', '-',
    ], { stdio: ['ignore', 'pipe', 'pipe'], signal: options.signal })
    try {
      if (child.pid) setPriority(child.pid, DECODER_NICENESS)
    } catch {
      // Some containers refuse priority changes; the decode then runs at normal priority.
    }
    const fallbackAnalyzer = worker ? null : new SonicAnalyzer()
    let carry: Buffer = Buffer.alloc(0)
    let stderr = ''
    let settled = false
    const finish = (error: Error | null, features?: SonicFeatures | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      const done = () => {
        if (error) reject(error)
        else resolve(features ?? null)
      }
      if (worker) void worker.terminate().catch(() => {}).finally(done)
      else done()
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      finish(new Error('Audio analysis timed out'))
    }, options.timeoutMs ?? 10 * 60_000)

    if (worker && handle) {
      worker.on('message', (message: SonicWorkerResponse) => {
        if (message.type === 'result') finish(null, message.features)
        else if (message.type === 'error') {
          child.kill('SIGKILL')
          finish(new Error(message.message))
        }
      })
      handle.setErrorHandler((error) => {
        child.kill('SIGKILL')
        finish(error)
      })
      handle.setExitHandler((code) => {
        if (!settled) {
          child.kill('SIGKILL')
          finish(new Error(`Audio analysis worker exited with ${code}`))
        }
      })
    }

    child.stdout.on('data', (chunk: Buffer) => {
      if (settled) return
      const bytes = carry.length ? Buffer.concat([carry, chunk]) : chunk
      const usable = bytes.length - (bytes.length % 4)
      // Copy into an aligned buffer: a pipe chunk can start at any byte offset.
      const samples = new Float32Array(usable / 4)
      new Uint8Array(samples.buffer).set(bytes.subarray(0, usable))
      carry = bytes.subarray(usable)
      if (worker) {
        worker.postMessage({ type: 'push', buffer: samples.buffer } satisfies SonicWorkerRequest, [samples.buffer])
      } else {
        try {
          fallbackAnalyzer!.push(samples)
        } catch (error) {
          child.kill('SIGKILL')
          finish(error as Error)
        }
      }
    })
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 4000) stderr += chunk.toString()
    })
    child.on('error', (error) => finish(error))
    child.on('close', (code) => {
      if (settled) return
      if (code !== 0) {
        finish(new Error(stderr.trim().split('\n').at(-1) || `ffmpeg exited with ${code}`))
        return
      }
      if (worker) {
        worker.postMessage({ type: 'finish' } satisfies SonicWorkerRequest)
      } else {
        try {
          finish(null, fallbackAnalyzer!.finish())
        } catch (error) {
          finish(error as Error)
        }
      }
    })
  })
}
