import { STILL_LOADING_LABEL, type LoadingPhase } from '../player/loading';

/** What the playing indicator shows: a spinner while the audio loads, else bars, moving while it plays. */
export function nowIndicatorMode({ playing, loading }: { playing: boolean; loading: boolean }): 'loading' | 'playing' | 'paused' {
  if (loading) return 'loading';
  return playing ? 'playing' : 'paused';
}

/**
 * A song row's second line, as the phone's rows have it: "Still loading…" once the song playing
 * has waited a while for its audio, otherwise the credit (and who added it to a collaborative
 * playlist), or nothing.
 */
export function songRowSecondLine({ credit, addedBy, loading }: { credit?: string; addedBy?: string | null; loading: LoadingPhase }): string | undefined {
  if (loading === 'slow') return STILL_LOADING_LABEL;
  const line = [credit, addedBy && `Added by ${addedBy}`].filter(Boolean).join(' · ');
  return line || undefined;
}
