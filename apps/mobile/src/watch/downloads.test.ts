import type { TrackSummary } from '@squirmy/contracts';
import { describe, expect, it } from 'vitest';
import type { WatchTransfer } from '../../modules/watch-connectivity';
import { watchTracksToSend } from './downloads';

function song(id: string, fields: Partial<TrackSummary> = {}): TrackSummary {
  return { id, title: id, availability: 'server', ...fields } as TrackSummary;
}

function transfer(id: string, state: WatchTransfer['state'], accountId = 'current'): WatchTransfer {
  return { id, transferId: id, accountId, state };
}

describe('Apple Watch download selections', () => {
  it('skips duplicates, in-flight transfers and confirmed copies when retrying a collection', () => {
    const tracks = [song('done'), song('queued'), song('sent'), song('failed'), song('new'), song('new'), song('blocked', { blocked: true })];
    const transfers = [transfer('done', 'downloaded'), transfer('queued', 'queued'), transfer('sent', 'sent'),
      transfer('failed', 'failed'), transfer('new', 'downloaded', 'other')];
    expect(watchTracksToSend(tracks, transfers, 'current', 'collection', null).map(track => track.id))
      .toEqual(['failed', 'new']);
  });

  it('lets the individual song action send a fresh copy of a confirmed download', () => {
    const track = song('repair');
    expect(watchTracksToSend([track], [transfer(track.id, 'downloaded')], 'current', 'song', null)).toEqual([track]);
  });
});
