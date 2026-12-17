import type { QueueEntry, SignalPath } from '@squirmy/contracts';
import { describe, expect, it } from 'vitest';
import { canIdle, deviceSummary, elapsedLeft, formatLine, progressOf, seekStep, statusLine, steppedPosition, togglePanel, upcomingSections } from './model';

const entry = (id: string): QueueEntry => ({ id, trackId: 'same-track', albumId: null, durationMs: 1000, state: 'ready' });

describe('Up Next', () => {
  const queue = { manual: [entry('m')], queue: [entry('q')], autoplayQueue: [entry('a')] };

  it('keeps duplicate songs distinct and names the source in playback order', () => {
    const sections = upcomingSections(queue, { autoplay: true, context: { type: 'playlist', id: 'p', title: 'Road Trip' } });
    expect(sections.map(section => [section.title, section.data[0]?.id])).toEqual([
      ['Next in Queue', 'm'], ['Next from Road Trip', 'q'], ['Autoplay', 'a'],
    ]);
  });

  it('omits empty sections and disabled suggestions', () => {
    expect(upcomingSections({ ...queue, manual: [] }, { autoplay: false, context: null }))
      .toEqual([{ key: 'context', title: 'Next in Playback Order', data: queue.queue }]);
    expect(upcomingSections({ ...queue, manual: [], queue: [] }, { autoplay: false, context: null })).toEqual([]);
  });
});

describe('Now Playing format', () => {
  const signal: SignalPath = {
    entryId: 'e1', trackId: 't1', deviceId: 'tv',
    source: { codec: 'flac', lossless: true, bitrate: 2300000, sampleRate: 96000, bitDepth: 24, channels: 2, bytes: null, versionId: null },
    delivery: { profile: 'original', transcoded: false, codec: 'flac', lossless: true, bitrate: 2300000, sampleRate: 96000, bitDepth: 24, reason: null, local: false },
    normalization: { mode: 'off', applied: null, gainDb: null },
  };

  it('shows delivered resolution and a compact label for the Info button', () => {
    expect(formatLine(signal)).toBe('FLAC · 24-bit / 96 kHz');
    expect(formatLine(signal, true)).toBe('FLAC 24/96');
    expect(formatLine(null)).toBe('');
  });

  it('does not advertise the source resolution on a transcode', () => {
    expect(formatLine({ ...signal, delivery: { ...signal.delivery, codec: 'aac', lossless: false, bitrate: 256000, transcoded: true } }))
      .toBe('AAC 256kbps');
    expect(formatLine({ ...signal, delivery: { ...signal.delivery, codec: 'eac3', channels: 6, lossless: false } })).toBe('Dolby Atmos');
  });
});

describe('deviceSummary', () => {
  it('keeps a loaded song visible after the active device disconnects, even before metadata arrives', () => {
    expect(deviceSummary('Night Drive', true, null)).toEqual({ summary: 'Night Drive · Paused', hint: 'Choose a device to resume' });
    expect(deviceSummary('Night Drive', false, null).summary).toBe('Night Drive · Paused');
    expect(deviceSummary(undefined, true, null).summary).toBe('Paused on this queue');
    expect(deviceSummary(undefined, false, null).summary).toBe('Nothing playing');
    expect(deviceSummary('Night Drive', true, 'Playing on TV').summary).toBe('Playing on TV');
  });
});

describe('the remote and the playhead', () => {
  it('moves ten seconds a press and thirty while held', () => {
    expect(seekStep('right')).toBe(10_000);
    expect(seekStep('left')).toBe(-10_000);
    expect(seekStep('longRight')).toBe(30_000);
    expect(seekStep('select')).toBeNull();
  });

  it('keeps the playhead inside the song', () => {
    expect(steppedPosition(5_000, -10_000, 200_000)).toBe(0);
    expect(steppedPosition(195_000, 10_000, 200_000)).toBe(200_000);
    expect(steppedPosition(50_000, 10_000, 200_000)).toBe(60_000);
  });

  it('does not move in a song of unknown length', () => {
    expect(steppedPosition(5_000, 10_000, 0)).toBe(5_000);
  });

  it('measures progress between 0 and 1', () => {
    expect(progressOf(50, 200)).toBe(0.25);
    expect(progressOf(500, 200)).toBe(1);
    expect(progressOf(5, 0)).toBe(0);
  });

  it('centres the elapsed time under the playhead without leaving the bar', () => {
    expect(elapsedLeft(0.5, 1000, 100)).toBe(450);
    expect(elapsedLeft(0, 1000, 100)).toBe(0);
    expect(elapsedLeft(1, 1000, 100)).toBe(900);
  });

  it('stops the elapsed time before the time left, near the end of the song', () => {
    expect(elapsedLeft(1, 1000, 100, 100)).toBe(800);
    expect(elapsedLeft(0.5, 1000, 100, 100)).toBe(450);
  });
});

describe('statusLine', () => {
  const calm = { notice: null, slow: false, remote: false, where: 'Playing on Isaac’s iPhone', detached: false };

  it('says nothing while all is well here', () => {
    expect(statusLine(calm)).toBeNull();
  });

  it('puts what playback reports first, then a slow song, then where it plays', () => {
    expect(statusLine({ ...calm, notice: { message: 'Skipped “Song”', detail: 'Not available' }, slow: true, remote: true }))
      .toEqual({ text: 'Skipped “Song”', detail: 'Not available', tone: 'notice' });
    expect(statusLine({ ...calm, slow: true, remote: true })).toEqual({ text: 'Still loading…', tone: 'quiet' });
    expect(statusLine({ ...calm, remote: true })).toEqual({ text: 'Playing on Isaac’s iPhone', tone: 'quiet' });
    expect(statusLine({ ...calm, detached: true })).toEqual({ text: 'Only on this Apple TV', tone: 'quiet' });
  });
});

describe('panels and idling', () => {
  it('opens a panel, switches to the other, and closes the one open', () => {
    expect(togglePanel('artwork', 'lyrics')).toBe('lyrics');
    expect(togglePanel('lyrics', 'queue')).toBe('queue');
    expect(togglePanel('queue', 'queue')).toBe('artwork');
  });

  it('lets the controls fade only while music plays', () => {
    expect(canIdle({ playing: true, failed: false })).toBe(true);
    expect(canIdle({ playing: false, failed: false })).toBe(false);
    expect(canIdle({ playing: true, failed: true })).toBe(false);
  });
});
