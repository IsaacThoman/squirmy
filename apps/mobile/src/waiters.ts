/**
 * Promises that resolve once a condition read on each render holds (true), or after a timeout
 * (false): a request from outside the app waits for the account, or the session, to be ready.
 * The component calls `notify` after each render.
 */
export class Waiters {
  private waiting = new Set<() => void>();

  until(condition: () => boolean, timeoutMs: number): Promise<boolean> {
    if (condition()) return Promise.resolve(true);
    return new Promise(resolve => {
      const check = () => {
        if (!condition()) return;
        clearTimeout(timer);
        this.waiting.delete(check);
        resolve(true);
      };
      const timer = setTimeout(() => {
        this.waiting.delete(check);
        resolve(false);
      }, timeoutMs);
      this.waiting.add(check);
    });
  }

  notify(): void {
    for (const check of [...this.waiting]) check();
  }
}
