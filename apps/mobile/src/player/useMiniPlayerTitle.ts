import { useEffect, useState } from 'react';

type Song = { key: string; title: string; subtitle: string; art: string | null };

/** Keep a skipped song's label with the cover still on screen while the next cover decodes.
 * A slow or missing cover must never hold up playback information beyond the existing fade. */
export function useMiniPlayerTitle(song: Song, coverTransitionMs: number) {
  const [loaded, setLoaded] = useState<string | null>(null);
  const [shown, setShown] = useState(song);
  const { art, key, title, subtitle } = song;
  const waiting = !!art && !!shown.art && loaded !== null && art !== loaded && art !== shown.art && key !== shown.key;
  useEffect(() => {
    const commit = () => setShown(previous => previous.art === art && previous.key === key &&
      previous.title === title && previous.subtitle === subtitle ? previous : { art, key, title, subtitle });
    if (waiting) {
      const timer = setTimeout(commit, coverTransitionMs);
      return () => clearTimeout(timer);
    }
    commit();
  }, [art, key, title, subtitle, waiting, coverTransitionMs]);
  return { line: waiting ? shown : song, setLoaded };
}
