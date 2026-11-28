import { randomUUID } from 'node:crypto'
import { createConnection, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const Handshake = 0
const Frame = 1
const Close = 2
const Ping = 3
const Pong = 4
const headerSize = 8
const maxPayload = 64 * 1024

export type DiscordTrack = {
  title: string
  artist: string
  album: string | null
  startedAt: number
  endsAt: number | null
}

export type DiscordPresence = {
  update(track: DiscordTrack | null): void
  close(): void
}

function socketPaths(env: NodeJS.ProcessEnv): string[] {
  const directories = new Set([env.XDG_RUNTIME_DIR, env.TMPDIR, tmpdir(), '/tmp'].filter((dir): dir is string => !!dir))
  return [...directories].flatMap(dir => Array.from({ length: 10 }, (_, index) => join(dir, `discord-ipc-${index}`)))
}

function write(socket: Socket, opcode: number, body: Buffer) {
  const header = Buffer.alloc(headerSize)
  header.writeUInt32LE(opcode, 0)
  header.writeUInt32LE(body.length, 4)
  socket.write(Buffer.concat([header, body]))
}

function send(socket: Socket, opcode: number, payload: object) {
  write(socket, opcode, Buffer.from(JSON.stringify(payload)))
}

function label(text: string) {
  return [...text].slice(0, 128).join('')
}

function publish(socket: Socket, track: DiscordTrack | null) {
  send(socket, Frame, {
    cmd: 'SET_ACTIVITY',
    nonce: randomUUID(),
    args: {
      pid: process.pid,
      activity: track && {
        type: 2,
        details: label(track.title),
        state: label([track.artist, track.album].filter(Boolean).join(' · ')),
        timestamps: { start: Math.round(track.startedAt), ...(track.endsAt === null ? {} : { end: Math.round(track.endsAt) }) },
      },
    },
  })
}

/** Best-effort IPC to the local Discord desktop client. Keeps only the latest activity. */
export function createDiscordPresence(clientId: string, paths = socketPaths(process.env), retryMs = 5000): DiscordPresence {
  let socket: Socket | undefined
  let ready = false
  let closed = false
  let retry: NodeJS.Timeout | undefined
  let current: DiscordTrack | null = null

  function connect(index: number) {
    if (closed || !current) return
    const path = paths[index]
    if (!path) {
      retry = setTimeout(() => {
        retry = undefined
        connect(0)
      }, retryMs).unref()
      return
    }
    const peer = createConnection(path)
    socket = peer
    peer.unref()
    let buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0)
    const deadline = setTimeout(() => peer.destroy(), 2000).unref()
    peer.on('error', () => peer.destroy())
    peer.on('connect', () => send(peer, Handshake, { v: 1, client_id: clientId }))
    peer.on('close', () => {
      clearTimeout(deadline)
      if (socket !== peer) return
      const next = ready ? paths.length : index + 1
      ready = false
      socket = undefined
      connect(next)
    })
    peer.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk])
      while (buffer.length >= headerSize) {
        const opcode = buffer.readUInt32LE(0)
        const size = buffer.readUInt32LE(4)
        if (size > maxPayload || opcode === Close) {
          peer.destroy()
          return
        }
        if (buffer.length < headerSize + size) return
        const payload = buffer.subarray(headerSize, headerSize + size)
        buffer = buffer.subarray(headerSize + size)
        if (opcode === Ping) write(peer, Pong, payload)
        if (opcode !== Frame || ready) continue
        try {
          const event = JSON.parse(payload.toString('utf8'))
          if (event?.cmd === 'DISPATCH' && event.evt === 'READY') {
            clearTimeout(deadline)
            ready = true
            if (current) publish(peer, current)
          } else if (event?.evt === 'ERROR') {
            peer.destroy()
            return
          }
        } catch {
          peer.destroy()
          return
        }
      }
    })
  }

  return {
    update(track) {
      if (closed || track === current) return
      current = track
      if (socket && ready) publish(socket, current)
      else if (!socket && !retry) connect(0)
    },
    close() {
      if (closed) return
      closed = true
      clearTimeout(retry)
      if (socket && ready) {
        if (current) publish(socket, null)
        socket.end()
      } else socket?.destroy()
      socket = undefined
    },
  }
}
