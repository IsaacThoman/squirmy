import { describe, expect, it, vi } from 'vitest';
import { playButtons } from './playButtons';

const runners = () => ({ play: vi.fn(), resume: vi.fn(), pause: vi.fn() });

describe('playButtons', () => {
  it('starts, pauses and resumes the collection with one button', () => {
    const run = runners();
    const press = (playback: 'playing' | 'paused' | null) => {
      const [main] = playButtons({ plays: true, playback }, run);
      main!.onPress();
      return main!.label;
    };
    expect(press(null)).toBe('Play');
    expect(run.play).toHaveBeenLastCalledWith(false);
    expect(press('playing')).toBe('Pause');
    expect(run.pause).toHaveBeenCalledTimes(1);
    expect(press('paused')).toBe('Play');
    expect(run.resume).toHaveBeenCalledTimes(1);
    expect(run.play).toHaveBeenCalledTimes(1);
  });

  it('shuffles from the start even while the collection plays', () => {
    const run = runners();
    playButtons({ plays: true, playback: 'playing' }, run)[1]!.onPress();
    expect(run.play).toHaveBeenCalledWith(true);
  });

  it('keeps its place while the songs load, and is gone when nothing plays', () => {
    expect(playButtons({ plays: false, awaiting: true, playback: null }, runners()).map(button => button.disabled)).toEqual([true, true]);
    expect(playButtons({ plays: false, playback: null }, runners())).toEqual([]);
  });

  it('spins on the button that is loading the rest of a long list', () => {
    expect(playButtons({ plays: true, playback: null, busy: 'shuffle' }, runners()).map(button => button.busy)).toEqual([false, true]);
  });
});
