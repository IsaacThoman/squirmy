import { describe, expect, it } from 'vitest';
import type { TrackSummary } from '@squirmy/contracts';
import {
  activeLine, blurReach, legibleLook, lyricSpans, edgeFade, writtenBy, blurReachFor, chromeDeadline, initialChrome, lineInView, lineLook, lyricCredits, lyricLines, lyricsChrome,
  lyricsPrepareDelayMs, lyricTiming, nextWordDelayMs, planLyricsPrepare, scrollRun, scrollTurn, shouldAnimateLyricMove, springRemaining, sungLineTop, waveDuration,
  wordsStarted, type ChromeEvent, type ChromeRules, type LyricsChrome,
} from './lyrics';

describe('lyricLines', () => {
  it('takes the server\'s lines, with word times and translations, showing instrumental gaps as the web does', () => {
    const words = [{ startMs: 1000, endMs: 1400, text: 'Paper ' }, { startMs: 1400, endMs: 2000, text: 'boats' }];
    const { lines, synced } = lyricLines({ plain: null, lines: [
      { startMs: 1000, text: 'Paper boats', words, translation: 'Kami no fune' },
      { startMs: 3000, text: '' },
    ] });
    expect(synced).toBe(true);
    expect(lines).toEqual([{ startMs: 1000, text: 'Paper boats', words, translation: 'Kami no fune' }, { startMs: 3000, text: '♪' }]);
    // The line before a break stops being the sung one when the break starts.
    expect(activeLine(lines, 3500)).toBe(1);
  });

  it('has nothing to follow in lyrics that are only gaps', () => {
    expect(lyricLines({ lines: [{ startMs: 0, text: '' }], plain: null })).toEqual({ synced: false, lines: [] });
  });

  it('falls back to plain text', () => {
    expect(lyricLines({ lines: [], plain: 'One\n\n  Two \n' })).toEqual({
      synced: false, lines: [{ text: 'One', startMs: null }, { text: 'Two', startMs: null }],
    });
    expect(lyricLines(null)).toEqual({ synced: false, lines: [] });
  });
});

describe('activeLine', () => {
  const { lines } = lyricLines({ plain: null, lines: [{ startMs: 5000, text: 'A' }, { startMs: 10_000, text: 'B' }, { startMs: 15_000, text: 'C' }] });
  it('follows the position', () => {
    expect(activeLine(lines, 0)).toBe(-1);
    expect(activeLine(lines, 5000)).toBe(0);
    expect(activeLine(lines, 14_999)).toBe(1);
    expect(activeLine(lines, 99_000)).toBe(2);
  });

  it('never highlights plain lyrics', () => {
    expect(activeLine([{ text: 'A', startMs: null }], 10_000)).toBe(-1);
  });
});

describe('sungLineTop', () => {
  it('holds the line near the top where there is no cover beside it', () => {
    expect(sungLineTop(40, 66)).toBe(66);
    expect(sungLineTop(200, 66)).toBe(66);
  });

  it('centres the line on the cover\'s middle, however many rows it wraps to', () => {
    expect(sungLineTop(40, 66, 320)).toBe(300);
    expect(sungLineTop(120, 66, 320)).toBe(260);
  });

  it('never puts it above the highest place, in a short window or for a very tall line', () => {
    expect(sungLineTop(40, 66, 70)).toBe(66);
    expect(sungLineTop(700, 0, 292)).toBe(0);
  });
});

describe('lineInView', () => {
  it('is true while the line is on screen', () => {
    expect(lineInView(450, 300, 400)).toBe(true);
    expect(lineInView(300, 300, 400)).toBe(true);
  });

  it('is false for a line scrolled away, or not laid out yet', () => {
    expect(lineInView(250, 300, 400)).toBe(false);
    expect(lineInView(750, 300, 400)).toBe(false);
    expect(lineInView(undefined, 300, 400)).toBe(false);
    expect(lineInView(10, 0, 0)).toBe(false);
  });
});

