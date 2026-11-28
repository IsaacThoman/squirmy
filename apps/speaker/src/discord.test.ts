import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type Socket } from 'node:net'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadConfig } from './config.js'
import { createDiscordPresence, type DiscordPresence } from './discord.js'

type Message = { opcode: number; body: unknown }
const track = { title: 'Night Swimming', artist: 'Rae', album: 'Blue Hour', startedAt: 1_790_000_000_000, endsAt: 1_790_000_180_000 }

function frame(opcode: number, body: unknown) {
  const payload = Buffer.from(JSON.stringify(body))
  const packet = Buffer.alloc(8 + payload.length)
  packet.writeUInt32LE(opcode)
  packet.writeUInt32LE(payload.length, 4)
  payload.copy(packet, 8)
  return packet
}

async function mockDiscord(path: string) {
  const messages: Message[] = []
  const connections = new Set<Socket>()
  const server = createServer(socket => {
    connections.add(socket)
    socket.on('close', () => connections.delete(socket))
    socket.on('error', () => socket.destroy())
    let buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0)
    socket.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk])
      while (buffer.length >= 8) {
        const length = buffer.readUInt32LE(4)
        if (buffer.length < 8 + length) return
        messages.push({ opcode: buffer.readUInt32LE(0), body: JSON.parse(buffer.subarray(8, 8 + length).toString('utf8')) })
        buffer = buffer.subarray(8 + length)
      }
    })
  }).listen(path)
  await once(server, 'listening')
  return {
    messages,
    send(packet: Buffer) {
      for (const socket of connections) socket.write(packet)
    },
    close: () => {
      for (const socket of connections) socket.destroy()
      return new Promise<void>(resolve => server.close(() => resolve()))
    },
  }
}

function activity(value: unknown) {
  return { opcode: 1, body: { cmd: 'SET_ACTIVITY', nonce: expect.any(String), args: { pid: process.pid, activity: value } } }
}

describe('Discord rich presence', () => {
  let directory: string
  let path: string
  let discord: DiscordPresence
  let server: Awaited<ReturnType<typeof mockDiscord>> | undefined
  const ready = frame(1, { cmd: 'DISPATCH', evt: 'READY' })

  beforeEach(async () => {
    directory = await mkdtemp('/tmp/squirmy-rpc-')
    path = join(directory, 'discord-ipc-1')
    discord = createDiscordPresence('1234567', [join(directory, 'discord-ipc-0'), path], 20)
  })

  afterEach(async () => {
    discord.close()
    await server?.close()
    server = undefined
    await rm(directory, { recursive: true, force: true })
  })

  it('is opt-in, with a configurable application ID', () => {
    expect(loadConfig({}).discord).toBe(false)
    expect(loadConfig({ SQUIRMY_DISCORD_RPC: '1', SQUIRMY_DISCORD_CLIENT_ID: '1234567' }))
      .toMatchObject({ discord: true, discordClientId: '1234567' })
  })

  it('waits for READY, handles split frames and ping, and clears activity on pause and close', async () => {
    server = await mockDiscord(path)
    discord.update(track)
    await expect.poll(() => server!.messages).toEqual([{ opcode: 0, body: { v: 1, client_id: '1234567' } }])
    server.send(ready.subarray(0, 5))
    server.send(Buffer.concat([ready.subarray(5), frame(3, { ping: 1 })]))
    await expect.poll(() => server!.messages.slice(1)).toEqual([
      activity({
        type: 2, details: 'Night Swimming', state: 'Rae · Blue Hour',
        timestamps: { start: track.startedAt, end: track.endsAt },
      }),
      { opcode: 4, body: { ping: 1 } },
    ])
    discord.update(null)
    await expect.poll(() => server!.messages.at(-1)).toEqual(activity(null))
    discord.update({ ...track, title: 'Next Song', endsAt: null })
    await expect.poll(() => server!.messages.at(-1)).toEqual(activity({
      type: 2, details: 'Next Song', state: 'Rae · Blue Hour', timestamps: { start: track.startedAt },
    }))
    discord.close()
    await expect.poll(() => server!.messages.at(-1)).toEqual(activity(null))
  })

  it('recovers when Discord starts late and reconnects after a restart with only the latest song', async () => {
    discord.update(track)
    server = await mockDiscord(path)
    await expect.poll(() => server!.messages[0]?.opcode).toBe(0)
    server.send(ready)
    await expect.poll(() => server!.messages.at(-1)).toMatchObject(activity(expect.objectContaining({ details: track.title })))

    await server.close()
    server = undefined
    discord.update({ ...track, title: 'Skipped' })
    discord.update({ ...track, title: 'Current Song' })
    server = await mockDiscord(path)
    await expect.poll(() => server!.messages[0]?.opcode).toBe(0)
    server.send(ready)
    await expect.poll(() => server!.messages.slice(1)).toEqual([activity(expect.objectContaining({ details: 'Current Song' }))])
  })

  it('ignores a malformed peer and can still handshake with Discord when it reappears', async () => {
    server = await mockDiscord(path)
    discord.update(track)
    await expect.poll(() => server!.messages[0]?.opcode).toBe(0)
    const oversized = Buffer.alloc(8)
    oversized.writeUInt32LE(1)
    oversized.writeUInt32LE(0xffffffff, 4)
    server.send(oversized)
    await expect.poll(() => server!.messages.length).toBeGreaterThan(1)
    server.send(ready)
    await expect.poll(() => server!.messages.at(-1)).toMatchObject(activity(expect.objectContaining({ details: track.title })))
  })
})
