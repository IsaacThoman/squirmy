import { formatDuration, formatSpokenDuration } from '@squirmy/client-core';

/** A song's length on an album's track list, as web shows it: `3:07`, or an en dash when the server does not know it. */
export function trackDuration(ms: number): string {
  return ms > 0 ? formatDuration(ms) : '–';
}

/** The same length for VoiceOver ("3 minutes 7 seconds"), which reads `3:07` as a time of day; nothing when unknown. */
export function spokenDuration(ms: number): string | null {
  return ms > 0 && Number.isFinite(ms) ? formatSpokenDuration(ms) : null;
}
