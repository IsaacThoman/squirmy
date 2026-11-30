/**
 * The bench host: a small HTTP collector on the Mac (or any machine the phone reaches) that
 * keeps the results and hands gestures to the XCUITest driver, which performs them as real
 * touches. Without one, results stay in the app's Documents/bench folder and scenarios that
 * need real gestures are skipped.
 */

export type Point = { x: number; y: number };

export type Gesture =
  | { kind: 'tap'; at: Point }
  /** A finger down at `from`, held `holdSeconds` (a long press), moved to `to` over `seconds`, lifted. */
  | { kind: 'drag'; from: Point; to: Point; seconds: number; holdSeconds?: number; endHoldSeconds?: number }
  /** Types into the focused field, one character every `perCharSeconds`. */
  | { kind: 'type'; text: string; perCharSeconds?: number }
  /** Done by the collector itself: another app comes to the front for `seconds`, then this one again. */
  | { kind: 'background'; seconds: number };

export class Host {
  constructor(readonly url: string | null) {}

  get available() {
    return Boolean(this.url);
  }

  async post(path: string, body: unknown): Promise<unknown> {
    if (!this.url) return null;
    const response = await fetch(`${this.url}${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`${path}: ${response.status}`);
    return response.json();
  }

  /** Has the driver (or the collector) perform `gesture`; resolves once it is done. */
  async gesture(gesture: Gesture, timeoutMs = 60_000): Promise<void> {
    if (!this.url) throw new Error('This scenario needs the bench host and its gesture driver');
    const { id } = await this.post('/gestures', gesture) as { id: string };
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const response = await fetch(`${this.url}/gestures/${id}?wait=5000`);
      const { done, error } = await response.json() as { done: boolean; error?: string };
      if (error) throw new Error(`gesture failed: ${error}`);
      if (done) return;
    }
    throw new Error(`gesture ${gesture.kind} timed out (is the driver running?)`);
  }

  log(message: string) {
    if (this.url) void this.post('/log', { message }).catch(() => undefined);
  }
}