describe('lyricCredits', () => {
  it('reads the author or lyricist tag', () => {
    expect(lyricCredits({ synced: '[ti:Song]\n[au: Ana Lee, Bo Diaz ]\n[00:01.00]Hi' })).toBe('Ana Lee, Bo Diaz');
    expect(lyricCredits({ synced: '[lr:Cy Park]\n[00:01.00]Hi' })).toBe('Cy Park');
  });

  it('is null when no one is named', () => {
    expect(lyricCredits({ synced: '[ar:Artist]\n[au:]\n[00:01.00]Hi' })).toBeNull();
    expect(lyricCredits({ synced: null })).toBeNull();
    expect(lyricCredits(null)).toBeNull();
  });
});

describe('lineLook', () => {
  const follow = { browsing: false, blur: true };

  it('draws the sung line bright and sharp', () => {
    expect(lineLook(0, follow)).toEqual({ opacity: 1, blur: 0 });
  });

  it('dims the others and blurs them more the farther they are, either way', () => {
    const blurs = [1, 2, 3, 4].map(distance => lineLook(distance, follow).blur);
    expect(blurs).toEqual([...blurs].sort((a, b) => a - b));
    expect(new Set(blurs).size).toBe(blurs.length);
    expect(lineLook(-2, follow)).toEqual(lineLook(2, follow));
    expect(lineLook(1, follow).opacity).toBeLessThan(0.5);
    expect(lineLook(1, follow).blur).toBeGreaterThan(0);
  });

  it('caps the blur and only dims lines past its reach', () => {
    expect(lineLook(blurReach, follow).blur).toBe(lineLook(blurReach - 1, follow).blur);
    expect(lineLook(blurReach + 1, follow)).toEqual({ opacity: lineLook(1, follow).opacity, blur: 0 });
  });

  it('blurs every line that fits on a tall page', () => {
    // A 13-inch iPad in portrait with the transport hidden, and an iPhone's lyrics page.
    for (const viewport of [1300, 760]) {
      const reach = blurReachFor(viewport);
      expect(reach * 48).toBeGreaterThan(viewport);
      expect(lineLook(reach, { ...follow, reach }).blur).toBeGreaterThan(0);
      expect(lineLook(reach + 1, { ...follow, reach }).blur).toBe(0);
    }
    // Before the page is measured, and on a short one, the blur still reaches its usual distance.
    expect(blurReachFor(0)).toBe(blurReach);
    expect(blurReachFor(200)).toBe(blurReach);
  });

  it('clears the blur while browsing, keeping the sung line brightest', () => {
    const browsing = { browsing: true, blur: true };
    expect(lineLook(3, browsing).blur).toBe(0);
    expect(lineLook(3, browsing).opacity).toBeGreaterThan(lineLook(3, follow).opacity);
    expect(lineLook(3, browsing).opacity).toBeLessThan(lineLook(0, browsing).opacity);
  });

  it('only dims without blur (Reduce Transparency, Reduce Motion, VoiceOver)', () => {
    expect(lineLook(2, { browsing: false, blur: false })).toEqual({ opacity: lineLook(2, follow).opacity, blur: 0 });
  });

  it('draws plain lyrics, with no sung line, all bright', () => {
    expect(lineLook(null, follow)).toEqual({ opacity: 1, blur: 0 });
  });
});

