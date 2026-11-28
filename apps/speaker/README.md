# Squirmy speaker

A headless Squirmy Connect speaker: it appears in every Squirmy app's device list, and plays the
session on the sound card of a Raspberry Pi or any Linux computer. Install, pairing, picking the
output and bit-perfect playback: [docs/server/speaker.md](../../docs/server/speaker.md).

```sh
npm ci && npm run dev:speaker            # from the repository root
docker compose -f apps/speaker/compose.yaml up -d --build
```

The code: `engine.ts` (the `PlayerEngine`: a paced PCM timeline, gapless boundaries, pause, seek
and stalls), `decoder.ts` (ffmpeg, trimmed with the descriptor's gapless numbers), `sinks.ts`
(`aplay`, `pacat`), `speaker.ts` (`SessionClient` on the socket), `pairing.ts`, `status.ts` (the
LAN status page and mDNS) and `main.ts` (the command).

## Discord Rich Presence

To share speaker playback on Discord, run the speaker alongside the Discord desktop client.
Create an application in the [Discord Developer Portal](https://discord.com/developers/applications)
and set `SQUIRMY_DISCORD_CLIENT_ID` to its Application ID. Enable the bridge with
`SQUIRMY_DISCORD_RPC=1` or `--discord`.

The speaker looks for `discord-ipc-0` through `discord-ipc-9` in the local runtime and temporary
directories. Run it as the desktop user, with access to that user’s socket. A system service or
container needs access to the same socket path. If the socket is unavailable, the speaker keeps
playing and retries in the background.

Discord receives the current title, artist, album and playback timestamps while the speaker plays.
It clears the activity on pause or stop. Discord’s activity privacy settings control who can see
it. Squirmy’s server-side sharing setting controls the separate **Listening now** feature.
