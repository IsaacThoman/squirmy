import type { QueueEntry, SignalPath } from '@squirmy/contracts';
import { describe, expect, it } from 'vitest';
import {
  browsedOffset, canFocusCover, canIdle, carouselSlots, carouselWindow, containerTitle, coverPick, elapsedLeft, queuePlace, progressOf, seekStep, slideFrom, statusLine, steppedPosition, studioScopeReadout, togglePanel, visualizerModeBannerTitle, visualizerModeStep, visualizerOverlayDim,
} from './model';

const entry = (id: string): QueueEntry => ({ id, trackId: `t-${id}`, albumId: null, durationMs: 1000, state: 'ready' });
const ids = (slots: ReturnType<typeof carouselSlots>) => slots.map(slot => `${slot.offset}:${slot.entry.id}`);

describe('carouselSlots', () => {
  const queue = { history: [entry('h1'), entry('h2'), entry('h3')], manual: [entry('m1')], queue: [entry('q1')], autoplayQueue: [entry('a1'), entry('a2')] };

  it('lines up everything played, the one playing and what plays next, the songs queued by hand first', () => {
    expect(ids(carouselSlots({ current: entry('c'), autoplay: false }, queue))).toEqual(['-3:h1', '-2:h2', '-1:h3', '0:c', '1:m1', '2:q1']);
  });

  it('follows the queue with the autoplay suggestions while autoplay is on', () => {
    expect(ids(carouselSlots({ current: entry('c'), autoplay: true }, queue))).toEqual(['-3:h1', '-2:h2', '-1:h3', '0:c', '1:m1', '2:q1', '3:a1', '4:a2']);
  });

  it('shows nothing while nothing plays', () => {
    expect(carouselSlots({ current: null, autoplay: true }, queue)).toEqual([]);
  });
});

describe('browsing the carousel', () => {
  const history = Array.from({ length: 6 }, (_, index) => entry(`h${index}`));
  const queued = Array.from({ length: 8 }, (_, index) => entry(`q${index}`));
  const slots = carouselSlots({ current: entry('c'), autoplay: false }, { history, manual: [], queue: queued, autoplayQueue: [] });

  it('draws the covers around the one in the middle, and always the song playing', () => {
    expect(ids(carouselWindow(slots, 0))).toEqual(['-3:h3', '-2:h4', '-1:h5', '0:c', '1:q0', '2:q1', '3:q2']);
    expect(ids(carouselWindow(slots, 5))).toEqual(['0:c', '2:q1', '3:q2', '4:q3', '5:q4', '6:q5', '7:q6', '8:q7']);
    expect(ids(carouselWindow(slots, -6, 1))).toEqual(['-6:h0', '-5:h1', '0:c']);
  });

  it('centres the song browsed, and the song playing when there is none or it has gone', () => {
    expect(browsedOffset(slots, 'q3')).toBe(4);
    expect(browsedOffset(slots, 'h1')).toBe(-5);
    expect(browsedOffset(slots, null)).toBe(0);
    expect(browsedOffset(slots, 'removed')).toBe(0);
  });

  it('lets focus reach only the cover in the middle and its neighbours', () => {
    expect([-2, -1, 0, 1, 2].map(offset => canFocusCover(offset, 0))).toEqual([false, true, true, true, false]);
    expect([2, 3, 4, 5].map(offset => canFocusCover(offset, 4))).toEqual([false, true, true, true]);
  });

  it('lets focus reach only the song playing without the queue, and no cover beside the lyrics or visualizer', () => {
    expect([-1, 0, 1].map(offset => canFocusCover(offset, 0, 'none'))).toEqual([false, true, false]);
    expect([-1, 0, 1].map(offset => canFocusCover(offset, 0, 'lyrics'))).toEqual([false, false, false]);
    expect([-1, 0, 1].map(offset => canFocusCover(offset, 0, 'visualizer'))).toEqual([false, false, false]);
  });

  it('places a cover ahead among the songs queued by hand, the rest of the context, then the suggestions', () => {
    expect(queuePlace(0, 1, 3, 2)).toBeUndefined();
    expect(queuePlace(-2, 1, 3, 2)).toBeUndefined();
    expect(queuePlace(1, 1, 3, 2)).toEqual({ index: 0, total: 1, list: 'manual' });
    expect(queuePlace(2, 1, 3, 2)).toEqual({ index: 0, total: 3, list: 'context' });
    expect(queuePlace(4, 1, 3, 2)).toEqual({ index: 2, total: 3, list: 'context' });
    expect(queuePlace(5, 1, 3, 2)).toEqual({ index: 0, total: 2, list: 'autoplay' });
  });

  it('plays the cover selected', () => {
    expect([0, -1, -4, 1, 6].map(coverPick)).toEqual(['playPause', 'previous', 'again', 'queueEntry', 'queueEntry']);
  });
});