describe('lineLook on iOS (legible)', () => {
  const legible = { browsing: false, blur: true, legible: { contrast: false } };

  it('keeps the lines to come readable: brighter than the TV\'s, the next one sharp', () => {
    expect(lineLook(1, legible)).toEqual({ opacity: legibleLook.coming[0], blur: 0 });
    expect(lineLook(1, legible).opacity).toBeGreaterThan(lineLook(1, { browsing: false, blur: true }).opacity);
    expect(lineLook(2, legible).blur).toBeGreaterThan(0);
    expect(lineLook(2, legible).blur).toBeLessThan(lineLook(2, { browsing: false, blur: true }).blur);
    expect(Math.max(...[1, 2, 4, 8].map(distance => lineLook(distance, legible).blur))).toBeLessThanOrEqual(legibleLook.blurMax);
  });

  it('dims and blurs the lines past the next one progressively, the farther the more', () => {
    const looks = [1, 2, 3, 4, 5].map(distance => lineLook(distance, legible));
    for (let at = 1; at < looks.length; at++) {
      expect(looks[at]!.opacity).toBeLessThan(looks[at - 1]!.opacity);
      expect(looks[at]!.blur).toBeGreaterThan(looks[at - 1]!.blur);
    }
    expect(lineLook(12, legible).opacity).toBe(legibleLook.coming.at(-1));
  });

  it('dims lines already sung a little more than those to come', () => {
    expect(lineLook(-1, legible).opacity).toBeLessThan(lineLook(1, legible).opacity);
    expect(lineLook(-1, legible).blur).toBeGreaterThan(0);
  });

  it('with Increase Contrast, draws every line sharp and brighter', () => {
    const contrast = { ...legible, legible: { contrast: true } };
    for (const distance of [-2, 1, 3]) {
      expect(lineLook(distance, contrast).blur).toBe(0);
      expect(lineLook(distance, contrast).opacity).toBeGreaterThan(lineLook(distance, legible).opacity);
    }
    expect(lineLook(3, { ...contrast, browsing: true }).opacity).toBeGreaterThan(lineLook(3, { ...legible, browsing: true }).opacity);
  });

  it('leaves the sung line and plain lyrics as they are', () => {
    expect(lineLook(0, legible)).toEqual({ opacity: 1, blur: 0 });
    expect(lineLook(null, legible)).toEqual({ opacity: 1, blur: 0 });
  });
});

describe('lyricSpans', () => {
  const words = [{ text: '鳥が' }, { text: 'さきに' }, { text: '答えた' }];

  it('draws each line once: its runs join to the line, sung or not', () => {
    for (const sung of [null, 0, 1, 3]) {
      const spans = lyricSpans('鳥がさきに答えた', words, sung);
      expect(spans.map(span => span.text).join('')).toBe('鳥がさきに答えた');
    }
  });

  it('is always at least one run, so the text is never given as a plain string and runs at once', () => {
    expect(lyricSpans('Glass Orchard', undefined, null)).toEqual([{ text: 'Glass Orchard', sung: true }]);
    expect(lyricSpans('Glass Orchard', [], 2)).toEqual([{ text: 'Glass Orchard', sung: true }]);
  });

  it('lights the words sung so far', () => {
    expect(lyricSpans('鳥がさきに答えた', words, 2).map(span => span.sung)).toEqual([true, true, false]);
  });
});

