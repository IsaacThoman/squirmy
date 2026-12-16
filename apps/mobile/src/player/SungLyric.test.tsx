// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { act, render, screen } from '../../test/render';
import { changeSession, Playback } from '../../test/playback';
import { PendingSeek } from './pendingSeek';
import { SungLyricButton } from './SungLyric';

vi.mock('../material', () => ({ useM3Colors: () => ({ onSurface: '#FFFFFF' }), withAlpha: vi.fn() }));
vi.mock('./lyricText', () => ({ lyricText: {}, comingWordAlpha: 0.45, lyricBreakStrategy: 'balanced' }));
vi.mock('react-native-reanimated', () => ({
  default: { Text: () => <span data-testid="word-fade" /> },
  Easing: { out: vi.fn() }, ReduceMotion: {},
  FadeIn: { duration: () => ({ easing: () => ({ reduceMotion: vi.fn() }) }) },
}));

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

it('stops following hidden words, lights the current word immediately on reveal and fades in the next', async () => {
  vi.useFakeTimers();
  const start = Date.now();
  const position = vi.spyOn(PendingSeek.prototype, 'position').mockImplementation(() => Date.now() - start);
  changeSession({ playing: true });
  const words = ['One ', 'two ', 'three'].map((text, i) => ({ text, startMs: i * 500, endMs: (i + 1) * 500 }));
  const line = (live: boolean) => <SungLyricButton active live={live} words={words} line="One two three" />;
  const { rerender } = await act(async () => render(line(false), { wrapper: Playback }));
  position.mockClear();
  act(() => { vi.advanceTimersByTime(500); });
  expect(position).not.toHaveBeenCalled();
  rerender(line(true));
  expect(screen.queryByTestId('word-fade')).toBeNull();
  act(() => { vi.advanceTimersByTime(500); });
  expect(screen.getByTestId('word-fade')).toBeDefined();
});
