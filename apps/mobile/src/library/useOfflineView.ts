import type { TrackSummary } from '@squirmy/contracts';
import { songCountLabel } from '@squirmy/client-core';
import { useState } from 'react';
import { Platform } from 'react-native';
import { useAccountKey } from '../account/AccountProvider';
import { useOfflineMatches } from '../downloads/DownloadsProvider';
import type { DetailLine } from './AlbumMetadata';
import { songCountSentence } from './songCount';

const noMatches: ReadonlySet<TrackSummary> = new Set();
const checking: DetailLine = { text: 'Checking playable songs…' };

/** A temporary view of an open album or playlist. Never change the queue, disc order or saved list. */
export function useOfflineView(tracks: readonly TrackSummary[], total: number | undefined, id: string) {
  const account = useAccountKey();
  const page = account && `${account}:${id}`;
  const matches = useOfflineMatches(tracks, total, page);
  const [selection, setSelection] = useState<string | null>(null);
  const partial = matches && matches.count > 0 && matches.count < tracks.length;
  // Keep the choice across a recount, including a heart edit that replaces the rows.
  // Old matches may now be restricted. Show only the new results once they're complete.
  const showing = selection !== null && selection === page && (matches === undefined || partial);
  if (selection && !showing) setSelection(null);
  const only = showing ? matches?.rows ?? noMatches : undefined;
  if (!matches) return { only, detail: showing ? checking : null };
  const count = matches.count.toLocaleString();
  const ofTotal = `${count} of ${tracks.length.toLocaleString()}`;
  const text = showing ? `${ofTotal} shown` : `${ofTotal} playable${partial && Platform.OS === 'ios' ? '' : ' now'}`;
  const detail: DetailLine = { text };
  if (partial) {
    detail.action = {
      label: showing ? (Platform.OS === 'ios' ? 'Show All' : 'Show all') : 'Show',
      onPress: () => setSelection(showing ? null : page),
    };
    detail.spoken = showing ? `Showing ${ofTotal} playable songs. Show all songs` : `${text}. Show only playable songs`;
  }
  const summary = showing ? Platform.OS === 'ios'
    ? songCountSentence(matches.count, matches.durationMs)
    : songCountLabel(matches.count, { durationMs: matches.durationMs, complete: true }) : undefined;
  return { only, detail, summary };
}