describe('lyricsChrome', () => {
  const playing: ChromeRules = { canHide: true, synced: true };
  const run = (events: [ChromeEvent['type'], number][], rules = playing, from: LyricsChrome = initialChrome) =>
    events.reduce((state, [type, now]) => lyricsChrome(state, { type } as ChromeEvent, now, rules), from);

  it('hides the transport a few seconds after the page opens', () => {
    const opened = run([['show', 0]]);
    expect(opened).toMatchObject({ controls: true, hideAt: lyricTiming.hideControls });
    expect(chromeDeadline(opened)).toBe(lyricTiming.hideControls);
    expect(lyricsChrome(opened, { type: 'tick' }, lyricTiming.hideControls - 1, playing).controls).toBe(true);
    expect(lyricsChrome(opened, { type: 'tick' }, lyricTiming.hideControls, playing)).toMatchObject({ controls: false, hideAt: null });
  });

  it('brings the transport back on a tap, and hides it again later', () => {
    const tapped = run([['show', 0], ['tick', 5000], ['tap', 9000]]);
    expect(tapped).toMatchObject({ controls: true, hideAt: 9000 + lyricTiming.hideControls });
  });

  it('keeps the transport up while it is touched', () => {
    const touched = run([['show', 0], ['touchControls', 3000]]);
    expect(touched.hideAt).toBe(3000 + lyricTiming.hideControls);
  });

  it('never hides the transport when it may not (paused, VoiceOver, plain lyrics)', () => {
    const still: ChromeRules = { canHide: false, synced: true };
    const state = run([['show', 0], ['tap', 1000], ['scroll', 2000], ['rest', 2500]], still);
    expect(state.controls).toBe(true);
    expect(state.hideAt).toBeNull();
  });

  it('shows the transport when the rules stop it hiding, and starts the timer when they allow it again', () => {
    const hidden = run([['show', 0], ['tick', 5000]]);
    const paused = lyricsChrome(hidden, { type: 'rules' }, 6000, { canHide: false, synced: true });
    expect(paused).toMatchObject({ controls: true, hideAt: null });
    expect(lyricsChrome(paused, { type: 'rules' }, 8000, playing).hideAt).toBe(8000 + lyricTiming.hideControls);
  });

  it('hides the transport and stops following while a reader scrolls', () => {
    const scrolling = run([['show', 0], ['scroll', 1000]]);
    expect(scrolling).toMatchObject({ controls: false, following: false, hideAt: null, resumeAt: null });
  });

  it('goes back to the sung line a few seconds after the scroll rests', () => {
    const rested = run([['show', 0], ['scroll', 1000], ['rest', 2000]]);
    expect(rested.resumeAt).toBe(2000 + lyricTiming.resumeFollow);
    expect(chromeDeadline(rested)).toBe(2000 + lyricTiming.resumeFollow);
    expect(lyricsChrome(rested, { type: 'tick' }, 2000 + lyricTiming.resumeFollow - 1, playing).following).toBe(false);
    const back = lyricsChrome(rested, { type: 'tick' }, 2000 + lyricTiming.resumeFollow, playing);
    expect(back).toMatchObject({ following: true, resumeAt: null, controls: false });
  });

  it('waits again when the reader scrolls before it goes back', () => {
    const again = run([['show', 0], ['scroll', 1000], ['rest', 2000], ['scroll', 4000]]);
    expect(again).toMatchObject({ following: false, resumeAt: null });
    expect(run([['rest', 6000]], playing, again).resumeAt).toBe(6000 + lyricTiming.resumeFollow);
  });

  it('brings the transport back when the reader scrolls back up, and hides it again after the scroll rests', () => {
    const back = run([['show', 0], ['tick', 5000], ['grab', 6000], ['scrollBack', 6100]]);
    expect(back).toMatchObject({ controls: true, following: false, hideAt: null, resumeAt: null });
    const rested = run([['rest', 7000]], playing, back);
    expect(rested).toMatchObject({ controls: true, hideAt: 7000 + lyricTiming.hideControls, resumeAt: 7000 + lyricTiming.resumeFollow });
    expect(run([['tick', 7000 + lyricTiming.hideControls]], playing, rested)).toMatchObject({ controls: false, following: true });
  });

  it('hides the transport again when the reader turns back down', () => {
    expect(run([['show', 0], ['grab', 1000], ['scrollBack', 1100], ['scroll', 1500]])).toMatchObject({ controls: false, hideAt: null });
  });

  it('leaves the transport as it is when a finger lands without scrolling, and times it out from the rest', () => {
    const grabbed = run([['show', 0], ['grab', 1000]]);
    expect(grabbed).toMatchObject({ controls: true, following: false, hideAt: null });
    expect(run([['rest', 1200]], playing, grabbed).hideAt).toBe(1200 + lyricTiming.hideControls);
    expect(run([['show', 0], ['tick', 5000], ['grab', 6000], ['rest', 6200]])).toMatchObject({ controls: false, hideAt: null });
  });

  it('keeps the transport up when scrolling back while it may not hide', () => {
    expect(run([['show', 0], ['grab', 1000], ['scrollBack', 1100], ['rest', 2000]], { canHide: false, synced: true }))
      .toMatchObject({ controls: true, hideAt: null });
  });

  it('goes back at once on a tap', () => {
    expect(run([['show', 0], ['scroll', 1000], ['rest', 2000], ['tap', 2500]])).toMatchObject({ following: true, resumeAt: null, controls: true });
  });

  it('never stops following plain lyrics, which have no sung line', () => {
    expect(run([['show', 0], ['scroll', 1000], ['rest', 2000]], { canHide: false, synced: false })).toMatchObject({ following: true, resumeAt: null });
  });

  it('starts over when the page is shown again', () => {
    expect(run([['show', 0], ['scroll', 1000], ['show', 9000]])).toMatchObject({ controls: true, following: true, resumeAt: null });
  });

  it('clears timers and resumes following when hidden', () => {
    const hidden = run([['show', 0], ['scroll', 1000], ['rest', 2000], ['hide', 2500]]);
    expect(hidden).toEqual(initialChrome);
    expect(chromeDeadline(hidden)).toBeNull();
  });

  it('tells which way a reader scrolls without following a wobble', () => {
    const steps = (list: number[]) => list.reduce(scrollRun, 0);
    expect(steps([4, 5, 6])).toBe(15);
    expect(steps([20, -3, -4])).toBe(-7);
    expect(Math.abs(steps([20, -3, -4]))).toBeLessThan(scrollTurn);
    expect(steps([20, -3, -4, -6])).toBeLessThanOrEqual(-scrollTurn);
  });

  it('has no deadline when nothing changes by itself', () => {
    expect(chromeDeadline(initialChrome)).toBeNull();
  });
});

