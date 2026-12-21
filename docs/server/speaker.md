---
description: Turn a Raspberry Pi or Linux computer into a Squirmy speaker. Pair it with your server, choose an audio output, and control playback from your phone.
---

# Set up a speaker

Turn a Raspberry Pi or any Linux computer with a sound card into a headless Squirmy playback device. Once paired, it appears in every Squirmy app's device list with full remote control and signal path reporting ([Playback](./playback.md)).

## Requirements

- Raspberry Pi 3 or newer (or any 32-bit/64-bit ARM or x86 Linux computer) with a sound card (headphone jack, USB DAC, or DAC HAT such as HiFiBerry or IQaudio).
- `ffmpeg` and `aplay` (`alsa-utils`), or `pacat` (`pulseaudio-utils`) for PulseAudio/PipeWire (all bundled in the Docker image).
- Node.js 22.13+ if installing without Docker.
- A Squirmy server supporting speaker pairing.

## Install with Docker

From a clone of the repository on the speaker computer:

```sh
git clone https://github.com/IsaacThoman/squirmy.git && cd squirmy
SQUIRMY_SPEAKER_NAME="Living room" docker compose -f apps/speaker/compose.yaml up -d --build
docker compose -f apps/speaker/compose.yaml logs -f
```

Compose passes `/dev/snd`, uses host networking (needed for mDNS and the status page), and stores credentials in `speaker_data`. Cross-build for a Pi from another machine with `docker buildx build --platform linux/arm64 -f apps/speaker/Dockerfile -t squirmy-speaker .`.

## Install with systemd

```sh
sudo apt install nodejs npm ffmpeg alsa-utils
sudo git clone https://github.com/IsaacThoman/squirmy.git /opt/squirmy && cd /opt/squirmy
sudo npm ci --ignore-scripts -w @squirmy/contracts -w @squirmy/client-core -w @squirmy/speaker
sudo npm run build:packages && sudo npm run build:speaker
sudo cp apps/speaker/deploy/squirmy-speaker.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now squirmy-speaker
journalctl -u squirmy-speaker -f
```

Edit the unit's `Environment=` lines for speaker name, server URL, and output device before starting. It runs as an unprivileged user in the `audio` group with state in `/var/lib/squirmy-speaker`.

## Pairing

On first start, the speaker connects to `SQUIRMY_SERVER` (or discovers a server when [LAN discovery](./authentication.md) is enabled) and shows an eight-character code, link, and QR code in its log and at `http://<speaker>:4790`.

Approve from any signed-in Squirmy app (**Settings → Security → Add a speaker** on web, **Account → Sign in a Device…** on mobile, or by opening the link/QR code) after verifying the code matches. Manage or sign out speakers under **Settings → Security → Where you're signed in** ([Sign-in and security](./authentication.md)).

To clear credentials on the speaker itself:

```sh
squirmy-speaker unpair
# Docker:
docker compose -f apps/speaker/compose.yaml run --rm speaker node apps/speaker/dist/main.js unpair
```

## Environment settings

Compose passes server, name, device, and mixer variables by default; add others under `environment:`.

