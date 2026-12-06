// Regenerate the quiet Dolby fixtures. The Swift tests read the checked-in files.
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

function encode(name, codec, tone, filter, bitrate) {
  const output = fileURLToPath(new URL(`../Tests/SquirmyAudioCoreTests/Fixtures/${name}.m4a`, import.meta.url))
  execFileSync('ffmpeg', [
    '-v', 'error', '-nostdin', '-y', '-f', 'lavfi', '-i', tone, '-af', filter,
    '-c:a', codec, '-b:a', bitrate, '-movflags', '+faststart', '-f', 'mp4', output,
  ])
}

encode('quiet-5.1-eac3', 'eac3', 'sine=f=440:r=48000:d=2.013',
  'volume=0.01,pan=5.1|FL=c0|FR=c0|FC=c0|LFE=0*c0|BL=c0|BR=c0', '192k')
encode('quiet-mono-ac3', 'ac3', 'sine=f=220:r=48000:d=0.128', 'volume=0.01', '96k')