describe('slideFrom', () => {
  const before = carouselSlots({ current: entry('c'), autoplay: false }, { history: [entry('h')], manual: [], queue: [entry('n')], autoplayQueue: [] });

  it('slides from the right when playback moves on, and from the left when it goes back', () => {
    expect(slideFrom(before, 'n')).toBe(1);
    expect(slideFrom(before, 'h')).toBe(-1);
  });

  it('does not slide to a song that was not in view', () => {
    expect(slideFrom(before, 'elsewhere')).toBe(0);
    expect(slideFrom(before, undefined)).toBe(0);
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
  it('opens a panel, switches to the other, and closes the one open', () => {
    expect(togglePanel('none', 'lyrics')).toBe('lyrics');
    expect(togglePanel('lyrics', 'queue')).toBe('queue');
    expect(togglePanel('queue', 'visualizer')).toBe('visualizer');
    expect(togglePanel('visualizer', 'visualizer')).toBe('none');
    expect(togglePanel('visualizer', 'lyrics')).toBe('lyrics');
    expect(togglePanel('queue', 'queue')).toBe('none');
  });

  it('lets the controls fade only while music plays', () => {
    expect(canIdle({ playing: true, failed: false })).toBe(true);
    expect(canIdle({ playing: false, failed: false })).toBe(false);
    expect(canIdle({ playing: true, failed: true })).toBe(false);
  });
});

describe('visualizer model helpers', () => {
  it('dims the visualizer cleanly for controls or lyrics overlays', () => {
    expect(visualizerOverlayDim({ chrome: 'shown', showLyrics: false })).toBe(0.42);
    expect(visualizerOverlayDim({ chrome: 'shown', showLyrics: true })).toBe(0.42);
    expect(visualizerOverlayDim({ chrome: 'idle', showLyrics: true })).toBe(0.34);
    expect(visualizerOverlayDim({ chrome: 'menu', showLyrics: true })).toBe(0.34);
    expect(visualizerOverlayDim({ chrome: 'idle', showLyrics: false })).toBe(0);
    expect(visualizerOverlayDim({ chrome: 'menu', showLyrics: false })).toBe(0);
  });

  it('maps left/right remote clicks and swipes to visualizer mode steps', () => {
    expect(visualizerModeStep('right')).toBe(1);
    expect(visualizerModeStep('swipeRight')).toBe(1);
    expect(visualizerModeStep('left')).toBe(-1);
    expect(visualizerModeStep('swipeLeft')).toBe(-1);
    expect(visualizerModeStep('up')).toBeNull();
    expect(visualizerModeStep('select')).toBeNull();
  });

  it('formats the top-center mode banner heading with its index', () => {
    expect(visualizerModeBannerTitle('liquid-aura')).toBe('Liquid Aura · 1/6');
    expect(visualizerModeBannerTitle('feedback-warp')).toBe('Feedback Warp · 2/6');
    expect(visualizerModeBannerTitle('cover-stage')).toBe('Cover Stage · 6/6');
  });

  it('formats the Studio Scope signal-path, sonic analysis and source tag', () => {
    const flacSignal = {
      trackId: 't1',
      source: { codec: 'flac', container: 'flac', bitrate: 1_411_000, sampleRate: 96_000, bitDepth: 24, channels: 2, lossless: true },
      delivery: { profile: 'original', transcoded: false, codec: 'flac', lossless: true, bitrate: 1_411_000, sampleRate: 96_000, bitDepth: 24 },
      normalization: { mode: 'track', applied: 'track', gainDb: -4.2, targetLufs: -18 },
    } as unknown as SignalPath;

    expect(studioScopeReadout({
      signal: flacSignal,
      sonic: { bpm: 123.6, camelot: '8A', key: 'A minor' },
      deviceName: 'Living Room Pi',
      remote: true,
      liveTelemetry: true,
    })).toEqual({
      format: ['FLAC', '96 kHz', '24-bit', 'NORM −4.2 dB'],
      sonic: ['124 BPM', '8A · A minor'],
      sourceLabel: 'LIVE SYNC',
      deviceName: 'Living Room Pi',
      liveSync: true,
    });

    expect(studioScopeReadout({
      signal: null,
      sonic: undefined,
      deviceName: 'Apple TV',
      remote: false,
      liveTelemetry: false,
    })).toEqual({
      format: [],
      sonic: [],
      sourceLabel: 'LIVE DSP',
      deviceName: 'Apple TV',
      liveSync: false,
    });

    expect(studioScopeReadout({
      signal: null,
      sonic: { bpm: null, camelot: null, key: 'C major' },
      deviceName: 'Phone',
      remote: true,
      liveTelemetry: false,
    })).toEqual({
      format: [],
      sonic: ['C major'],
      sourceLabel: 'BEAT GRID',
      deviceName: 'Phone',
      liveSync: false,
    });
  });
});