describe('line motion', () => {
  it('springs from the whole way to rest', () => {
    expect(springRemaining(-50)).toBe(1);
    expect(springRemaining(0)).toBe(1);
    expect(springRemaining(150)).toBeLessThan(1);
    expect(springRemaining(150)).toBeGreaterThan(0);
    expect(Math.abs(springRemaining(waveDuration))).toBeLessThan(0.01);
  });

  it('overshoots only a little', () => {
    const samples = Array.from({ length: 100 }, (_, index) => springRemaining(index * 10));
    expect(Math.min(...samples)).toBeGreaterThan(-0.03);
    expect(Math.min(...samples)).toBeLessThan(0);
  });
});

describe('wordsStarted', () => {
  const words = [{ startMs: 1000 }, { startMs: 1400 }, { startMs: 2000 }];
  it('counts the words begun and says when the next begins', () => {
    expect(wordsStarted(words, 900)).toEqual({ count: 0, nextAt: 1000 });
    expect(wordsStarted(words, 1000)).toEqual({ count: 1, nextAt: 1400 });
    expect(wordsStarted(words, 1999)).toEqual({ count: 2, nextAt: 2000 });
    expect(wordsStarted(words, 5000)).toEqual({ count: 3, nextAt: null });
  });
});

describe('writtenBy', () => {
  it('credits the writers after the last line', () => {
    expect(writtenBy('Mira Vale')).toBe('Written By: Mira Vale');
  });
});

describe('the TV follows again later than the phone', () => {
  it('waits longer after the remote than after a finger', () => {
    expect(lyricTiming.tvResumeFollow).toBeGreaterThan(lyricTiming.resumeFollow);
  });
});

describe('edgeFade', () => {
  const at = ({ inputRange, outputRange }: ReturnType<typeof edgeFade>, scroll: number) => {
    if (scroll <= inputRange[0]!) return outputRange[0]!;
    for (let index = 1; index < inputRange.length; index += 1) {
      const end = inputRange[index]!;
      if (scroll <= end) {
        const start = inputRange[index - 1]!;
        return outputRange[index - 1]! + (outputRange[index]! - outputRange[index - 1]!) * (scroll - start) / (end - start);
      }
    }
    return outputRange[outputRange.length - 1]!;
  };
  // A line 100 tall at 1000 in a page 600 tall that fades over 80.
  const range = edgeFade(1000, 100, 600, 80);

  it('rises, as an interpolation needs', () => {
    expect([...range.inputRange].sort((a, b) => a - b)).toEqual(range.inputRange);
  });

  it('hides a line below the page and one scrolled above it', () => {
    expect(at(range, 0)).toBe(0);
    expect(at(range, 500)).toBe(0);
    expect(at(range, 1000)).toBe(0);
    expect(at(range, 1200)).toBe(0);
  });

  it('shows a line clear well inside the page and half faded half way into an edge', () => {
    expect(at(range, 700)).toBe(1);
    expect(at(range, 540)).toBeCloseTo(0.5);
    expect(at(range, 960)).toBeCloseTo(0.5);
  });

  it('shares a short page between the two fades', () => {
    const short = edgeFade(1000, 100, 200, 80);
    expect(short.inputRange).toEqual([900, 950, 950, 1000]);
    expect(edgeFade(1000, 300, 200, 80).outputRange).toEqual([0, 0]);
  });
});

