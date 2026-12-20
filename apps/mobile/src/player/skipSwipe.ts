import type { QueueEntry, SessionQueue, SessionState } from '@squirmy/contracts';

/**
 * A sideways swipe changes the song: Now Playing's artwork and the mini-player's titles
 * follow the finger and bring the neighbouring song into view.
 */

/** How far a slow swipe must travel to change the song. */
export const skipDistance = 60;
/** A flick this fast changes the song from `flickDistance` on. */
const flickVelocity = 720;
const flickDistance = 20;
/** Flung back the other way at least this fast, a swipe past `skipDistance` is called off. */
const reverseVelocity = 300;
/** How far the strip gives when there is no song that way, at most. */
export const rubberBandLimit = 36;

/** Whether a swipe that ended at `translationX`, moving at `velocityX`, changes the song. */
export function skipCommits(translationX: number, velocityX: number): boolean {
  'worklet';
  const distance = Math.abs(translationX);
  if (distance === 0) return false;
  const along = velocityX * Math.sign(translationX);
  if (along < -reverseVelocity) return false;
  return distance > skipDistance || (distance > flickDistance && along > flickVelocity);
}

/** The song a swipe goes to: to the left plays the next one (+1), to the right the one before (-1). */
export function skipDirection(translationX: number): 1 | -1 {
  'worklet';
  return translationX < 0 ? 1 : -1;
}

/**
 * The finger's travel `offset` turned into a pull that gives less the further it goes, and
 * never past `limit`, like a scroll view pulled past its end.
 */
export function rubberBand(offset: number, limit?: number): number {
  'worklet';
  // Not a default parameter: a worklet does not capture what one refers to.
  const most = limit ?? rubberBandLimit;
  if (most <= 0) return 0;
  const pulled = (1 - 1 / ((Math.abs(offset) * 0.55) / most + 1)) * most;
  return Math.sign(offset) * pulled;
}

/**
 * Where the pages sit for a finger `translationX` along: they follow it, up to
 * a whole page (`width`), towards a song there is; towards none they only give a little.
 */
export function swipeOffset(translationX: number, width: number, canNext: boolean, canPrevious: boolean, start = 0): number {
  'worklet';
  const offset = start + translationX;
  const open = offset < 0 ? canNext : canPrevious;
  if (open) return Math.max(-width, Math.min(width, offset));
  // A grabbed spring or slide already has a visible offset. Resist only a further pull
  // past that point, letting the finger freely drag the page back to centre.
  const edge = offset < 0 ? Math.min(0, start) : Math.max(0, start);
  if (Math.abs(offset) <= Math.abs(edge)) return offset;
  return edge + rubberBand(offset - edge, rubberBandLimit - Math.abs(edge));
}

type Entries = Pick<SessionState, 'current' | 'repeat' | 'autoplay' | 'fromManual'>
  & Pick<SessionQueue, 'manual' | 'queue' | 'autoplayQueue' | 'playedInCycle'>;

const playable = (entry: QueueEntry) => entry.state !== 'failed';

/**
 * The entry `next` would start, as the session reducer picks it: Next in queue, the rest of
 * the context (already in shuffled order with shuffle on), then a new repeat-all cycle of the
 * context, then the autoplay queue. Repeat one does not hold a skip on the same song. Null
 * when `next` would only pause.
 */
export function nextEntry(session: Entries): QueueEntry | null {
  if (!session.current) return null;
  const queued = session.manual.find(playable) ?? session.queue.find(playable);
  if (queued) return queued;
  if (session.repeat === 'all') {
    const again = session.playedInCycle.find(playable) ?? (!session.fromManual && playable(session.current) ? session.current : null);
    if (again) return again;
  }
  if (session.autoplay) return session.autoplayQueue.find(playable) ?? null;
  return null;
}

/**
 * The entry `previous` with `restart: false` goes back to: the last playable one behind the
 * current entry in this cycle. Null when there is none.
 */
export function previousEntry(session: Entries): QueueEntry | null {
  if (!session.current) return null;
  return session.playedInCycle.findLast(playable) ?? null;
}

/** A skip the strip has animated and dispatched, waiting for the session to show it. */
export type PendingSkip = { from: string; direction: 1 | -1 };

/**
 * Which page the strip shows the current entry on. The strip moves on the UI thread
 * and never jumps back; instead each song it lands on gets the next page along, decided in
 * the same render that shows the song, so the slide and the new song cannot disagree for
 * a frame. A song that changes any other way (a button, the lock screen, the song ending)
 * takes the place of the one shown, on the same page.
 */
export function landedPage(shown: { id: string | null; page: number }, currentId: string | null, pending: PendingSkip | null): number {
  if (shown.id === currentId) return shown.page;
  return shown.page + (pending && pending.from === shown.id ? pending.direction : 0);
}