| Variable | Default | What it does |
| --- | --- | --- |
| `SQUIRMY_SERVER` | Paired server, else LAN | Server URL (e.g., `http://music.local:4747` or `https://music.example.com`). |
| `SQUIRMY_SPEAKER_NAME` | `Speaker (<hostname>)` (Compose: `Living room`) | Name in device lists. |
| `SQUIRMY_SPEAKER_OUTPUT` | `alsa` | `alsa` (`aplay`), `pulse` (`pacat` for PulseAudio/PipeWire with `pipewire-pulse`), or `null` (testing). |
| `SQUIRMY_SPEAKER_DEVICE` | System default | ALSA device (`hw:CARD=DAC,DEV=0`, `plughw:1,0`) or PulseAudio sink name. |
| `SQUIRMY_SPEAKER_RATE` | `source` | `source` matches each track's rate; a number (e.g., `48000`) resamples everything. |
| `SQUIRMY_SPEAKER_MAX_RATE` | `192000` | Maximum DAC rate; higher rates resample within their rate family under this cap. |
| `SQUIRMY_SPEAKER_FORMAT` | `s32` | `s32` (32-bit) or `s16` (16-bit, for 16-bit-only `hw:` devices). |
| `SQUIRMY_SPEAKER_MIXER` | None | ALSA hardware mixer control (`PCM`, `Digital`, `Master`) for volume. |
| `SQUIRMY_SPEAKER_MIXER_CARD` | Default card | ALSA card for the mixer control (e.g., `1` or `DAC`). |
| `SQUIRMY_SPEAKER_QUALITY` | Account Wi-Fi quality | `original`, `high`, or `data_saver`. |
| `SQUIRMY_SPEAKER_BUFFER_MS` | `300` | Output buffer in ms; raise to stop stutter (affects pause/skip latency). |
| `SQUIRMY_SPEAKER_STATUS_PORT` | `4790` | Status page port (`0` disables status page and mDNS). |
| `SQUIRMY_SPEAKER_MDNS` | `true` | Discover servers and advertise `_squirmy-speaker._tcp` on the LAN. |
| `SQUIRMY_SPEAKER_STATE_DIR` | `~/.local/state/squirmy-speaker` | Device ID and credential directory (`/data` in Docker). |
| `SQUIRMY_DISCORD_RPC` | Off | Publish Now Playing to a local Discord desktop app (needs Discord IPC socket). |
| `SQUIRMY_DISCORD_CLIENT_ID` | Unset | Discord application ID for Rich Presence (use with `SQUIRMY_DISCORD_RPC=true` or `--discord`). |
| `FFMPEG_PATH` | `ffmpeg` | Path to `ffmpeg`. |

## Selecting an audio output

Run `aplay -l` to list cards and `aplay -L` for device names:

- `default`: System default (mixes and resamples on Raspberry Pi OS with PipeWire).
- `hw:CARD=DAC,DEV=0` (or `hw:1,0`): Direct exclusive card access; DAC must support the track's rate and format.
- `plughw:CARD=DAC,DEV=0`: Direct card access with ALSA rate/format conversion.

With PulseAudio or PipeWire, set `SQUIRMY_SPEAKER_OUTPUT=pulse` and list sinks with `pactl list short sinks` (or stop the sound server from holding the card). Unplugged or busy DACs are retried every two seconds.

## Audio quality and volume

At **Original** quality, the speaker plays original files directly for FLAC, ALAC, WAV, AIFF, MP3, AAC, Opus, and Vorbis (and lossless FLAC in fragmented MP4 otherwise).

- **Bit-perfect checklist**: Use a `hw:` device supporting the track's rate (up to `SQUIRMY_SPEAKER_MAX_RATE`) and format (`s32`, or `s16` for 16-bit DACs); keep `SQUIRMY_SPEAKER_RATE=source`; turn **Volume normalization** off (**Settings → Playback**); and keep volume at 100% or use `SQUIRMY_SPEAKER_MIXER`.
- **Gapless playback**: Consecutive tracks play continuously. Sample-rate changes reopen the DAC with a short pause; set a fixed `SQUIRMY_SPEAKER_RATE` to avoid it.
- **Volume and `SQUIRMY_SPEAKER_MIXER`**: By default, app volume and normalization scale samples in software (normalization only attenuates, never boosts above peak). Setting `SQUIRMY_SPEAKER_MIXER` (list controls with `amixer -c <card> scontrols`, such as `Digital`) uses the DAC's hardware mixer via `amixer`, leaving software scaling only for normalization.

## Visualizers

Select the speaker for playback, then open a [visualizer on another device](./playback.md#visualizers-on-other-devices). The speaker uses its existing connection to Squirmy. No additional ports or configuration are needed.

For modern screens, the speaker only sends lightweight playhead sync beacons from its sound card clock while the server supplies each track's feature timeline, leaving the audio pipeline completely untouched. When an older client connects without timeline support, the speaker falls back to measuring the stereo samples queued for the sound card (reading slightly ahead to offset receiver buffering) and stops analyzing as soon as the viewer closes.

## Troubleshooting

- **Missing from device list**: Check logs for `Connected to …`; devices appear only while connected.
- **No sound**: Run `speaker-test -D <device> -c 2 -t sine` and check `alsamixer`. `Device or resource busy` means another program holds the card—use `default`, `pulse`, or stop it.
- **Stutters**: Raise `SQUIRMY_SPEAKER_BUFFER_MS`, or set `SQUIRMY_SPEAKER_QUALITY=high` on slow networks.
- **Status page or mDNS missing in Docker**: Both require `network_mode: host` (set in Compose), and mDNS requires LAN multicast.
