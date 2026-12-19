import { parentPort } from 'node:worker_threads'
import { SonicAnalyzer } from './dsp/analyzer.js'

export type SonicWorkerRequest =
  | { type: 'push'; buffer: ArrayBuffer }
  | { type: 'finish' }

export type SonicWorkerResponse =
  | { type: 'ready' }
  | { type: 'result'; features: ReturnType<SonicAnalyzer['finish']> }
  | { type: 'error'; message: string }

const port = parentPort
if (port) {
  const analyzer = new SonicAnalyzer()
  port.on('message', (message: SonicWorkerRequest) => {
    try {
      if (message.type === 'push') {
        analyzer.push(new Float32Array(message.buffer))
      } else {
        port.postMessage({ type: 'result', features: analyzer.finish() } satisfies SonicWorkerResponse)
      }
    } catch (error) {
      port.postMessage({
        type: 'error',
        message: error instanceof Error ? error.message : String(error),
      } satisfies SonicWorkerResponse)
    }
  })
  port.postMessage({ type: 'ready' } satisfies SonicWorkerResponse)
}
