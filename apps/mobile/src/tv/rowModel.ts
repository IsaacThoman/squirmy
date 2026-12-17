import { STILL_LOADING_LABEL, type LoadingPhase } from '../player/loading';
import { cleanA11yLabel } from './format';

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
  const cleanCredit = credit ? cleanA11yLabel([credit]) : '';
  const cleanAddedBy = addedBy?.trim() ? cleanA11yLabel(['Added by', addedBy]) : '';
  const line = [cleanCredit, cleanAddedBy].filter(Boolean).join(' · ');
  return line || undefined;
}

/** Spoken label for a song row without empty segments or repeated spaces. */
export function songRowA11yLabel({ title, credit, addedBy, explicit, unavailable }: {
  title: string;
  credit?: string | null;
  addedBy?: string | null;
  explicit?: boolean;
  unavailable?: string | null;
}): string {
  const parts = [
    cleanA11yLabel([title]),
    cleanA11yLabel([credit]),
    addedBy?.trim() ? cleanA11yLabel(['Added by', addedBy]) : '',
    explicit ? 'Explicit' : '',
    cleanA11yLabel([unavailable]),
  ].filter(Boolean);
  return parts.join(', ');
}