describe('shouldAnimateLyricMove', () => {
  it('snaps on initial positioning, hidden updates, layout re-measures, and revealing the page', () => {
    expect(shouldAnimateLyricMove(null, { sung: 3, following: true }, true)).toBe(false);
    expect(shouldAnimateLyricMove({ sung: 2, following: true }, { sung: 3, following: true }, false)).toBe(false);
    expect(shouldAnimateLyricMove({ sung: 3, following: true }, { sung: 3, following: true }, true)).toBe(false);
  });

  it('animates only when a visible page advances to a new line or returns from browsing', () => {
    expect(shouldAnimateLyricMove({ sung: 2, following: true }, { sung: 3, following: true }, true)).toBe(true);
    expect(shouldAnimateLyricMove({ sung: 3, following: false }, { sung: 3, following: true }, true)).toBe(true);
    expect(shouldAnimateLyricMove({ sung: 3, following: false }, { sung: 3, following: true }, false)).toBe(false);
  });
});

describe('planLyricsPrepare', () => {
  const trackA = { id: 't1', title: 'One' } as TrackSummary;
  const trackAUpdated = { id: 't1', title: 'One', liked: true } as TrackSummary;
  const trackB = { id: 't2', title: 'Two' } as TrackSummary;
  const a = { entryId: 'e1', track: trackA };
  const aUpdated = { entryId: 'e1', track: trackAUpdated };
  const b = { entryId: 'e2', track: trackB };
  const none = { entryId: null, track: undefined };

  it('waits while Now Playing is collapsed or mid-transition, then mounts immediately once settled', () => {
    expect(planLyricsPrepare(null, a, { visible: false, selected: false, settled: false, shown: false })).toEqual({ kind: 'keep' });
    expect(planLyricsPrepare(null, a, { visible: false, selected: false, settled: false, shown: true })).toEqual({ kind: 'keep' });
    expect(planLyricsPrepare(null, a, { visible: false, selected: false, settled: true, shown: true })).toEqual({ kind: 'now', target: a });
  });

  it('applies metadata updates for the same entry immediately and delays song switches while hidden', () => {
    expect(planLyricsPrepare(a, a, { visible: false, selected: false, settled: true, shown: true })).toEqual({ kind: 'keep' });
    expect(planLyricsPrepare(a, aUpdated, { visible: false, selected: false, settled: true, shown: true })).toEqual({ kind: 'now', target: aUpdated });
    expect(planLyricsPrepare(a, b, { visible: false, selected: false, settled: true, shown: true })).toEqual({
      kind: 'delay', target: b, ms: lyricsPrepareDelayMs,
    });
  });

  it('switches immediately when visible, and updates selected lyrics in the background while collapsed', () => {
    expect(planLyricsPrepare(null, a, { visible: true, selected: true, settled: false, shown: true })).toEqual({ kind: 'now', target: a });
    expect(planLyricsPrepare(a, b, { visible: true, selected: true, settled: true, shown: true })).toEqual({ kind: 'now', target: b });
    expect(planLyricsPrepare(a, a, { visible: true, selected: true, settled: true, shown: true })).toEqual({ kind: 'keep' });
    expect(planLyricsPrepare(a, b, { visible: false, selected: true, settled: false, shown: false })).toEqual({
      kind: 'delay', target: b, ms: lyricsPrepareDelayMs,
    });
  });

  it('clears hidden lyrics when playback stops and still shows the empty state when visible', () => {
    expect(planLyricsPrepare(null, none, { visible: false, selected: false, settled: true, shown: true })).toEqual({ kind: 'keep' });
    expect(planLyricsPrepare(a, none, { visible: false, selected: false, settled: true, shown: true })).toEqual({
      kind: 'delay', target: null, ms: lyricsPrepareDelayMs,
    });
    expect(planLyricsPrepare(null, none, { visible: true, selected: true, settled: true, shown: true })).toEqual({ kind: 'now', target: none });
  });
});

describe('nextWordDelayMs', () => {
  it('scales wall-clock delay by playback speed and clamps to a frame', () => {
    expect(nextWordDelayMs(1000, 2000, 1)).toBe(1000);
    expect(nextWordDelayMs(1000, 2000, 2)).toBe(500);
    expect(nextWordDelayMs(1000, 2000, 0.5)).toBe(2000);
    expect(nextWordDelayMs(1000, 1010, 2)).toBe(16);
    expect(nextWordDelayMs(1000, 2000, 0)).toBe(1000);
  });
});
