import { describe, expect, it } from 'vitest';
import {
  canIdle, containerTitle, displayView, elapsedLeft, progressOf, seekStep, statusLine, steppedPosition, togglePanel,
} from './model';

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

describe('containerTitle', () => {
  it('names what the music was started from, or the song’s album', () => {
    expect(containerTitle({ type: 'playlist', id: 'p', title: 'Road trip' }, 'Album')).toBe('Road trip');
    expect(containerTitle({ type: 'other', id: null, title: null }, 'Album')).toBe('Album');
    expect(containerTitle(null, undefined)).toBe('');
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
  it('switches the pane beside a full cover, then closes it on a second press', () => {
    const first = togglePanel({ panel: 'none' }, false, 'lyrics');
    expect(first.panel).toBe('lyrics');
    const next = togglePanel(first, false, 'queue');
    expect(next.panel).toBe('queue');
    expect(togglePanel(next, false, 'queue').panel).toBe('none');
  });

  it('defaults to hidden art for Liquid and keeps an explicit choice on either background', () => {
    expect(displayView({ panel: 'none' }, true).artwork).toBe('hidden');
    expect(displayView({ panel: 'none' }, false).artwork).toBe('center');
    for (const artwork of ['center', 'compact', 'hidden'] as const) {
      for (const liquid of [true, false]) expect(displayView({ artwork, panel: 'none' }, liquid).artwork).toBe(artwork);
    }
  });

  it('keeps both panes available when the cover moves out of the way', () => {
    for (const artwork of ['hidden', 'compact'] as const) {
      const both = togglePanel({ artwork, panel: 'queue' }, false, 'lyrics');
      expect(displayView(both, false)).toMatchObject({ lyrics: true, queue: true });
      expect(togglePanel(both, true, 'lyrics').panel).toBe('queue');
      expect(togglePanel(both, true, 'queue').panel).toBe('lyrics');
      expect(displayView({ ...both, artwork: 'center' }, true).panel).toBe('lyrics');
    }
  });

  it('lets the controls fade only while music plays', () => {
    expect(canIdle({ playing: true, failed: false })).toBe(true);
    expect(canIdle({ playing: false, failed: false })).toBe(false);
    expect(canIdle({ playing: true, failed: true })).toBe(false);
  });
});
